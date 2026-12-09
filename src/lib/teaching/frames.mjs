// Frame model for teaching clips. Every session becomes one 32-frame clip of
// the audit subject's lifecycle: present up to a withdrawal point, absent
// after it, and present again when the withdrawal was wrongly made and the
// subject was restored. Frames other than the subject cell never move, so the
// pre/post frames around an event stay visually similar.
import { makeRng, mixSeed } from "../rng.mjs";
import {
  FRAMES_PER_CLIP,
  FRAME_LAST,
  TEACHING_TAG,
  RESTORE_PROBABILITY_NUM,
  RESTORE_PROBABILITY_DEN,
} from "./constants.mjs";

// Deterministic per-session teaching stream, independent of the draw stream.
export function teachingRng(session) {
  return makeRng(mixSeed(TEACHING_TAG, (session + 1) >>> 0));
}

export function deriveClip(input, rng = teachingRng(input.session)) {
  const withdrawnFrame = 8 + (rng() % (FRAMES_PER_CLIP - 12)); // 8..19
  const restored = rng() % RESTORE_PROBABILITY_DEN < RESTORE_PROBABILITY_NUM;
  const restoredFrame = restored ? withdrawnFrame + 2 + (rng() % (FRAME_LAST - withdrawnFrame - 1)) : null;
  return {
    clipId: input.session,
    session: input.session,
    subjectId: input.removedId,
    withdrawnFrame,
    restoredFrame,
    finalRejected: restoredFrame === null,
  };
}

// True when the subject is on the board in the given frame.
export function subjectPresent(clip, frame) {
  if (frame < clip.withdrawnFrame) return true;
  if (clip.restoredFrame !== null && frame >= clip.restoredFrame) return true;
  return false;
}

// One cell per 100-number board; the subject cell flips at event frames and
// nothing else changes. `state` is "present" | "withdrawn" | "restored".
export function frameSnapshot(clip, frame) {
  const present = subjectPresent(clip, frame);
  let state;
  if (present) state = clip.restoredFrame !== null && frame >= clip.restoredFrame ? "restored" : "present";
  else state = "withdrawn";
  return { frame, subjectId: clip.subjectId, present, state };
}

export function clipFrames(clip) {
  return Array.from({ length: FRAMES_PER_CLIP }, (_, frame) => frameSnapshot(clip, frame));
}

// Fraction of the 100-cell board identical between two frames. Only the
// subject cell can differ, so the floor is 99/100 for any event boundary.
export function frameSimilarity(clip, frameA, frameB) {
  const a = subjectPresent(clip, frameA);
  const b = subjectPresent(clip, frameB);
  const changed = a === b ? 0 : 1;
  return (100 - changed) / 100;
}

export function prePostSimilarity(clip) {
  return frameSimilarity(clip, clip.withdrawnFrame - 1, clip.withdrawnFrame);
}

// Scrubbing on a continuous timeline position (0..1) snaps to the nearest
// frame. Rounding guarantees at most one frame of error against any target.
export function snapToFrame(timelinePosition) {
  const scaled = Math.max(0, Math.min(1, timelinePosition)) * FRAME_LAST;
  return Math.min(FRAME_LAST, Math.round(scaled));
}

// Largest |snapped frame - event frame| for positions whose nearest frame is
// the event itself. Voronoi boundaries sit halfway between frame positions, so
// a drag landing anywhere in the event frame's catchment errs by at most one
// frame when rounded.
export function worstFrameError(eventFrame) {
  const lower = eventFrame === 0 ? 0 : (eventFrame - 0.5) / FRAME_LAST;
  const upper = eventFrame === FRAME_LAST ? 1 : (eventFrame + 0.5) / FRAME_LAST;
  let worst = 0;
  for (let step = Math.ceil(lower * 1000); step <= Math.floor(upper * 1000); step += 1) {
    worst = Math.max(worst, Math.abs(snapToFrame(step / 1000) - eventFrame));
  }
  return worst;
}

// A clip fragment the teacher circles out of a sample: it keeps the first
// submitted frame and the actual withdrawal moment, and never drops the
// restoration marker for wrongly withdrawn subjects.
export function buildFragment(clip, { startFrame, endFrame, firstSubmissionFrame = null } = {}) {
  const start = Math.max(0, Math.min(FRAME_LAST, startFrame ?? 0));
  const end = Math.max(start, Math.min(FRAME_LAST, endFrame ?? FRAME_LAST));
  return {
    clipId: clip.clipId,
    session: clip.session,
    subjectId: clip.subjectId,
    startFrame: start,
    endFrame: end,
    withdrawnFrame: clip.withdrawnFrame,
    restoredFrame: clip.restoredFrame,
    finalRejected: clip.finalRejected,
    firstSubmissionFrame,
    frames: Array.from({ length: end - start + 1 }, (_, k) => frameSnapshot(clip, start + k)),
  };
}

// The frame captured when the learner first submits; later submissions must
// not overwrite it.
export function stampFirstSubmission(fragment, frame) {
  if (fragment.firstSubmissionFrame !== null && fragment.firstSubmissionFrame !== undefined) {
    return fragment;
  }
  return { ...fragment, firstSubmissionFrame: frame };
}
