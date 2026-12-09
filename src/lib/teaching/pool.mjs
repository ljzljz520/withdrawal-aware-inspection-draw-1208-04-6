// Four-core review orchestration and the whole-album paging benchmark.
import { Worker } from "node:worker_threads";
import {
  REVIEW_WORKERS,
  REVIEW_CANDIDATES,
  ALBUM_PAGE_SIZE,
  TOTAL_OPERATIONS,
  TEACHING_SEGMENTS,
} from "./constants.mjs";
import {
  candidateQuotas,
  targetRanksPerSegment,
  sealedSegmentCounts,
  reviewedOperations,
  selectReviewCandidates,
} from "./review.mjs";
import { buildClips } from "./review.mjs";
import { segmentOf } from "../segments.mjs";

const workerUrl = new URL("./review-worker.mjs", import.meta.url);

function sliceFor(worker, total, workers) {
  const base = Math.floor(total / workers);
  const extra = total % workers;
  let start = 0;
  for (let w = 0; w < worker; w += 1) start += base + (w < extra ? 1 : 0);
  return { start, count: base + (worker < extra ? 1 : 0) };
}

export function runParallelReview(inputs, workers = REVIEW_WORKERS) {
  const sealed = sealedSegmentCounts(inputs);
  const quotas = candidateQuotas(sealed, REVIEW_CANDIDATES);
  const targets = targetRanksPerSegment(sealed, quotas);
  return new Promise((resolve, reject) => {
    const results = [];
    let pending = workers;
    for (let w = 0; w < workers; w += 1) {
      const { start, count } = sliceFor(w, inputs.length, workers);
      const startRanks = new Array(TEACHING_SEGMENTS).fill(0);
      for (let i = 0; i < start; i += 1) startRanks[segmentOf(inputs[i].removedId)] += 1;
      const worker = new Worker(new URL(workerUrl), {
        workerData: { inputs, start, count, targets, startRanks },
      });
      worker.on("message", (m) => {
        results.push(m);
        pending -= 1;
        if (pending === 0) {
          const merged = results
            .flatMap((m) => m.selected)
            .sort((a, b) => a.session - b.session);
          const reviewedOps = results.reduce((s, m) => s + m.reviewedOps, 0);
          resolve({
            pickedSessions: merged.map((m) => m.session),
            reviewedOps,
            workers,
            quotas,
            sealed,
          });
        }
      });
      worker.on("error", reject);
      worker.on("exit", (code) => {
        if (code !== 0) reject(new Error(`review worker ${w} exited ${code}`));
      });
    }
  });
}

// Page through every album page once, materialising the student-safe view of
// each page. This is the timed operation the UI relies on for sub-1.5s paging.
export function pageAlbum(album, pageSize = ALBUM_PAGE_SIZE) {
  const pages = [];
  for (let from = 0; from < album.length; from += pageSize) {
    pages.push(album.slice(from, from + pageSize).map(studentSafeClip));
  }
  return pages;
}

// The learner payload allowlist: no adjudication, no event frames, no answer.
export function studentSafeClip(clip) {
  return {
    clipId: clip.clipId,
    session: clip.session,
    subjectId: clip.subjectId,
    candidateCount: clip.candidateCount,
    segment: clip.segment,
    frames: clip.frames ?? 32,
  };
}

export function albumPageCount(album, pageSize = ALBUM_PAGE_SIZE) {
  return Math.ceil(album.length / pageSize);
}

// One timed round: parallel review of the full operation trail plus one full
// paging sweep of the candidate album.
export async function reviewRound(inputs) {
  const t0 = process.hrtime.bigint();
  const parallel = await runParallelReview(inputs);
  const clips = buildClips(inputs);
  const bySession = new Map(clips.map((c) => [c.session, c]));
  const album = parallel.pickedSessions.map((session) => ({
    ...bySession.get(session),
    candidateCount: inputs[session].candidates.length,
  }));
  const pages = pageAlbum(album);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ms, parallel, album, pages };
}

function median(xs) {
  return [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
}

// Five rounds; the median must stay under the 1.5 s whole-book budget.
export async function benchmarkReview(inputs, rounds = 5) {
  const runs = [];
  for (let r = 0; r < rounds; r += 1) runs.push(await reviewRound(inputs));
  const reference = selectReviewCandidates(inputs, buildClips(inputs));
  const referenceSessions = reference.candidates.map((c) => c.session);
  const ok = runs.every((run) => run.parallel.pickedSessions.join() === referenceSessions.join());
  const timings = runs.map((r) => r.ms);
  return {
    timings,
    best: Math.min(...timings),
    median: median(timings),
    targetMs: 1500,
    candidates: runs[0].album.length,
    pages: runs[0].pages.length,
    reviewedOps: runs[0].parallel.reviewedOps,
    totalOps: TOTAL_OPERATIONS,
    expectedOps: reviewedOperations(inputs.length),
    ok,
  };
}
