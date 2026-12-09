// Independent verification of the sealed teaching album and its audit rules.
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { SESSIONS, POOL_SIZE } from "../src/lib/constants.mjs";
import { decodeInputs } from "../src/lib/format.mjs";
import { segmentOf } from "../src/lib/segments.mjs";
import { decodeTeachingClips } from "../src/lib/teaching/format.mjs";
import { buildClips, selectReviewCandidates, selectTeacherSamples, rejectionBySegment } from "../src/lib/teaching/review.mjs";
import { runParallelReview } from "../src/lib/teaching/pool.mjs";
import { deriveClip, frameSnapshot, prePostSimilarity, snapToFrame, subjectPresent } from "../src/lib/teaching/frames.mjs";
import {
  buildReplayBlindSet,
  buildDistinctBlindSet,
  stratifiedDistinctItems,
  locateInflationSource,
  uniqueSourceCounts,
  replayWeightedCounts,
  distinctSetReport,
  shareFromCounts,
} from "../src/lib/teaching/blind.mjs";
import { buildExercise, recordSubmission, revealAnswer, assertRestoredIntegrity, ANSWER_REJECT, ANSWER_KEEP } from "../src/lib/teaching/exercise.mjs";
import {
  REVIEW_CANDIDATES,
  TEACHER_SAMPLE_SIZE,
  TOTAL_OPERATIONS,
  BLIND_REPLAY_TIMES,
  BLIND_DISTINCT_ITEMS,
  BLIND_SHARE_TOLERANCE_PP,
  FRAMES_PER_CLIP,
  FRAME_LAST,
} from "../src/lib/teaching/constants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exitCode = 1;
  return false;
}
function pass(msg) {
  console.log(`ok   ${msg}`);
  return true;
}
let ok = true;
const check = (cond, msg) => {
  ok = (cond ? pass : fail)(msg) && ok;
};

const [inputBytes, teachBytes, manifestText] = await Promise.all([
  readFile(join(dataDir, "inputs.bin")),
  readFile(join(dataDir, "teaching-clips.bin")),
  readFile(join(dataDir, "manifest.json"), "utf8"),
]);
const manifest = JSON.parse(manifestText);
const inputs = decodeInputs(inputBytes, SESSIONS);
const clips = buildClips(inputs);

check(createHash("sha256").update(teachBytes).digest("hex") === manifest.teaching.album.sha256, "teaching-clips.bin sha256 matches manifest");

const parallel = await runParallelReview(inputs);
const reference = selectReviewCandidates(inputs, clips);
check(parallel.pickedSessions.join() === reference.candidates.map((c) => c.session).join(), "four-core review matches single-thread reference shortlist");
check(parallel.reviewedOps === TOTAL_OPERATIONS, `review covers ${TOTAL_OPERATIONS.toLocaleString("en-US")} operations`);

const stored = decodeTeachingClips(teachBytes);
check(stored.length === REVIEW_CANDIDATES, `album seals exactly ${REVIEW_CANDIDATES} candidates`);
check(stored.every((c) => stored.indexOf(stored.find((x) => x.clipId === c.clipId)) === stored.indexOf(c)), "album clip ids are unique");
check(stored.every((c) => c.subjectId >= 1 && c.subjectId <= POOL_SIZE), "every subject id is a valid 1..100 number");
check(
  stored.every((c) => {
    const live = deriveClip(inputs[c.session]);
    return live.withdrawnFrame === c.withdrawnFrame && live.restoredFrame === c.restoredFrame && live.finalRejected === c.finalRejected;
  }),
  "stored clip lifecycle re-derives bit-for-bit from the sealed inputs",
);
check(
  stored.every((c) => c.segment === segmentOf(inputs[c.session].removedId)),
  "stored segment matches the subject number band",
);

const samples = selectTeacherSamples(stored);
check(samples.length === TEACHER_SAMPLE_SIZE, `teacher sample set has exactly ${TEACHER_SAMPLE_SIZE} clips`);
check(samples.some((c) => c.restoredFrame !== null) && samples.some((c) => c.finalRejected), "samples include both restored and final-rejection cases");
check(samples.every((c) => prePostSimilarity(c) >= 0.99), "every sample has visually similar pre/post-withdrawal frames (>=0.99)");
check(manifest.teaching.sampleClipIds.join() === samples.map((c) => c.clipId).join(), "manifest sample list matches the selected sample set");

const stats = rejectionBySegment(clips, inputs);
check(
  stats.sealed.every((n, s) => n === stats.rejected[s] + stats.restored[s]),
  "sealed items partition exactly into final rejections and restored withdrawals",
);
check(stats.restored.every((n) => n >= 0) && stats.restored.some((n) => n > 0), "restored withdrawals exist and are counted separately");

// Frame model: one-cell change, valid frame range, one-frame seek error.
let frameChecks = 0;
let seekWorst = 0;
for (const clip of clips.slice(0, 2000)) {
  if (!(clip.withdrawnFrame >= 0 && clip.withdrawnFrame < FRAMES_PER_CLIP)) { fail("withdrawal frame inside the clip"); break; }
  if (clip.restoredFrame !== null && !(clip.restoredFrame > clip.withdrawnFrame)) { fail("restoration happens after withdrawal"); break; }
  for (let f = 0; f < FRAMES_PER_CLIP; f += 1) {
    if (frameSnapshot(clip, f).subjectId !== clip.subjectId) { fail("frame snapshot tracks the audit subject"); break; }
  }
  if (subjectPresent(clip, clip.withdrawnFrame - 1) !== true || subjectPresent(clip, clip.withdrawnFrame) !== false) {
    fail("subject leaves the board exactly at the withdrawal frame");
    break;
  }
  if (clip.restoredFrame !== null && subjectPresent(clip, FRAME_LAST) !== true) {
    fail("restored subject is back on the final frame");
    break;
  }
  if (snapToFrame(clip.withdrawnFrame / FRAME_LAST) !== clip.withdrawnFrame) {
    fail("timeline snaps exactly onto the withdrawal frame");
    break;
  }
  frameChecks += 1;
}
check(frameChecks === 2000, `frame lifecycle holds for all ${frameChecks} sampled clips`);
for (const c of stored) seekWorst = Math.max(seekWorst, Math.abs(snapToFrame(c.withdrawnFrame / FRAME_LAST) - c.withdrawnFrame));
check(seekWorst <= 1, "dragging to any withdrawal point errs by at most one frame");

// Blind set A: ten replays of one item never change unique-source shares.
const replayItem = stored[0];
const replaySet = buildReplayBlindSet(replayItem);
const naive = replayWeightedCounts(replaySet.entries);
const unique = uniqueSourceCounts(replaySet.entries);
check(naive.reduce((a, b) => a + b, 0) === BLIND_REPLAY_TIMES, `naive replay weighting counts all ${BLIND_REPLAY_TIMES} replays`);
check(unique.reduce((a, b) => a + b, 0) === 1, "unique-source accounting counts the replayed item once");
const sources = locateInflationSource(replaySet);
check(sources.length === 1 && sources[0].inflationPp === 90 && sources[0].clipId === replayItem.clipId, "inflation localised to the single replayed source (+90 pp under naive weighting)");

// Blind set B: ten independent items within the 2 pp envelope.
const distinctItems = stratifiedDistinctItems(clips, inputs, stats.sealed);
check(distinctItems.length === BLIND_DISTINCT_ITEMS && new Set(distinctItems.map((c) => c.clipId)).size === BLIND_DISTINCT_ITEMS, "distinct blind set holds ten independent items");
const distinctSet = buildDistinctBlindSet(distinctItems);
const sealedShares = shareFromCounts(stats.sealed);
const report = distinctSetReport(distinctSet, sealedShares);
check(report.withinTolerance, `distinct blind set shares track sealed shares within ±${BLIND_SHARE_TOLERANCE_PP} pp (max ${report.maxDeviationPp.toFixed(3)} pp)`);

// Exercise flow: first submission retained, answer hidden until submit,
// restored items never become final rejections.
let hiddenOk = true;
let firstFrameOk = true;
let noOverwriteOk = true;
let answerOk = true;
let restoredOk = true;
for (const sample of samples) {
  const ex = buildExercise(sample);
  assertRestoredIntegrity(ex);
  let threw = false;
  try { revealAnswer(ex); } catch { threw = true; }
  if (!threw) hiddenOk = false;
  const wrongJudgement = ex.answer === ANSWER_REJECT ? ANSWER_KEEP : ANSWER_REJECT;
  const submitted = recordSubmission(ex, { judgement: wrongJudgement, frame: ex.withdrawnFrame });
  if (submitted.firstSubmissionFrame !== ex.withdrawnFrame) firstFrameOk = false;
  const again = recordSubmission(submitted, { judgement: ANSWER_REJECT, frame: 0 });
  if (again.firstSubmissionFrame !== ex.withdrawnFrame || again.submittedJudgement !== wrongJudgement) noOverwriteOk = false;
  const reveal = revealAnswer(submitted);
  if (reveal.answer !== (sample.finalRejected ? ANSWER_REJECT : ANSWER_KEEP)) answerOk = false;
  if (sample.restoredFrame !== null && (reveal.status !== "restored" || reveal.finalRejected !== false)) restoredOk = false;
}
check(hiddenOk, "answer cannot be revealed before the first submission");
check(firstFrameOk, "first submission keeps the frame shown when judged");
check(noOverwriteOk, "later submissions never overwrite the first one");
check(answerOk, "revealed adjudication matches the lifecycle outcome");
check(restoredOk, "restored withdrawal is labelled restored, not rejected");

// Student-safe serialiser contains no answer fields.
const { studentSafeClip } = await import("../src/lib/teaching/pool.mjs");
const safe = studentSafeClip(stored[0]);
check(!("finalRejected" in safe) && !("withdrawnFrame" in safe) && !("restoredFrame" in safe) && !("answer" in safe), "learner payload exposes no adjudication or answer fields");

console.log(ok ? "TEACHING VERIFIED" : "TEACHING NOT VERIFIED");
if (!ok) process.exitCode = 1;
