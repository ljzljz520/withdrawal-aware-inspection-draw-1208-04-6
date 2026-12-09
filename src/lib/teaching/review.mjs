// Four-core review of the two-million-operation audit trail.
// Each session contributes OPS_PER_SESSION reviewed operations; the review
// shortlists REVIEW_CANDIDATES clips with per-segment quotas taken from the
// sealed population shares, so the album cannot overweight one category.
import { segmentOf } from "../segments.mjs";
import { teachingRng, deriveClip, prePostSimilarity } from "./frames.mjs";
import {
  TEACHING_SEGMENTS,
  OPS_PER_SESSION,
  TOTAL_OPERATIONS,
  REVIEW_CANDIDATES,
  TEACHER_SAMPLE_SIZE,
  REVIEW_WORKERS,
  BLIND_SHARE_TOLERANCE_PP,
} from "./constants.mjs";

export function buildClips(inputs) {
  return inputs.map((input) => deriveClip(input));
}

export function reviewedOperations(sessionCount) {
  return sessionCount * OPS_PER_SESSION;
}

// Sealed population: every session's subject is one sealed item attributed to
// its number segment. Restored and rejected items live in the same sealed set.
export function sealedSegmentCounts(inputs) {
  const counts = new Array(TEACHING_SEGMENTS).fill(0);
  for (const input of inputs) counts[segmentOf(input.removedId)] += 1;
  return counts;
}

export function rejectionBySegment(clips, inputs) {
  const sealed = new Array(TEACHING_SEGMENTS).fill(0);
  const rejected = new Array(TEACHING_SEGMENTS).fill(0);
  const restored = new Array(TEACHING_SEGMENTS).fill(0);
  for (let i = 0; i < clips.length; i += 1) {
    const seg = segmentOf(inputs[i].removedId);
    sealed[seg] += 1;
    if (clips[i].restoredFrame !== null) restored[seg] += 1;
    if (clips[i].finalRejected) rejected[seg] += 1;
  }
  return {
    sealed,
    rejected,
    restored,
    rejectionRate: rejected.map((n, s) => (sealed[s] === 0 ? 0 : n / sealed[s])),
  };
}

// Largest-remainder allocation of `total` slots over integer weights, keeping
// the sum exactly equal to total and rounding error under one item per group.
export function largestRemainder(weights, total) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (w * total) / sum);
  const floors = exact.map(Math.floor);
  let remaining = total - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remaining === 0) break;
    floors[i] += 1;
    remaining -= 1;
  }
  return floors;
}

// Candidate quotas follow the sealed segment shares, not replay counts.
export function candidateQuotas(sealedCounts, total = REVIEW_CANDIDATES) {
  return largestRemainder(sealedCounts, total);
}

// Evenly spread global ranks inside each segment so the album is not a
// contiguous slice of the timeline.
export function targetRanksPerSegment(sealedCounts, quotas) {
  const targets = [];
  for (let s = 0; s < TEACHING_SEGMENTS; s += 1) {
    const n = sealedCounts[s];
    const q = Math.min(quotas[s], n);
    const ranks = [];
    for (let j = 0; j < q; j += 1) ranks.push(Math.floor(((j + 0.5) * n) / q));
    targets.push(ranks);
  }
  return targets;
}

// Pure worker step: scan one session range and emit the clips whose global
// per-segment rank is on the target list. `startRanks` gives the global rank
// at which this range begins for every segment, since each worker only sees
// its own slice. Also counts reviewed operations.
export function reviewRange(inputs, start, count, targets, startRanks = null) {
  const rank = startRanks ? startRanks.slice() : new Array(TEACHING_SEGMENTS).fill(0);
  const selected = [];
  for (let i = start; i < start + count; i += 1) {
    const seg = segmentOf(inputs[i].removedId);
    const globalRank = rank[seg];
    if (targets[seg].includes(globalRank)) {
      selected.push({ session: i, segment: seg, rank: globalRank });
    }
    rank[seg] += 1;
  }
  return { selected, reviewedOps: count * OPS_PER_SESSION, start, count };
}

// Single-threaded reference selection, bit-identical to the merged worker
// result: the worker targets use global ranks computed from full counts.
export function selectReviewCandidates(inputs, clips) {
  const sealed = sealedSegmentCounts(inputs);
  const quotas = candidateQuotas(sealed);
  const targets = targetRanksPerSegment(sealed, quotas);
  const seen = new Array(TEACHING_SEGMENTS).fill(0);
  const picked = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const seg = segmentOf(inputs[i].removedId);
    if (targets[seg].includes(seen[seg])) picked.push(clips[i]);
    seen[seg] += 1;
  }
  return { candidates: picked, sealed, quotas, targets };
}

// Sixteen audit samples whose pre/post-withdrawal frames stay visually
// similar. Every clip differs in at most the one subject cell (similarity
// 0.99); the sample mixes final rejections with restored withdrawals so both
// judgements are teachable, and selection is deterministic.
export function selectTeacherSamples(candidates, k = TEACHER_SAMPLE_SIZE) {
  const eligible = candidates.filter((c) => prePostSimilarity(c) >= 0.99);
  const rejected = eligible.filter((c) => c.finalRejected);
  const restored = eligible.filter((c) => c.restoredFrame !== null);
  const rng = teachingRng(0x5a4d);
  const shuffledRejected = shuffleWith(rng, rejected);
  const shuffledRestored = shuffleWith(rng, restored);
  const picked = [];
  let ri = 0;
  let si = 0;
  while (picked.length < k && (ri < shuffledRejected.length || si < shuffledRestored.length)) {
    if (si < shuffledRestored.length && picked.length % 2 === 1) picked.push(shuffledRestored[si++]);
    else if (ri < shuffledRejected.length) picked.push(shuffledRejected[ri++]);
    else if (si < shuffledRestored.length) picked.push(shuffledRestored[si++]);
  }
  return picked.slice(0, k);
}

function shuffleWith(rng, items) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = rng() % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

// Share of each segment inside an item list.
export function segmentShares(items, segmentOfItem) {
  const hits = new Array(TEACHING_SEGMENTS).fill(0);
  for (const item of items) hits[segmentOfItem(item)] += 1;
  const total = items.length || 1;
  return hits.map((n) => n / total);
}

export function maxShareDeviationPp(shares, reference) {
  return Math.max(...shares.map((v, i) => Math.abs(v - reference[i]) * 100));
}

export function withinBlindTolerance(shares, reference) {
  return maxShareDeviationPp(shares, reference) <= BLIND_SHARE_TOLERANCE_PP;
}

export { TOTAL_OPERATIONS, REVIEW_WORKERS };
