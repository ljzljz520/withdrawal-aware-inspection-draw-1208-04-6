import { DRAW_SIZE } from "./constants.mjs";
import { makeRng, mixSeed, partialShuffle } from "./rng.mjs";

export const EDGE_TAG = 0x0000ed6e;

// Integer-only boundary fixtures: a pool of exactly n candidates, all valid,
// with n running 0..5. The draw must list min(n, 5) distinct ids and never
// pad with placeholders.
export function edgeInputs(count = 24) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const rng = makeRng(mixSeed(0x5eed, EDGE_TAG + i));
    const n = i % (DRAW_SIZE + 1);
    const ids = [];
    const start = 1 + (rng() % (100 - n + 1));
    for (let k = 0; k < n; k += 1) ids.push(start + k);
    rows.push({ session: i, ids, drawSeed: rng() });
  }
  return rows;
}

export function edgeDraw(row) {
  return partialShuffle(makeRng(mixSeed(row.drawSeed, EDGE_TAG)), row.ids, DRAW_SIZE);
}
