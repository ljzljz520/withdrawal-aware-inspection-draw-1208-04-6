const SCENARIOS = ["withdrawn", "never"];
const TOTAL_ROWS = 10;
const TOTAL_COLS = 10;

import { initTeaching } from "./teaching.js";

const el = (id) => document.getElementById(id);
const grids = {
  withdrawn: el("grid-withdrawn"),
  never: el("grid-never"),
};
const pickedLists = {
  withdrawn: el("picked-withdrawn"),
  never: el("picked-never"),
};

let meta = null;
let current = 0;
let playing = false;
let timer = null;
let sessionCache = new Map();

const pad = (n) => String(n).padStart(2, "0");
const fmtInt = (n) => n.toLocaleString("en-US");

function segOf(id) {
  return Math.floor((id - 1) / 10);
}

function buildGrid(scenario) {
  const grid = grids[scenario];
  grid.innerHTML = "";
  const cells = [];
  for (let row = 0; row < TOTAL_ROWS; row += 1) {
    for (let col = 0; col < TOTAL_COLS; col += 1) {
      const id = row * TOTAL_COLS + col + 1;
      const cell = document.createElement("div");
      cell.className = "cell";
      cell.dataset.id = String(id);
      cell.dataset.scenario = scenario;
      if (segOf(id) % 2 === 1) cell.classList.add("seg-alt");
      cell.textContent = pad(id);
      grid.appendChild(cell);
      cells.push(cell);
    }
  }
  return cells;
}

const cellMaps = {
  withdrawn: buildGrid("withdrawn"),
  never: buildGrid("never"),
};
const cellById = {
  withdrawn: new Map(cellMaps.withdrawn.map((c) => [Number(c.dataset.id), c])),
  never: new Map(cellMaps.never.map((c) => [Number(c.dataset.id), c])),
};

async function fetchSession(n) {
  if (sessionCache.has(n)) return sessionCache.get(n);
  const res = await fetch(`/api/session?n=${n}`);
  if (!res.ok) throw new Error(`session ${n} unavailable`);
  const data = await res.json();
  sessionCache.set(n, data);
  if (sessionCache.size > 400) {
    const oldest = sessionCache.keys().next().value;
    sessionCache.delete(oldest);
  }
  return data;
}

function renderBoard(data) {
  const pickSet = data.withdrawn.picked;
  const removedId = data.removedId;
  const candidateSet = new Set(data.candidates ?? []);
  const pickNever = data.never.picked;

  for (const scenario of SCENARIOS) {
    const picks = scenario === "withdrawn" ? pickSet : pickNever;
    const pickIds = new Set(picks);
    const cells = cellMaps[scenario];
    for (const cell of cells) {
      const id = Number(cell.dataset.id);
      cell.classList.remove("picked", "candidate", "withdrawn", "absent");
      if (pickIds.has(id)) {
        cell.classList.add("picked");
      } else if (id === removedId) {
        cell.classList.add("withdrawn");
      } else if (candidateSet.has(id)) {
        cell.classList.add("candidate");
      } else {
        cell.classList.add("absent");
      }
    }
    renderPicked(pickedLists[scenario], picks);
  }
}

function renderPicked(list, picks) {
  list.innerHTML = "";
  if (picks.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "候选不足，本场 0 件";
    list.appendChild(li);
    return;
  }
  picks.forEach((id, i) => {
    const li = document.createElement("li");
    if (segOf(id) % 2 === 1) li.classList.add("seg");
    li.innerHTML = `<span class="ord">${i + 1}</span><span class="num">${pad(id)}</span><span class="ord">区 ${Math.ceil(id / 10)}</span>`;
    list.appendChild(li);
  });
}

function setPill(node, ok, text) {
  node.classList.toggle("ok", ok === true);
  node.classList.toggle("bad", ok === false);
  if (text) node.textContent = text;
}

function renderSessionMeta(data) {
  el("seedValue").textContent = "0x" + (data.drawSeed >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const count = data.withdrawn.candidateCount;
  el("candidateCount").textContent = fmtInt(count);
  const inv = el("invariantText");
  inv.classList.toggle("ok", data.invariant);
  inv.classList.toggle("bad", !data.invariant);
  const short = count < 5;
  inv.textContent = `${data.invariant ? "两种情形同号同位 · 结果一致" : "不一致（异常）"}${short ? ` · 候选不足五件，只列 ${count} 件` : ""}`;
}

async function show(n) {
  current = Math.max(0, Math.min(meta.sessions - 1, n));
  el("sessionInput").value = String(current + 1);
  const data = await fetchSession(current);
  renderBoard(data);
  renderSessionMeta(data);
}

function renderStats(payload) {
  const { segments, referencePercent, tolerancePp, maxAbsDeviationPp, withinTolerance } = payload;
  const bars = el("bars");
  const body = el("segBody");
  bars.innerHTML = "";
  body.innerHTML = "";

  // Axis hugs the data so deviations are readable; the tolerance band is
  // annotated rather than drawn when it sits off-chart (it usually does).
  const maxDev = Math.max(...segments.map((s) => Math.abs(s.deviationPp)));
  const axis = Math.max(0.05, maxDev * 1.6);
  const denom = axis * 2;
  const tolOnChart = tolerancePp <= axis;

  for (const s of segments) {
    const wrap = document.createElement("div");
    wrap.className = "bar-wrap";
    const rate = document.createElement("div");
    rate.className = "bar-rate";
    rate.textContent = `${s.ratePercent.toFixed(3)}%`;
    const track = document.createElement("div");
    track.className = "bar-track";
    const over = Math.abs(s.deviationPp) > tolerancePp;
    const bar = document.createElement("div");
    bar.className = "bar" + (over ? " out" : "");
    // Bars grow from the 50% baseline; sign decides up or down.
    const heightPct = Math.min(50, (Math.abs(s.deviationPp) / denom) * 100);
    if (s.deviationPp >= 0) {
      bar.style.bottom = "50%";
      bar.style.height = `${Math.max(1.5, heightPct)}%`;
    } else {
      bar.style.top = "50%";
      bar.style.height = `${Math.max(1.5, heightPct)}%`;
    }
    const refLine = document.createElement("div");
    refLine.className = "ref-line";
    refLine.style.bottom = "50%";
    if (tolOnChart) {
      const tolUp = document.createElement("div");
      tolUp.className = "tol-line";
      tolUp.style.bottom = `${50 + (tolerancePp / denom) * 100}%`;
      const tolDown = document.createElement("div");
      tolDown.className = "tol-line";
      tolDown.style.bottom = `${50 - (tolerancePp / denom) * 100}%`;
      track.append(tolUp, tolDown);
    }
    track.append(bar, refLine);
    const label = document.createElement("div");
    label.className = "bar-label";
    label.textContent = `${s.first}–${s.last}`;
    wrap.append(rate, track, label);
    bars.appendChild(wrap);

    const tr = document.createElement("tr");
    const dev = document.createElement("td");
    dev.className = `dev ${over ? "bad" : "ok"}`;
    dev.textContent = `${s.deviationPp >= 0 ? "+" : ""}${s.deviationPp.toFixed(4)} pp`;
    tr.innerHTML = `<td>号段 ${s.index + 1}</td><td>${s.first}–${s.last}</td><td>${fmtInt(s.hits)}</td><td>${s.ratePercent.toFixed(4)}%</td>`;
    tr.appendChild(dev);
    body.appendChild(tr);
  }

  const sum = el("bandSummary");
  sum.classList.toggle("ok", withinTolerance);
  sum.classList.toggle("bad", !withinTolerance);
  sum.textContent = `最大偏差 ${maxAbsDeviationPp.toFixed(4)} pp / 容差 ±${tolerancePp} pp · ${withinTolerance ? "达标" : "超限"}`;
  el("bandAxis").textContent = tolOnChart
    ? `偏差轴 ±${axis.toFixed(3)} pp · 虚线 = 5% · 点线 = ±${tolerancePp} pp`
    : `偏差轴 ±${axis.toFixed(3)} pp · 虚线 = 5% · ±${tolerancePp} pp 容差在轴外，全部远低于上限`;
  setPill(el("pillBand"), withinTolerance, `号段偏差 ${maxAbsDeviationPp.toFixed(3)} pp`);
}

async function renderEdge() {
  const res = await fetch("/api/edge");
  if (!res.ok) return;
  const data = await res.json();
  const row = el("edgeRow");
  row.innerHTML = "";
  for (const fixture of data.sample) {
    const n = fixture.poolSize;
    const card = document.createElement("div");
    card.className = "edge-card";
    const pickIds = fixture.stored;
    const poolHtml = fixture.pool
      .map((id) => `<span class="mini ${pickIds.includes(id) ? "mini-pick" : "mini-cand"}">${pad(id)}</span>`)
      .join("");
    card.innerHTML =
      `<div class="edge-metric">池 <b>${n}</b> 件 → 列出 <b>${pickIds.length}</b> 件</div>` +
      `<div class="mini-grid">${poolHtml || '<span class="mini-empty">空池 · 0 件</span>'}</div>` +
      `<div class="edge-flag ${pickIds.length === Math.min(5, n) ? "ok" : "bad"}">` +
      `${pickIds.length === Math.min(5, n) ? "只列实际件数" : "计数异常"}</div>`;
    row.appendChild(card);
  }
  const sum = el("edgeSummary");
  sum.classList.toggle("ok", data.invariants);
  sum.classList.toggle("bad", !data.invariants);
  sum.textContent = data.invariants ? "全部符合：件数 = min(候选, 5)" : "存在异常";
}

async function bootstrap() {
  const [metaRes, segRes] = await Promise.all([fetch("/api/meta"), fetch("/api/segment")]);
  meta = await metaRes.json();
  const seg = await segRes.json();

  el("sessionInput").max = String(meta.sessions);
  el("masterSeed").textContent = "0x" + meta.masterSeed.toString(16).toUpperCase().padStart(8, "0");

  const deep = meta.checks.deepSessions;
  const fiveOk = meta.checks.fiveValidSessions === deep;
  setPill(el("pillDistinct"), fiveOk, `五个不同有效号 ${fmtInt(meta.checks.fiveValidSessions)}/${fmtInt(deep)} 深池`);
  setPill(el("pillInvariant"), meta.checks.invariantFailures === 0, `同源一致 ${meta.sessions} 场`);
  renderStats(seg);
  await renderEdge();

  bindControls();
  bindTabs();
  await show(0);
  initTeaching().catch((err) => {
    const meta = document.getElementById("teachMeta");
    if (meta) meta.textContent = "教学模块加载失败：" + err.message;
  });
}

function bindTabs() {
  const tabs = document.querySelectorAll(".tab");
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      for (const t of tabs) t.classList.toggle("active", t === tab);
      document.getElementById("view-audit").hidden = target !== "audit";
      document.getElementById("view-teaching").hidden = target !== "teaching";
    });
  }
}

function bindControls() {
  el("prev").addEventListener("click", () => show(current - 1));
  el("next").addEventListener("click", () => show(current + 1));
  el("random").addEventListener("click", () => show(Math.floor(Math.random() * meta.sessions)));
  el("sessionInput").addEventListener("change", (e) => {
    const n = Number(e.target.value) - 1;
    if (Number.isFinite(n)) show(n);
  });
  el("play").addEventListener("click", togglePlay);
  document.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "ArrowLeft") show(current - 1);
    if (e.key === "ArrowRight") show(current + 1);
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
  });
}

function togglePlay() {
  playing = !playing;
  el("play").textContent = playing ? "暂停回放" : "自动回放";
  if (playing) {
    timer = setInterval(() => {
      show(current + 1 >= meta.sessions ? 0 : current + 1);
    }, 650);
  } else if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

bootstrap().catch((err) => {
  console.error(err);
  const inv = el("invariantText");
  inv.textContent = "加载失败：" + err.message;
  inv.classList.add("bad");
});
