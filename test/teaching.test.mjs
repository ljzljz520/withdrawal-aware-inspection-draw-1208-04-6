import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SESSIONS, POOL_SIZE, SEGMENT_COUNT } from "../src/lib/constants.mjs";
import { decodeInputs } from "../src/lib/format.mjs";
import { sessionInputs } from "../src/lib/draw.mjs";
import {
  FRAMES_PER_CLIP,
  FRAME_LAST,
  REVIEW_CANDIDATES,
  TEACHER_SAMPLE_SIZE,
  TOTAL_OPERATIONS,
  OPS_PER_SESSION,
  BLIND_REPLAY_TIMES,
  BLIND_DISTINCT_ITEMS,
  BLIND_SHARE_TOLERANCE_PP,
  TEACH_HEADER_BYTES,
  TEACH_RECORD_BYTES,
  BIN_HEADER_TEACH,
} from "../src/lib/teaching/constants.mjs";
import {
  deriveClip,
  teachingRng,
  frameSnapshot,
  subjectPresent,
  frameSimilarity,
  prePostSimilarity,
  snapToFrame,
  worstFrameError,
  buildFragment,
  stampFirstSubmission,
} from "../src/lib/teaching/frames.mjs";
import {
  buildClips,
  sealedSegmentCounts,
  rejectionBySegment,
  candidateQuotas,
  targetRanksPerSegment,
  reviewRange,
  selectReviewCandidates,
  selectTeacherSamples,
  segmentShares,
  reviewedOperations,
  largestRemainder,
} from "../src/lib/teaching/review.mjs";
import { runParallelReview, pageAlbum, studentSafeClip, albumPageCount } from "../src/lib/teaching/pool.mjs";
import { encodeTeachingClips, decodeTeachingClips } from "../src/lib/teaching/format.mjs";
import {
  buildReplayBlindSet,
  buildDistinctBlindSet,
  stratifiedDistinctItems,
  replayWeightedCounts,
  uniqueSourceCounts,
  locateInflationSource,
  inflationBySegment,
  allocateQuestions,
  composePaper,
  distinctSetReport,
  shareFromCounts,
  paperContribution,
} from "../src/lib/teaching/blind.mjs";
import {
  buildExercise,
  recordSubmission,
  revealAnswer,
  correctAnswer,
  assertRestoredIntegrity,
  ANSWER_REJECT,
  ANSWER_KEEP,
} from "../src/lib/teaching/exercise.mjs";
import { segmentOf } from "../src/lib/segments.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");

const inputs = Array.from({ length: 2000 }, (_, i) => sessionInputs(i));
const clips = buildClips(inputs);

test("teaching RNG is deterministic and independent of the draw stream", () => {
  const a = teachingRng(7);
  const b = teachingRng(7);
  for (let i = 0; i < 30; i += 1) assert.equal(a(), b());
  assert.notEqual(teachingRng(0)(), teachingRng(1)());
});

test("every clip has a valid 32-frame lifecycle", () => {
  for (const clip of clips) {
    assert.ok(clip.withdrawnFrame >= 0 && clip.withdrawnFrame < FRAMES_PER_CLIP);
    if (clip.restoredFrame !== null) {
      assert.ok(clip.restoredFrame > clip.withdrawnFrame);
      assert.equal(clip.finalRejected, false);
    } else {
      assert.equal(clip.finalRejected, true);
    }
    assert.equal(subjectPresent(clip, clip.withdrawnFrame - 1), true);
    assert.equal(subjectPresent(clip, clip.withdrawnFrame), false);
    if (clip.restoredFrame !== null) {
      assert.equal(subjectPresent(clip, clip.restoredFrame), true);
      assert.equal(frameSnapshot(clip, clip.restoredFrame).state, "restored");
    }
    assert.equal(frameSnapshot(clip, FRAME_LAST).subjectId, clip.subjectId);
  }
});

test("pre/post withdrawal frames differ in at most the one subject cell", () => {
  for (const clip of clips) {
    assert.equal(prePostSimilarity(clip), 0.99);
    assert.equal(frameSimilarity(clip, 0, FRAME_LAST) >= 0.99, true);
  }
});

test("timeline scrubbing snaps with at most one frame of error", () => {
  for (const clip of clips) {
    for (const target of [clip.withdrawnFrame, clip.restoredFrame ?? 0]) {
      const pos = target / FRAME_LAST;
      assert.equal(snapToFrame(pos), target);
      assert.ok(Math.abs(snapToFrame(pos) - target) <= 1);
    }
    assert.ok(worstFrameError(clip.withdrawnFrame) <= 1);
  }
  assert.equal(snapToFrame(-1), 0);
  assert.equal(snapToFrame(2), FRAME_LAST);
});

test("the review counts exactly two million operations over 80k sessions", () => {
  assert.equal(OPS_PER_SESSION * SESSIONS, TOTAL_OPERATIONS);
  assert.equal(reviewedOperations(SESSIONS), TOTAL_OPERATIONS);
});

test("candidate quotas follow sealed segment shares and sum to 600", () => {
  const fullInputs = Array.from({ length: SESSIONS }, (_, i) => sessionInputs(i));
  const sealed = sealedSegmentCounts(fullInputs);
  const quotas = candidateQuotas(sealed);
  assert.equal(quotas.reduce((a, b) => a + b, 0), REVIEW_CANDIDATES);
  assert.equal(quotas.length, SEGMENT_COUNT);
  const sealedTotal = sealed.reduce((a, b) => a + b, 0);
  quotas.forEach((q, s) => {
    const expectedShare = sealed[s] / sealedTotal;
    const actualShare = q / REVIEW_CANDIDATES;
    assert.ok(Math.abs(actualShare - expectedShare) * 100 <= BLIND_SHARE_TOLERANCE_PP);
  });
});

test("four worker ranges select the same candidates as the single-thread reference", async () => {
  const fullInputs = Array.from({ length: SESSIONS }, (_, i) => sessionInputs(i));
  const fullClips = buildClips(fullInputs);
  const parallel = await runParallelReview(fullInputs, 4);
  const reference = selectReviewCandidates(fullInputs, fullClips);
  assert.equal(parallel.pickedSessions.length, REVIEW_CANDIDATES);
  assert.deepEqual(parallel.pickedSessions, reference.candidates.map((c) => c.session));
  assert.equal(parallel.reviewedOps, TOTAL_OPERATIONS);
  assert.equal(new Set(parallel.pickedSessions).size, REVIEW_CANDIDATES);
});

test("worker range scan honours global per-segment target ranks", () => {
  const sealed = sealedSegmentCounts(inputs);
  const quotas = candidateQuotas(sealed);
  const targets = targetRanksPerSegment(sealed, quotas);
  const part = reviewRange(inputs, 0, inputs.length, targets);
  assert.equal(part.reviewedOps, inputs.length * OPS_PER_SESSION);
  const allSelected = part.selected.map((m) => m.session);
  const reference = selectReviewCandidates(inputs, clips);
  assert.deepEqual(allSelected, reference.candidates.map((c) => c.session));
});

test("sixteen teacher samples are visually similar and cover both outcomes", () => {
  const fullInputs = Array.from({ length: SESSIONS }, (_, i) => sessionInputs(i));
  const fullClips = buildClips(fullInputs);
  const { candidates } = selectReviewCandidates(fullInputs, fullClips);
  const samples = selectTeacherSamples(candidates);
  assert.equal(samples.length, TEACHER_SAMPLE_SIZE);
  assert.equal(new Set(samples.map((c) => c.clipId)).size, TEACHER_SAMPLE_SIZE);
  assert.ok(samples.every((c) => prePostSimilarity(c) >= 0.99));
  assert.ok(samples.some((c) => c.restoredFrame !== null));
  assert.ok(samples.some((c) => c.finalRejected));
});

test("rejection stats separate restored withdrawals from final rejections", () => {
  const stats = rejectionBySegment(clips, inputs);
  stats.sealed.forEach((n, s) => assert.equal(n, stats.rejected[s] + stats.restored[s]));
  assert.ok(stats.restored.some((n) => n > 0));
  assert.ok(stats.rejectionRate.every((r) => r >= 0 && r <= 1));
});

test("replay blind set: ten replays never change unique-source share", () => {
  const set = buildReplayBlindSet(clips[0]);
  assert.equal(set.entries[0].replays, BLIND_REPLAY_TIMES);
  const naive = replayWeightedCounts(set.entries);
  const unique = uniqueSourceCounts(set.entries);
  assert.equal(naive.reduce((a, b) => a + b, 0), BLIND_REPLAY_TIMES);
  assert.equal(unique.reduce((a, b) => a + b, 0), 1);
  const inflation = inflationBySegment(set);
  const totalInflation = inflation.reduce((s, r) => s + r.inflated, 0);
  assert.equal(totalInflation, BLIND_REPLAY_TIMES - 1);
  const sources = locateInflationSource(set);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].clipId, clips[0].clipId);
  assert.equal(sources[0].inflationPp, 90);
  const paper = paperContribution(set);
  assert.equal(paper.reduce((a, b) => a + b, 0), 1);
});

test("distinct blind set: ten independent items stay within 2 pp of sealed shares", () => {
  const stats = rejectionBySegment(clips, inputs);
  const items = stratifiedDistinctItems(clips, inputs, stats.sealed);
  assert.equal(items.length, BLIND_DISTINCT_ITEMS);
  assert.equal(new Set(items.map((c) => c.clipId)).size, BLIND_DISTINCT_ITEMS);
  const set = buildDistinctBlindSet(items);
  const sealedShares = shareFromCounts(stats.sealed);
  const report = distinctSetReport(set, sealedShares);
  assert.ok(report.withinTolerance, `max dev ${report.maxDeviationPp}`);
  assert.ok(report.maxDeviationPp <= BLIND_SHARE_TOLERANCE_PP);
  assert.throws(() => buildDistinctBlindSet([items[0], items[0], ...items.slice(2)]));
});

test("question allocation follows rejection counts and keeps the total exact", () => {
  const stats = rejectionBySegment(clips, inputs);
  const alloc = allocateQuestions(stats.rejected, 100);
  assert.equal(alloc.reduce((a, b) => a + b, 0), 100);
  const zero = allocateQuestions([0, 0, 0, 0], 10);
  assert.deepEqual(zero, [0, 0, 0, 0]);
  const simple = largestRemainder([1, 1, 1], 10);
  assert.equal(simple.reduce((a, b) => a + b, 0), 10);
});

test("composed paper counts unique blind slots and rejection-rate base questions", () => {
  const stats = rejectionBySegment(clips, inputs);
  const replaySet = buildReplayBlindSet(clips[0]);
  const items = stratifiedDistinctItems(clips, inputs, stats.sealed);
  const distinctSet = buildDistinctBlindSet(items);
  const paper = composePaper({
    rejectionCounts: stats.rejected,
    totalBaseQuestions: 100,
    replaySet,
    distinctSet,
  });
  assert.equal(paper.base.reduce((a, b) => a + b, 0), 100);
  assert.equal(paper.blindReplay.reduce((a, b) => a + b, 0), 1);
  assert.equal(paper.blindDistinct.reduce((a, b) => a + b, 0), BLIND_DISTINCT_ITEMS);
  assert.equal(paper.total, 100 + 1 + BLIND_DISTINCT_ITEMS);
  paper.counts.forEach((n, s) => assert.equal(n, paper.base[s] + paper.blindReplay[s] + paper.blindDistinct[s]));
});

test("exercise first submission is retained and the answer stays hidden until then", () => {
  const restored = clips.find((c) => c.restoredFrame !== null);
  const rejected = clips.find((c) => c.finalRejected);
  for (const clip of [restored, rejected]) {
    const ex = buildExercise(clip);
    assert.throws(() => revealAnswer(ex));
    assert.equal(ex.firstSubmissionFrame, null);
    // Deliberately judge the opposite of the correct adjudication first.
    const wrongJudgement = correctAnswer(clip) === ANSWER_REJECT ? ANSWER_KEEP : ANSWER_REJECT;
    const wrong = recordSubmission(ex, { judgement: wrongJudgement, frame: clip.withdrawnFrame });
    assert.equal(wrong.firstSubmissionFrame, clip.withdrawnFrame);
    assert.equal(wrong.correct, false);
    const second = recordSubmission(wrong, { judgement: correctAnswer(clip), frame: 0 });
    assert.equal(second.firstSubmissionFrame, clip.withdrawnFrame);
    assert.equal(second.submittedJudgement, wrongJudgement);
    const reveal = revealAnswer(second);
    assert.equal(reveal.answer, correctAnswer(clip));
  }
  assert.equal(correctAnswer(restored), ANSWER_KEEP);
  assert.equal(correctAnswer(rejected), ANSWER_REJECT);
});

test("restored subjects keep the restored label and never become final rejections", () => {
  const restored = clips.find((c) => c.restoredFrame !== null);
  const ex = buildExercise(restored);
  assert.equal(ex.status, "restored");
  assert.equal(ex.finalRejected, false);
  assert.doesNotThrow(() => assertRestoredIntegrity(ex));
  const tampered = { ...ex, finalRejected: true };
  assert.throws(() => assertRestoredIntegrity(tampered));
});

test("fragments preserve first submission frame and withdrawal moment", () => {
  const clip = clips[0];
  const fragment = buildFragment(clip, { startFrame: 2, endFrame: 20 });
  assert.equal(fragment.withdrawnFrame, clip.withdrawnFrame);
  assert.equal(fragment.frames.length, 19);
  const stamped = stampFirstSubmission(fragment, 5);
  assert.equal(stamped.firstSubmissionFrame, 5);
  const again = stampFirstSubmission(stamped, 9);
  assert.equal(again.firstSubmissionFrame, 5);
});

test("student-safe album payload strips every answer field", () => {
  const album = selectReviewCandidates(inputs, clips).candidates.map((c) => ({ ...c, candidateCount: 99 }));
  const safe = studentSafeClip(album[0]);
  for (const key of ["finalRejected", "withdrawnFrame", "restoredFrame", "answer", "status"]) {
    assert.ok(!(key in safe), `leaked field ${key}`);
  }
  const pages = pageAlbum(album, 25);
  assert.equal(albumPageCount(album, 25), pages.length);
  assert.equal(pages.flat().length, album.length);
});

test("teaching album binary round-trips with stable bytes", async () => {
  const rows = selectReviewCandidates(inputs, clips).candidates.map((c) => ({
    ...c,
    candidateCount: inputs[c.session].candidates.length,
    segment: segmentOf(inputs[c.session].removedId),
  }));
  const bytes = encodeTeachingClips(rows);
  assert.equal(bytes.byteLength, TEACH_HEADER_BYTES + rows.length * TEACH_RECORD_BYTES);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), BIN_HEADER_TEACH);
  const decoded = decodeTeachingClips(bytes);
  assert.equal(decoded.length, rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    assert.equal(decoded[i].session, rows[i].session);
    assert.equal(decoded[i].subjectId, rows[i].subjectId);
    assert.equal(decoded[i].withdrawnFrame, rows[i].withdrawnFrame);
    assert.equal(decoded[i].restoredFrame, rows[i].restoredFrame);
    assert.equal(decoded[i].finalRejected, rows[i].finalRejected);
    assert.equal(decoded[i].segment, rows[i].segment);
  }
  const again = encodeTeachingClips(rows);
  assert.deepEqual(again, bytes);
});

test("sealed teaching artifact matches the fixed inputs", async () => {
  const [inputBytes, teachBytes, manifestText] = await Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "teaching-clips.bin")),
    readFile(join(dataDir, "manifest.json")),
  ]);
  const fullInputs = decodeInputs(inputBytes, SESSIONS);
  const album = decodeTeachingClips(teachBytes);
  const manifest = JSON.parse(manifestText);
  assert.equal(album.length, REVIEW_CANDIDATES);
  for (const row of album) {
    const live = deriveClip(fullInputs[row.session]);
    assert.equal(live.subjectId, row.subjectId);
    assert.equal(live.withdrawnFrame, row.withdrawnFrame);
    assert.equal(live.restoredFrame, row.restoredFrame);
    assert.equal(live.finalRejected, row.finalRejected);
    assert.ok(row.subjectId >= 1 && row.subjectId <= POOL_SIZE);
  }
  assert.equal(manifest.teaching.totalOperations, TOTAL_OPERATIONS);
  assert.equal(manifest.teaching.reviewCandidates, REVIEW_CANDIDATES);
  assert.equal(manifest.teaching.sampleClipIds.length, TEACHER_SAMPLE_SIZE);
  const shares = segmentShares(album, (c) => c.segment);
  const sealedShares = shareFromCounts(sealedSegmentCounts(fullInputs));
  const dev = Math.max(...shares.map((v, s) => Math.abs(v - sealedShares[s]) * 100));
  assert.ok(dev <= BLIND_SHARE_TOLERANCE_PP, `album deviation ${dev}`);
});
