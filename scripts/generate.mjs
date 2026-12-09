import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  SESSIONS,
  MASTER_SEED,
  DRAW_SIZE,
  POOL_SIZE,
  REFERENCE_RATE,
  RATE_TOLERANCE_PP,
  SEGMENT_COUNT,
} from "../src/lib/constants.mjs";
import { sessionInputs, runSession } from "../src/lib/draw.mjs";
import { encodeInputs, encodeResults, encodeEdgeInputs, encodeEdgeResults } from "../src/lib/format.mjs";
import { analyzeSessions } from "../src/lib/analysis.mjs";
import { edgeInputs, edgeDraw } from "../src/lib/edge.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dataDir = join(root, "data");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function main() {
  const started = process.hrtime.bigint();
  await mkdir(dataDir, { recursive: true });

  const inputs = new Array(SESSIONS);
  const results = new Array(SESSIONS);
  const full = new Array(SESSIONS);

  for (let i = 0; i < SESSIONS; i += 1) {
    const input = sessionInputs(i);
    const row = runSession(i);
    inputs[i] = input;
    results[i] = { withdrawn: row.withdrawn, never: row.never };
    full[i] = row;
  }

  const inputBytes = encodeInputs(inputs);
  const resultBytes = encodeResults(results);

  await writeFile(join(dataDir, "inputs.bin"), inputBytes);
  await writeFile(join(dataDir, "results.bin"), resultBytes);

  const edgeRows = edgeInputs(30);
  const edgePicks = edgeRows.map((row) => ({ picked: edgeDraw(row) }));
  const edgeInputBytes = encodeEdgeInputs(edgeRows);
  const edgeResultBytes = encodeEdgeResults(edgePicks);
  await writeFile(join(dataDir, "edge-inputs.bin"), edgeInputBytes);
  await writeFile(join(dataDir, "edge-results.bin"), edgeResultBytes);

  const analysis = analyzeSessions(full);

  const segRates = analysis.segRows.map((s) => ({
    segment: s.index,
    ids: `${s.first}-${s.last}`,
    hits: s.hits,
    rate: Number(s.rate.toFixed(6)),
    ratePercent: Number(s.ratePercent.toFixed(4)),
    deviationPp: Number(s.deviationPp.toFixed(4)),
  }));

  const manifest = {
    schema: "audit-draw/v1",
    generatedAt: new Date().toISOString(),
    masterSeed: MASTER_SEED,
    sessions: SESSIONS,
    poolSize: POOL_SIZE,
    drawSize: DRAW_SIZE,
    segments: SEGMENT_COUNT,
    referenceRate: REFERENCE_RATE,
    tolerancePp: RATE_TOLERANCE_PP,
    files: {
      inputs: { name: "inputs.bin", bytes: inputBytes.byteLength, sha256: sha256(inputBytes) },
      results: { name: "results.bin", bytes: resultBytes.byteLength, sha256: sha256(resultBytes) },
      edgeInputs: { name: "edge-inputs.bin", bytes: edgeInputBytes.byteLength, sha256: sha256(edgeInputBytes) },
      edgeResults: { name: "edge-results.bin", bytes: edgeResultBytes.byteLength, sha256: sha256(edgeResultBytes) },
    },
    segmentRates: segRates,
    checks: {
      deepSessions: analysis.deepSessions,
      fiveValidSessions: analysis.fiveValidSessions,
      shallowSessions: analysis.shallowSessions,
      shallowAllOk: analysis.shallowAllOk,
      allDistinct: analysis.allDistinct,
      invariantFailures: analysis.invariantFailures,
      maxAbsDeviationPp: Number(analysis.maxAbsDeviationPp.toFixed(4)),
      withinTolerance: analysis.withinTolerance,
      offDrum: analysis.offDrum,
    },
  };

  await writeFile(join(dataDir, "manifest.json"), JSON.stringify(manifest, null, 2));

  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const peakMb = process.memoryUsage().rss / 1024 / 1024;

  console.log(`generated ${SESSIONS} sessions in ${elapsedMs.toFixed(1)} ms`);
  console.log(`inputs.bin  ${inputBytes.byteLength} bytes  ${sha256(inputBytes)}`);
  console.log(`results.bin ${resultBytes.byteLength} bytes  ${sha256(resultBytes)}`);
  console.log(`five-valid sessions: ${analysis.fiveValidSessions}/${analysis.deepSessions} deep drums`);
  console.log(`short drums:        ${analysis.shallowSessions} (all list real count: ${analysis.shallowAllOk})`);
  console.log(`invariant failures:  ${analysis.invariantFailures}`);
  console.log(`drawn ids off-drum:  ${analysis.offDrum}`);
  console.log(`max |segment-rate - ${REFERENCE_RATE * 100}%| = ${analysis.maxAbsDeviationPp.toFixed(4)} pp`);
  console.log(`within ${RATE_TOLERANCE_PP} pp: ${analysis.withinTolerance ? "yes" : "NO"}`);
  for (const s of analysis.segRows) console.log(`  seg ${s.index} [${s.first}-${s.last}] ${(s.rate * 100).toFixed(4)}% dev ${s.deviationPp.toFixed(4)} pp`);
  console.log(`peak rss ~${peakMb.toFixed(1)} MB`);
  if (!analysis.withinTolerance) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
