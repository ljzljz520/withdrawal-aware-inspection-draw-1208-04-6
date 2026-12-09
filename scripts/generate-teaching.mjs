// Generate the sealed teaching album and extend the manifest with teaching
// audit conclusions. The draw inputs/results bytes are never rewritten here.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { SESSIONS } from "../src/lib/constants.mjs";
import { decodeInputs } from "../src/lib/format.mjs";
import { segmentOf } from "../src/lib/segments.mjs";
import {
  REVIEW_CANDIDATES,
  TEACHER_SAMPLE_SIZE,
  TOTAL_OPERATIONS,
  OPS_PER_SESSION,
  BLIND_REPLAY_TIMES,
  BLIND_DISTINCT_ITEMS,
  BLIND_SHARE_TOLERANCE_PP,
  FRAMES_PER_CLIP,
} from "../src/lib/teaching/constants.mjs";
import { buildClips, selectReviewCandidates, selectTeacherSamples, rejectionBySegment } from "../src/lib/teaching/review.mjs";
import { runParallelReview, benchmarkReview } from "../src/lib/teaching/pool.mjs";
import { encodeTeachingClips } from "../src/lib/teaching/format.mjs";
import {
  buildReplayBlindSet,
  buildDistinctBlindSet,
  stratifiedDistinctItems,
  locateInflationSource,
  inflationBySegment,
  composePaper,
  distinctSetReport,
  shareFromCounts,
} from "../src/lib/teaching/blind.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dataDir = join(root, "data");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function main() {
  const started = process.hrtime.bigint();
  await mkdir(dataDir, { recursive: true });

  const inputBytes = await readFile(join(dataDir, "inputs.bin"));
  const inputs = decodeInputs(inputBytes, SESSIONS);
  const clips = buildClips(inputs);

  // Four-core review shortlist, cross-checked against the single-thread rule.
  const parallel = await runParallelReview(inputs);
  const reference = selectReviewCandidates(inputs, clips);
  if (parallel.pickedSessions.join() !== reference.candidates.map((c) => c.session).join()) {
    throw new Error("parallel review disagrees with reference selection");
  }
  if (parallel.reviewedOps !== TOTAL_OPERATIONS) {
    throw new Error(`reviewed ${parallel.reviewedOps} operations, expected ${TOTAL_OPERATIONS}`);
  }

  const album = parallel.pickedSessions.map((session) => ({
    ...clips[session],
    candidateCount: inputs[session].candidates.length,
    segment: segmentOf(inputs[session].removedId),
  }));
  if (album.length !== REVIEW_CANDIDATES) throw new Error(`album ${album.length} != ${REVIEW_CANDIDATES}`);

  const teachBytes = encodeTeachingClips(album);
  await writeFile(join(dataDir, "teaching-clips.bin"), teachBytes);

  const samples = selectTeacherSamples(album);
  if (samples.length !== TEACHER_SAMPLE_SIZE) throw new Error(`samples ${samples.length} != 16`);

  const stats = rejectionBySegment(clips, inputs);
  const sealedShares = shareFromCounts(stats.sealed);

  // Blind set A: one item replayed ten times must not change its segment's
  // paper share; locate the inflation source under naive replay weighting.
  const replayItem = album[0];
  const replaySet = buildReplayBlindSet(replayItem);
  const replayInflation = locateInflationSource(replaySet);
  const replayNaive = inflationBySegment(replaySet);
  const naiveInflationTotal = replayNaive.reduce((s, r) => s + r.inflated, 0);

  // Blind set B: ten independent items stratified to sealed shares, checked
  // against the 2 pp envelope.
  const distinctItems = stratifiedDistinctItems(clips, inputs, stats.sealed);
  const distinctSet = buildDistinctBlindSet(distinctItems);
  const distinctReport = distinctSetReport(distinctSet, sealedShares);
  if (!distinctReport.withinTolerance) throw new Error("distinct blind set outside 2 pp envelope");

  // Paper question counts follow the actual rejection rate (restored excluded).
  const paper = composePaper({
    rejectionCounts: stats.rejected,
    totalBaseQuestions: 100,
    replaySet,
    distinctSet,
  });

  const bench = await benchmarkReview(inputs);
  if (!bench.ok) throw new Error("benchmark rounds disagree on the candidate set");

  const manifestPath = join(dataDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.teaching = {
    schema: "audit-teaching/v1",
    framesPerClip: FRAMES_PER_CLIP,
    opsPerSession: OPS_PER_SESSION,
    totalOperations: TOTAL_OPERATIONS,
    reviewWorkers: 4,
    reviewCandidates: REVIEW_CANDIDATES,
    teacherSampleSize: TEACHER_SAMPLE_SIZE,
    album: {
      name: "teaching-clips.bin",
      bytes: teachBytes.byteLength,
      sha256: sha256(teachBytes),
    },
    sampleClipIds: samples.map((c) => c.clipId),
    segmentRejection: stats.sealed.map((sealed, s) => ({
      segment: s,
      sealed,
      rejected: stats.rejected[s],
      restored: stats.restored[s],
      rejectionRate: Number(stats.rejectionRate[s].toFixed(6)),
      paperQuestions: paper.counts[s],
    })),
    blind: {
      replayTimes: BLIND_REPLAY_TIMES,
      replayItemClipId: replayItem.clipId,
      naiveReplayInflationCount: naiveInflationTotal,
      inflationSources: replayInflation,
      distinctItems: BLIND_DISTINCT_ITEMS,
      distinctMaxDeviationPp: Number(distinctReport.maxDeviationPp.toFixed(4)),
      distinctWithinTolerance: distinctReport.withinTolerance,
      tolerancePp: BLIND_SHARE_TOLERANCE_PP,
    },
    benchmark: {
      rounds: bench.timings.length,
      timingsMs: bench.timings.map((t) => Number(t.toFixed(1))),
      bestMs: Number(bench.best.toFixed(1)),
      medianMs: Number(bench.median.toFixed(1)),
      targetMs: bench.targetMs,
      medianUnderTarget: bench.median < bench.targetMs,
      pages: bench.pages,
    },
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
  console.log(`teaching album: ${album.length} clips from ${TOTAL_OPERATIONS.toLocaleString("en-US")} reviewed ops`);
  console.log(`teacher samples: ${samples.length} (restored ${samples.filter((c) => c.restoredFrame !== null).length}, rejected ${samples.filter((c) => c.finalRejected).length})`);
  console.log(`teaching-clips.bin ${teachBytes.byteLength} bytes ${sha256(teachBytes)}`);
  console.log(`blind A naive inflation: +${naiveInflationTotal} slots, source segment ${replayInflation.map((r) => r.segment).join(",") || "none"}; unique-source paper contribution unchanged`);
  console.log(`blind B max sealed-share deviation: ${distinctReport.maxDeviationPp.toFixed(4)} pp (tolerance ±${BLIND_SHARE_TOLERANCE_PP})`);
  console.log(`review+page median ${bench.median.toFixed(0)} ms over ${bench.timings.length} rounds, target 1500 ms`);
  console.log(`done in ${elapsed.toFixed(0)} ms`);
  if (bench.median >= bench.targetMs) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
