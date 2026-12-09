import {
  BIN_HEADER_INPUTS,
  BIN_HEADER_RESULTS,
  BIN_HEADER_EDGE,
  BIN_HEADER_EDGE_RESULTS,
} from "./constants.mjs";

export const FORMAT_VERSION = 3;
export const HEADER_BYTES = 12;
export const SCENARIO_BYTES = 6; // count u8 + 5 ids
export const INPUT_RECORD_BYTES = 19; // drumCount u8 + 100-bit bitmap (13 B) + removedId u8 + seed u32
export const RESULT_RECORD_BYTES = 12; // two scenarios

function writeHeader(view, magic, count) {
  for (let i = 0; i < 4; i += 1) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, FORMAT_VERSION, true);
  view.setUint32(8, count, true);
}

function readHeader(view, magic) {
  for (let i = 0; i < 4; i += 1) {
    if (view.getUint8(i) !== magic.charCodeAt(i)) return null;
  }
  if (view.getUint32(4, true) !== FORMAT_VERSION) return null;
  return view.getUint32(8, true);
}

// Drum membership is a 100-bit bitmap (bit id-1 == id present), 13 bytes.
function writeDrum(view, offset, ids) {
  view.setUint8(offset, ids.length);
  for (let k = 0; k < 13; k += 1) view.setUint8(offset + 1 + k, 0);
  for (const id of ids) {
    const byte = offset + 1 + Math.floor((id - 1) / 8);
    view.setUint8(byte, view.getUint8(byte) | (1 << ((id - 1) & 7)));
  }
}

function readDrum(view, offset) {
  const count = view.getUint8(offset);
  const ids = [];
  for (let k = 0; k < 100; k += 1) {
    if (view.getUint8(offset + 1 + Math.floor(k / 8)) & (1 << (k & 7))) ids.push(k + 1);
  }
  if (ids.length !== count) throw new Error(`drum bitmap ${ids.length} != count ${count}`);
  return ids;
}

export function encodeInputs(inputs) {
  const bytes = new Uint8Array(HEADER_BYTES + inputs.length * INPUT_RECORD_BYTES);
  const view = new DataView(bytes.buffer);
  writeHeader(view, BIN_HEADER_INPUTS, inputs.length);
  let o = HEADER_BYTES;
  for (const input of inputs) {
    writeDrum(view, o, input.candidates);
    view.setUint8(o + 14, input.removedId);
    view.setUint32(o + 15, input.drawSeed, true);
    o += INPUT_RECORD_BYTES;
  }
  return bytes;
}

export function decodeInputs(bytes, expectedCount) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readHeader(view, BIN_HEADER_INPUTS);
  if (count === null) throw new Error("bad inputs header");
  if (expectedCount !== undefined && count !== expectedCount) {
    throw new Error(`inputs count ${count} != ${expectedCount}`);
  }
  const need = HEADER_BYTES + count * INPUT_RECORD_BYTES;
  if (bytes.byteLength !== need) throw new Error(`inputs size ${bytes.byteLength} != ${need}`);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = HEADER_BYTES + i * INPUT_RECORD_BYTES;
    out.push({
      session: i,
      candidates: readDrum(view, o),
      removedId: view.getUint8(o + 14),
      drawSeed: view.getUint32(o + 15, true),
    });
  }
  return out;
}

function writeScenario(view, offset, drawnCount, picked) {
  view.setUint8(offset, drawnCount);
  for (let i = 0; i < 5; i += 1) view.setUint8(offset + 1 + i, picked[i] ?? 0);
}

function readScenario(view, offset) {
  const count = view.getUint8(offset);
  const picked = [];
  for (let i = 0; i < count; i += 1) picked.push(view.getUint8(offset + 1 + i));
  return { drawnCount: count, picked };
}

export function encodeResults(rows) {
  const bytes = new Uint8Array(HEADER_BYTES + rows.length * RESULT_RECORD_BYTES);
  const view = new DataView(bytes.buffer);
  writeHeader(view, BIN_HEADER_RESULTS, rows.length);
  let o = HEADER_BYTES;
  for (const row of rows) {
    writeScenario(view, o, row.withdrawn.drawnCount, row.withdrawn.picked);
    writeScenario(view, o + SCENARIO_BYTES, row.never.drawnCount, row.never.picked);
    o += RESULT_RECORD_BYTES;
  }
  return bytes;
}

export function decodeResults(bytes, expectedCount) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readHeader(view, BIN_HEADER_RESULTS);
  if (count === null) throw new Error("bad results header");
  if (expectedCount !== undefined && count !== expectedCount) {
    throw new Error(`results count ${count} != ${expectedCount}`);
  }
  const need = HEADER_BYTES + count * RESULT_RECORD_BYTES;
  if (bytes.byteLength !== need) throw new Error(`results size ${bytes.byteLength} != ${need}`);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = HEADER_BYTES + i * RESULT_RECORD_BYTES;
    out.push({
      withdrawn: readScenario(view, o),
      never: readScenario(view, o + SCENARIO_BYTES),
    });
  }
  return out;
}

// Edge fixtures: independent 0..5-candidate pools, same record shape as the
// main inputs so one decoder path checks both.
export function encodeEdgeInputs(rows) {
  const bytes = new Uint8Array(HEADER_BYTES + rows.length * INPUT_RECORD_BYTES);
  const view = new DataView(bytes.buffer);
  writeHeader(view, BIN_HEADER_EDGE, rows.length);
  let o = HEADER_BYTES;
  for (const row of rows) {
    writeDrum(view, o, row.ids);
    view.setUint32(o + 15, row.drawSeed, true);
    o += INPUT_RECORD_BYTES;
  }
  return bytes;
}

export function decodeEdgeInputs(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readHeader(view, BIN_HEADER_EDGE);
  if (count === null) throw new Error("bad edge header");
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = HEADER_BYTES + i * INPUT_RECORD_BYTES;
    out.push({ session: i, ids: readDrum(view, o), drawSeed: view.getUint32(o + 15, true) });
  }
  return out;
}

export function encodeEdgeResults(rows) {
  const bytes = new Uint8Array(HEADER_BYTES + rows.length * SCENARIO_BYTES);
  const view = new DataView(bytes.buffer);
  writeHeader(view, BIN_HEADER_EDGE_RESULTS, rows.length);
  let o = HEADER_BYTES;
  for (const row of rows) {
    writeScenario(view, o, row.picked.length, row.picked);
    o += SCENARIO_BYTES;
  }
  return bytes;
}

export function decodeEdgeResults(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readHeader(view, BIN_HEADER_EDGE_RESULTS);
  if (count === null) throw new Error("bad edge results header");
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(readScenario(view, HEADER_BYTES + i * SCENARIO_BYTES));
  }
  return out;
}
