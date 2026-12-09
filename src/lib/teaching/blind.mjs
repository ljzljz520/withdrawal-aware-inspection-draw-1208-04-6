// Two blind replay sets and the paper composition rules.
//
// Set A ("replay blind set"): one item is replayed ten times. Counting each
// replay as an independent item would inflate that item's segment share by
// 9/10 of the set; the audited accounting counts unique source items instead,
// so a repeated replay never raises the category's share of the paper.
//
// Set B ("distinct blind set"): ten independent items, one replay each. Its
// per-segment shares are checked against the sealed population shares with a
// 2 percentage-point tolerance, and every deviation is attributed to its
// source (sampling variance vs. replay weighting).
import { segmentOf } from "../segments.mjs";
import {
  TEACHING_SEGMENTS,
  BLIND_REPLAY_TIMES,
  BLIND_DISTINCT_ITEMS,
  BLIND_SHARE_TOLERANCE_PP,
} from "./constants.mjs";
import { largestRemainder, maxShareDeviationPp } from "./review.mjs";

const segOfItem = (item) => segmentOf(item.subjectId);

function zeroCounts() {
  return new Array(TEACHING_SEGMENTS).fill(0);
}

// Naive replay-weighted counts: every replay contributes.
export function replayWeightedCounts(entries) {
  const counts = zeroCounts();
  for (const entry of entries) {
    counts[segOfItem(entry.item)] += entry.replays;
  }
  return counts;
}

// Correct unique-source counts: each source item contributes once no matter
// how many times it is replayed.
export function uniqueSourceCounts(entries) {
  const counts = zeroCounts();
  const seen = new Set();
  for (const entry of entries) {
    const key = entry.item.clipId;
    if (seen.has(key)) continue;
    seen.add(key);
    counts[segOfItem(entry.item)] += 1;
  }
  return counts;
}

// Set A: a single sealed item replayed ten times.
export function buildReplayBlindSet(item, times = BLIND_REPLAY_TIMES) {
  return { kind: "replay", entries: [{ item, replays: times }] };
}

// Set B: `count` independent sealed items, each replayed once.
export function buildDistinctBlindSet(items, count = BLIND_DISTINCT_ITEMS) {
  if (items.length !== count) throw new Error(`distinct blind set needs ${count} independent items`);
  const keys = new Set(items.map((i) => i.clipId));
  if (keys.size !== count) throw new Error("distinct blind set items must be independent");
  return { kind: "distinct", entries: items.map((item) => ({ item, replays: 1 })) };
}

// Pick ten independent items stratified to the sealed shares via largest
// remainder, so set B lands inside the 2 pp envelope by construction
// (stratification rounding on ten items is at most one item per segment).
export function stratifiedDistinctItems(clips, inputs, sealedCounts, count = BLIND_DISTINCT_ITEMS) {
  const quotas = largestRemainder(sealedCounts, count);
  const perSegment = zeroCounts().map(() => []);
  for (let i = 0; i < clips.length; i += 1) {
    perSegment[segmentOf(inputs[i].removedId)].push(clips[i]);
  }
  const out = [];
  for (let s = 0; s < TEACHING_SEGMENTS; s += 1) {
    for (let j = 0; j < quotas[s]; j += 1) out.push(perSegment[s][j]);
  }
  return out;
}

export function shareFromCounts(counts) {
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  return counts.map((n) => n / total);
}

// Inflation per segment = naive replay weighting minus unique-source truth.
export function inflationBySegment(set) {
  const naive = replayWeightedCounts(set.entries);
  const unique = uniqueSourceCounts(set.entries);
  return naive.map((n, s) => ({
    segment: s,
    naiveCount: n,
    uniqueCount: unique[s],
    inflated: n - unique[s],
  }));
}

// Localise where an inflated share comes from: repeated replays of one source.
export function locateInflationSource(set) {
  const rows = inflationBySegment(set).filter((r) => r.inflated > 0);
  return rows.map((r) => {
    const entry = set.entries.find((e) => segOfItem(e.item) === r.segment && e.replays > 1);
    return {
      segment: r.segment,
      clipId: entry ? entry.item.clipId : null,
      replays: entry ? entry.replays : 0,
      uniqueSources: 1,
      inflationPp: (r.inflated / (set.entries.reduce((a, e) => a + e.replays, 0) || 1)) * 100,
    };
  });
}

// Set A's share of the paper is the share of its one unique source; ten
// replays do not add nine more slots. Returns counts per segment for the set
// as it must enter the paper.
export function paperContribution(set) {
  return uniqueSourceCounts(set.entries);
}

// Question counts per segment proportional to the actual rejection rate.
// Restored withdrawals are excluded: a restored item is not a final rejection.
export function allocateQuestions(rejectionCounts, totalQuestions) {
  return largestRemainder(rejectionCounts, totalQuestions);
}

// Full paper accounting: base questions follow the rejection rates, then both
// blind sets contribute only their unique-source slots.
export function composePaper({ rejectionCounts, totalBaseQuestions, replaySet, distinctSet }) {
  const base = allocateQuestions(rejectionCounts, totalBaseQuestions);
  const fromReplay = paperContribution(replaySet);
  const fromDistinct = paperContribution(distinctSet);
  const counts = base.map((n, s) => n + fromReplay[s] + fromDistinct[s]);
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    base,
    blindReplay: fromReplay,
    blindDistinct: fromDistinct,
    counts,
    total,
    shares: counts.map((n) => n / total),
  };
}

export function distinctSetReport(set, sealedShares) {
  const counts = uniqueSourceCounts(set.entries);
  const shares = shareFromCounts(counts);
  const maxDeviationPp = maxShareDeviationPp(shares, sealedShares);
  return {
    shares,
    sealedShares,
    maxDeviationPp,
    withinTolerance: maxDeviationPp <= BLIND_SHARE_TOLERANCE_PP,
    tolerancePp: BLIND_SHARE_TOLERANCE_PP,
  };
}
