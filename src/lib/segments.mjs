import { POOL_SIZE, DRAW_SIZE, SEGMENT_COUNT, SEGMENT_SIZE } from "./constants.mjs";

export function segmentOf(id) {
  return Math.floor((id - 1) / SEGMENT_SIZE);
}

export function segmentRange(index) {
  const first = index * SEGMENT_SIZE + 1;
  return { first, last: first + SEGMENT_SIZE - 1 };
}

// Tier 3 check: five distinct valid ids whenever the pool is deep enough.
// A shallow pool lists only the real count, all of them distinct.
export function fiveDistinct(ids) {
  if (ids.length < DRAW_SIZE) {
    return { ok: new Set(ids).size === ids.length, size: ids.length };
  }
  if (new Set(ids).size !== DRAW_SIZE) return { ok: false, size: ids.length };
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1 || id > POOL_SIZE) return { ok: false, size: ids.length };
  }
  return { ok: true, size: ids.length };
}

// Ten equal 10-id bands: hits per segment across every scenario draw.
export function segmentStats(draws) {
  const hits = new Array(SEGMENT_COUNT).fill(0);
  for (const picked of draws) for (const id of picked) hits[segmentOf(id)] += 1;
  return Array.from({ length: SEGMENT_COUNT }, (_, i) => ({
    index: i,
    ...segmentRange(i),
    hits: hits[i],
  }));
}
