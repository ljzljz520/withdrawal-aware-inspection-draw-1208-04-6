// Teaching module constants. The teaching RNG is an independent stream tagged
// off the draw master seed, so regenerating teaching artifacts never moves the
// fixed 80,000-session draw inputs/results.
import { MASTER_SEED, SEGMENT_COUNT } from "../constants.mjs";

export const TEACHING_SEED = (MASTER_SEED ^ 0x7eac) >>> 0;
export const TEACHING_TAG = 0x7eac;
export const REVIEW_TAG = 0x2e1e1e;

export const FRAMES_PER_CLIP = 32;
export const FRAME_LAST = FRAMES_PER_CLIP - 1;

// Operations reviewed by the four cores: every session contributes a fixed
// number of audited operations (candidate presence + subject handling + picks).
export const OPS_PER_SESSION = 25;
export const TOTAL_OPERATIONS = 80000 * OPS_PER_SESSION; // 2,000,000
export const REVIEW_CANDIDATES = 600;
export const TEACHER_SAMPLE_SIZE = 16;
export const REVIEW_WORKERS = 4;

// A share of adjudicated withdrawals are later restored. A restored subject is
// not a final rejection and must never inflate the rejection-rate question
// allocation.
export const RESTORE_PROBABILITY_NUM = 2;
export const RESTORE_PROBABILITY_DEN = 25; // 8%

export const BLIND_REPLAY_TIMES = 10; // same item replayed ten times
export const BLIND_DISTINCT_ITEMS = 10; // ten independent items, once each
export const BLIND_SHARE_TOLERANCE_PP = 2; // distinct blind set tracks sealed share within 2 pp
export const ALBUM_PAGE_SIZE = 25;

export const TEACHING_SEGMENTS = SEGMENT_COUNT;

export const BIN_HEADER_TEACH = "AQT1";
export const TEACH_RECORD_BYTES = 16;
export const TEACH_HEADER_BYTES = 12;

export const JUDGEMENTS = Object.freeze(["reject", "keep"]);
