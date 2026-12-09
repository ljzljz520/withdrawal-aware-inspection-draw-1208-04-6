import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { SESSIONS, DRAW_SIZE, POOL_SIZE } from "../src/lib/constants.mjs";
import { decodeInputs, decodeResults } from "../src/lib/format.mjs";
import { runScenario } from "../src/lib/draw.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dataDir = join(root, "data");
const WORKERS = Number(process.env.WORKERS || 4);
const REPEATS = Number(process.env.REPEATS || 5);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sliceFor(worker, total, workers) {
  const base = Math.floor(total / workers);
  const extra = total % workers;
  let start = 0;
  for (let w = 0; w < worker; w += 1) start += base + (w < extra ? 1 : 0);
  const count = base + (worker < extra ? 1 : 0);
  return { start, count };
}

if (isMainThread) {
  const started = process.hrtime.bigint();
  const [inputBytes, resultBytes, manifestText] = await Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "results.bin")),
    readFile(join(dataDir, "manifest.json"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const inputs = decodeInputs(inputBytes, SESSIONS);
  const results = decodeResults(resultBytes, SESSIONS);

  if (inputs.length !== SESSIONS) throw new Error("inputs length mismatch");
  if (results.length !== SESSIONS) throw new Error("results length mismatch");
  if (sha256(inputBytes) !== manifest.files.inputs.sha256) throw new Error("inputs hash mismatch");
  if (sha256(resultBytes) !== manifest.files.results.sha256) throw new Error("results hash mismatch");

  const readMs = Number(process.hrtime.bigint() - started) / 1e6;

  const runs = [];
  for (let r = 0; r < REPEATS; r += 1) runs.push(await runRound(inputs, results));

  const best = Math.min(...runs.map((r) => r.ms));
  const median = [...runs].map((r) => r.ms).sort((a, b) => a - b)[Math.floor(REPEATS / 2)];
  const last = runs[runs.length - 1];

  console.log(`dataset: ${fmt(SESSIONS)} sessions, ${fmt(process.env.SESSIONS ?? SESSIONS)} requested`);
  console.log(`load + hash + split: ${readMs.toFixed(1)} ms`);
  console.log(`workers: ${WORKERS} (of ${nprocSafe()} logical cores)`);
  console.log(`rounds: ${REPEATS} replay of the full set, both scenarios each`);
  for (let i = 0; i < runs.length; i += 1) console.log(`  round ${i + 1}: ${runs[i].ms.toFixed(0).padStart(5)} ms`);
  console.log(`best ${best.toFixed(0)} ms · median ${median.toFixed(0)} ms · target 3000 ms`);
  console.log(`replayed draws: ${fmt(last.draws)} (${fmt(last.draws * 2)} scenario draws)`);
  console.log(`hash: ${last.digest}`);
  const correct = last.ok && runs.every((r) => r.ok);
  console.log(`verdict: ${correct ? "OK" : "MISMATCH"} · ${median < 3000 ? "median UNDER 3s" : "median OVER 3s"}`);
  if (!correct) process.exitCode = 1;
  if (median >= 3000) process.exitCode = 1;
} else {
  const { inputs, results, start, count } = workerData;
  const t0 = process.hrtime.bigint();
  let ok = true;
  let draws = 0;
  const h = createHash("sha256");

  for (let i = start; i < start + count; i += 1) {
    const input = inputs[i];
    const stored = results[i];
    const a = runScenario(input, "withdrawn");
    const b = runScenario(input, "never");

    if (a.picked.length !== stored.withdrawn.picked.length || b.picked.length !== stored.never.picked.length) {
      ok = false;
    } else {
      for (let k = 0; k < a.picked.length; k += 1) {
        if (a.picked[k] !== stored.withdrawn.picked[k] || b.picked[k] !== stored.never.picked[k]) {
          ok = false;
          break;
        }
      }
    }
    if (a.picked.length !== Math.min(DRAW_SIZE, a.candidateCount)) ok = false;
    if (new Set(a.picked).size !== a.picked.length) ok = false;
    for (const id of a.picked) if (id < 1 || id > POOL_SIZE) ok = false;
    h.update(a.picked.join(","));
    h.update("|");
    h.update(b.picked.join(","));
    h.update(";");
    draws += a.picked.length;
  }

  parentPort.postMessage({
    ok,
    draws,
    digest: h.digest("hex"),
    ms: Number(process.hrtime.bigint() - t0) / 1e6,
    start,
    count,
  });
}

function runRound(inputs, results) {
  return new Promise((resolve, reject) => {
    const msgs = [];
    let pending = WORKERS;
    const t0 = process.hrtime.bigint();
    for (let w = 0; w < WORKERS; w += 1) {
      const { start, count } = sliceFor(w, SESSIONS, WORKERS);
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { inputs, results, start, count },
      });
      worker.on("message", (m) => {
        msgs.push(m);
        pending -= 1;
        if (pending === 0) {
          const ms = Number(process.hrtime.bigint() - t0) / 1e6;
          const ok = msgs.every((m) => m.ok);
          const draws = msgs.reduce((s, m) => s + m.draws, 0);
          const digest = msgs.map((m) => m.digest).sort().join(":");
          resolve({ ok, draws, digest, ms, longest: Math.max(...msgs.map((m) => m.ms)) });
        }
      });
      worker.on("error", reject);
      worker.on("exit", (code) => {
        if (code !== 0) reject(new Error(`worker ${w} exited ${code}`));
      });
    }
  });
}

function fmt(n) {
  return Number(n).toLocaleString("en-US");
}

function nprocSafe() {
  return availableParallelism();
}
