import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  POOL_SIZE,
  DRAW_SIZE,
  SESSIONS,
  SEGMENT_COUNT,
  SEGMENT_SIZE,
  REFERENCE_RATE,
  RATE_TOLERANCE_PP,
} from "../src/lib/constants.mjs";
import { makeRng, randBelow, splitmix32 } from "../src/lib/rng.mjs";
import { sessionInputs, runSession, candidateIds, samePicks } from "../src/lib/draw.mjs";
import { decodeInputs, decodeResults } from "../src/lib/format.mjs";
import { segmentOf } from "../src/lib/segments.mjs";
import { edgeInputs, edgeDraw } from "../src/lib/edge.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");

test("PRNG is deterministic for a fixed seed", () => {
  const a = makeRng(12345);
  const b = makeRng(12345);
  for (let i = 0; i < 50; i += 1) assert.equal(a(), b());
});

test("randBelow stays within range and is unbiased enough", () => {
  const rng = makeRng(7);
  const buckets = new Array(10).fill(0);
  for (let i = 0; i < 200000; i += 1) {
    const v = randBelow(rng, 10);
    assert.ok(v >= 0 && v < 10);
    buckets[v] += 1;
  }
  for (const b of buckets) assert.ok(Math.abs(b - 20000) < 600, `bucket ${b}`);
});

test("splitmix32 changes meaningfully between neighbouring tags", () => {
  assert.notEqual(splitmix32(1), splitmix32(2));
  assert.notEqual(splitmix32(2), splitmix32(3));
});

test("every session has a valid audit subject outside the drum", () => {
  for (let s = 0; s < 2000; s += 1) {
    const input = sessionInputs(s);
    assert.ok(input.removedId >= 1 && input.removedId <= POOL_SIZE);
    assert.ok(!input.candidates.includes(input.removedId));
    assert.equal(new Set(input.candidates).size, input.candidates.length);
  }
});

test("both scenarios share one candidate set and one draw", () => {
  for (let s = 0; s < 5000; s += 1) {
    const row = runSession(s);
    assert.equal(row.withdrawn.candidateCount, row.input.candidates.length);
    assert.equal(row.never.candidateCount, row.input.candidates.length);
    assert.ok(row.invariant, `session ${s}`);
    assert.ok(samePicks(row.withdrawn.picked, row.never.picked));
  }
});

test("candidate set never contains the removed id", () => {
  const input = sessionInputs(3);
  const ids = candidateIds(input);
  assert.ok(!ids.includes(input.removedId));
});

test("a deep drum yields five distinct valid ids", () => {
  for (let s = 0; s < 5000; s += 1) {
    const row = runSession(s);
    const picked = row.withdrawn.picked;
    if (row.withdrawn.candidateCount >= DRAW_SIZE) {
      assert.equal(picked.length, DRAW_SIZE);
      assert.equal(new Set(picked).size, DRAW_SIZE);
    } else {
      assert.equal(picked.length, row.withdrawn.candidateCount);
    }
    for (const id of picked) assert.ok(id >= 1 && id <= POOL_SIZE);
  }
});

test("the fixed dataset exercises both deep and short drums", () => {
  let deep = 0;
  let shallow = 0;
  for (let s = 0; s < SESSIONS; s += 1) {
    const n = sessionInputs(s).candidates.length;
    if (n >= DRAW_SIZE) deep += 1;
    else shallow += 1;
  }
  assert.ok(deep > SESSIONS * 0.9, `deep ${deep}`);
  assert.ok(shallow > 100, `shallow ${shallow}`);
});

test("stored datasets replay bit-for-bit", async () => {
  const [inputBytes, resultBytes] = await Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "results.bin")),
  ]);
  const inputs = decodeInputs(inputBytes, SESSIONS);
  const results = decodeResults(resultBytes, SESSIONS);
  for (let i = 0; i < SESSIONS; i += 1) {
    const a = runSession(i);
    assert.deepEqual(a.withdrawn.picked, results[i].withdrawn.picked, `session ${i}`);
    assert.deepEqual(a.never.picked, results[i].never.picked, `session ${i}`);
    assert.deepEqual(a.input.candidates, inputs[i].candidates);
    assert.equal(a.input.removedId, inputs[i].removedId);
    assert.equal(a.input.drawSeed, inputs[i].drawSeed);
  }
});

test("ten equal segments each land within 0.35 pp of 5%", async () => {
  const inputBytes = await readFile(join(dataDir, "inputs.bin"));
  const inputs = decodeInputs(inputBytes, SESSIONS);
  const hits = new Array(SEGMENT_COUNT).fill(0);
  for (let i = 0; i < SESSIONS; i += 1) {
    for (const id of runSession(i).withdrawn.picked) hits[segmentOf(id)] += 1;
  }
  for (let i = 0; i < SEGMENT_COUNT; i += 1) {
    const rate = hits[i] / (SESSIONS * SEGMENT_SIZE);
    const devPp = Math.abs(rate - REFERENCE_RATE) * 100;
    assert.ok(devPp <= RATE_TOLERANCE_PP, `segment ${i} dev ${devPp}`);
  }
  void inputs;
});

test("pools smaller than five list only the real count", () => {
  const rows = edgeInputs(30);
  for (const row of rows) {
    const picked = edgeDraw(row);
    assert.equal(picked.length, Math.min(DRAW_SIZE, row.ids.length), `n=${row.ids.length}`);
    assert.equal(new Set(picked).size, picked.length);
    for (const id of picked) assert.ok(row.ids.includes(id));
  }
});

test("sessions enumerate exactly the ten numbered bands", () => {
  assert.equal(POOL_SIZE, SEGMENT_COUNT * SEGMENT_SIZE);
  assert.equal(segmentOf(1), 0);
  assert.equal(segmentOf(10), 0);
  assert.equal(segmentOf(11), 1);
  assert.equal(segmentOf(100), 9);
});
