/* PLATYPUS OS — interface logic */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const HISTORY_KEY = "platypus.history.v2";
  const THEME_KEY = "platypus.theme";
  const PANEL_KEY = "platypus.panels.v1";
  const SIDEBAR_KEY = "platypus.sidebar.v1";
  const PANEL_DEFAULTS = { load: true, library: true, notes: false, quest: false, spells: false };

  const els = {
    thread: $("thread"),
    suggestions: $("suggestions"),
    form: $("form"),
    question: $("question"),
    send: $("send"),
    file: $("file"),
    dropzone: $("dropzone"),
    dropOverlay: $("dropOverlay"),
    apiPill: $("apiPill"),
    apiLabel: $("apiLabel"),
    docList: $("docList"),
    libCount: $("libCount"),
    libEmpty: $("libEmpty"),
    notesPanel: $("notesPanel"),
    briefing: $("briefing"),
    chapterList: $("chapterList"),
    docBadge: $("docBadge"),
    topSub: $("topSub"),
    progress: $("uploadProgress"),
    progressFill: $("uploadFill"),
    sampleBtn: $("sampleBtn"),
    themeBtn: $("themeBtn"),
    helpBtn: $("helpBtn"),
    sidebar: $("sidebar"),
    scrim: $("scrim"),
    menuBtn: $("menuBtn"),
    sidebarClose: $("sidebarClose"),
    sidebarCollapse: $("sidebarCollapse"),
    inspector: $("inspector"),
    inspectorBody: $("inspectorBody"),
    inspectorBtn: $("inspectBtn"),
    inspectorClose: $("inspectorClose"),
    newChatBtn: $("newChatBtn"),
    exportBtn: $("exportBtn"),
    toasts: $("toasts"),
    brandAvatar: $("brandAvatar"),
    fxLayer: $("fxLayer"),
    levelBadge: $("levelBadge"),
    xpFill: $("xpFill"),
    statDocs: $("statDocs"),
    statChunks: $("statChunks"),
    statPages: $("statPages"),
    loadPreview: $("loadPreview"),
    libPreview: $("libPreview"),
    notesPreview: $("notesPreview"),
    questPreview: $("questPreview"),
    questList: $("questList"),
    questCount: $("questCount"),
    uploadStage: $("uploadStage"),
    turnCount: $("turnCount"),
    sessionLabel: $("sessionLabel"),
  };
  const panels = [...document.querySelectorAll(".sidebar details.panel[data-panel]")];
  const app = document.querySelector(".app");
  const compactLayout = () => window.matchMedia("(max-width: 900px)").matches;

  // 16x16 pixel platypus. Dots are transparent; every other cell is a rect.
  const PIXEL_MAP = [
    "................",
    "................",
    "......KKKK......",
    "....KLLLLKK.....",
    "...KLWLLLLLKK...",
    "..KLELLLLLLLLK..",
    ".KWLLLLLLLLLLK..",
    ".KWWLLLLLLLLLK..",
    ".KWWWLLLLLLLLK..",
    "..KWWLLLLLLLLK..",
    "..KLLLLLLLLKKT..",
    "...KLLLLLLLKKTT.",
    "....KLLLLLLKTTT.",
    ".....KDDLLKTT...",
    "......KDDDKT....",
    ".......KKK......",
  ];
  const PIXEL_COLORS = {
    K: "#162028", B: "#c9844a", L: "#e8b86d", D: "#8b5a32",
    W: "#f3d09a", E: "#101820", T: "#7a4d2b",
  };

  function pixelSvg(size = 32) {
    let rects = "";
    PIXEL_MAP.forEach((row, y) => {
      [...row].forEach((cell, x) => {
        const fill = PIXEL_COLORS[cell];
        if (fill) {
          const cls = cell === "E" ? ' class="pixel-eye"' : "";
          rects += `<rect${cls} x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>`;
        }
      });
    });
    return `<svg viewBox="0 0 16 16" width="${size}" height="${size}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
  }

  function loadJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value && typeof value === "object" ? value : fallback;
    } catch {
      return fallback;
    }
  }

  const state = {
    docs: [],
    active: null,
    history: loadJSON(HISTORY_KEY, {}),
    theme: localStorage.getItem(THEME_KEY) || "night",
    streaming: false,
    controller: null,
    inspectorOpen: false,
    sidebarOpen: false,
    sidebarCollapsed: localStorage.getItem(SIDEBAR_KEY) === "collapsed",
    lastSources: [],
    pendingDelete: null,
    questDone: null,
    booting: true,
    freshPage: false,
    wiping: false,
  };

  const uid = () => Math.random().toString(36).slice(2, 10);
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const escapeHtml = (text) =>
    String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function formatRich(text) {
    let out = escapeHtml(text);
    out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\((p(?:age)?\.?\s*\d+(?:\s*[-–]\s*\d+)?(?:,\s*\d+)*)\)/gi, '<span class="cite">$1</span>');
    out = out.replace(/\[(p\.?\s*\d+)\]/gi, '<span class="cite">$1</span>');
    return out.replace(/\n/g, "<br>");
  }

  function timeLabel(ts) {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function toast(message, kind = "") {
    const node = document.createElement("div");
    node.className = `toast ${kind}`.trim();
    node.textContent = message;
    els.toasts.appendChild(node);
    window.setTimeout(() => node.remove(), 4600);
  }

  function saveHistory() {
    try {
      const trimmed = {};
      Object.entries(state.history).forEach(([key, messages]) => {
        trimmed[key] = messages.slice(-60);
      });
      localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
    } catch {
      /* Storage can be disabled; chat still works in memory. */
    }
  }

  function activeDoc() {
    return state.docs.find((doc) => doc.id === state.active) || null;
  }

  function savePanels() {
    const open = {};
    panels.forEach((panel) => {
      const key = panel.dataset.panel;
      if (key) open[key] = panel.open;
    });
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(open));
    } catch {
      /* Panel state is optional; the sidebar still works without storage. */
    }
  }

  function restorePanels() {
    const saved = loadJSON(PANEL_KEY, {});
    panels.forEach((panel) => {
      const key = panel.dataset.panel;
      panel.open = key in saved ? Boolean(saved[key]) : Boolean(PANEL_DEFAULTS[key]);
    });
    panels.forEach((panel) => panel.addEventListener("toggle", savePanels));
  }

  function updatePanelPreviews() {
    const doc = activeDoc();
    els.loadPreview.textContent = doc ? "Add or replace a PDF" : "Drop or choose a PDF";
    els.libPreview.textContent = state.docs.length ? `${state.docs.length} in chest` : "No documents";
    els.notesPreview.textContent = doc ? `${doc.pages || 0} pages mapped` : "No active document";
    els.questPreview.textContent = els.questCount.textContent === "3/3"
      ? "Quest complete"
      : `${els.questCount.textContent} complete`;
  }

  function scrollToBottom() {
    els.thread.scrollTop = els.thread.scrollHeight;
  }

  function updateStats() {
    const chunks = state.docs.reduce((sum, doc) => sum + (doc.chunks || 0), 0);
    const pages = state.docs.reduce((sum, doc) => sum + (doc.pages || 0), 0);
    els.statDocs.textContent = String(state.docs.length).padStart(2, "0");
    els.statChunks.textContent = String(chunks).padStart(3, "0");
    els.statPages.textContent = String(pages).padStart(3, "0");
  }

  function updateSession() {
    const messages = state.history[state.active] || [];
    const turns = messages.filter((message) => message.role === "bot" && message.question).length;
    els.turnCount.textContent = String(turns).padStart(2, "0");
    els.sessionLabel.textContent = state.streaming ? "LIVE" : turns ? "ACTIVE" : state.freshPage ? "FRESH" : "IDLE";
  }

  function updateQuests() {
    const doc = activeDoc();
    updateSession();
    const asked = Boolean(doc && (state.history[doc.id] || []).some(
      (message) => message.role === "bot" && message.question
    ));
    const flags = [Boolean(doc), Boolean(doc && doc.chunks), asked];
    els.questList.querySelectorAll("li").forEach((item, index) => {
      item.classList.toggle("done", flags[index]);
    });
    const done = flags.filter(Boolean).length;
    const previous = state.questDone;
    state.questDone = done;
    els.questCount.textContent = `${done}/3`;
    els.levelBadge.textContent = `LV ${String(1 + done).padStart(2, "0")}`;
    els.xpFill.style.width = `${22 + done * 26}%`;
    updatePanelPreviews();

    if (!state.booting && previous !== null && done > previous) {
      const label = done === 3 ? "QUEST COMPLETE — DOCUMENT MASTERED!" : `ACHIEVEMENT UNLOCKED · ${done}/3`;
      toast(label, "success");
    }
  }

  function setStage(label, percent) {
    els.progress.hidden = false;
    els.progressFill.style.width = `${percent}%`;
    els.uploadStage.textContent = label;
  }

  function resetStage() {
    els.progress.hidden = true;
    els.progressFill.style.width = "12%";
    els.uploadStage.textContent = "IDLE";
  }

  function sparkleBurst(anchor, count = 12) {
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    for (let i = 0; i < count; i += 1) {
      const bit = document.createElement("i");
      bit.className = "fx-bit";
      bit.style.left = `${cx}px`;
      bit.style.top = `${cy}px`;
      bit.style.background = i % 3 === 0 ? "var(--accent-2)" : "var(--accent)";
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const distance = 28 + Math.random() * 48;
      bit.style.setProperty("--dx", `${Math.cos(angle) * distance}px`);
      bit.style.setProperty("--dy", `${Math.sin(angle) * distance}px`);
      els.fxLayer.appendChild(bit);
      window.setTimeout(() => bit.remove(), 700);
    }
  }

  // ------------------------------------------------------------------ views

  function applyTheme(theme) {
    const target = theme === "day" ? "day" : "night";
    if (target !== state.theme) {
      document.documentElement.classList.add("theme-shift");
      window.setTimeout(() => document.documentElement.classList.remove("theme-shift"), 450);
    }
    state.theme = target;
    document.documentElement.dataset.theme = state.theme;
    els.themeBtn.textContent = state.theme === "day" ? "☾ NIGHT MODE" : "☀ DAY MODE";
    localStorage.setItem(THEME_KEY, state.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", state.theme === "day" ? "#f2e8d2" : "#0b1016");
  }

  function showEmpty(doc, fresh = false) {
    const heading = fresh
      ? "FRESH PAGE."
      : doc
        ? "READY WHEN YOU ARE."
        : "DROP A PDF.";
    const copy = fresh
      ? `Chat saved. <strong>${escapeHtml(doc ? doc.filename : "The document")}</strong> is still equipped.`
      : doc
        ? `Ask about <strong>${escapeHtml(doc.filename)}</strong>.`
        : "Add a PDF, then ask anything inside it.";
    const hint = "TYPE BELOW";
    els.thread.innerHTML = `
      <div class="empty-state${fresh ? " fresh" : ""}">
        <span class="empty-avatar">${pixelSvg(88)}</span>
        <h2>${heading}</h2>
        <p>${copy}</p>
        <span class="empty-kbd">${hint}</span>
      </div>`;
  }

  function sourceChips(sources) {
    const wrap = document.createElement("div");
    wrap.className = "sources";
    const pages = [...new Set((sources || []).map((s) => Number(s.page)).filter(Boolean))];
    pages.forEach((page) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = `P. ${page}`;
      chip.title = "Open the passages from this page";
      chip.addEventListener("click", () => {
        renderInspector((sources || []).filter((s) => Number(s.page) === page));
        toggleInspector(true);
      });
      wrap.appendChild(chip);
    });
    return wrap;
  }

  function messageActions(message) {
    const wrap = document.createElement("div");
    wrap.className = "actions";

    const make = (label, title, handler) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mini-btn";
      button.textContent = label;
      button.title = title;
      button.addEventListener("click", handler);
      return button;
    };

    wrap.appendChild(
      make("⧉ COPY", "Copy answer", () => {
        copyText(message.text).then(
          () => toast("Answer copied to clipboard."),
          () => toast("Clipboard not available.", "error")
        );
      })
    );
    wrap.appendChild(make("↻ RETRY", "Generate this answer again", () => regenerate()));
    return wrap;
  }

  function buildMessage(message) {
    const wrap = document.createElement("div");
    wrap.className = `message ${message.role}`;
    wrap.dataset.id = message.id;

    const avatar = document.createElement("div");
    avatar.className = `message-avatar ${message.role === "user" ? "you" : ""}`;
    avatar.innerHTML = message.role === "user" ? "YOU" : pixelSvg(26);

    const content = document.createElement("div");
    content.className = "message-content";

    const meta = document.createElement("div");
    meta.className = "message-meta";
    const label = document.createElement("b");
    label.textContent = message.role === "user" ? "PLAYER" : "PLATYPUS";
    const time = document.createElement("span");
    time.textContent = timeLabel(message.ts);
    meta.append(label, time);

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (message.streaming) bubble.classList.add("streaming");

    const body = document.createElement("div");
    body.className = "message-text";
    body.innerHTML = formatRich(message.text || "");
    bubble.appendChild(body);

    if (message.sources && message.sources.length && !message.streaming) {
      bubble.appendChild(sourceChips(message.sources));
    }
    if (message.streaming && !message.text) {
      body.innerHTML = '<span class="thinking">SEARCHING THE DOCUMENT…</span>';
    }

    content.append(meta, bubble);
    if (message.role === "bot" && !message.streaming) {
      content.appendChild(messageActions(message));
    }
    wrap.append(avatar, content);
    return wrap;
  }

  function pushMessage(message) {
    const list = state.history[state.active] || (state.history[state.active] = []);
    list.push(message);
    saveHistory();
    const empty = els.thread.querySelector(".empty-state");
    if (empty) empty.remove();
    els.thread.appendChild(buildMessage(message));
    scrollToBottom();
  }

  function renderHistory() {
    const messages = state.history[state.active] || [];
    els.thread.replaceChildren();
    if (!messages.length) {
      showEmpty(activeDoc(), state.freshPage);
      updateSession();
      return;
    }
    messages.forEach((message) => els.thread.appendChild(buildMessage(message)));
    scrollToBottom();
  }

  function renderSuggestions(items) {
    els.suggestions.replaceChildren();
    if (!items || !items.length || !state.active) {
      els.suggestions.hidden = true;
      return;
    }
    items.slice(0, 3).forEach((text, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "suggestion";
      button.style.setProperty("--i", String(index));
      button.textContent = text;
      button.addEventListener("click", () => ask(text));
      els.suggestions.appendChild(button);
    });
    els.suggestions.hidden = false;
  }

  function renderDocs() {
    els.docList.replaceChildren();
    els.libCount.textContent = String(state.docs.length);
    els.libEmpty.hidden = state.docs.length > 0;
    updateStats();

    state.docs.forEach((doc, index) => {
      const card = document.createElement("div");
      card.className = `doc-card${doc.id === state.active ? " active" : ""}`;
      card.style.setProperty("--i", String(index));
      card.tabIndex = 0;
      card.title = doc.filename;

      const icon = document.createElement("span");
      icon.className = "doc-icon";
      icon.textContent = "PDF";

      const info = document.createElement("span");
      info.className = "doc-info";
      const name = document.createElement("span");
      name.className = "doc-name";
      name.textContent = doc.filename;
      const meta = document.createElement("span");
      meta.className = "doc-meta";
      meta.textContent = `${doc.pages}p · ${doc.chunks} chunks${doc.source === "sample" ? " · sample" : ""}`;
      info.append(name, meta);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "doc-delete";
      remove.textContent = "×";
      remove.title = "Remove document";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        if (state.pendingDelete !== doc.id) {
          state.pendingDelete = doc.id;
          remove.classList.add("confirm");
          remove.textContent = "?";
          toast("Click the × again to remove this document.", "info");
          window.setTimeout(() => {
            if (state.pendingDelete === doc.id) {
              state.pendingDelete = null;
              renderDocs();
            }
          }, 3500);
          return;
        }
        state.pendingDelete = null;
        removeDocument(doc.id);
      });

      const activate = () => {
        if (doc.id === state.active) return;
        activateDocument(doc.id);
      };
      card.addEventListener("click", activate);
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      });

      card.append(icon, info, remove);
      els.docList.appendChild(card);
    });
    updatePanelPreviews();
  }

  function renderNotes(doc) {
    if (!doc) {
      els.notesPanel.hidden = true;
      updatePanelPreviews();
      return;
    }
    els.notesPanel.hidden = false;
    els.briefing.textContent = doc.briefing || "No preview available for this document.";
    els.chapterList.replaceChildren();
    (doc.outline || []).slice(0, 8).forEach((heading) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chapter";
      button.textContent = heading.title;
      const page = document.createElement("small");
      page.textContent = `p.${heading.page}`;
      button.appendChild(page);
      button.addEventListener("click", () => ask(`What does the document say about ${heading.title}?`));
      els.chapterList.appendChild(button);
    });
    updatePanelPreviews();
  }

  function setActiveLocal(doc) {
    state.active = doc ? doc.id : null;
    state.freshPage = false;
    if (doc) {
      els.docBadge.classList.add("loaded");
      els.docBadge.innerHTML = "";
      const dot = document.createElement("i");
      dot.className = "pixel-dot";
      els.docBadge.append(dot, document.createTextNode(` ${doc.filename}`));
      els.topSub.textContent = `${doc.pages} pages · ${doc.chunks} passages`;
      renderNotes(doc);
      renderSuggestions(doc.suggestions || []);
    } else {
      els.docBadge.classList.remove("loaded");
      els.docBadge.innerHTML = "";
      const dot = document.createElement("i");
      dot.className = "pixel-dot";
      els.docBadge.append(dot, document.createTextNode(" NO DOCUMENT"));
      els.topSub.textContent = "Grounded answers with page citations.";
      els.notesPanel.hidden = true;
      renderSuggestions([]);
    }
    renderDocs();
    renderHistory();
    renderInspector([]);
    updateQuests();
  }

  function renderInspector(sources) {
    state.lastSources = sources || [];
    els.inspectorBody.replaceChildren();
    if (!state.lastSources.length) {
      els.inspectorBody.innerHTML = `
        <div class="chest-empty">
          <span class="chest-icon" aria-hidden="true">▥</span>
          <strong>NO LOOT YET</strong>
          <p>Ask a question. The passages used to build the answer will appear here.</p>
        </div>`;
      return;
    }
    state.lastSources.forEach((source, index) => {
      const card = document.createElement("div");
      card.className = "source-card";
      card.style.setProperty("--i", String(index));

      const top = document.createElement("div");
      top.className = "source-top";
      const tag = document.createElement("span");
      tag.className = "page-tag";
      tag.textContent = `PAGE ${source.page ?? "?"}`;
      const match = document.createElement("span");
      match.className = "match-tag";
      const strength = Math.min(99, Math.max(8, Math.round((source.score || 0) * 100)));
      match.textContent = `${strength}% MATCH`;
      top.append(tag, match);

      const text = document.createElement("p");
      text.className = "source-text";
      text.textContent = source.text || "";

      const bar = document.createElement("div");
      bar.className = "match-bar";
      const fill = document.createElement("span");
      fill.style.width = `${strength}%`;
      bar.appendChild(fill);

      const follow = document.createElement("button");
      follow.type = "button";
      follow.className = "source-ask";
      follow.textContent = "ASK ABOUT THIS PASSAGE →";
      follow.addEventListener("click", () => {
        const seed = (source.text || "").split(/\s+/).slice(0, 6).join(" ");
        els.question.value = `Tell me more about page ${source.page}: ${seed}…`;
        els.question.focus();
        els.question.dispatchEvent(new Event("input"));
        toggleInspector(false);
      });

      card.append(top, text, bar, follow);
      els.inspectorBody.appendChild(card);
    });
  }

  function toggleInspector(force) {
    state.inspectorOpen = typeof force === "boolean" ? force : !state.inspectorOpen;
    els.inspector.classList.toggle("open", state.inspectorOpen);
    els.inspector.setAttribute("aria-hidden", String(!state.inspectorOpen));
  }

  function updateSidebarControls() {
    const compact = compactLayout();
    const visible = compact ? state.sidebarOpen : !state.sidebarCollapsed;
    const label = compact
      ? (visible ? "Close menu" : "Open menu")
      : (visible ? "Collapse sidebar" : "Reopen sidebar");
    els.menuBtn.setAttribute("aria-expanded", String(visible));
    els.menuBtn.setAttribute("aria-label", label);
    els.menuBtn.title = label;
    els.menuBtn.classList.toggle("reopen", !visible);
    els.sidebarCollapse.setAttribute("title", "Collapse sidebar");
  }

  function applySidebarCollapsed(collapsed = state.sidebarCollapsed, persist = true) {
    state.sidebarCollapsed = Boolean(collapsed);
    app.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
    updateSidebarControls();
    if (persist) {
      try {
        localStorage.setItem(SIDEBAR_KEY, state.sidebarCollapsed ? "collapsed" : "open");
      } catch {
        /* Collapse state is optional; the layout still works. */
      }
    }
  }

  function toggleSidebarFromControl() {
    if (compactLayout()) toggleSidebar(!state.sidebarOpen);
    else applySidebarCollapsed(!state.sidebarCollapsed);
  }

  function toggleSidebar(force) {
    state.sidebarOpen = typeof force === "boolean" ? force : !state.sidebarOpen;
    els.sidebar.classList.toggle("open", state.sidebarOpen);
    els.scrim.hidden = !state.sidebarOpen;
    updateSidebarControls();
  }

  // -------------------------------------------------------------- server IO

  async function refreshStatus() {
    const response = await fetch("/api/status");
    if (!response.ok) throw new Error("Status request failed.");
    const data = await response.json();
    state.docs = data.documents || [];

    const ready = Boolean(data.llm_ready);
    els.apiPill.classList.toggle("ready", ready);
    els.apiPill.classList.toggle("missing", !ready);
    els.apiLabel.textContent = ready
      ? `LLM ONLINE · ${data.llm_model || "READY"}`
      : "OFFLINE MODE · RETRIEVAL ONLY";

    const doc = data.document;
    if ((doc && doc.id) !== state.active) {
      setActiveLocal(doc);
    } else {
      renderDocs();
      renderNotes(doc);
      renderSuggestions(doc ? doc.suggestions || [] : []);
      updateQuests();
    }
    updateStats();
    state.booting = false;
  }

  async function activateDocument(id) {
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/activate`, {
        method: "POST",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not switch document.");
      await refreshStatus();
      toast(`Loaded ${data.document.filename}.`);
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function removeDocument(id) {
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not remove document.");
      state.docs = data.documents || [];
      delete state.history[id];
      saveHistory();
      await refreshStatus();
      toast("Document removed from the chest.");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function applyIndexed(data, message) {
    if (!state.history[data.id]) state.history[data.id] = [];
    saveHistory();
    await refreshStatus();
    toast(typeof message === "function" ? message(data) : message);
  }

  async function uploadFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      toast("Only PDF files can be indexed.", "error");
      return;
    }

    setStage("READING", 18);
    els.sampleBtn.disabled = true;

    try {
      const body = new FormData();
      body.append("file", file);
      setStage("INDEXING", 55);
      const response = await fetch("/api/upload", { method: "POST", body });
      setStage("READY", 100);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Upload failed.");

      await applyIndexed(
        data,
        (info) => info.reused
          ? "Already indexed — loaded from the chest."
          : `Indexed ${info.chunks} passages from ${info.pages} pages.`
      );
    } catch (error) {
      toast(error.message, "error");
    } finally {
      window.setTimeout(resetStage, 700);
      els.sampleBtn.disabled = false;
      els.file.value = "";
    }
  }

  async function loadSample() {
    els.sampleBtn.disabled = true;
    setStage("UNPACKING", 60);
    try {
      const response = await fetch("/api/sample", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not load the sample.");
      setStage("READY", 100);
      await applyIndexed(data, "Sample field guide loaded. Try a suggested question!");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      els.sampleBtn.disabled = false;
      window.setTimeout(resetStage, 700);
    }
  }

  // --------------------------------------------------------------- questioning

  function setBusy(busy) {
    state.streaming = busy;
    els.send.disabled = busy;
    els.send.querySelector("span").textContent = busy ? "..." : "ASK";
    updateSession();
  }

  async function readSSE(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, split).replace(/\r/g, "");
        buffer = buffer.slice(split + 2);
        let event = "message";
        let data = "";
        raw.split("\n").forEach((line) => {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        });
        if (data) {
          try {
            onEvent(event, JSON.parse(data));
          } catch {
            /* Ignore malformed events; the next one may still be valid. */
          }
        }
      }
    }
  }

  function finalizeMessage(message, node) {
    message.streaming = false;
    message.done = true;
    const bubble = node.querySelector(".bubble");
    const body = node.querySelector(".message-text");
    if (bubble) bubble.classList.remove("streaming");
    if (body) body.innerHTML = formatRich(message.text || "");
    if (bubble && message.sources && message.sources.length && !bubble.querySelector(".sources")) {
      bubble.appendChild(sourceChips(message.sources));
    }
    const content = node.querySelector(".message-content");
    if (content && !content.querySelector(".actions")) {
      content.appendChild(messageActions(message));
    }
    node.classList.add("just-answered");
    window.setTimeout(() => node.classList.remove("just-answered"), 700);
    saveHistory();
    scrollToBottom();
  }

  async function fallbackAnswer(question, message, node, docId) {
    const response = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, doc_id: docId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Could not answer that.");
    message.text = data.answer || "";
    message.sources = data.sources || [];
    renderInspector(message.sources);
    renderSuggestions(data.followups || []);
    finalizeMessage(message, node);
  }

  async function ask(question, options = {}) {
    const text = String(question || "").trim();
    if (!text || state.streaming) return;
    if (!state.active) {
      toast("Load a PDF before asking a question.", "error");
      return;
    }
    const askedDoc = state.active;
    state.freshPage = false;
    updateSession();

    if (options.addUser !== false) {
      pushMessage({ id: uid(), role: "user", text, ts: Date.now(), done: true });
    }

    const message = {
      id: uid(),
      role: "bot",
      text: "",
      sources: [],
      ts: Date.now(),
      streaming: true,
      question: text,
    };
    pushMessage(message);
    updateQuests();
    const node = els.thread.querySelector(`[data-id="${message.id}"]`);
    els.question.value = "";
    els.question.style.height = "auto";
    setBusy(true);
    state.controller = new AbortController();

    let receivedDelta = false;
    try {
      const response = await fetch("/api/ask/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, doc_id: askedDoc }),
        signal: state.controller.signal,
      });
      if (!response.ok || !response.body) throw new Error("Stream unavailable.");

      await readSSE(response, (event, payload) => {
        if (event === "meta") {
          message.sources = payload.sources || [];
          renderInspector(message.sources);
          renderSuggestions(payload.followups || []);
        } else if (event === "delta") {
          receivedDelta = true;
          message.text += payload.text || "";
          const body = node?.querySelector(".message-text");
          if (body) body.textContent = message.text;
        } else if (event === "done") {
          finalizeMessage(message, node);
        } else if (event === "error") {
          throw new Error(payload.detail || "The answer stream failed.");
        }
      });
      if (message.streaming) finalizeMessage(message, node);
    } catch (error) {
      if (error.name === "AbortError") {
        if (!message.text) message.text = "Answer stopped.";
        finalizeMessage(message, node);
      } else if (!receivedDelta) {
        try {
          await fallbackAnswer(text, message, node, askedDoc);
        } catch (fallbackError) {
          message.text = fallbackError.message || "Could not answer that.";
          finalizeMessage(message, node);
        }
      } else {
        message.text += "\n\n[Answer stream interrupted.]";
        finalizeMessage(message, node);
      }
    } finally {
      state.controller = null;
      setBusy(false);
      els.question.focus();
    }
  }

  function regenerate() {
    const messages = state.history[state.active] || [];
    let index = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "bot" && messages[i].question) {
        index = i;
        break;
      }
    }
    if (index < 0) return;
    const question = messages[index].question;
    messages.splice(index, 1);
    saveHistory();
    renderHistory();
    ask(question, { addUser: false });
  }

  async function newChat() {
    if (state.wiping) return;
    state.wiping = true;

    try {
      if (state.controller) state.controller.abort();
      await wait(80); // let an in-flight stream finalize

      const saved = exportChat({ silent: true });
      if (state.active) state.history[state.active] = [];
      state.freshPage = true;
      saveHistory();
      els.thread.classList.add("page-wipe");

      await wait(260);
      renderHistory();
      updateQuests();
      const doc = activeDoc();
      renderSuggestions(doc ? doc.suggestions || [] : []);
      renderInspector([]);
      els.thread.classList.remove("page-wipe");
      sparkleBurst(els.newChatBtn, 14);
      toast(saved ? "Chat saved to downloads. Fresh page loaded." : "Fresh page loaded.");
      els.question.focus();
    } finally {
      state.wiping = false;
    }
  }

  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  }

  function exportChat({ silent = false } = {}) {
    const doc = activeDoc();
    const messages = state.history[state.active] || [];
    if (!messages.length) {
      if (!silent) toast("Nothing to export yet.", "info");
      return false;
    }

    const now = new Date();
    const lines = [
      `PLATYPUS // CHAT EXPORT`,
      `Document: ${doc ? doc.filename : "none"}`,
      `Session turns: ${messages.filter((message) => message.role === "bot" && message.question).length}`,
      `Exported: ${now.toLocaleString()}`,
      "=".repeat(48),
      "",
    ];
    messages.forEach((message) => {
      lines.push(`[${message.role === "user" ? "YOU" : "PLATYPUS"}] ${timeLabel(message.ts)}`);
      lines.push(message.text || "");
      if (message.sources?.length) {
        const pages = [...new Set(message.sources.map((s) => s.page).filter(Boolean))];
        lines.push(`Sources: ${pages.map((p) => `p. ${p}`).join(", ")}`);
      }
      lines.push("");
    });

    const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safeName = (doc ? doc.filename : "document")
      .replace(/\.pdf$/i, "")
      .replace(/[^a-z0-9 _-]/gi, "_")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40) || "document";
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `platypus-chat-${safeName}-${stamp}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (!silent) toast("Chat exported as a text file.");
    return true;
  }

  // ------------------------------------------------------------------ events

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(els.question.value);
  });

  els.question.addEventListener("input", () => {
    els.question.style.height = "auto";
    els.question.style.height = `${Math.min(els.question.scrollHeight, 160)}px`;
  });

  els.question.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      els.form.requestSubmit();
    }
  });

  els.dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      els.file.click();
    }
  });
  els.file.addEventListener("change", () => uploadFile(els.file.files[0]));
  els.sampleBtn.addEventListener("click", loadSample);

  let dragDepth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    els.dropOverlay.hidden = false;
  });
  window.addEventListener("dragover", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) els.dropOverlay.hidden = true;
  });
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    els.dropOverlay.hidden = true;
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadFile(file);
  });

  els.themeBtn.addEventListener("click", () => applyTheme(state.theme === "day" ? "night" : "day"));
  els.helpBtn.addEventListener("click", () =>
    toast("CTRL/⌘+B sidebar · CTRL/⌘+K focus input · CTRL/⌘+N new chat · ESC close panels", "info")
  );
  els.inspectorBtn.addEventListener("click", () => toggleInspector());
  els.inspectorClose.addEventListener("click", () => toggleInspector(false));
  els.newChatBtn.addEventListener("click", newChat);
  els.exportBtn.addEventListener("click", () => exportChat());
  document.querySelectorAll(".spell-btn").forEach((button) => {
    button.addEventListener("click", () => {
      const prompt = button.dataset.prompt;
      if (!prompt) return;
      if (!state.active) {
        toast("Load a PDF before casting a spell.", "error");
        return;
      }
      ask(prompt);
      toggleSidebar(false);
    });
  });
  els.menuBtn.addEventListener("click", toggleSidebarFromControl);
  els.sidebarCollapse.addEventListener("click", () => applySidebarCollapsed(true));
  els.sidebarClose.addEventListener("click", () => toggleSidebar(false));
  els.scrim.addEventListener("click", () => toggleSidebar(false));
  window.addEventListener("resize", () => {
    if (!compactLayout() && state.sidebarOpen) toggleSidebar(false);
    updateSidebarControls();
  });

  window.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "k") {
      event.preventDefault();
      els.question.focus();
      els.question.select();
    } else if (mod && event.key.toLowerCase() === "n") {
      event.preventDefault();
      newChat();
    } else if (mod && event.key.toLowerCase() === "b") {
      event.preventDefault();
      toggleSidebarFromControl();
    } else if (event.key === "Escape") {
      toggleInspector(false);
      toggleSidebar(false);
    }
  });

  // -------------------------------------------------------------------- init

  applyTheme(state.theme);
  restorePanels();
  applySidebarCollapsed(state.sidebarCollapsed, false);
  els.brandAvatar.innerHTML = pixelSvg(32);
  showEmpty(null);
  updateStats();
  updateQuests();
  refreshStatus().catch(() => {
    els.apiLabel.textContent = "SERVER UNREACHABLE";
    toast("Could not reach the Platypus server.", "error");
  });
})();
