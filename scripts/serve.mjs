import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeInputs, decodeResults, decodeEdgeInputs, decodeEdgeResults } from "../src/lib/format.mjs";
import { runScenario } from "../src/lib/draw.mjs";
import { SESSIONS } from "../src/lib/constants.mjs";
import { analyzeSessions } from "../src/lib/analysis.mjs";
import { edgeDraw } from "../src/lib/edge.mjs";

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

async function load() {
  if (state) return state;
  const [inputBytes, resultBytes, manifestText] = await Promise.all([
    readFile(join(dataDir, "inputs.bin")),
    readFile(join(dataDir, "results.bin")),
    readFile(join(dataDir, "manifest.json"), "utf8"),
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
  state = { inputs, results, manifest, sessions, analysis };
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
