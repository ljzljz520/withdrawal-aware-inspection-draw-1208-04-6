import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeInputs, decodeResults, decodeEdgeInputs, decodeEdgeResults } from "../src/lib/format.mjs";
import { runScenario } from "../src/lib/draw.mjs";
import { SESSIONS } from "../src/lib/constants.mjs";
import { analyzeSessions } from "../src/lib/analysis.mjs";
import { edgeDraw } from "../src/lib/edge.mjs";
import { decodeTeachingClips } from "../src/lib/teaching/format.mjs";
import { clipFrames } from "../src/lib/teaching/frames.mjs";
import { selectTeacherSamples, rejectionBySegment } from "../src/lib/teaching/review.mjs";
import { buildClips } from "../src/lib/teaching/review.mjs";
import {
  buildReplayBlindSet,
  buildDistinctBlindSet,
  stratifiedDistinctItems,
  locateInflationSource,
  replayWeightedCounts,
  uniqueSourceCounts,
  composePaper,
  distinctSetReport,
  shareFromCounts,
} from "../src/lib/teaching/blind.mjs";
import {
  buildExercise,
  recordSubmission,
  revealAnswer,
  learnerFrames,
  assertRestoredIntegrity,
} from "../src/lib/teaching/exercise.mjs";
import { ALBUM_PAGE_SIZE, BLIND_REPLAY_TIMES, BLIND_DISTINCT_ITEMS, BLIND_SHARE_TOLERANCE_PP, FRAMES_PER_CLIP } from "../src/lib/teaching/constants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dataDir = join(root, "data");
const publicDir = join(root, "public");
const PORT = Number(process.env.PORT || 5173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

let state = null;
const submissions = new Map();

async function load() {
  if (state) return state;
  const [inputBytes, resultBytes, manifestText, teachBytes] = await Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "results.bin")),
    readFile(join(dataDir, "manifest.json"), "utf8"),
    readFile(join(dataDir, "teaching-clips.bin")),
  ]);
  const inputs = decodeInputs(inputBytes, SESSIONS);
  const results = decodeResults(resultBytes, SESSIONS);
  const manifest = JSON.parse(manifestText);

  const sessions = inputs.map((input, i) => {
    const withdrawn = runScenario(input, "withdrawn");
    const never = runScenario(input, "never");
    return {
      input,
      withdrawn,
      never,
      invariant: samePicks(withdrawn.picked, never.picked),
    };
  });

  const analysis = analyzeSessions(sessions);
  const clips = buildClips(inputs);
  const album = decodeTeachingClips(teachBytes);
  const clipById = new Map(album.map((c) => [c.clipId, c]));
  const liveClipById = new Map(clips.map((c) => [c.session, c]));
  const samples = selectTeacherSamples(album);
  const rejection = rejectionBySegment(clips, inputs);
  const sealedShares = shareFromCounts(rejection.sealed);

  const replayItem = album[0];
  const replaySet = buildReplayBlindSet(replayItem);
  const distinctItems = stratifiedDistinctItems(clips, inputs, rejection.sealed);
  const distinctSet = buildDistinctBlindSet(distinctItems);
  const distinctReport = distinctSetReport(distinctSet, sealedShares);
  const paper = composePaper({
    rejectionCounts: rejection.rejected,
    totalBaseQuestions: 100,
    replaySet,
    distinctSet,
  });

  state = {
    inputs,
    results,
    manifest,
    sessions,
    analysis,
    clips,
    album,
    clipById,
    liveClipById,
    samples,
    rejection,
    sealedShares,
    replaySet,
    distinctSet,
    distinctReport,
    paper,
  };
  return state;
}

function samePicks(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(text);
}

function sessionPayload(s, n) {
  return {
    session: n,
    total: SESSIONS,
    removedId: s.input.removedId,
    drawSeed: s.input.drawSeed,
    invariant: s.invariant,
    withdrawn: {
      ...s.withdrawn,
      label: "实物临开奖前撤回",
    },
    never: {
      ...s.never,
      label: "从未进入候选池",
    },
    candidates: s.input.candidates,
  };
}

// Learner allowlist: the clip id and the board frames the learner can watch.
// No finalRejected / withdrawnFrame / restoredFrame / answer leaves the server
// before the first submission; frames only say whether the subject is on the
// board, never why it left or whether a return counts as a restoration.
function learnerClipPayload(clip, liveClip) {
  return {
    clipId: clip.clipId,
    session: clip.session,
    subjectId: clip.subjectId,
    candidateCount: clip.candidateCount,
    segment: clip.segment,
    frames: clipFrames(liveClip).map(({ frame, present }) => ({ frame, present })),
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 16384) reject(new Error("body too large"));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const path = url.pathname;

    if (path === "/api/meta") {
      const st = await load();
      return json(res, 200, {
        sessions: SESSIONS,
        reference: st.analysis.referenceRate,
        tolerancePp: st.analysis.tolerancePp,
        checks: st.manifest.checks,
        segmentRates: st.manifest.segmentRates,
        files: st.manifest.files,
        masterSeed: st.manifest.masterSeed,
      });
    }

    if (path === "/api/segment") {
      const st = await load();
      const from = Math.max(0, Number(url.searchParams.get("from") ?? 0));
      const to = Math.min(SESSIONS - 1, Number(url.searchParams.get("to") ?? SESSIONS - 1));
      const seg = st.analysis.segRows;
      return json(res, 200, {
        from,
        to,
        segments: seg.map((s) => ({
          index: s.index,
          first: s.first,
          last: s.last,
          hits: s.hits,
          ratePercent: s.ratePercent,
          deviationPp: s.deviationPp,
        })),
        maxAbsDeviationPp: st.analysis.maxAbsDeviationPp,
        withinTolerance: st.analysis.withinTolerance,
        referencePercent: st.analysis.referenceRate * 100,
        tolerancePp: st.analysis.tolerancePp,
      });
    }

    if (path === "/api/session") {
      const st = await load();
      const n = Math.min(SESSIONS - 1, Math.max(0, Number(url.searchParams.get("n") ?? 0)));
      return json(res, 200, sessionPayload(st.sessions[n], n));
    }

    if (path === "/api/sessions") {
      const st = await load();
      const from = Math.max(0, Number(url.searchParams.get("from") ?? 0));
      const to = Math.min(SESSIONS - 1, Number(url.searchParams.get("to") ?? from + 499));
      const out = [];
      for (let i = from; i <= to; i += 1) out.push(sessionPayload(st.sessions[i], i));
      return json(res, 200, { from, to, sessions: out });
    }

    if (path === "/api/edge") {
      const [inBytes, resBytes] = await Promise.all([
        readFile(join(dataDir, "edge-inputs.bin")),
        readFile(join(dataDir, "edge-results.bin")),
      ]);
      const ins = decodeEdgeInputs(inBytes);
      const stored = decodeEdgeResults(resBytes);
      const rows = ins.map((row, i) => ({
        index: i,
        pool: row.ids,
        poolSize: row.ids.length,
        stored: stored[i].picked,
        replayed: edgeDraw(row),
      }));
      // Representative sample for the board, one per pool size 0..5.
      const sample = [];
      for (let n = 0; n <= 5; n += 1) {
        const hit = rows.find((r) => r.poolSize === n);
        if (hit) sample.push(hit);
      }
      return json(res, 200, {
        sample,
        invariants: rows.every(
          (r) =>
            r.stored.length === Math.min(5, r.poolSize) &&
            r.replayed.join() === r.stored.join() &&
            new Set(r.stored).size === r.stored.length,
        ),
      });
    }

    if (path === "/api/teaching/meta") {
      const st = await load();
      const t = st.manifest.teaching;
      return json(res, 200, {
        framesPerClip: FRAMES_PER_CLIP,
        totalOperations: t.totalOperations,
        reviewWorkers: t.reviewWorkers,
        reviewCandidates: t.reviewCandidates,
        teacherSampleSize: t.teacherSampleSize,
        albumPageSize: ALBUM_PAGE_SIZE,
        albumPages: Math.ceil(st.album.length / ALBUM_PAGE_SIZE),
        benchmark: t.benchmark,
        blind: {
          replayTimes: BLIND_REPLAY_TIMES,
          distinctItems: BLIND_DISTINCT_ITEMS,
          tolerancePp: BLIND_SHARE_TOLERANCE_PP,
          distinctMaxDeviationPp: st.distinctReport.maxDeviationPp,
          distinctWithinTolerance: st.distinctReport.withinTolerance,
        },
      });
    }

    if (path === "/api/teaching/album") {
      const st = await load();
      const page = Math.max(0, Number(url.searchParams.get("page") ?? 0));
      const pageSize = ALBUM_PAGE_SIZE;
      const from = page * pageSize;
      const pageClips = st.album.slice(from, from + pageSize);
      return json(res, 200, {
        page,
        pageSize,
        total: st.album.length,
        pages: Math.ceil(st.album.length / pageSize),
        clips: pageClips.map((c) => ({
          clipId: c.clipId,
          session: c.session,
          subjectId: c.subjectId,
          candidateCount: c.candidateCount,
          segment: c.segment,
          frames: c.frames,
        })),
      });
    }

    if (path === "/api/teaching/samples") {
      const st = await load();
      return json(res, 200, {
        samples: st.samples.map((c) => ({
          clipId: c.clipId,
          session: c.session,
          subjectId: c.subjectId,
          candidateCount: c.candidateCount,
          segment: c.segment,
          prePostSimilarityPct: c.prePostSimilarityPct,
        })),
      });
    }

    if (path === "/api/teaching/clip") {
      const st = await load();
      const clipId = Number(url.searchParams.get("clipId"));
      const clip = st.clipById.get(clipId);
      if (!clip) return json(res, 404, { error: "clip not found" });
      const live = st.liveClipById.get(clip.session);
      return json(res, 200, learnerClipPayload(clip, live));
    }

    if (path === "/api/teaching/paper") {
      const st = await load();
      const naive = replayWeightedCounts(st.replaySet.entries);
      const unique = uniqueSourceCounts(st.replaySet.entries);
      const sources = locateInflationSource(st.replaySet);
      return json(res, 200, {
        rejection: st.rejection.sealed.map((sealed, s) => ({
          segment: s,
          sealed,
          rejected: st.rejection.rejected[s],
          restored: st.rejection.restored[s],
          rejectionRate: st.rejection.rejectionRate[s],
          baseQuestions: st.paper.base[s],
          blindReplay: st.paper.blindReplay[s],
          blindDistinct: st.paper.blindDistinct[s],
          paperQuestions: st.paper.counts[s],
        })),
        blind: {
          replay: {
            itemClipId: st.replaySet.entries[0].item.clipId,
            replays: BLIND_REPLAY_TIMES,
            naiveCounts: naive,
            uniqueCounts: unique,
            inflationSources: sources,
          },
          distinct: {
            shares: st.distinctReport.shares,
            sealedShares: st.distinctReport.sealedShares,
            maxDeviationPp: st.distinctReport.maxDeviationPp,
            withinTolerance: st.distinctReport.withinTolerance,
          },
        },
      });
    }

    if (path === "/api/teaching/submit" && req.method === "POST") {
      const st = await load();
      const body = JSON.parse(await readBody(req));
      const clip = st.clipById.get(Number(body.clipId));
      if (!clip) return json(res, 404, { error: "clip not found" });
      const live = st.liveClipById.get(clip.session);
      const exercise = buildExercise(clip);
      assertRestoredIntegrity(exercise);
      void learnerFrames(exercise, live);
      const frame = Number(body.frame);
      if (!Number.isInteger(frame) || frame < 0 || frame >= FRAMES_PER_CLIP) {
        return json(res, 400, { error: "frame out of range" });
      }
      const prior = submissions.get(clip.clipId);
      if (prior) {
        return json(res, 200, {
          clipId: clip.clipId,
          firstSubmissionFrame: prior.firstSubmissionFrame,
          submittedJudgement: prior.submittedJudgement,
          correct: prior.correct,
          locked: true,
          note: "first submission already recorded",
        });
      }
      const recorded = recordSubmission(exercise, { judgement: body.judgement, frame });
      submissions.set(clip.clipId, recorded);
      const reveal = revealAnswer(recorded);
      return json(res, 200, {
        clipId: clip.clipId,
        firstSubmissionFrame: recorded.firstSubmissionFrame,
        submittedJudgement: recorded.submittedJudgement,
        correct: recorded.correct,
        locked: true,
        reveal,
      });
    }

    if (path === "/") {
      return serveFile(res, join(publicDir, "index.html"));
    }

    if (path.startsWith("/assets/")) {
      return serveFile(res, join(publicDir, path.slice(1)));
    }

    return json(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    return json(res, 500, { error: err.message });
  }
});

async function serveFile(res, file) {
  try {
    const bytes = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(bytes);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
}

server.listen(PORT, () => {
  console.log(`audit replay on http://localhost:${PORT}`);
});
