import { POOL_SIZE, DRAW_SIZE, MASTER_SEED } from "./constants.mjs";
import { splitmix32, mixSeed, makeRng, randBelow, partialShuffle } from "./rng.mjs";

export const TAG_SCHEDULE = 0x0000a5c1;

// About 0.5% of sessions register a short candidate pool so the "list only
// the real count" rule is exercised inside the fixed 80,000-session set without
// dragging the per-item inclusion rate away from the 5/100 reference. The
// remaining sessions carry 99 candidates, the normal five-distinct-pick case.
export const SMALL_SESSION_BOUND = 21474836; // floor(0.005 * 2^32)

export const ALL_IDS = Object.freeze(Array.from({ length: POOL_SIZE }, (_, i) => i + 1));

export const SCENARIOS = Object.freeze(["withdrawn", "never"]);

function seedFor(session) {
  return mixSeed(MASTER_SEED, splitmix32((session + 1) >>> 0));
}

// One fixed input per session: the drum contents at cutoff, the audit subject,
// and the draw stream seed. The subject is always outside the drum — that is
// what "withdrawn at cutoff" and "never entered" have in common.
export function sessionInputs(session) {
  const rng = makeRng(seedFor(session));
  const small = rng() < SMALL_SESSION_BOUND;
  const drumSize = small ? randBelow(rng, DRAW_SIZE) : POOL_SIZE - 1;
  const candidates = partialShuffle(rng, ALL_IDS, drumSize).sort((a, b) => a - b);

  const present = new Set(candidates);
  const absent = [];
  for (const id of ALL_IDS) if (!present.has(id)) absent.push(id);
  const removedId = absent[randBelow(rng, absent.length)];

  return { session, candidates, removedId, drawSeed: rng() };
}

export function candidateIds(input) {
  return input.candidates.slice();
}

export function drawFromIds(seed, ids) {
  const rng = makeRng(mixSeed(seed, TAG_SCHEDULE));
  return partialShuffle(rng, ids, DRAW_SIZE);
}

// Scenario is a provenance label only; it must not move the draw. This is the
// audit invariant: withdrawal vs never-candidacy is outcome-equivalent.
export function runScenario(input, scenario) {
  if (scenario !== "withdrawn" && scenario !== "never") {
    throw new Error(`unknown scenario: ${scenario}`);
  }
  const ids = candidateIds(input);
  const picked = drawFromIds(input.drawSeed, ids);
  return {
    scenario,
    session: input.session,
    removedId: input.removedId,
    candidateCount: ids.length,
    drawnCount: picked.length,
    picked,
  };
}

export function runSession(session) {
  const input = sessionInputs(session);
  const withdrawn = runScenario(input, "withdrawn");
  const never = runScenario(input, "never");
  return {
    input,
    withdrawn,
    never,
    invariant: samePicks(withdrawn.picked, never.picked),
  };
}

export function samePicks(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export { POOL_SIZE, DRAW_SIZE };
