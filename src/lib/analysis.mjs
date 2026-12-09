import {
  DRAW_SIZE,
  POOL_SIZE,
  SEGMENT_COUNT,
  SEGMENT_SIZE,
  REFERENCE_RATE,
  RATE_TOLERANCE_PP,
  SESSIONS,
} from "./constants.mjs";
import { fiveDistinct, segmentStats } from "./segments.mjs";

// Per-scenario audit of one full run.
export function scenarioChecks(sessions, scenario) {
  const ids = [];
  let distinctOk = 0;
  let deep = 0;
  let deepFive = 0;
  let shallow = 0;
  let shallowOk = 0;
  let countMismatch = 0;
  let offDrum = 0;

  for (const row of sessions) {
    const input = row.input;
    const side = row[scenario];
    const want = Math.min(DRAW_SIZE, side.candidateCount);
    if (side.picked.length !== want) countMismatch += 1;

    const d = fiveDistinct(side.picked);
    if (d.ok) distinctOk += 1;
    if (side.candidateCount >= DRAW_SIZE) {
      deep += 1;
      if (d.ok && side.picked.length === DRAW_SIZE) deepFive += 1;
    } else {
      shallow += 1;
      if (d.ok && side.picked.length === side.candidateCount) shallowOk += 1;
    }
    for (const id of side.picked) if (!input.candidates.includes(id)) offDrum += 1;

    ids.push(side.picked);
  }

  return { ids, distinctOk, deep, deepFive, shallow, shallowOk, countMismatch, offDrum };
}

// Rate is per-item inclusion probability: hits in a segment divided by
// (sessions * segment size). Reference is 5/100: five of a hundred numbered
// slots per session on the deep-drum majority.
export function analyzeSessions(sessions) {
  const live = scenarioChecks(sessions, "withdrawn");
  const ref = scenarioChecks(sessions, "never");

  const liveStats = segmentStats(live.ids);
  const refStats = segmentStats(ref.ids);

  let invariantFailures = 0;
  for (const row of sessions) if (!row.invariant) invariantFailures += 1;

  const segRows = liveStats.map((s, i) => {
    const rate = s.hits / (sessions.length * SEGMENT_SIZE);
    const refRate = refStats[i].hits / (sessions.length * SEGMENT_SIZE);
    return {
      index: i,
      first: s.first,
      last: s.last,
      hits: s.hits,
      rate,
      ratePercent: rate * 100,
      referenceRatePercent: refRate * 100,
      deviationPp: (rate - REFERENCE_RATE) * 100,
    };
  });

  const maxAbsDeviationPp = Math.max(...segRows.map((s) => Math.abs(s.deviationPp)));

  return {
    sessions: sessions.length,
    live,
    ref,
    segRows,
    invariantFailures,
    maxAbsDeviationPp,
    withinTolerance: maxAbsDeviationPp <= RATE_TOLERANCE_PP,
    allDistinct: live.distinctOk === sessions.length && ref.distinctOk === sessions.length,
    allCountsCorrect: live.countMismatch === 0 && ref.countMismatch === 0,
    offDrum: live.offDrum + ref.offDrum,
    deepSessions: live.deep,
    fiveValidSessions: live.deepFive,
    shallowSessions: live.shallow,
    shallowAllOk: live.shallowOk === live.shallow,
    referenceRate: REFERENCE_RATE,
    tolerancePp: RATE_TOLERANCE_PP,
    segmentSize: SEGMENT_SIZE,
    segmentCount: SEGMENT_COUNT,
    drawSize: DRAW_SIZE,
    poolSize: POOL_SIZE,
    sessionTarget: SESSIONS,
  };
}
