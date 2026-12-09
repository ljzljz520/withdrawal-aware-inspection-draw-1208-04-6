import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  SESSIONS,
  DRAW_SIZE,
  POOL_SIZE,
  SEGMENT_COUNT,
  SEGMENT_SIZE,
  REFERENCE_RATE,
  RATE_TOLERANCE_PP,
} from "../src/lib/constants.mjs";
import { decodeInputs, decodeResults, decodeEdgeInputs, decodeEdgeResults } from "../src/lib/format.mjs";
import { runScenario } from "../src/lib/draw.mjs";
import { edgeDraw } from "../src/lib/edge.mjs";
import { segmentOf } from "../src/lib/segments.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exitCode = 1;
  return false;
}

function pass(msg) {
  console.log(`ok   ${msg}`);
  return true;
}

function main() {
  return Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "results.bin")),
    readFile(join(dataDir, "manifest.json"), "utf8"),
    readFile(join(dataDir, "edge-inputs.bin")),
    readFile(join(dataDir, "edge-results.bin")),
  ]).then(([inputBytes, resultBytes, manifestText, edgeInBytes, edgeResBytes]) => {
    const manifest = JSON.parse(manifestText);
    let ok = true;

    ok = (sha256(inputBytes) === manifest.files.inputs.sha256 ? pass : fail)("inputs.bin sha256 matches manifest") && ok;
    ok = (sha256(resultBytes) === manifest.files.results.sha256 ? pass : fail)("results.bin sha256 matches manifest") && ok;

    const inputs = decodeInputs(inputBytes, SESSIONS);
    const results = decodeResults(resultBytes, SESSIONS);
    ok = (inputs.every((r) => r.candidates.length >= 0 && r.candidates.length <= POOL_SIZE) ? pass : fail)("every session carries a drum of 0..100 candidates") && ok;
    ok = (inputs.every((r) => r.removedId >= 1 && r.removedId <= POOL_SIZE && !r.candidates.includes(r.removedId)) ? pass : fail)("audit subject is a valid id outside the drum") && ok;

    let invariantFail = 0;
    let distinctFail = 0;
    let shallowFail = 0;
    let shallowCount = 0;
    let countFail = 0;
    let withdrawnHit = 0;
    const segmentHits = new Array(SEGMENT_COUNT).fill(0);

    for (let i = 0; i < SESSIONS; i += 1) {
      const doneA = runScenario(inputs[i], "withdrawn");
      const doneB = runScenario(inputs[i], "never");
      const stored = results[i];

      const a = doneA.picked;
      const b = doneB.picked;
      if (a.length !== stored.withdrawn.picked.length || b.length !== stored.never.picked.length) {
        countFail += 1;
      } else {
        for (let k = 0; k < a.length; k += 1) {
          if (a[k] !== stored.withdrawn.picked[k] || b[k] !== stored.never.picked[k]) {
            invariantFail += 1;
            break;
          }
        }
      }

      const distinct = new Set(a).size === a.length && new Set(b).size === b.length;
      if (!distinct) distinctFail += 1;
      if (a.length !== Math.min(DRAW_SIZE, doneA.candidateCount)) countFail += 1;
      const wantCount = Math.min(DRAW_SIZE, inputs[i].candidates.length);
      if (a.length !== wantCount) countFail += 1;
      if (doneA.candidateCount < DRAW_SIZE) {
        shallowCount += 1;
        if (!distinct) shallowFail += 1;
      }
      for (const id of a) if (!inputs[i].candidates.includes(id)) withdrawnHit += 1;
      for (const id of a) segmentHits[segmentOf(id)] += 1;
    }

    ok = (invariantFail === 0 && countFail === 0 ? pass : fail)(`replayed results match stored bytes (${SESSIONS} sessions, both scenarios)`) && ok;
    ok = (distinctFail === 0 ? pass : fail)("five distinct valid ids wherever the pool has five") && ok;
    ok = (shallowCount === 0 || shallowFail === 0 ? pass : fail)(`shallow-pool sessions list real count only (${shallowCount} sessions)`) && ok;
    ok = (withdrawnHit === 0 ? pass : fail)("drawn ids always come from the drum in both scenarios") && ok;

    const deviations = Array.from({ length: SEGMENT_COUNT }, (_, i) => segmentHits[i] / (SESSIONS * SEGMENT_SIZE) - REFERENCE_RATE);
    const maxDev = Math.max(...deviations.map(Math.abs)) * 100;
    ok = (maxDev <= RATE_TOLERANCE_PP ? pass : fail)(`segment rates within ${RATE_TOLERANCE_PP} pp (max ${maxDev.toFixed(4)} pp)`) && ok;

    const edgeIns = decodeEdgeInputs(edgeInBytes);
    const edgeDone = decodeEdgeResults(edgeResBytes);    let edgeOk = true;
    for (let i = 0; i < edgeIns.length; i += 1) {
      const want = edgeDraw(edgeIns[i]);
      const got = edgeDone[i].picked;
      if (want.length !== got.length) { edgeOk = false; break; }
      for (let k = 0; k < want.length; k += 1) if (want[k] !== got[k]) { edgeOk = false; break; }
      const expectedCount = Math.min(DRAW_SIZE, edgeIns[i].ids.length);
      if (got.length !== expectedCount) { edgeOk = false; break; }
      if (new Set(got).size !== got.length) { edgeOk = false; break; }
    }
    ok = (edgeOk ? pass : fail)(`edge fixtures 0..5 candidates replay exactly (${edgeIns.length} sessions)`) && ok;

    console.log(ok ? "VERIFIED" : "NOT VERIFIED");
    if (!ok) process.exitCode = 1;
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
