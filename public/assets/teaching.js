// Teaching view: sealed album paging, the 16 teacher samples, and the learner
// frame-scrubbing judgement drill. The client never receives finalRejected /
// withdrawnFrame / restoredFrame / answer fields; the answer only arrives in
// the submit response.
const pad = (n) => String(n).padStart(2, "0");
const el = (id) => document.getElementById(id);

let meta = null;
let albumPage = 0;
let currentClip = null;
let currentFrames = null;
let currentFrame = 0;
let submittedClipIds = new Set();

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

function setPill(node, ok, text) {
  node.classList.toggle("ok", ok === true);
  node.classList.toggle("bad", ok === false);
  if (text) node.textContent = text;
}

async function loadMeta() {
  meta = await getJson("/api/teaching/meta");
  const t = meta.benchmark;
  el("teachMeta").innerHTML =
    `四核回看 <code>${meta.totalOperations.toLocaleString("en-US")}</code> 个操作 · 候选 <code>${meta.reviewCandidates}</code> 片段` +
    ` · 教师样本 <code>${meta.teacherSampleSize}</code> · 每片 <code>${meta.framesPerClip}</code> 帧` +
    ` · 翻页基准中位 <code>${t.medianMs.toFixed(0)} ms</code>（目标 ${t.targetMs} ms）`;
  setPill(el("pillReview"), t.medianMs < t.targetMs, `四核回看 ${meta.reviewCandidates}/${meta.totalOperations.toLocaleString("en-US")}`);
  setPill(
    el("pillBlind"),
    meta.blind.distinctWithinTolerance,
    `盲集 B 偏差 ${meta.blind.distinctMaxDeviationPp.toFixed(3)} pp`,
  );
  setPill(el("pillSeek"), true, "拖拽误差 ≤ 1 帧");
}

async function loadPaper() {
  const paper = await getJson("/api/teaching/paper");
  const body = el("paperBody");
  body.innerHTML = "";
  for (const row of paper.rejection) {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>号段 ${row.segment + 1}</td>` +
      `<td>${row.sealed}</td>` +
      `<td>${row.rejected}</td>` +
      `<td>${row.restored}</td>` +
      `<td>${(row.rejectionRate * 100).toFixed(2)}%</td>` +
      `<td>${row.baseQuestions}</td>` +
      `<td>${row.blindReplay}</td>` +
      `<td>${row.blindDistinct}</td>` +
      `<td><b>${row.paperQuestions}</b></td>`;
    body.appendChild(tr);
  }
  const b = paper.blind;
  const src = b.replay.inflationSources[0];
  el("inflationNote").textContent =
    `盲集 A：片段 ${b.replay.itemClipId} 同一料件回放 ${b.replay.replays} 次，朴素按回放计数为 ${b.replay.naiveCounts.reduce((a, x) => a + x, 0)} 槽、` +
    `按唯一料件仅 1 槽；虚增 ${b.replay.naiveCounts.reduce((a, x) => a + x, 0) - 1} 槽定位到 ${src ? `号段 ${src.segment + 1} 的片段 ${src.clipId}` : "无"}，卷面不增加该类份额。` +
    ` 盲集 B：十件独立料各回放一次，对封存占比最大偏差 ${b.distinct.maxDeviationPp.toFixed(3)} pp（容差 ±2 pp）。`;
  setPill(
    el("blindSummary") && el("blindSummary"),
    b.distinct.withinTolerance,
    `盲集 B 最大偏差 ${b.distinct.maxDeviationPp.toFixed(3)} pp / 容差 ±2 pp · ${b.distinct.withinTolerance ? "达标" : "超限"}`,
  );
}

async function loadAlbumPage(page) {
  const data = await getJson(`/api/teaching/album?page=${page}`);
  albumPage = data.page;
  const grid = el("albumGrid");
  grid.innerHTML = "";
  for (const clip of data.clips) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "album-card";
    card.innerHTML =
      `<span class="album-id">#${clip.clipId}</span>` +
      `<span class="album-sub">料号 ${pad(clip.subjectId)}</span>` +
      `<span class="album-seg">号段 ${clip.segment + 1}</span>` +
      `<span class="album-cand">候选 ${clip.candidateCount} 件 · ${clip.frames} 帧</span>`;
    card.addEventListener("click", () => openClip(clip.clipId));
    grid.appendChild(card);
  }
  el("albumPageLabel").textContent = `第 ${data.page + 1} / ${data.pages} 页 · 共 ${data.total} 片段`;
  el("albumPageInfo").textContent = `${data.pageSize} 片段/页 · ${data.pages} 页`;
  el("albumPrev").disabled = data.page === 0;
  el("albumNext").disabled = data.page >= data.pages - 1;
}

async function loadSamples() {
  const data = await getJson("/api/teaching/samples");
  const grid = el("sampleGrid");
  grid.innerHTML = "";
  for (const sample of data.samples) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "album-card sample-card";
    card.innerHTML =
      `<span class="album-id">样本 #${sample.clipId}</span>` +
      `<span class="album-sub">料号 ${pad(sample.subjectId)}</span>` +
      `<span class="album-seg">号段 ${sample.segment + 1} · 画面相似度 ${(sample.prePostSimilarityPct).toFixed(0)}%</span>` +
      `<span class="album-cand">候选 ${sample.candidateCount} 件</span>`;
    card.addEventListener("click", () => openClip(sample.clipId));
    grid.appendChild(card);
  }
}

function renderFrame() {
  if (!currentFrames) return;
  const snap = currentFrames[currentFrame];
  const board = el("playerBoard");
  board.innerHTML = "";
  for (let id = 1; id <= 100; id += 1) {
    const cell = document.createElement("div");
    cell.className = "cell mini-cell";
    cell.textContent = pad(id);
    if (id === snap.subjectId) {
      cell.classList.add(snap.present ? "cell-present" : "cell-gone");
    }
    board.appendChild(cell);
  }
  el("frameLabel").textContent = pad(currentFrame);
  el("scrub").value = String(currentFrame);
  el("playerClipInfo").textContent =
    `片段 #${currentClip.clipId} · 料号 ${pad(currentClip.subjectId)} · 号段 ${currentClip.segment + 1} · 帧 ${pad(currentFrame)}/31`;
}

async function openClip(clipId) {
  const clip = await getJson(`/api/teaching/clip?clipId=${clipId}`);
  currentClip = clip;
  currentFrames = clip.frames;
  currentFrame = 0;
  el("playerSection").hidden = false;
  el("revealBox").hidden = true;
  el("judgeReject").disabled = submittedClipIds.has(clipId);
  el("judgeKeep").disabled = submittedClipIds.has(clipId);
  renderFrame();
  el("playerSection").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function submit(judgement) {
  if (!currentClip || submittedClipIds.has(currentClip.clipId)) return;
  const res = await fetch("/api/teaching/submit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clipId: currentClip.clipId, judgement, frame: currentFrame }),
  });
  if (!res.ok) {
    el("revealBox").hidden = false;
    el("revealBox").className = "reveal-box bad";
    el("revealBox").textContent = "提交失败：" + (await res.json()).error;
    return;
  }
  const data = await res.json();
  submittedClipIds.add(currentClip.clipId);
  el("judgeReject").disabled = true;
  el("judgeKeep").disabled = true;
  const r = data.reveal;
  const box = el("revealBox");
  box.hidden = false;
  box.className = "reveal-box " + (data.correct ? "ok" : "bad");
  box.innerHTML =
    `<div>首次提交画面：帧 <code>${pad(data.firstSubmissionFrame)}</code> · 你的判断：<b>${data.submittedJudgement === "reject" ? "最终废标" : "保留"}</b></div>` +
    `<div>实际撤回时刻：帧 <code>${pad(r.withdrawnFrame)}</code>` +
    (r.restoredFrame !== null ? ` · 错撤恢复时刻：帧 <code>${pad(r.restoredFrame)}</code>（标恢复，不作最终废标）` : "") +
    `</div>` +
    `<div>正确答案：<b>${r.answer === "reject" ? "最终废标" : "保留"}</b> · 状态：<b>${r.status === "restored" ? "错撤恢复" : "最终废标"}</b> · ${data.correct ? "判断正确" : "判断错误"}</div>`;
}

function bind() {
  el("albumPrev").addEventListener("click", () => loadAlbumPage(albumPage - 1));
  el("albumNext").addEventListener("click", () => loadAlbumPage(albumPage + 1));
  el("scrub").addEventListener("input", (e) => {
    currentFrame = Number(e.target.value);
    renderFrame();
  });
  el("judgeReject").addEventListener("click", () => submit("reject"));
  el("judgeKeep").addEventListener("click", () => submit("keep"));
}

export async function initTeaching() {
  bind();
  await loadMeta();
  await Promise.all([loadPaper(), loadAlbumPage(0), loadSamples()]);
}
