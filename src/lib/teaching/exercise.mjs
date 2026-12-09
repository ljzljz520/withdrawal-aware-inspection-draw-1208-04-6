// Exercise construction and learner answer handling.
// The teacher circles fragments from the sixteen visually similar samples;
// each fragment preserves the frame shown at first submission and the real
// withdrawal moment. Restored subjects are labelled "restored" and can never
// be edited down into a final rejection.
import { FRAMES_PER_CLIP, FRAME_LAST, JUDGEMENTS } from "./constants.mjs";
import { buildFragment, stampFirstSubmission, frameSnapshot, subjectPresent } from "./frames.mjs";

export const ANSWER_REJECT = "reject";
export const ANSWER_KEEP = "keep";

// Correct adjudication for a clip: restored (or never finally withdrawn) is
// "keep"; only a subject absent at the end of the clip is a final rejection.
export function correctAnswer(clip) {
  return clip.finalRejected ? ANSWER_REJECT : ANSWER_KEEP;
}

export function buildExercise(clip, { startFrame = 0, endFrame = FRAME_LAST } = {}) {
  const fragment = buildFragment(clip, { startFrame, endFrame });
  return {
    clipId: clip.clipId,
    session: clip.session,
    subjectId: clip.subjectId,
    startFrame: fragment.startFrame,
    endFrame: fragment.endFrame,
    withdrawnFrame: fragment.withdrawnFrame,
    restoredFrame: fragment.restoredFrame,
    finalRejected: fragment.finalRejected,
    firstSubmissionFrame: null,
    answer: correctAnswer(clip),
    status: clip.restoredFrame !== null ? "restored" : "final-rejected",
  };
}

// Frames the learner may watch. Event markers and answers are stripped here;
// the client only receives per-frame subject presence it can see on the board.
export function learnerFrames(exercise, clip) {
  const out = [];
  for (let f = exercise.startFrame; f <= exercise.endFrame; f += 1) {
    out.push(frameSnapshot(clip, f));
  }
  return out;
}

// First submission wins. The frame recorded is the board frame the learner
// was looking at; later attempts return the locked record untouched.
export function recordSubmission(exercise, { judgement, frame }) {
  if (!JUDGEMENTS.includes(judgement)) throw new Error(`unknown judgement: ${judgement}`);
  if (exercise.locked) return exercise;
  const safeFrame = Math.max(0, Math.min(FRAME_LAST, Math.trunc(frame)));
  const stamped = stampFirstSubmission(exercise, safeFrame);
  return {
    ...stamped,
    submittedJudgement: judgement,
    correct: judgement === stamped.answer,
    locked: true,
  };
}

// Answer reveal is only available after a first submission exists.
export function revealAnswer(exercise) {
  if (exercise.firstSubmissionFrame === null || exercise.firstSubmissionFrame === undefined) {
    throw new Error("answer cannot be revealed before the first submission");
  }
  return {
    answer: exercise.answer,
    withdrawnFrame: exercise.withdrawnFrame,
    restoredFrame: exercise.restoredFrame,
    finalRejected: exercise.finalRejected,
    status: exercise.status,
    submittedJudgement: exercise.submittedJudgement ?? null,
    correct: exercise.submittedJudgement === exercise.answer,
  };
}

// A restored subject must remain marked restored and never be clipped into a
// final-rejection teaching item.
export function assertRestoredIntegrity(exercise) {
  if (exercise.restoredFrame !== null) {
    if (exercise.finalRejected) throw new Error("restored subject cannot be a final rejection");
    if (exercise.status !== "restored") throw new Error("restored subject must carry the restored label");
  }
  return true;
}

export function exerciseSummary(exercises) {
  const bySegment = new Map();
  for (const ex of exercises) {
    const row = bySegment.get(ex.segment ?? -1) ?? { total: 0, restored: 0, rejected: 0 };
    row.total += 1;
    if (ex.status === "restored") row.restored += 1;
    else row.rejected += 1;
    bySegment.set(ex.segment ?? -1, row);
  }
  return { count: exercises.length, framesPerClip: FRAMES_PER_CLIP, bySegment };
}

export { subjectPresent };
