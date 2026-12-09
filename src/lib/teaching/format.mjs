// Binary format for the sealed teaching clip album.
// Header (12 B): magic "AQT1" + version u32 + clip count u32.
// Record (16 B): session u32, subjectId u8, withdrawnFrame u8,
//   restoredFrame u8 (255 when none), finalRejected u8, candidateCount u16,
//   segment u8, prePostSimilarity u8 (percent 0..100), reserved u32.
import {
  BIN_HEADER_TEACH,
  TEACH_RECORD_BYTES,
  TEACH_HEADER_BYTES,
  FRAMES_PER_CLIP,
} from "./constants.mjs";
import { prePostSimilarity } from "./frames.mjs";

export const TEACH_FORMAT_VERSION = 1;
const NO_RESTORE = 255;

function writeHeader(view, count) {
  for (let i = 0; i < 4; i += 1) view.setUint8(i, BIN_HEADER_TEACH.charCodeAt(i));
  view.setUint32(4, TEACH_FORMAT_VERSION, true);
  view.setUint32(8, count, true);
}

function readHeader(view) {
  for (let i = 0; i < 4; i += 1) {
    if (view.getUint8(i) !== BIN_HEADER_TEACH.charCodeAt(i)) return null;
  }
  if (view.getUint32(4, true) !== TEACH_FORMAT_VERSION) return null;
  return view.getUint32(8, true);
}

export function encodeTeachingClips(rows) {
  const bytes = new Uint8Array(TEACH_HEADER_BYTES + rows.length * TEACH_RECORD_BYTES);
  const view = new DataView(bytes.buffer);
  writeHeader(view, rows.length);
  let o = TEACH_HEADER_BYTES;
  for (const row of rows) {
    view.setUint32(o, row.session, true);
    view.setUint8(o + 4, row.subjectId);
    view.setUint8(o + 5, row.withdrawnFrame);
    view.setUint8(o + 6, row.restoredFrame ?? NO_RESTORE);
    view.setUint8(o + 7, row.finalRejected ? 1 : 0);
    view.setUint16(o + 8, row.candidateCount, true);
    view.setUint8(o + 10, row.segment);
    view.setUint8(o + 11, Math.round(prePostSimilarity(row) * 100));
    view.setUint32(o + 12, 0, true);
    o += TEACH_RECORD_BYTES;
  }
  return bytes;
}

export function decodeTeachingClips(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readHeader(view);
  if (count === null) throw new Error("bad teaching album header");
  const need = TEACH_HEADER_BYTES + count * TEACH_RECORD_BYTES;
  if (bytes.byteLength !== need) throw new Error(`teaching album size ${bytes.byteLength} != ${need}`);
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const o = TEACH_HEADER_BYTES + i * TEACH_RECORD_BYTES;
    const restoredRaw = view.getUint8(o + 6);
    rows.push({
      clipId: view.getUint32(o, true),
      session: view.getUint32(o, true),
      subjectId: view.getUint8(o + 4),
      withdrawnFrame: view.getUint8(o + 5),
      restoredFrame: restoredRaw === NO_RESTORE ? null : restoredRaw,
      finalRejected: view.getUint8(o + 7) === 1,
      candidateCount: view.getUint16(o + 8, true),
      segment: view.getUint8(o + 10),
      prePostSimilarityPct: view.getUint8(o + 11),
      frames: FRAMES_PER_CLIP,
    });
  }
  return rows;
}
