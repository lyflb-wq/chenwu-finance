/* 辰午财经 · 选题雷达 前端 */
const state = { issues: [], issue: null, candidates: null, tab: "dashboard", scanBusy: false, lastVersion: null, statusBusy: false, writing: {}, writtenByTitle: {}, versionsByTitle: {}, versionKeyByNorm: {}, radarMax: 5, selectedCandidates: new Set() };
const STATIC = window.__STATIC_DATA__ || null;

const $ = (sel) => document.querySelector(sel);

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normTitle(value) {
  return String(value == null ? "" : value)
    .replace(/^[↺\s]+/, "")
    .replace(/[“”"'·、，。！？：；\s]/g, "")
    .trim();
}

function versionsFor(title) {
  const key = state.versionKeyByNorm?.[normTitle(title)];
  return key ? (state.versionsByTitle[key] || []) : (state.versionsByTitle[title] || []);
}

function writtenFor(title) {
  const key = state.versionKeyByNorm?.[normTitle(title)];
  return key ? state.writtenByTitle[key] : state.writtenByTitle[title];
}

function pct(value) {
  return Math.max(0, Math.min(100, num(value)));
}

async function api(url, opts = {}) {
  if (STATIC) {
    if (url === "/api/status") return STATIC.status;
    if (url === "/api/issues") return { items: STATIC.issues || [] };
    if (url.startsWith("/api/issue")) return STATIC.issue;
    if (url.startsWith("/api/candidates")) return STATIC.candidates || { clusters: [], stats: {} };
    if (url === "/api/scan") throw new Error("这是公网静态快照，不能直接扫描；请在本机 Dashboard 操作");
    throw new Error("静态模式不支持：" + url);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer = null;
function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 3200);
}

function badgeClass(level) {
  if (String(level).includes("高")) return "red";
  if (String(level).includes("中")) return "amber";
  return "green";
}

function emptyState(title, text) {
  return `<div class="empty"><h2>${esc(title)}</h2><p>${esc(text)}</p>
    <button class="btn primary" data-action="scan">立即扫描</button></div>`;
}

/* ------------------------------------------------------------ boot */
document.addEventListener("DOMContentLoaded", boot);

async function boot() {
  if (STATIC) {
    const scan = $("#scanBtn");
    scan.textContent = "静态快照";
    scan.disabled = true;
    scan.title = "请在本机 Dashboard 扫描";
  }
  $("#scanBtn").addEventListener("click", scanNow);
  $("#refreshBtn").addEventListener("click", refreshAll);
  $("#content").addEventListener("click", (event) => {
    if (event.target.closest('[data-action="scan"]')) { scanNow(); return; }
    if (event.target.closest("a.read-link")) return;
    const gotoTopic = event.target.closest("[data-goto-topic]");
    if (gotoTopic) {
      state.tab = "radar";
      renderTabs();
      renderContent();
      const el = document.getElementById(`topic-${gotoTopic.dataset.gotoTopic}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const selectCandidate = event.target.closest("[data-select-candidate]");
    if (selectCandidate) {
      const idx = Number(selectCandidate.dataset.selectCandidate);
      const cluster = (state.candidates?.clusters || [])[idx];
      if (cluster) {
        const title = cluster.lead_title || cluster.title || "";
        if (selectCandidate.checked) state.selectedCandidates.add(title);
        else state.selectedCandidates.delete(title);
        selectCandidate.closest(".cluster")?.classList.toggle("cluster-selected", selectCandidate.checked);
        const count = document.getElementById("selectedCount");
        if (count) count.textContent = `已选 ${state.selectedCandidates.size} 条`;
      }
      return;
    }
    if (event.target.closest("#radarWriteSelected")) {
      writeSelected(event.target.closest("#radarWriteSelected"));
      return;
    }
    if (event.target.closest("#radarScan")) {
      const btn = event.target.closest("#radarScan");
      btn.disabled = true;
      btn.textContent = "扫描中…";
      api("/api/scan", { method: "POST" })
        .then(async (data) => {
          const stats = data.stats || {};
          toast(`扫描完成：${num(stats.raw_items)} 条原始 / ${num(stats.clusters)} 个集群`);
          await loadCandidates();
          await loadStatus();
          renderTabs();
          renderContent();
        })
        .catch((err) => toast(err.message, true))
        .finally(() => { btn.disabled = false; btn.textContent = "立即扫描"; });
      return;
    }
    if (event.target.closest("#radarWrite")) {
      const btn = event.target.closest("#radarWrite");
      btn.disabled = true;
      btn.textContent = "写稿中…";
      api("/api/write/now", { method: "POST" })
        .then(() => toast("已启动手动写稿，完成后自动刷新"))
        .catch((err) => { btn.disabled = false; btn.textContent = "手动写一篇"; toast("启动失败：" + err.message, true); });
      return;
    }
    const goto = event.target.closest("[data-goto-candidates]");
    if (goto) {
      state.focusCandidate = goto.dataset.candidateTitle || "";
      state.tab = "candidates";
      renderTabs();
      renderContent();
      return;
    }
    const writeBtn = event.target.closest("[data-write-cluster]");
    if (writeBtn) { submitWrite(Number(writeBtn.dataset.writeCluster), writeBtn); return; }
    const topicWrite = event.target.closest("[data-write-topic]");
    if (topicWrite) { submitTopicWrite(Number(topicWrite.dataset.writeTopic), topicWrite); return; }
    const deleteTopic = event.target.closest("[data-delete-topic]");
    if (deleteTopic) {
      const issue = state.issue || {};
      if (!issue.date || !issue.slot) return;
      const rank = Number(deleteTopic.dataset.deleteTopic);
      if (!window.confirm(`从选题雷达删除第 ${rank} 篇？文章页会重建，已写文章不受影响。`)) return;
      deleteTopic.disabled = true;
      api("/api/topic/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: issue.date, slot: issue.slot, rank }),
      })
        .then(async (data) => {
          await openIssue(issue.date, issue.slot);
          state.tab = "radar";
          renderTabs();
          renderContent();
          toast(data.warning ? "已删除，但发布失败：" + data.warning : "已从选题雷达删除", Boolean(data.warning));
        })
        .catch((err) => { deleteTopic.disabled = false; toast("删除失败：" + err.message, true); });
      return;
    }
    const readWritten = event.target.closest("[data-read-written]");
    if (readWritten) {
      api(`/api/write/status?id=${encodeURIComponent(readWritten.dataset.readWritten)}`)
        .then((d) => showArticle(d.title, d.article_md || ""))
        .catch((err) => toast("读取失败：" + err.message, true));
      return;
    }
    const versionChip = event.target.closest("[data-version-id]");
    if (versionChip) {
      const row = versionChip.closest("[data-version-row]");
      if (row) {
        row.dataset.selectedId = versionChip.dataset.versionId;
        row.querySelectorAll("[data-version-id]").forEach((b) => b.classList.toggle("active", b === versionChip));
      }
      api(`/api/write/status?id=${encodeURIComponent(versionChip.dataset.versionId)}`)
        .then((d) => showArticle(d.title, d.article_md || ""))
        .catch((err) => toast("读取失败：" + err.message, true));
      return;
    }
    const readSelected = event.target.closest("[data-read-selected]");
    if (readSelected) {
      const row = readSelected.closest("[data-version-row]");
      const id = row?.dataset.selectedId;
      if (!id) return;
      api(`/api/write/status?id=${encodeURIComponent(id)}`)
        .then((d) => showArticle(d.title, d.article_md || ""))
        .catch((err) => toast("读取失败：" + err.message, true));
      return;
    }
    const publishSelected = event.target.closest("[data-publish-selected]");
    if (publishSelected) {
      const row = publishSelected.closest("[data-version-row]");
      const id = row?.dataset.selectedId;
      if (!id) return;
      if (!window.confirm(`发布到选题雷达？固定上限 ${state.radarMax || 5} 篇，新稿放第 1 位，超出会移除末尾一篇。`)) return;
      publishSelected.disabled = true;
      api("/api/topic/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
        .then(async (data) => {
          await openIssue(data.date, data.slot);
          state.tab = "radar";
          renderTabs();
          renderContent();
          loadVersions();
          const msg = data.removed && data.removed.length
            ? `已发布；移除末尾：${data.removed.join("、")}`
            : "已发布到选题雷达";
          toast(data.warning ? msg + "（发布失败：" + data.warning + "）" : msg, Boolean(data.warning));
        })
        .catch((err) => { publishSelected.disabled = false; toast("发布失败：" + err.message, true); });
      return;
    }
    const deleteSelected = event.target.closest("[data-delete-selected]");
    if (deleteSelected) {
      const row = deleteSelected.closest("[data-version-row]");
      const id = row?.dataset.selectedId;
      if (!id) return;
      if (!window.confirm("删除这个版本？会移到 archive/deleted，可恢复。")) return;
      api("/api/write/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
        .then(() => { hideArticle(); loadVersions(); toast("已删除"); })
        .catch((err) => toast("删除失败：" + err.message, true));
      return;
    }
    const publishWritten = event.target.closest("[data-publish-written]");
    if (publishWritten) {
      if (!window.confirm(`发布到选题雷达？固定上限 ${state.radarMax || 5} 篇，新稿放第 1 位，超出会移除末尾一篇。`)) return;
      publishWritten.disabled = true;
      api("/api/topic/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: publishWritten.dataset.publishWritten }),
      })
        .then(async (data) => {
          await openIssue(data.date, data.slot);
          state.tab = "radar";
          renderTabs();
          renderContent();
          loadVersions();
          const msg = data.removed && data.removed.length
            ? `已发布；移除末尾：${data.removed.join("、")}`
            : "已发布到选题雷达";
          toast(data.warning ? msg + "（发布失败：" + data.warning + "）" : msg, Boolean(data.warning));
        })
        .catch((err) => { publishWritten.disabled = false; toast("发布失败：" + err.message, true); });
      return;
    }
    const deleteWritten = event.target.closest("[data-delete-written]");
    if (deleteWritten) {
      const id = deleteWritten.dataset.deleteWritten;
      if (!window.confirm("删除这篇文章？删除后会移到 archive/deleted，可恢复。")) return;
      api("/api/write/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
        .then(() => { hideArticle(); loadVersions(); toast("已删除"); })
        .catch((err) => toast("删除失败：" + err.message, true));
      return;
    }
    const copy = event.target.closest("[data-copy]");
    if (copy) {
      navigator.clipboard.writeText(copy.getAttribute("data-copy"))
        .then(() => toast("标题已复制"))
        .catch(() => toast("复制失败，请手动选择", true));
    }
  });
  $("#issueList").addEventListener("click", (event) => {
    const item = event.target.closest(".issue-item");
    if (item) openIssue(item.dataset.date, item.dataset.slot);
  });

  await loadStatus();
  await loadIssues();
  await loadCandidates();
  await loadVersions();
  maybeCatchup();
  if (state.issues.length) {
    await openIssue(state.issues[0].date, state.issues[0].slot);
  } else {
    state.tab = "dashboard";
    render();
  }
  if (!STATIC) setInterval(() => { loadStatus(); }, 20000);
}

/* ------------------------------------------------------------ data */
function setSyncStatus(text, busy = false) {
  const el = $("#syncStatus");
  if (!el) return;
  el.textContent = text;
  el.className = "sync-status" + (busy ? " busy" : "");
}

async function syncLatest() {
  const tab = state.tab;
  setSyncStatus("同步中…", true);
  try {
    await loadIssues();
    await loadCandidates();
    if (state.issues.length) {
      const latest = state.issues[0];
      state.issue = await api(`/api/issue?date=${encodeURIComponent(latest.date)}&slot=${encodeURIComponent(latest.slot)}`);
      state.tab = tab;
      renderIssueList();
      render();
      toast("已同步最新内容");
    }
  } catch (err) {
    toast("同步失败：" + err.message, true);
  } finally {
    setSyncStatus("已同步", false);
  }
}

async function loadStatus(skipSync = false) {
  if (state.statusBusy) return;
  state.statusBusy = true;
  try {
    const data = await api("/api/status");
    if (STATIC) {
      $("#autoStatus").textContent = "静态发布版 · 本机 Dashboard 可扫描";
      setSyncStatus("静态快照", false);
      const pub = $("#publicLink");
      if (data.public_url) {
        pub.href = data.public_url;
        pub.style.display = "";
      } else {
        pub.style.display = "none";
      }
      return;
    }
    const version = data.version || "";
    const first = state.lastVersion === null;
    if (!first && !skipSync && version && version !== state.lastVersion && !state.scanBusy) {
      await syncLatest();
    }
    state.lastVersion = version;
    $("#autoStatus").textContent =
      `${data.last_scan ? "最近扫描 " + data.last_scan : "尚未扫描"} · 共 ${data.issues} 期`;
    const pub = $("#publicLink");
    if (data.public_url) {
      pub.href = data.public_url;
      pub.style.display = "";
    } else {
      pub.style.display = "none";
    }
    setSyncStatus(`已同步 ${data.now ? data.now.slice(11, 16) : ""}`, false);
  } catch (err) {
    $("#autoStatus").textContent = "状态读取失败";
    setSyncStatus("同步失败", false);
  } finally {
    state.statusBusy = false;
  }
}

async function loadIssues() {
  try {
    const data = await api("/api/issues");
    state.issues = data.items || [];
    renderIssueList();
  } catch (err) {
    $("#issueList").innerHTML = `<div class="side-empty">读取失败：${esc(err.message)}</div>`;
  }
}

function renderIssueList() {
  const list = $("#issueList");
  if (!state.issues.length) {
    list.innerHTML = `<div class="side-empty">还没有选题包<br>点击右上角「立即扫描」</div>`;
    return;
  }
  const current = state.issue?.meta;
  list.innerHTML = state.issues.map((item) => {
    const active = current && current.date === item.date && current.slot === item.slot ? " active" : "";
    return `<button class="issue-item${active}" data-date="${esc(item.date)}" data-slot="${esc(item.slot)}">
      <div class="issue-date">${esc(item.date)} ${esc(item.slot)}</div>
      <div class="issue-title">${esc(item.headline)}</div>
      <div class="issue-score">最高 <b>${num(item.top_score)}</b> · ${(item.topics || []).length} 条选题</div>
    </button>`;
  }).join("");
}

async function openIssue(date, slot) {
  try {
    state.issue = await api(`/api/issue?date=${encodeURIComponent(date)}&slot=${encodeURIComponent(slot)}`);
    state.tab = "dashboard";
    renderIssueList();
    render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadCandidates(date, slot) {
  try {
    const query = date && slot
      ? `?date=${encodeURIComponent(date)}&slot=${encodeURIComponent(slot)}`
      : "";
    state.candidates = await api("/api/candidates" + query);
  } catch (err) {
    state.candidates = null;
  }
}

/* ------------------------------------------------------------ render */
function render() {
  renderHero();
  renderTabs();
  renderContent();
  renderLinks();
}

function renderHero() {
  const host = $("#hero");
  if (!state.issue) {
    host.innerHTML = `<div class="hero">
      <div class="hero-kicker">CHENWU FINANCE · HOURLY RADAR</div>
      <h1>还没有生成选题包</h1>
      <p class="hero-summary">每小时自动扫描候选；每天 08:10 自动写一篇，也可以手动点候选的「开始写作」。</p>
      <div class="hero-stats">
        <div class="hero-stat"><b>${state.issues.length}</b><span>历史期数</span></div>
        <div class="hero-stat"><b>每小时</b><span>自动扫描</span></div>
        <div class="hero-stat"><b>每天 1 篇</b><span>自动写作</span></div>
      </div>
    </div>`;
    return;
  }
  const meta = state.issue.meta || {};
  const topics = state.issue.topics || [];
  const scanAt = (state.candidates?.generated_at || "").slice(11, 16);
  const top = topics.slice(0, 3).map((t) =>
    `<span class="hero-badge">${esc(t.grade || "")} · ${num(t.score)} · ${esc(String(t.title || "").slice(0, 16))}</span>`
  ).join("");
  host.innerHTML = `<div class="hero">
    <div class="hero-kicker">${esc(meta.date || "")} ${esc(meta.weekday || "")} ${esc(meta.slot || "")} · ${esc(meta.issue_no || "")}</div>
    <h1>${esc(meta.headline || "")}</h1>
    <p class="hero-summary">${esc(meta.summary || "")}</p>
    <div class="hero-stats">
      <div class="hero-stat"><b>${num(meta.top_score)}</b><span>最高爆款指数</span></div>
      <div class="hero-stat"><b>${topics.length}</b><span>入选选题</span></div>
      <div class="hero-stat"><b>${(state.issue.rejected || []).length}</b><span>筛除候选</span></div>
      <div class="hero-stat"><b>${esc(scanAt || "—")}</b><span>最近扫描</span></div>
    </div>
    <div class="hero-tags">${top}</div>
  </div>`;
}

function renderTabs() {
  const hasIssue = !!state.issue;
  const tabs = [
    { id: "dashboard", label: "总览", count: 0 },
    { id: "radar", label: "选题雷达", count: hasIssue ? (state.issue.topics || []).length : 0 },
    { id: "candidates", label: "候选池", count: state.candidates ? (state.candidates.clusters || []).length : 0 },
    { id: "prompt", label: "写作提示词", count: 0 },
    { id: "review", label: "审核报告", count: 0 },
    { id: "images", label: "图片库", count: 0 },
  ];
  $("#tabs").innerHTML = tabs.map((tab) =>
    `<button class="tab${state.tab === tab.id ? " active" : ""}" data-tab="${tab.id}">
      ${esc(tab.label)}${tab.count ? `<span class="tab-count">${tab.count}</span>` : ""}
    </button>`
  ).join("");
  $("#tabs").querySelectorAll(".tab").forEach((btn) => {
    btn.onclick = () => { state.tab = btn.dataset.tab; renderTabs(); renderContent(); };
  });
}

function renderContent() {
  const host = $("#content");
  if (state.tab === "dashboard") {
    renderDashboard(host);
  } else if (state.tab === "radar") {
    const topics = state.issue?.topics || [];
    const head = `<div class="section-line">
      <h2>选题雷达</h2>
      <div class="hint radar-actions">
        <span>本期 ${topics.length} 篇 · 固定上限 ${state.radarMax || 5} 篇</span>
        <button id="radarScan" class="copy-btn" ${STATIC ? "disabled" : ""}>${STATIC ? "本机可扫描" : "立即扫描"}</button>
        <button id="radarWriteSelected" class="write-btn" ${STATIC || !state.selectedCandidates.size ? "disabled" : ""}>写选中选题${state.selectedCandidates.size ? `（${state.selectedCandidates.size}）` : ""}</button>
        <button id="radarWrite" class="write-btn" ${STATIC ? "disabled" : ""}>${STATIC ? "本机可写" : "手动写一篇"}</button>
      </div>
    </div>`;
    host.innerHTML = head + (topics.length
      ? topics.map((t, i) => topicCard(t, i)).join("")
      : emptyState("还没有选题", "先点「立即扫描」，再在候选池选一篇「开始写作」；每天 08:10 也会自动写一篇。"));
  } else if (state.tab === "candidates") {
    renderCandidates(host);
  } else if (state.tab === "prompt") {
    renderPrompt(host);
  } else if (state.tab === "review") {
    renderReview(host);
  } else {
    renderImages(host);
  }
}

function topicCard(topic, index) {
  const score = pct(topic.score);
  const sensitivity = (topic.sensitivity || {}).level || "未评";
  const viral = num((topic.viral || {}).score, score);
  const media = state.issue.media_base || "";
  const images = (topic.images || []).map((img) => `<figure>
      <img src="${esc(media + img.path)}" alt="${esc(img.caption || "")}" loading="lazy">
      <figcaption>${esc(img.caption || "")}<span>${esc(img.credit || "")} · ${esc(img.license || "")} · ${esc(img.status || "")}</span></figcaption>
    </figure>`).join("");
  const deep = (topic.deep || []).map((block) =>
    `<h4>${esc(block.h || "")}</h4><p>${esc(block.p || "")}</p>`
  ).join("");
  const dataPoints = (topic.data_points || []).map((dp) =>
    `<div class="data-chip"><span>${esc(dp.label || "")}</span><b>${esc(dp.value || "")}</b></div>`
  ).join("");
  const risks = (topic.risks || []).map((r) => `<li>${esc(r)}</li>`).join("");
  const sources = (topic.sources || []).map((s) =>
    `<a href="${esc(s.url || "#")}" target="_blank" rel="noopener">${esc(s.name || "")}</a>`
  ).join("");
  const titles = (topic.titles || []).map((t) => `<li>${esc(t)}</li>`).join("");
  const sensNotes = ((topic.sensitivity || {}).notes || []).map((n) => `<li>${esc(n)}</li>`).join("");
  const analysis = (topic.analysis || []).map((p) => `<p>${esc(p)}</p>`).join("");

  return `<article class="card topic" id="topic-${num(topic.rank, index + 1)}">
    <div class="topic-head">
      <div class="rank">0${num(topic.rank, index + 1)}</div>
      <div class="topic-title">
        <div class="kicker">${esc(topic.kicker || "")}</div>
        <h2>${esc(topic.title || "")}</h2>
        <div class="badges">
          <span class="badge gold">爆款指数 ${num(topic.score)}</span>
          <span class="badge dark">评级 ${esc(topic.grade || "")}</span>
          <span class="badge ${badgeClass(sensitivity)}">敏感性 ${esc(sensitivity)}</span>
          <span class="badge dark">爆款可能性 ${viral}</span>
        </div>
        <div class="topic-actions">
          <button class="topic-write" data-write-topic="${num(topic.rank, index + 1)}" ${STATIC ? "disabled" : ""}>${STATIC ? "本机可写" : (() => { const w = state.writtenByTitle[topic.title]; const n = w ? num(w.version, 1) + 1 : (topic.article_url ? 2 : 1); return `${topic.article_url || w ? "重新写作" : "开始写作"} · 第${n}版`; })()}</button>
          ${topic.article_url ? `<a class="read-btn" href="${esc(topic.article_url)}" target="_blank" rel="noopener">查看文章</a>` : ""}
          <button class="delete-btn" data-delete-topic="${num(topic.rank, index + 1)}" ${STATIC ? "disabled" : ""}>${STATIC ? "本机可删" : "删除"}</button>
        </div>
      </div>
      <div class="score-ring" style="--p:${score}"><b>${num(topic.score)}</b><small>热度</small></div>
    </div>
    ${topic.heat_note ? `<p class="heat-note">${esc(topic.heat_note)}</p>` : ""}
    ${topic.why_now ? `<div class="why"><b>为什么是现在</b>${esc(topic.why_now)}</div>` : ""}
    ${topic.angle ? `<p class="angle"><b>选题角度：</b>${esc(topic.angle)}</p>` : ""}
    ${titles ? `<h3 class="sub">标题候选</h3><ol class="titles">${titles}</ol>` : ""}
    ${analysis ? `<h3 class="sub">热点评析</h3>${analysis}` : ""}
    ${deep ? `<h3 class="sub">深度评论</h3><details class="fold" ${index === 0 ? "open" : ""}><summary>展开 ${esc(topic.title || "")}</summary><div class="deep">${deep}</div></details>` : ""}
    ${dataPoints ? `<h3 class="sub">关键数据</h3><div class="data-grid">${dataPoints}</div>` : ""}
    ${images ? `<h3 class="sub">封面与配图</h3><div class="images">${images}</div>` : ""}
    ${risks ? `<div class="risk-box"><b>审核提示</b><ul>${risks}</ul></div>` : ""}
    ${sensNotes ? `<details class="fold"><summary>敏感性与合规细项</summary><ul>${sensNotes}</ul></details>` : ""}
    ${sources ? `<div class="sources"><b>信源</b>${sources}</div>` : ""}
  </article>`;
}

function renderDashboard(host) {
  const issue = state.issue;
  const meta = issue?.meta || {};
  const topics = issue?.topics || [];
  const review = issue?.review || {};
  const overall = review.overall || {};
  const candidates = state.candidates;
  const stats = candidates?.stats || {};
  const clusters = (candidates?.clusters || []).slice(0, 6);
  const maxHeat = clusters.length ? Math.max(...clusters.map((c) => num(c.heat))) : 1;
  const topScore = num(meta.top_score, topics.length ? Math.max(...topics.map((t) => num(t.score))) : 0);
  const rejected = (issue?.rejected || []).length;
  const canPublish = (review.topics || []).filter((t) => String(t.verdict || "").startsWith("可发")).length;
  const needFix = (review.topics || []).filter((t) => String(t.verdict || "").includes("修改")).length;
  const media = issue?.media_base || "";
  const allImages = topics.flatMap((t) => t.images || []);
  const cover = allImages.find((im) => (im.path || "").includes("cover"));
  const figs = allImages.filter((im) => !(im.path || "").includes("cover")).slice(0, 2);
  const now = new Date();
  const slots = [8, 12, 18, 21];
  const nextSlot = slots.find((s) => s > now.getHours());
  const nextLabel = nextSlot ? `${String(nextSlot).padStart(2, "0")}:00` : "明日 08:00";

  const rankedTopics = [...topics].sort((a, b) =>
    (num(b.score) - num(a.score)) || (num(a.rank) - num(b.rank))
  );
  const topicBars = rankedTopics.map((t, i) => `<div class="bar-row" data-goto-topic="${num(t.rank, i + 1)}">
      <div class="bar-rank">0${i + 1}</div>
      <div>
        <div class="bar-title">${esc(t.title || "")}</div>
        <div class="bar-track"><i style="width:${pct(t.score)}%"></i></div>
        <div class="bar-sub">
          <span class="badge ${badgeClass((t.sensitivity || {}).level)}">敏感性 ${esc((t.sensitivity || {}).level || "未评")}</span>
          <span class="badge dark">${esc(t.grade || "")}</span>
        </div>
      </div>
      <div class="bar-end">
        <div class="bar-score">${num(t.score)}</div>
        ${t.article_url ? `<a class="read-link" href="${esc(t.article_url)}" target="_blank" rel="noopener">读全文 →</a>` : ""}
      </div>
    </div>`).join("");

  const heatBars = clusters.map((c, i) => `<div class="bar-row" data-goto-candidates="1" data-candidate-title="${esc(c.lead_title || c.title || "")}">
      <div class="bar-rank">0${i + 1}</div>
      <div>
        <div class="bar-title">${esc(c.lead_title || c.title || "")}</div>
        <div class="bar-track blue"><i style="width:${Math.round((num(c.heat) / maxHeat) * 100)}%"></i></div>
        <div class="bar-sub"><span class="bar-mini">${esc(c.topic_name || "")} · ${num(c.source_count)} 源 / ${num(c.item_count)} 条</span></div>
      </div>
      <div class="bar-score">${num(c.heat)}</div>
    </div>`).join("");

  const slotHtml = slots.map((s) => {
    const isNext = nextSlot === s;
    return `<div class="slot ${isNext ? "next" : ""}">${String(s).padStart(2, "0")}:00</div>`;
  }).join("");

  const coverHtml = [cover, ...figs].filter(Boolean).map((im) =>
    `<a href="${esc(media + im.path)}" target="_blank" rel="noopener"><img src="${esc(media + im.path)}" alt="${esc(im.caption || "")}" loading="lazy"></a>`
  ).join("");

  host.innerHTML = `
    <div class="dash-kpis">
      <div class="kpi gold"><b>${topScore}</b><span>最高爆款指数</span><small>本期头条候选</small></div>
      <div class="kpi"><b>${topics.length}</b><span>入选选题</span><small>${canPublish} 可发 / ${needFix} 待改</small></div>
      <div class="kpi"><b>${rejected}</b><span>筛除候选</span><small>合规 / 相关性</small></div>
      <div class="kpi green"><b>${num(stats.raw_items, 0)}</b><span>本轮扫描</span><small>${num(stats.clusters, 0)} 个集群</small></div>
      <div class="kpi"><b>${esc(meta.slot || "—")}</b><span>本期时点</span><small>${esc(meta.data_cutoff || "等待生成")}</small></div>
    </div>

    ${rankedTopics.length ? `<div class="card dash-panel" style="margin-bottom:12px">
      <h3>本小时结论</h3>
      <ol class="dash-brief">${rankedTopics.slice(0, 4).map((t) => `<li><b>${esc(t.title || "")}</b>${t.heat_note ? `<span class="mini">${esc(t.heat_note)}</span>` : ""}</li>`).join("")}</ol>
    </div>` : ""}

    <div class="dash-2">
      <div class="card dash-panel">
        <h3>本期选题梯队</h3>
        ${topicBars || `<p class="mini">还没有成稿；先扫描，或等每天 08:10 自动写一篇。</p>`}
      </div>
      <div class="card dash-panel">
        <h3>候选热点分布</h3>
        <p class="mini" style="margin:-4px 0 8px">最近一次扫描自动生成，点击任意一条进入候选池。</p>
        ${heatBars || `<p class="mini">暂无扫描数据。</p>`}
      </div>
    </div>

    <div class="dash-3">
      <div class="card dash-panel">
        <h3>审核结论</h3>
        <div class="verdict-row">
          <div class="verdict ${overall.verdict === "可发" ? "ok" : ""}">${esc(overall.verdict || "待生成")}</div>
          <span class="mini">${canPublish} 可发 · ${needFix} 待改</span>
        </div>
        <div class="audit-chips">
          ${(overall.publish_order || []).map((n) => `<span class="audit-chip">${esc(n)}</span>`).join("") || `<span class="audit-chip">—</span>`}
        </div>
        <div class="auto-line"><span>建议时间</span><b>${esc(overall.best_time || "—")}</b></div>
        <div class="auto-line"><span>发布顺序</span><b>${esc((overall.publish_order || []).join(" → ") || "—")}</b></div>
      </div>

      <div class="card dash-panel">
        <h3>自动任务</h3>
        <div class="auto-line"><span>扫描</span><b>每小时 :05</b></div>
        <div class="auto-line"><span>自动写作</span><b>每天 08:10（通过质量门才发布）</b></div>
        <div class="auto-line"><span>最近扫描</span><b>${esc((candidates?.generated_at || "").slice(11, 16) || "—")}</b></div>
        <div class="auto-line"><span>夜间模式</span><b>23:00–07:00 只扫描</b></div>
      </div>

      <div class="card dash-panel">
        <h3>封面与配图</h3>
        <div class="cover-strip">${coverHtml || `<p class="mini">暂无配图。</p>`}</div>
        <p class="mini" style="margin-top:8px">全部自制 · 版权安全</p>
      </div>
    </div>`;
}

function renderCandidates(host) {
  const data = state.candidates;
  if (!data) {
    host.innerHTML = emptyState("还没有候选数据", "点击「立即扫描」抓取最近 6 小时的财经新闻。");
    return;
  }
  const stats = data.stats || {};
  const clusters = data.clusters || [];
  const cards = clusters.map((cluster, idx) => {
    const risk = (cluster.risk_hits || []).map((r) =>
      `<span class="risk-chip">${esc(r.term)}</span>`
    ).join("");
    const items = (cluster.items || []).slice(0, 4).map((item) =>
      `<li>${esc(item.title)} <span style="color:#9ca3af">· ${esc(item.source)}</span></li>`
    ).join("");
    const title = cluster.lead_title || cluster.title || "";
    const checked = state.selectedCandidates?.has(title);
    return `<div class="card cluster${checked ? " cluster-selected" : ""}">
      <div class="cluster-top">
        <div>
          <div class="cluster-topic">${esc(cluster.topic_name || "")}</div>
          <div class="cluster-title">${esc(cluster.lead_title || cluster.title || "")}</div>
          <div class="cluster-meta">
            <span>${num(cluster.source_count)} 个来源</span>
            <span>${num(cluster.item_count)} 条报道</span>
            <span>${esc((cluster.latest || "").slice(5, 16).replace("T", " "))}</span>
            ${risk}
          </div>
        </div>
        <div class="cluster-heat">${num(cluster.heat)}<small>HEAT</small></div>
      </div>
      <ul class="cluster-list">${items}</ul>
      <div class="cluster-actions">
        <label class="candidate-check"><input type="checkbox" data-select-candidate="${idx}" ${checked ? "checked" : ""} ${STATIC ? "disabled" : ""}> 选入雷达</label>
        <button class="copy-btn" data-copy="${esc(cluster.lead_title || cluster.title || "")}">复制标题</button>
      </div>
    </div>`;
  }).join("");

  host.innerHTML = `<div class="section-line">
      <h2>候选池</h2>
      <div class="hint">${esc(data.generated_at || "")} · ${num(stats.raw_items)} 条原始 / ${num(stats.scored_items)} 条过线 / ${clusters.length} 个集群 · <span id="selectedCount">已选 ${state.selectedCandidates.size} 条</span>
        <a class="copy-btn" href="/api/brief" download="topic_brief.md">导出选题单</a>
      </div>
    </div>
    ${cards || emptyState("候选为空", "本次扫描没有过线新闻，稍后再试。")}`;
  loadVersions();
  if (state.focusCandidate) {
    const focus = state.focusCandidate;
    state.focusCandidate = "";
    const titleEl = [...host.querySelectorAll(".cluster-title")].find((el) => el.textContent.trim() === focus);
    const card = titleEl?.closest(".cluster");
    if (card) {
      card.scrollIntoView({ block: "center", behavior: "smooth" });
      card.classList.add("focus-flash");
      setTimeout(() => card.classList.remove("focus-flash"), 1800);
    }
  }
}

async function maybeCatchup() {
  if (STATIC) return;
  try {
    if (sessionStorage.getItem("chenwu.catchup")) return;
    sessionStorage.setItem("chenwu.catchup", "1");
  } catch (err) {
    return;
  }
  try {
    const data = await api("/api/catchup", { method: "POST" });
    if (data.started) toast("已检查：需要时会补扫描/补写稿");
  } catch (err) {
    // 静默失败，不影响手动扫描
  }
}

async function loadVersions() {
  if (STATIC) return;
  try {
    const data = await api("/api/write/versions");
    state.versionsByTitle = data.titles || {};
  } catch (err) {
    state.versionsByTitle = {};
  }
  state.writtenByTitle = {};
  state.versionKeyByNorm = {};
  for (const [title, items] of Object.entries(state.versionsByTitle)) {
    state.versionKeyByNorm[normTitle(title)] = title;
    const written = (items || []).filter((it) => it.status === "written");
    if (written.length) {
      written.sort((a, b) => (num(a.version, 0) - num(b.version, 0)) || String(a.written_at || "").localeCompare(String(b.written_at || "")));
      state.writtenByTitle[title] = written[written.length - 1];
    }
  }
  renderVersionRows();
  refreshCandidateButtons();
}

function renderVersionRows() {
  document.querySelectorAll("[data-version-row]").forEach((row) => {
    const title = row.dataset.versionRow || "";
    const items = versionsFor(title).slice().sort((a, b) =>
      (num(a.version, 0) - num(b.version, 0)) || String(a.written_at || "").localeCompare(String(b.written_at || ""))
    );
    const list = row.querySelector(".version-list");
    const read = row.querySelector("[data-read-selected]");
    const publish = row.querySelector("[data-publish-selected]");
    const del = row.querySelector("[data-delete-selected]");
    if (!items.length) {
      row.hidden = true;
      if (list) list.innerHTML = "";
      [read, publish, del].forEach((b) => { if (b) b.disabled = true; });
      return;
    }
    row.hidden = false;
    const latest = items[items.length - 1];
    row.dataset.selectedId = latest.id;
    if (list) {
      list.innerHTML = items.map((it, idx) =>
        `<button class="version-chip${it.id === latest.id ? " active" : ""}" data-version-id="${esc(it.id)}" data-version-title="${esc(title)}">第${num(it.version, idx + 1)}版${it.archived ? " · 旧" : ""}</button>`
      ).join("");
    }
    [read, publish, del].forEach((b) => { if (b) b.disabled = false; });
  });
}

async function loadWritten() {
  if (STATIC) {
    const host = document.getElementById("writtenList");
    if (host) host.innerHTML = '<span class="hint">公网快照不提供写作</span>';
    return;
  }
  let items = [];
  try {
    const data = await api("/api/write/list");
    items = data.items || [];
    state.writtenByTitle = {};
    for (const it of items) {
      if (it.status === "written") state.writtenByTitle[it.title] = it;
    }
  } catch (err) {
    items = [];
  }
  const host = document.getElementById("writtenList");
  if (!host) {
    refreshCandidateButtons();
    return;
  }
  try {
    if (!items.length) {
      host.innerHTML = '<span class="hint">还没有写作记录。点上面的「开始写作」。</span>';
      return;
    }
    host.innerHTML = items.map((it) => {
      const status = it.status === "written" ? "已写完" : it.status === "writing" ? "写作中" : "失败";
      const disabled = it.status === "written" ? "" : "disabled";
      return `<div class="written-item">
        <div class="written-copy">
          <span class="written-title">${esc(it.title)}</span>
          <span class="written-meta">第${num(it.version, 1)}版 · ${status} · ${num(it.chars)} 字${it.prompt_sha256 ? ` · 提示词 ${esc(it.prompt_sha256)}` : ""}</span>
        </div>
        <div class="written-actions">
          <button class="read-btn" data-read-written="${esc(it.id)}" ${disabled}>查看文章</button>
          <button class="publish-btn" data-publish-written="${esc(it.id)}" ${it.published_at ? "disabled" : ""}>${it.published_at ? "已发布" : "发布到雷达"}</button>
          <button class="delete-btn" data-delete-written="${esc(it.id)}">删除</button>
        </div>
      </div>`;
    }).join("");
    refreshCandidateButtons();
  } catch (err) {
    host.innerHTML = '<span class="hint">读取写作记录失败</span>';
  }
}

function refreshCandidateButtons() {
  document.querySelectorAll("[data-write-cluster]").forEach((btn) => {
    const title = btn.dataset.writeTitle || "";
    if (!title) return;
    if (state.writing[title]) {
      btn.textContent = "写作中…";
      btn.disabled = true;
      return;
    }
    const written = writtenFor(title);
    if (written) {
      btn.textContent = `重新写作 · 第${num(written.version, 1) + 1}版`;
      btn.disabled = false;
    }
  });
}

function renderPrompt(host) {
  if (STATIC) {
    host.innerHTML = emptyState("公网快照不能修改提示词", "请在本机 Dashboard 打开「写作提示词」。");
    return;
  }
  host.innerHTML = `<div class="section-line">
      <h2>写作提示词</h2>
      <span id="promptMeta" class="hint">加载中…</span>
    </div>
    <div class="card prompt-card">
      <textarea id="promptText" class="prompt-editor" spellcheck="false" placeholder="正在读取 prompts/master_prompt.md…"></textarea>
      <div class="prompt-actions">
        <button id="promptSave" class="write-btn">保存提示词</button>
        <button id="promptReload" class="copy-btn">重新载入</button>
        <span id="promptStatus" class="hint"></span>
      </div>
      <p class="hint">每次点击「开始写作」都会读取这份文件作为 system prompt；保存后下一篇生效。保存前自动备份到 <code>prompts/master_prompt.md.bak</code>。</p>
    </div>`;
  const textarea = document.getElementById("promptText");
  const meta = document.getElementById("promptMeta");
  const status = document.getElementById("promptStatus");
  const load = async () => {
    try {
      const data = await api("/api/prompt");
      textarea.value = data.text || "";
      meta.textContent = `${data.path} · ${data.chars} 字 · ${data.sha256} · ${data.mtime}`;
    } catch (err) {
      status.textContent = "读取失败：" + err.message;
    }
  };
  const save = async () => {
    status.textContent = "保存中…";
    try {
      const data = await api("/api/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: textarea.value }),
      });
      meta.textContent = `prompts/master_prompt.md · ${data.chars} 字 · ${data.sha256}`;
      status.textContent = "已保存，下一篇写作生效";
      toast("提示词已保存");
    } catch (err) {
      status.textContent = "保存失败：" + err.message;
      toast("保存失败", true);
    }
  };
  document.getElementById("promptSave").onclick = save;
  document.getElementById("promptReload").onclick = load;
  load();
}

function renderReview(host) {
  const review = state.issue?.review;
  if (!review) {
    host.innerHTML = emptyState("还没有审核报告", "有文章后会显示敏感性、爆款可能性与发布检查。");
    return;
  }
  const overall = review.overall || {};
  const topics = (review.topics || []).map((t) => `<tr>
      <td>${esc(t.rank)}</td>
      <td>${esc(t.title)}</td>
      <td><span class="badge ${badgeClass(t.sensitivity)}">${esc(t.sensitivity)}</span></td>
      <td>${num(t.viral)}</td>
      <td>${esc(t.verdict)}</td>
      <td>${esc((t.must_fix || []).join("；"))}</td>
    </tr>`).join("");
  const facts = (review.fact_checks || []).map((c) => `<tr>
      <td>${esc(c.item)}</td><td>${esc(c.source)}</td><td>${esc(c.status)}</td>
    </tr>`).join("");
  const images = (review.image_audit || []).map((im) => `<tr>
      <td>${esc(im.file)}</td><td>${esc(im.size)}</td><td>${esc(im.source)}</td>
      <td>${esc(im.license)}</td><td>${esc(im.risk)}</td>
      <td><span class="badge ${im.status === "可用" ? "green" : "amber"}">${esc(im.status)}</span></td>
    </tr>`).join("");
  const redLines = (review.red_lines || []).map((r) => `<li>${esc(r)}</li>`).join("");
  const checklist = (review.checklist || []).map((c) => `<li>${esc(c)}</li>`).join("");
  const notes = (overall.notes || []).map((n) => `<li>${esc(n)}</li>`).join("");

  host.innerHTML = `<div class="card">
    <div class="review-top">
      <div class="verdict ${overall.verdict === "可发" ? "ok" : ""}">${esc(overall.verdict || "待定")}</div>
      <div class="review-meta">
        <p>建议发布顺序：<b>${esc((overall.publish_order || []).join(" → "))}</b></p>
        <p>建议发布时间：<b>${esc(overall.best_time || "")}</b></p>
      </div>
    </div>
    ${notes ? `<ul class="review-notes">${notes}</ul>` : ""}
    <h3 class="sub">逐条结论</h3><div class="table-wrap"><table>
      <thead><tr><th>#</th><th>选题</th><th>敏感性</th><th>爆款分</th><th>结论</th><th>必改项</th></tr></thead>
      <tbody>${topics}</tbody></table></div>
    <h3 class="sub">事实核查</h3><div class="table-wrap"><table>
      <thead><tr><th>核查项</th><th>来源</th><th>状态</th></tr></thead><tbody>${facts}</tbody></table></div>
    <h3 class="sub">图片审核</h3><div class="table-wrap"><table>
      <thead><tr><th>文件/候选</th><th>尺寸</th><th>来源</th><th>版权</th><th>风险</th><th>状态</th></tr></thead>
      <tbody>${images}</tbody></table></div>
    ${redLines ? `<div class="risk-box red"><b>红线清单</b><ul>${redLines}</ul></div>` : ""}
    <h3 class="sub">发布前检查</h3><ul class="checklist">${checklist}</ul>
  </div>`;
}

function renderImages(host) {
  const topics = state.issue?.topics || [];
  const seen = new Set();
  const figures = [];
  topics.forEach((topic) => {
    (topic.images || []).forEach((img) => {
      if (seen.has(img.path)) return;
      seen.add(img.path);
      figures.push(`<figure>
        <img src="${esc((state.issue.media_base || "") + img.path)}" alt="${esc(img.caption || "")}" loading="lazy">
        <figcaption>${esc(img.caption || "")}<span>${esc(img.credit || "")} · ${esc(img.license || "")} · ${esc(img.status || "")}</span></figcaption>
      </figure>`);
    });
  });
  const search = state.issue?.image_search;
  const rows = search ? (search.results || []).map((r) => `<tr>
      <td>${esc(r.query)}</td><td>${esc(r.domain)}</td>
      <td><span class="badge ${badgeClass(r.risk)}">${esc(r.risk)}</span></td>
      <td>${esc(r.recommend)}</td>
      <td><a href="${esc(r.page_url || r.image_url || "#")}" target="_blank" rel="noopener">查看</a></td>
    </tr>`).join("") : "";
  const summary = search ? search.summary || {} : {};
  host.innerHTML = `<div class="card">
      <h2 style="font-family:'Songti SC',serif;margin:0 0 6px">本期图片</h2>
      <p class="angle">封面与数据图由辰午财经自制，可直接使用；新闻图片默认“需授权”，本期未采用。</p>
      <div class="images">${figures.join("")}</div>
    </div>
    ${search ? `<div class="card">
      <h3 class="sub" style="margin-top:0">图片检索记录</h3>
      <p class="angle">共 ${num(summary.total)} 张候选：低风险 ${num(summary.low_risk)} / 中风险 ${num(summary.medium_risk)} / 高风险 ${num(summary.high_risk)}。</p>
      <div class="table-wrap"><table>
        <thead><tr><th>检索词</th><th>来源域名</th><th>风险</th><th>建议</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>` : ""}`;
}

function renderLinks() {
  const paths = state.issue?.paths || {};
  const dash = $("#dashLink");
  const brief = $("#briefLink");
  const report = $("#reportLink");
  const md = $("#mdLink");
  if (paths.dashboard) {
    dash.href = paths.dashboard;
    dash.style.display = "";
  } else {
    dash.style.display = "none";
  }
  if (paths.topic_brief) {
    brief.href = paths.topic_brief;
    brief.style.display = "";
  } else {
    brief.style.display = "none";
  }
  if (paths.report_html) {
    report.href = paths.report_html;
    report.style.display = "";
  } else {
    report.style.display = "none";
  }
  if (paths.report_md) {
    md.href = paths.report_md;
    md.style.display = "";
  } else {
    md.style.display = "none";
  }
}

async function submitWrite(index, btn) {
  if (STATIC) { toast("这是公网静态快照，请在本机 Dashboard 操作", true); return; }
  const cluster = (state.candidates?.clusters || [])[index];
  if (!cluster) return;
  const title = cluster.lead_title || cluster.title || "";
  const rewrite = Boolean(writtenFor(title));
  state.writing[title] = true;
  if (btn) { btn.disabled = true; btn.textContent = "提交中…"; }
  try {
    const data = await api("/api/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: cluster.lead_title || cluster.title,
        topic: cluster.topic_name,
        heat: cluster.heat,
        sources: cluster.sources,
        items: (cluster.items || []).slice(0, 8),
        force: rewrite,
      }),
    });
    if (data.mode === "api" || data.mode === "existing") {
      if (data.mode === "existing") toast("已有同题文章，正在打开…");
      if (btn) btn.textContent = "写作中…";
      pollWrite(data.id, btn, title, "开始写作");
    } else {
      if (btn) btn.textContent = "已登记";
      toast(data.message || "已登记写作请求");
    }
  } catch (err) {
    delete state.writing[title];
    if (btn) { btn.disabled = false; btn.textContent = rewrite ? "重新写作" : "开始写作"; }
    toast("提交失败：" + err.message, true);
  }
}

async function submitTopicWrite(rank, btn) {
  if (STATIC) { toast("这是公网静态快照，请在本机 Dashboard 操作", true); return; }
  const topic = (state.issue?.topics || []).find((t) => Number(t.rank) === rank);
  if (!topic) return;
  const rewrite = Boolean(topic.article_url);
  const writtenTopic = writtenFor(topic.title);
  const nextVersion = writtenTopic ? (num(writtenTopic.version, 1) + 1) : (topic.article_url ? 2 : 1);
  if (btn) { btn.disabled = true; btn.textContent = "提交中…"; }
  try {
    const data = await api("/api/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: topic.title,
        topic: topic.kicker,
        heat: topic.score,
        sources: (topic.sources || []).map((s) => s.name),
        items: (topic.sources || []).map((s) => ({ title: s.name, url: s.url })),
        notes: "rewrite existing topic",
        force: Boolean(topic.article_url),
        base_version: topic.article_url ? 1 : 0,
      }),
    });
    if (data.mode === "api" || data.mode === "existing") {
      if (btn) btn.textContent = "写作中…";
      pollWrite(data.id, btn, topic.title, rewrite ? `重新写作 · 第${nextVersion}版` : "开始写作 · 第1版", topic.article_url ? topic.title : null);
    } else {
      if (btn) btn.textContent = "已登记";
      toast(data.message || "已登记写作请求");
    }
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = rewrite ? "重新写作" : "开始写作"; }
    toast("提交失败：" + err.message, true);
  }
}

async function waitWrite(id, timeout = 8 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    await new Promise((r) => setTimeout(r, 3000));
    const data = await api(`/api/write/status?id=${encodeURIComponent(id)}`);
    if (data.status === "written") return data;
    if (data.status === "error") throw new Error(data.error || "写作失败");
  }
  throw new Error("写作超时");
}

async function writeSelected(btn) {
  const title = [...state.selectedCandidates][0];
  if (!title) return;
  const cluster = (state.candidates?.clusters || []).find((c) =>
    (c.lead_title || c.title || "") === title
  );
  if (!cluster) { toast("选中的候选已不在当前候选池，请重新勾选", true); return; }
  if (btn) { btn.disabled = true; btn.textContent = "写稿中…"; }
  try {
    const resp = await api("/api/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        topic: cluster.topic_name,
        heat: cluster.heat,
        sources: cluster.sources,
        items: (cluster.items || []).slice(0, 8),
        force: true,
        notes: "radar-selected",
      }),
    });
    const result = await waitWrite(resp.id);
    const existing = (state.issue?.topics || []).find((t) => t.title === title);
    const body = { id: resp.id };
    if (existing) body.replace_title = title;
    const pub = await api("/api/topic/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    state.selectedCandidates.delete(title);
    await openIssue(pub.date, pub.slot);
    state.tab = "radar";
    renderTabs();
    renderContent();
    showArticle(result.title || title, result.article_md || "");
    toast(existing ? "已替换雷达中的这篇" : "已写入选题雷达");
  } catch (err) {
    toast("写稿失败：" + err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "写选中选题"; }
  }
}

async function pollWrite(id, btn, title, idleLabel, replaceTitle = null) {
  const started = Date.now();
  while (Date.now() - started < 8 * 60 * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
    let data;
    try {
      data = await api(`/api/write/status?id=${encodeURIComponent(id)}`);
    } catch (err) {
      continue;
    }
    if (data.status === "written") {
      delete state.writing[title];
      const version = num(data.version, 1);
      state.writtenByTitle[title] = { id, title, status: "written", version, chars: (data.article_md || "").length };
      if (btn) {
        btn.textContent = `重新写作 · 第${version + 1}版`;
        btn.disabled = false;
      }
      if (replaceTitle) {
        try {
          const pub = await api("/api/topic/publish", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, replace_title: replaceTitle }),
          });
          await openIssue(pub.date, pub.slot);
          state.tab = "radar";
          renderTabs();
          renderContent();
          toast("已替换雷达中的这一篇");
        } catch (err) {
          toast("写完了，但替换雷达失败：" + err.message, true);
        }
      }
      showArticle(data.title || title, data.article_md || "");
      loadVersions();
      return;
    }
    if (data.status === "error") {
      delete state.writing[title];
      if (btn) { btn.disabled = false; btn.textContent = idleLabel; }
      toast("写作失败：" + (data.error || "未知错误"), true);
      return;
    }
  }
  delete state.writing[title];
  if (btn) { btn.disabled = false; btn.textContent = idleLabel; }
  toast("写作超时，请查看 output/write_queue 日志", true);
}

function showArticle(title, markdown) {
  const modal = document.getElementById("articleModal");
  if (!modal) return;
  const titleEl = document.getElementById("articleModalTitle");
  const body = document.getElementById("articleModalBody");
  if (titleEl) titleEl.textContent = title || "";
  if (body) {
    body.innerHTML = "";
    const blocks = (markdown || "").split(/\n{2,}/);
    for (const raw of blocks) {
      const text = raw.trim();
      if (!text) continue;
      const lines = text.split("\n");
      const first = lines[0];
      const hm = first.match(/^(#{1,3})\s+(.*)$/);
      if (hm && lines.length === 1) {
        const h = document.createElement("h3");
        h.textContent = hm[2];
        body.appendChild(h);
      } else {
        const p = document.createElement("p");
        p.textContent = text;
        body.appendChild(p);
      }
    }
  }
  modal.hidden = false;
  document.body.classList.add("modal-open");
}

function hideArticle() {
  const modal = document.getElementById("articleModal");
  if (modal) modal.hidden = true;
  document.body.classList.remove("modal-open");
}

/* ------------------------------------------------------------ actions */
async function scanNow() {
  if (state.scanBusy) return;
  state.scanBusy = true;
  const btn = $("#scanBtn");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "扫描中…";
  try {
    const data = await api("/api/scan", { method: "POST" });
    const stats = data.stats || {};
    toast(`扫描完成：${num(stats.raw_items)} 条原始 / ${num(stats.clusters)} 个集群`);
    await loadCandidates();
    state.tab = "candidates";
    renderTabs();
    renderContent();
    await loadStatus();
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.scanBusy = false;
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function refreshAll() {
  const current = state.issue?.meta;
  await loadStatus(true);
  await loadIssues();
  if (current) {
    try {
      state.issue = await api(`/api/issue?date=${encodeURIComponent(current.date)}&slot=${encodeURIComponent(current.slot)}`);
      render();
    } catch (err) {
      toast(err.message, true);
    }
  } else if (state.issues.length) {
    await openIssue(state.issues[0].date, state.issues[0].slot);
  }
  toast("已刷新");
}


document.addEventListener("click", (event) => {
  if (event.target.closest("#articleModalClose")) { hideArticle(); return; }
  if (event.target.id === "articleModal") { hideArticle(); return; }
  if (event.target.closest("#articleCopy")) {
    const body = document.getElementById("articleModalBody");
    if (!body) return;
    const text = body.innerText || body.textContent || "";
    navigator.clipboard?.writeText(text).then(
      () => toast("正文已复制"),
      () => toast("复制失败，请手动选择", true)
    );
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideArticle();
});
