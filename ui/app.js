(() => {
  "use strict";

  const THEME_KEY = "nightclaw.theme";
  const DEFAULT_THEME = "dark";

  const byId = (id) => document.getElementById(id);
  const text = (value) => (value === null || value === undefined || value === "" ? "—" : String(value));
  const formatTime = (timestampMs) => {
    if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs)) return "—";
    return new Date(timestampMs).toLocaleString();
  };
  const relativeTime = (timestampMs) => {
    if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs)) return "";
    const diff = Date.now() - timestampMs;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  };
  const formatHours = (hours) => `${Number(hours ?? 0).toFixed(2)}h`;

  const applyTheme = (theme) => {
    const resolved = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = resolved;
    const menuBtn = byId("menu-theme");
    if (menuBtn) menuBtn.textContent = resolved === "dark" ? "Switch to light" : "Switch to dark";
    const cTheme = byId("c-theme");
    if (cTheme) cTheme.textContent = resolved === "dark" ? "Switch to light" : "Switch to dark";
  };
  applyTheme(localStorage.getItem(THEME_KEY) || DEFAULT_THEME);

  const setText = (id, value) => {
    const node = byId(id);
    if (node) node.textContent = value;
  };
  const showError = (error) => {
    const banner = byId("error-banner");
    if (!banner) return;
    if (!error) { banner.classList.remove("show"); banner.textContent = ""; return; }
    banner.textContent = error instanceof Error ? error.message : String(error);
    banner.classList.add("show");
  };
  const getToken = () => localStorage.getItem("nightclaw_token") || "";
  const setToken = (token) => { if (token) localStorage.setItem("nightclaw_token", token); else localStorage.removeItem("nightclaw_token"); };
  const showLogin = () => { const el = byId("login-overlay"); if (el) el.classList.remove("hidden"); };
  const hideLogin = () => { const el = byId("login-overlay"); if (el) el.classList.add("hidden"); };
  const fetchJson = async (url, options) => {
    const headers = new Headers((options && options.headers) || {});
    headers.set("Accept", "application/json");
    const token = getToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(url, { ...options, headers, cache: "no-store" });
    if (response.status === 401) { setToken(""); showLogin(); }
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error((payload && payload.error) || `Request failed: HTTP ${response.status}`);
    return payload;
  };
  const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const inlineMd = (s) => {
    let out = s;
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return out;
  };
  const renderMarkdown = (text) => {
    const lines = String(text ?? "").split(/\n/);
    let html = "";
    let inCode = false;
    const codeLines = [];
    let listType = null;
    const closeList = () => { if (listType) { html += `</${listType}>`; listType = null; } };
    const flushCode = () => { html += `<pre><code>${codeLines.join("\n")}</code></pre>`; codeLines.length = 0; };
    for (const rawLine of lines) {
      if (/^```/.test(rawLine.trim())) {
        if (inCode) { flushCode(); inCode = false; } else { closeList(); inCode = true; }
        continue;
      }
      if (inCode) { codeLines.push(escapeHtml(rawLine)); continue; }
      const trimmed = rawLine.trim();
      if (trimmed === "") { closeList(); continue; }
      const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (heading) { closeList(); const level = heading[1].length; html += `<h${level}>${inlineMd(escapeHtml(heading[2]))}</h${level}>`; continue; }
      const ol = trimmed.match(/^\d+\.\s+(.*)$/);
      if (ol) { if (listType !== "ol") { closeList(); html += "<ol>"; listType = "ol"; } html += `<li>${inlineMd(escapeHtml(ol[1]))}</li>`; continue; }
      const ul = trimmed.match(/^[-*]\s+(.*)$/);
      if (ul) { if (listType !== "ul") { closeList(); html += "<ul>"; listType = "ul"; } html += `<li>${inlineMd(escapeHtml(ul[1]))}</li>`; continue; }
      closeList();
      html += `<p>${inlineMd(escapeHtml(trimmed))}</p>`;
    }
    closeList();
    if (inCode) flushCode();
    return html;
  };
  const copyText = async (value) => { try { await navigator.clipboard.writeText(value); } catch { /* ignore */ } };

  // views
  const views = ["chat", "screen", "usage", "customize", "memory", "people", "automations", "new-session", "audit"];
  let currentView = "chat";
  let currentPeriod = "today";
  let cachedStatus = null;
  let cachedChat = null;

  const showView = (view) => {
    if (!views.includes(view)) view = "chat";
    currentView = view;
    document.querySelectorAll(".view").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-view") === view);
    });
    const composer = byId("composer");
    if (composer) composer.style.display = view === "chat" ? "" : "none";
    document.querySelectorAll(".rail button.icon[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-view") === view);
    });
    const title = byId("page-title");
    const titles = { chat: "Main session", screen: "Screen", usage: "Usage", customize: "Customize", memory: "Memory", people: "People", automations: "Automations", "new-session": "New session", audit: "Audit log" };
    if (title) title.textContent = titles[view] || "Main session";
    if (title) title.classList.toggle("center", view === "usage" || view === "customize" || view === "automations");
    if (view === "screen") refreshScreen();
    if (view === "usage") renderUsage();
    if (view === "customize") renderCustomize();
    if (view === "memory") { /* already rendered via status/notes */ }
    if (view === "audit") renderAudit();
  };

  // drawer
  const openDrawer = () => { byId("rail")?.classList.add("open"); byId("sessions-sheet")?.classList.add("open"); byId("backdrop")?.classList.add("show"); };
  const closeDrawer = () => { byId("rail")?.classList.remove("open"); byId("sessions-sheet")?.classList.remove("open"); byId("backdrop")?.classList.remove("show"); };
  const openOverlay = (id) => { const el = byId(id); if (el) el.classList.add("show"); };
  const closeOverlay = (id) => { const el = byId(id); if (el) el.classList.remove("show"); };
  const closeAllOverlays = () => { document.querySelectorAll(".overlay.show").forEach((el) => el.classList.remove("show")); };
  byId("hamburger")?.addEventListener("click", () => {
    if (byId("rail")?.classList.contains("open")) closeDrawer(); else openDrawer();
  });
  byId("backdrop")?.addEventListener("click", () => { closeDrawer(); if (window.innerWidth < 768) byId("sessions-sheet")?.classList.add("hidden"); closeAllOverlays(); });
  document.querySelectorAll(".rail button.icon").forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.getAttribute("data-view");
      if (view) showView(view);
      if (btn.getAttribute("data-action") === "sessions") {
        byId("sessions-sheet")?.classList.toggle("hidden");
      }
      if (window.matchMedia("(max-width: 767px)").matches) closeDrawer();
    });
  });
  const sheet = byId("sessions-sheet");
  if (sheet && window.matchMedia("(min-width: 768px)").matches) sheet.classList.remove("hidden");
  else if (sheet) sheet.classList.add("hidden");

  // actions menu
  const actionsMenu = byId("actions-menu");
  const toggleMenu = () => { if (actionsMenu) actionsMenu.hidden = !actionsMenu.hidden; };
  byId("actions-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener("click", (e) => {
    if (actionsMenu && !actionsMenu.hidden) {
      const target = e.target;
      if (target !== actionsMenu && !actionsMenu.contains(target) && target !== byId("actions-btn")) {
        actionsMenu.hidden = true;
      }
    }
  });
  const startLoop = async () => { try { await fetchJson("/api/loop/start", { method: "POST" }); await refresh(); } catch (error) { showError(error); } };
  const stopLoop = async () => { try { await fetchJson("/api/loop/stop", { method: "POST" }); await refresh(); } catch (error) { showError(error); } };
  byId("menu-start")?.addEventListener("click", () => { actionsMenu.hidden = true; startLoop(); });
  byId("menu-stop")?.addEventListener("click", () => { actionsMenu.hidden = true; stopLoop(); });
  byId("menu-refresh")?.addEventListener("click", () => { actionsMenu.hidden = true; refresh(); });
  byId("menu-lock")?.addEventListener("click", () => { actionsMenu.hidden = true; setToken(""); showLogin(); });
  byId("menu-theme")?.addEventListener("click", () => { actionsMenu.hidden = true; const next = document.documentElement.dataset.theme === "light" ? "dark" : "light"; localStorage.setItem(THEME_KEY, next); applyTheme(next); });
  byId("start-loop")?.addEventListener("click", startLoop);
  byId("stop-loop")?.addEventListener("click", stopLoop);
  byId("reset-view")?.addEventListener("click", () => refresh());
  byId("theme-toggle")?.addEventListener("click", () => { const next = document.documentElement.dataset.theme === "light" ? "dark" : "light"; localStorage.setItem(THEME_KEY, next); applyTheme(next); });
  byId("readonly-close")?.addEventListener("click", () => { const b = byId("readonly-banner"); if (b) b.style.display = "none"; });
  byId("split-btn")?.addEventListener("click", () => {
    const sheet = byId("sessions-sheet");
    if (!sheet) return;
    if (window.innerWidth < 768) {
      const opening = sheet.classList.contains("hidden");
      sheet.classList.toggle("hidden", !opening);
      sheet.classList.toggle("open", opening);
      byId("backdrop")?.classList.toggle("show", opening);
    } else {
      sheet.classList.toggle("hidden");
    }
  });
  byId("sessions-close")?.addEventListener("click", () => {
    const sheet = byId("sessions-sheet");
    if (sheet) {
      sheet.classList.add("hidden");
      sheet.classList.remove("open");
    }
    byId("backdrop")?.classList.remove("show");
  });
  byId("agent-menu")?.addEventListener("click", () => openOverlay("app-menu"));
  byId("owner-avatar-btn")?.addEventListener("click", () => openOverlay("app-menu"));
  byId("automations-btn")?.addEventListener("click", (e) => { e.preventDefault(); openOverlay("automations-panel"); });
  byId("search-btn")?.addEventListener("click", () => openOverlay("search-palette"));
  byId("new-session-btn")?.addEventListener("click", () => { showView("new-session"); if (window.matchMedia("(max-width: 767px)").matches) closeDrawer(); });
  byId("menu-pages")?.addEventListener("click", () => { actionsMenu.hidden = true; openOverlay("pages-popup"); });
  byId("promo-close")?.addEventListener("click", () => { const card = byId("promo-card"); if (card) card.style.display = "none"; });
  byId("auto-new")?.addEventListener("click", () => { closeAllOverlays(); showView("automations"); });
  byId("auto-all")?.addEventListener("click", () => { closeAllOverlays(); showView("automations"); });
  byId("auto-paused")?.addEventListener("click", () => { closeAllOverlays(); showView("automations"); });
  byId("screen-advanced-toggle")?.addEventListener("click", () => { const el = byId("screen-advanced"); if (el) el.hidden = !el.hidden; });

  // sessions sheet controls
  byId("sessions-filter")?.addEventListener("click", () => showError(new Error("Filtering sessions is not available yet.")));
  byId("sessions-new")?.addEventListener("click", () => { showView("new-session"); if (window.matchMedia("(max-width: 767px)").matches) { byId("sessions-sheet")?.classList.add("hidden"); byId("sessions-sheet")?.classList.remove("open"); byId("backdrop")?.classList.remove("show"); closeDrawer(); } });
  byId("session-search")?.addEventListener("input", (event) => {
    const q = String(event.target?.value || "").toLowerCase();
    document.querySelectorAll("#sessions-list .session-row").forEach((row) => {
      const label = row.querySelector(".label")?.textContent?.toLowerCase() || "";
      row.style.display = label.includes(q) ? "" : "none";
    });
  });

  // people controls
  byId("people-filter")?.addEventListener("click", () => showError(new Error("Filtering people is not available yet.")));
  byId("people-row-menu")?.addEventListener("click", () => showError(new Error("Person actions are not available yet.")));

  // automations controls
  byId("auto-filter")?.addEventListener("click", () => showError(new Error("Filtering automations is not available yet.")));
  byId("auto-page-filter")?.addEventListener("click", () => showError(new Error("Filtering automations is not available yet.")));
  byId("auto-page-new")?.addEventListener("click", () => showError(new Error("Creating automations is not available yet.")));
  byId("auto-page-pill")?.addEventListener("click", () => showError(new Error("Creating automations is not available yet.")));
  byId("auto-tab-all")?.addEventListener("click", (e) => { document.querySelectorAll(".automations-center + .card .tabs button, .view[data-view='automations'] .tabs button").forEach((b) => b.classList.remove("active")); e.currentTarget.classList.add("active"); });
  byId("auto-tab-paused")?.addEventListener("click", (e) => { document.querySelectorAll(".view[data-view='automations'] .tabs button").forEach((b) => b.classList.remove("active")); e.currentTarget.classList.add("active"); });

  // app menu rows
  byId("app-download")?.addEventListener("click", () => { closeAllOverlays(); showError(new Error("The desktop app download is not available yet.")); });
  byId("app-settings")?.addEventListener("click", () => { closeAllOverlays(); showView("customize"); });
  byId("app-update")?.addEventListener("click", () => { closeAllOverlays(); refresh(); });
  byId("app-usage")?.addEventListener("click", () => { closeAllOverlays(); showView("usage"); });
  byId("app-system")?.addEventListener("click", () => { closeAllOverlays(); showView("memory"); });
  byId("app-help")?.addEventListener("click", () => { closeAllOverlays(); showError(new Error("Help is not available yet.")); });

  // pages popup rows
  const pageHandlers = {
    "page-customize": () => showView("customize"),
    "page-usage": () => showView("usage"),
    "page-automations": () => showView("automations"),
    "page-dashboard": () => showError(new Error("Dashboard is not available yet.")),
    "page-portal": () => showError(new Error("Portal is not available yet.")),
    "page-meetings": () => showError(new Error("Meetings is not available yet.")),
    "page-system": () => showView("memory"),
    "page-workboard": () => showError(new Error("Workboard is not available yet.")),
  };
  Object.entries(pageHandlers).forEach(([id, handler]) => {
    byId(id)?.addEventListener("click", () => { closeAllOverlays(); handler(); });
  });

  // search palette rows
  byId("search-new-session")?.addEventListener("click", () => { closeAllOverlays(); showView("new-session"); });
  byId("search-sessions")?.addEventListener("click", () => { closeAllOverlays(); if (window.innerWidth < 768) { byId("sessions-sheet")?.classList.remove("hidden"); byId("sessions-sheet")?.classList.add("open"); byId("backdrop")?.classList.add("show"); } else { byId("sessions-sheet")?.classList.remove("hidden"); } });
  byId("search-meetings")?.addEventListener("click", () => { closeAllOverlays(); showError(new Error("Meetings is not available yet.")); });
  byId("search-automations")?.addEventListener("click", () => { closeAllOverlays(); showView("automations"); });
  byId("search-skills")?.addEventListener("click", () => { closeAllOverlays(); showError(new Error("Skills is not available yet.")); });
  byId("search-plugins")?.addEventListener("click", () => { closeAllOverlays(); showView("customize"); });
  document.querySelectorAll("#search-palette .bottom-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#search-palette .bottom-tabs button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });

  // customize controls
  byId("customize-gear")?.addEventListener("click", () => showError(new Error("Plugin settings are not available yet.")));
  byId("c-search")?.addEventListener("input", (event) => {
    const empty = document.querySelector("#customize .empty-state .line");
    if (!empty) return;
    const q = String(event.target?.value || "").trim();
    empty.textContent = q ? "No plugins match your search." : "Results will load when the gateway reconnects.";
  });
  document.querySelectorAll("#customize .chips button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#customize .chips button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });

  // new session view controls
  const sendNewSession = async () => {
    const input = byId("new-session-input");
    const value = input?.value?.trim();
    if (!value) return;
    try {
      await fetchJson("/api/chat", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ text: value }) });
      if (input) input.value = "";
      await fetchChat();
      showView("chat");
    } catch (error) {
      showError(error);
      appendFailedReply(value, error);
    }
  };
  byId("new-session-send")?.addEventListener("click", sendNewSession);
  byId("new-session-input")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); sendNewSession(); } });

  // automations page tabs
  // (already wired above via auto-tab-*)
  document.querySelectorAll(".overlay").forEach((overlay) => {
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.classList.remove("show"); });
  });

  // sessions
  const renderSessions = (status) => {
    const list = byId("sessions-list");
    if (!list) return;
    const loopRunning = Boolean(status?.loopProcess?.running);
    const sessionId = status?.sessionId || "Main session";
    const hasError = Boolean(status?.state?.lastError);
    list.innerHTML = "";
    const row = document.createElement("div");
    row.className = "session-row active";
    const dot = document.createElement("span");
    dot.className = `dot ${hasError ? "err" : loopRunning ? "ok" : ""}`;
    row.appendChild(dot);
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = sessionId;
    row.appendChild(label);
    const menuBtn = document.createElement("button");
    menuBtn.className = "menu";
    menuBtn.textContent = "…";
    menuBtn.addEventListener("click", (e) => { e.stopPropagation(); showError(new Error("Session actions are not available yet.")); });
    row.appendChild(menuBtn);
    list.appendChild(row);
  };

  // status
  const renderStatus = (status) => {
    cachedStatus = status;
    const state = status.state || {};
    const loopRunning = Boolean(status.loopProcess && status.loopProcess.running);
    setText("session-id", text(status.sessionId));
    setText("day-key", `Day ${text(status.dayKey)}`);
    setText("loop-state", status.loopProcess?.running ? "Running" : state.stopReason ? String(state.stopReason) : "Idle");
    setText("loop-detail", state.lastError ? `Error: ${state.lastError}` : state.consecutiveErrors ? `${state.consecutiveErrors} consecutive errors` : "No error");
    setText("turns-today", String(state.turnsToday ?? 0));
    setText("turns-total", `Total ${state.turnsTotal ?? 0} turns`);
    setText("wake-at", state.wakeAt ? formatTime(state.wakeAt) : "None");
    setText("resting-until", state.restingUntil ? `Resting until ${formatTime(state.restingUntil)}` : "Not resting");
    setText("hours-today", formatHours(status.hoursToday));
    setText("hours-total", formatHours(status.hoursTotal));
    setText("stop-reason", text(state.stopReason));
    setText("last-error", text(state.lastError));
    setText("last-turn", state.lastTurnAt ? formatTime(state.lastTurnAt) : "—");
    setText("last-output", state.lastOutput ? String(state.lastOutput) : "—");
    const model = status.model || {};
    setText("model-info", `${text(model.provider)} · ${text(model.model)} · ${text(model.baseUrl)}`);
    setText("workspace", text(status.workspaceDir));
    setText("process-info", status.loopProcess?.running ? `PID ${status.loopProcess.pid ?? "?"} · started ${formatTime(status.loopProcess.startedAt)}` : status.loopProcess?.error ? `Error: ${status.loopProcess.error}` : "Not started");
    setText("state-file", text(status.paths?.stateFile));
    setText("stop-file", text(status.paths?.stopFile));
    const startButton = byId("start-loop");
    const stopButton = byId("stop-loop");
    if (startButton) startButton.disabled = loopRunning;
    if (stopButton) stopButton.disabled = !loopRunning;
    const inbox = byId("inbox-badge");
    if (inbox) inbox.textContent = String(state.consecutiveErrors ?? 0);
    renderSessions(status);

    // customize page
    const setKvValue = (id, value, copy) => {
      const el = byId(id);
      if (!el) return;
      el.classList.toggle("truncate", !!copy);
      if (copy) {
        el.textContent = "";
        const span = document.createElement("span");
        span.className = "kv-text";
        span.textContent = value;
        const btn = document.createElement("button");
        btn.className = "copy-btn";
        btn.type = "button";
        btn.textContent = "Copy";
        btn.addEventListener("click", () => { try { navigator.clipboard?.writeText(value); } catch {} });
        const line = document.createElement("div");
        line.className = "kv-line";
        line.append(span, btn);
        el.append(line);
      } else {
        el.textContent = value;
      }
    };
    setKvValue("c-model", `${text(model.provider)} · ${text(model.model)}`, false);
    setKvValue("c-baseurl", text(model.baseUrl), true);
    setKvValue("c-workspace", text(status.workspaceDir), true);
    const gw = status.gateway || {};
    setKvValue("c-gateway", `${text(gw.host)}:${text(gw.port)}`, false);
    setKvValue("c-statedir", text(status.paths?.stateDir), true);
    setText("c-theme", document.documentElement.dataset.theme === "dark" ? "Switch to light" : "Switch to dark");

    if (currentView === "usage") renderUsage();
    if (currentView === "customize") renderCustomize();
  };

  const renderNotes = (notes) => {
    const files = notes.files || {};
    const memory = files.memoryNote || {};
    const progress = files.progress || {};
    const daily = files.daily || {};
    const log = files.log || {};
    setText("memory-file-path", text(memory.path));
    setText("progress-path", text(progress.path));
    setText("daily-path", text(daily.path));
    setText("log-path", text(log.path));
    setText("memory-note", memory.content ? String(memory.content) : "No memory notes yet.");
    setText("progress-notes", progress.content ? String(progress.content) : "No progress notes yet.");
    setText("daily-notes", daily.content ? String(daily.content) : "No notes for today yet.");
    setText("decision-log", log.content ? String(log.content) : "No log entries yet.");
  };

  // chat
  const buildMessageCard = (message) => {
    const role = String(message?.role ?? "");
    const isUser = role === "user";
    const isTool = role === "tool";
    const card = document.createElement("div");
    card.className = `msg-card ${isUser ? "user" : isTool ? "tool" : "assistant"}`;
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const roleLabel = document.createElement("span");
    roleLabel.className = "role";
    roleLabel.textContent = isUser ? "You" : isTool ? `Tool${message?.name ? " · " + message.name : ""}` : "Agent";
    meta.appendChild(roleLabel);
    if (message?.time) {
      const t = document.createElement("span");
      t.className = "time";
      t.textContent = relativeTime(message.time) || formatTime(message.time);
      meta.appendChild(t);
    }
    card.appendChild(meta);

    if (Array.isArray(message?.toolCalls) && message.toolCalls.length > 0) {
      for (const call of message.toolCalls) {
        const tc = document.createElement("div");
        tc.className = "toolcall-row";
        const args = String(call?.args ?? "");
        tc.textContent = `${call?.name ?? ""}(${args.length > 80 ? args.slice(0, 79) + "…" : args})`;
        card.appendChild(tc);
      }
    }

    if (typeof message?.text === "string" && message.text.trim() !== "") {
      if (isTool) {
        const wrap = document.createElement("div");
        const summary = message.text.split(/\n/)[0].slice(0, 120);
        const s = document.createElement("div");
        s.className = "tool-summary";
        s.textContent = summary || "(no output)";
        wrap.appendChild(s);
        const details = document.createElement("details");
        const summ = document.createElement("summary");
        summ.textContent = "Show output";
        details.appendChild(summ);
        const out = document.createElement("pre");
        out.className = "tool-output";
        out.textContent = message.text.length > 4000 ? `${message.text.slice(0, 4000)}…` : message.text;
        details.appendChild(out);
        wrap.appendChild(details);
        card.appendChild(wrap);
      } else {
        const body = document.createElement("div");
        body.className = "msg-body";
        const full = message.text;
        const LIMIT = 700;
        if (full.length > LIMIT) {
          const shortText = full.slice(0, LIMIT) + "…";
          body.innerHTML = renderMarkdown(shortText);
          card.appendChild(body);
          const link = document.createElement("button");
          link.className = "show-more";
          link.textContent = "Show more";
          let expanded = false;
          link.addEventListener("click", () => {
            expanded = !expanded;
            body.innerHTML = renderMarkdown(expanded ? full : shortText);
            link.textContent = expanded ? "Show less" : "Show more";
          });
          card.appendChild(link);
        } else {
          body.innerHTML = renderMarkdown(full);
          card.appendChild(body);
        }
      }
    }

    if (!isTool) {
      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const mkBtn = (label, svg, onClick) => {
        const b = document.createElement("button");
        b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
        b.innerHTML = svg;
        if (onClick) b.addEventListener("click", onClick);
        return b;
      };
      const replySvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>';
      const backSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>';
      const copySvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
      const reactSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>';
      actions.appendChild(mkBtn("Reply", replySvg, () => { const input = byId("chat-input"); if (input) input.focus(); }));

      actions.appendChild(mkBtn("Copy as markdown", copySvg, () => copyText(String(message?.text ?? ""))));

      card.appendChild(actions);
    }
    return card;
  };

  const appendFailedReply = (originalText, error) => {
    const log = byId("chat-log");
    if (!log) return;
    const card = document.createElement("div");
    card.className = "failed-reply";
    const head = document.createElement("div");
    head.className = "fr-head";
    const icon = document.createElement("div");
    icon.className = "fr-icon";
    icon.textContent = "✕";
    head.appendChild(icon);
    const title = document.createElement("div");
    title.className = "fr-title";
    title.textContent = "Reply failed";
    head.appendChild(title);
    card.appendChild(head);
    const line = document.createElement("div");
    line.className = "fr-line";
    line.textContent = error instanceof Error ? error.message : String(error);
    card.appendChild(line);
    const acts = document.createElement("div");
    acts.className = "fr-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.textContent = "Copy message";
    copyBtn.addEventListener("click", () => copyText(originalText));
    acts.appendChild(copyBtn);
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "primary";
    retryBtn.textContent = "Try again";
    retryBtn.addEventListener("click", async () => {
      const input = byId("chat-input");
      if (input) input.value = originalText;
      await sendChat();
    });
    acts.appendChild(retryBtn);
    card.appendChild(acts);
    log.appendChild(card);
    log.scrollTop = log.scrollHeight;
  };

  const renderChat = (payload) => {
    cachedChat = payload;
    const log = byId("chat-log");
    if (!log) return;
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    log.innerHTML = "";
    if (messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = "No messages yet.";
      log.appendChild(empty);
      return;
    }
    for (const message of messages) log.appendChild(buildMessageCard(message));
    log.scrollTop = log.scrollHeight;
  };

  const fetchChat = async () => {
    try {
      const payload = await fetchJson("/api/chat");
      renderChat(payload);
    } catch (error) { /* keep usable */ }
  };

  const pollApprovals = async () => {
    try {
      const data = await fetchJson("/api/approvals");
      const list = data?.approvals || [];
      const card = byId("approval-card");
      if (!list.length) { card?.classList.add("hidden"); return; }
      const a = list[0];
      card?.classList.remove("hidden");
      const summary = byId("approval-summary");
      if (summary) summary.textContent = `${a.tool}: ${a.argsSummary || a.summary || ""}`;
      const allow = byId("approval-allow");
      const always = byId("approval-always");
      const all = byId("approval-all");
      const deny = byId("approval-deny");
      const decide = async (decision) => {
        try { await fetchJson(`/api/approvals/${encodeURIComponent(a.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }) }); } catch (error) { showError(error); }
        pollApprovals();
      };
      if (allow) allow.onclick = () => decide("allow");
      if (always) always.onclick = () => decide("always");
      if (all) all.onclick = () => decide("all");
      if (deny) deny.onclick = () => decide("deny");
    } catch (error) { /* ignore */ }
  };
  setInterval(pollApprovals, 2000);
  pollApprovals();

  const renderAudit = async () => {
    const list = byId("audit-list");
    if (!list) return;
    try {
      const tool = byId("audit-tool")?.value?.trim();
      const date = byId("audit-date")?.value?.trim();
      const params = new URLSearchParams();
      if (tool) params.set("tool", tool);
      if (date) params.set("date", date);
      const data = await fetchJson(`/api/audit?${params.toString()}`);
      const entries = data?.entries || [];
      list.innerHTML = entries.map((e) => `<div class="card" style="margin-bottom:6px;font-size:0.8rem;"><strong>${escapeHtml(e.tool)}</strong> <span class="sub">${escapeHtml(e.time || "")}</span><div>${escapeHtml(e.argsSummary || "")}</div><div class="sub">status: ${escapeHtml(e.status || "")} · approved: ${e.approved ? "yes" : "no"}</div></div>`).join("") || "<div class=\"sub\">No entries.</div>";
    } catch (error) {
      list.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  byId("audit-refresh")?.addEventListener("click", renderAudit);
  byId("audit-tool")?.addEventListener("change", renderAudit);
  byId("audit-date")?.addEventListener("change", renderAudit);

  const refresh = async () => {
    try {
      const [status, notes] = await Promise.all([fetchJson("/api/status"), fetchJson("/api/notes")]);
      renderStatus(status);
      renderNotes(notes);
      const input = byId("chat-input");
      const send = byId("chat-send");
      const loopRunning = Boolean(status?.loopProcess?.running);
      if (input) input.disabled = !loopRunning;
      if (send) send.disabled = !loopRunning;
      await fetchChat();
      showError(null);
    } catch (error) {
      showError(error);
    }
  };

  const sendChat = async () => {
    const input = byId("chat-input");
    const value = input?.value?.trim();
    if (!value) return;
    try {
      await fetchJson("/api/chat", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ text: value }) });
      if (input) input.value = "";
      await fetchChat();
    } catch (error) {
      showError(error);
      appendFailedReply(value, error);
    }
  };
  byId("chat-send")?.addEventListener("click", sendChat);
  byId("chat-input")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); sendChat(); } });

  // screen
  const screenStage = byId("screen-stage");
  const screenImg = byId("screen-img");
  let screenLastTap = 0;
  let screenTapPoint = null;
  let screenPendingSingle = null;
  let screenDragStart = null;
  let screenDragMoved = false;

  const screenCoords = (event) => {
    const rect = screenImg.getBoundingClientRect();
    const scaleX = screenImg.naturalWidth ? screenImg.naturalWidth / rect.width : 1;
    const scaleY = screenImg.naturalHeight ? screenImg.naturalHeight / rect.height : 1;
    let x = Math.round((event.clientX - rect.left) * scaleX);
    let y = Math.round((event.clientY - rect.top) * scaleY);
    if (screenImg.naturalWidth) x = Math.max(0, Math.min(screenImg.naturalWidth - 1, x));
    if (screenImg.naturalHeight) y = Math.max(0, Math.min(screenImg.naturalHeight - 1, y));
    return { x, y };
  };
  const screenRipple = (x, y) => {
    const layer = byId("screen-ripples");
    if (!layer || !screenImg.naturalWidth) return;
    const rect = screenImg.getBoundingClientRect();
    const rx = (x / (screenImg.naturalWidth || 1)) * rect.width;
    const ry = (y / (screenImg.naturalHeight || 1)) * rect.height;
    const dot = document.createElement("span");
    dot.className = "screen-ripple";
    dot.style.left = rx + "px";
    dot.style.top = ry + "px";
    layer.appendChild(dot);
    setTimeout(() => dot.remove(), 520);
  };
  const setScreenLoading = (value) => { const el = byId("screen-loading"); if (el) el.hidden = !value; };
  const sendScreenClick = async (x, y, doubleTap) => {
    setScreenLoading(true);
    try {
      if (doubleTap) {
        await fetchJson("/api/screen/click", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ x, y }) });
        await new Promise((resolve) => setTimeout(resolve, 80));
        await fetchJson("/api/screen/click", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ x, y }) });
      } else {
        await fetchJson("/api/screen/click", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ x, y }) });
      }
      screenTapPoint = { x, y };
      const xInput = byId("screen-x"); const yInput = byId("screen-y");
      if (xInput) xInput.value = String(x);
      if (yInput) yInput.value = String(y);
      screenRipple(x, y);
      refreshScreen();
    } catch (error) { showError(error); }
    finally { setScreenLoading(false); }
  };
  const refreshScreen = () => {
    const img = screenImg;
    const status = byId("screen-status");
    if (!img) return;
    img.onload = () => { img.style.display = "block"; if (status) status.textContent = "Display captured"; };
    img.onerror = () => { img.style.display = "none"; if (status) status.textContent = "No display available"; };
    img.src = "/api/screen?ts=" + Date.now();
  };
  if (screenStage) {
    screenStage.addEventListener("pointerdown", (event) => {
      if (event.target !== screenImg) return;
      screenDragStart = screenCoords(event);
      screenDragMoved = false;
      screenStage.setPointerCapture?.(event.pointerId);
    });
    screenStage.addEventListener("pointermove", (event) => {
      if (!screenDragStart) return;
      const point = screenCoords(event);
      if (Math.abs(point.x - screenDragStart.x) > 6 || Math.abs(point.y - screenDragStart.y) > 6) screenDragMoved = true;
      if (screenDragMoved) {
        // keep the cursor target updated while dragging
        screenTapPoint = point;
      }
    });
    screenStage.addEventListener("pointerup", async (event) => {
      if (!screenDragStart) return;
      const start = screenDragStart;
      const end = screenCoords(event);
      const wasDrag = screenDragMoved;
      screenDragStart = null;
      screenDragMoved = false;
      if (wasDrag) {
        setScreenLoading(true);
        try {
          await fetchJson("/api/screen/drag", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ from: start, to: end }) });
          screenTapPoint = end;
          screenRipple(end.x, end.y);
          refreshScreen();
        } catch (error) { showError(error); }
        finally { setScreenLoading(false); }
        return;
      }
      const now = Date.now();
      const isDouble = now - screenLastTap < 320;
      screenLastTap = isDouble ? 0 : now;
      if (screenPendingSingle) { clearTimeout(screenPendingSingle); screenPendingSingle = null; }
      if (isDouble) {
        await sendScreenClick(end.x, end.y, true);
      } else {
        screenPendingSingle = setTimeout(() => { screenPendingSingle = null; sendScreenClick(end.x, end.y, false); }, 260);
      }
    });
  }
  byId("screen-refresh")?.addEventListener("click", refreshScreen);
  byId("screen-click")?.addEventListener("click", async () => {
    const x = Number(byId("screen-x")?.value);
    const y = Number(byId("screen-y")?.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    await sendScreenClick(x, y, false);
  });
  byId("screen-type")?.addEventListener("click", async () => {
    const value = byId("screen-text")?.value?.trim();
    if (!value) return;
    try {
      if (screenTapPoint) {
        await fetchJson("/api/screen/click", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ x: screenTapPoint.x, y: screenTapPoint.y }) });
      }
      await fetchJson("/api/screen/type", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ text: value }) });
      const input = byId("screen-text"); if (input) input.value = "";
      refreshScreen();
    } catch (error) { showError(error); }
  });
  byId("screen-text")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); byId("screen-type")?.click(); } });
  // usage rendering
  const renderUsage = () => {
    if (!cachedStatus) return;
    const state = cachedStatus.state || {};
    const history = Array.isArray(state.history) ? state.history : [];
    const turnsTotal = state.turnsTotal ?? 0;
    const turnsToday = state.turnsToday ?? 0;
    const errors = state.consecutiveErrors ?? 0;
    const errorRate = turnsTotal > 0 ? ((errors / turnsTotal) * 100).toFixed(1) : "0.0";

    // messages/tool calls from chat
    const messages = Array.isArray(cachedChat?.messages) ? cachedChat.messages : [];
    let toolCalls = 0;
    const toolCounts = {};
    for (const m of messages) {
      if (Array.isArray(m.toolCalls)) {
        for (const c of m.toolCalls) {
          toolCalls += 1;
          const name = c?.name || "tool";
          toolCounts[name] = (toolCounts[name] || 0) + 1;
        }
      }
    }
    const msgCount = messages.length;

    setText("u-tokens", "—");
    setText("u-cost", "Not priced");
    setText("u-sessions", String(turnsTotal));
    setText("u-range", `${history.length ? history[0]?.dayKey : "—"} … ${history.length ? history[history.length - 1]?.dayKey : "—"}`);

    // chart: turns per day
    const chart = byId("u-chart");
    if (chart) {
      chart.innerHTML = "";
      const days = {};
      for (const h of history) {
        const d = h.dayKey || "day";
        days[d] = (days[d] || 0) + 1;
      }
      const entries = Object.entries(days);
      const max = Math.max(1, ...entries.map((e) => e[1]));
      if (entries.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sub";
        empty.textContent = "No usage data yet.";
        chart.appendChild(empty);
      } else {
        for (const [label, val] of entries.slice(-14)) {
          const bar = document.createElement("div");
          bar.className = "bar" + (label === entries[entries.length - 1][0] ? " highlight" : "");
          bar.style.height = `${Math.max(4, (val / max) * 120)}px`;
          const span = document.createElement("span");
          span.textContent = label.slice(-5);
          bar.appendChild(span);
          chart.appendChild(bar);
        }
      }
    }

    // providers
    const providers = byId("u-providers");
    if (providers) {
      providers.innerHTML = "";
      const provider = cachedStatus?.model?.provider || "—";
      const row = document.createElement("div");
      row.className = "share-row";
      row.innerHTML = `<span class="name">${escapeHtml(provider)}</span><span class="val">${turnsTotal} sessions</span>`;
      providers.appendChild(row);
      const bar = document.createElement("div");
      bar.className = "share-bar";
      bar.innerHTML = `<span style="width:100%"></span>`;
      providers.appendChild(bar);
    }

    // breakdown
    const breakdown = byId("u-breakdown");
    if (breakdown) {
      breakdown.innerHTML = "";
      const rows = [
        ["Messages", msgCount],
        ["Tool calls", toolCalls],
        ["Sessions", turnsTotal],
        ["Errors", errors],
      ];
      for (const [name, val] of rows) {
        const r = document.createElement("div");
        r.className = "share-row";
        r.innerHTML = `<span class="name">${escapeHtml(name)}</span><span class="val">${val}</span>`;
        breakdown.appendChild(r);
      }
    }

    // starter table
    const starter = byId("u-starter");
    if (starter) {
      starter.innerHTML = `<thead><tr><th>Starter</th><th>Turns</th></tr></thead><tbody></tbody>`;
      const tbody = starter.querySelector("tbody");
      const grouped = {};
      for (const h of history) {
        const key = h.dayKey || "day";
        grouped[key] = (grouped[key] || 0) + 1;
      }
      for (const [k, v] of Object.entries(grouped)) {
        const tr = document.createElement("tr");
        tr.innerHTML = `<td>${escapeHtml(k)}</td><td>${v}</td>`;
        tbody.appendChild(tr);
      }
    }

    // overview grid
    const overview = byId("u-overview");
    if (overview) {
      overview.innerHTML = "";
      const items = [
        ["Messages", msgCount],
        ["Tool calls", toolCalls],
        ["Sessions", turnsTotal],
        ["Turns today", turnsToday],
        ["Error rate", `${errorRate}%`],
        ["Hours total", formatHours(cachedStatus.hoursTotal)],
      ];
      for (const [name, val] of items) {
        const c = document.createElement("div");
        c.className = "card";
        c.innerHTML = `<h2>${escapeHtml(name)}</h2><div class="metric">${escapeHtml(String(val))}</div>`;
        overview.appendChild(c);
      }
    }

    // top tools
    const toolsEl = byId("u-tools");
    if (toolsEl) {
      toolsEl.innerHTML = "";
      const entries = Object.entries(toolCounts).sort((a, b) => b[1] - a[1]);
      if (entries.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sub";
        empty.textContent = "No tool calls yet.";
        toolsEl.appendChild(empty);
      } else {
        for (const [name, val] of entries) {
          const r = document.createElement("div");
          r.className = "share-row";
          r.innerHTML = `<span class="name">${escapeHtml(name)}</span><span class="val">${val}</span>`;
          toolsEl.appendChild(r);
        }
      }
    }

    // sessions list
    renderUsageSessions();
  };

  const renderUsageSessions = () => {
    const container = byId("u-sessions-list");
    if (!container || !cachedStatus) return;
    const state = cachedStatus.state || {};
    const history = Array.isArray(state.history) ? state.history : [];
    const sort = byId("u-sort")?.value || "recent";
    const list = [...history];
    if (sort === "turns") {
      // group by day and sort by count desc
      const counts = {};
      for (const h of list) counts[h.dayKey] = (counts[h.dayKey] || 0) + 1;
      list.sort((a, b) => (counts[b.dayKey] || 0) - (counts[a.dayKey] || 0));
    } else {
      list.sort((a, b) => (b.at || 0) - (a.at || 0));
    }
    container.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = "No sessions yet.";
      container.appendChild(empty);
      return;
    }
    for (const h of list.slice(0, 20)) {
      const row = document.createElement("div");
      row.className = "share-row";
      row.innerHTML = `<span class="name">${escapeHtml(h.dayKey || "day")} · turn ${h.turn ?? ""}</span><span class="val">${h.at ? relativeTime(h.at) : "—"}</span>`;
      container.appendChild(row);
    }
  };
  byId("u-sort")?.addEventListener("change", renderUsageSessions);

  // period tabs
  document.querySelectorAll("#period-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#period-tabs button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentPeriod = btn.getAttribute("data-period");
      renderUsage();
    });
  });

  // customize
  let cachedPlugins = [];
  const renderPlugins = async () => {
    try {
      const data = await fetchJson("/api/plugins");
      cachedPlugins = Array.isArray(data?.plugins) ? data.plugins : [];
    } catch {
      cachedPlugins = [];
    }
    const list = byId("plugin-list");
    if (list) {
      list.innerHTML = "";
      const q = (byId("c-search")?.value || "").toLowerCase();
      const filtered = cachedPlugins.filter((p) => {
        if (!q) return true;
        return String(p.name || "").toLowerCase().includes(q) || String(p.id || "").toLowerCase().includes(q);
      });
      if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sub";
        empty.textContent = "No plugins installed.";
        list.appendChild(empty);
      }
      for (const p of filtered) {
        const row = document.createElement("div");
        row.className = "plugin-row";
        const caps = [];
        if (Array.isArray(p.tools) && p.tools.length) caps.push(`tools: ${p.tools.join(", ")}`);
        if (Array.isArray(p.commands) && p.commands.length) caps.push(`commands: ${p.commands.join(", ")}`);
        if (Array.isArray(p.skills) && p.skills.length) caps.push(`skills: ${p.skills.join(", ")}`);
        if (Array.isArray(p.agents) && p.agents.length) caps.push(`agents: ${p.agents.join(", ")}`);
        if (Array.isArray(p.features) && p.features.length) caps.push(`features: ${p.features.join(", ")}`);
        row.innerHTML = `
          <span class="pname">${escapeHtml(p.name || p.id)}</span>
          <span class="pmeta">v${escapeHtml(p.version || "")} · ${escapeHtml(p.origin || p.format || "")}</span>
          <span class="pstatus ${escapeHtml(p.status || "")}">${escapeHtml(p.status || "")}</span>
          <div class="pactions"></div>
          ${caps.length ? `<div class="preason">${escapeHtml(caps.join(" · "))}</div>` : ""}
          ${p.reason ? `<div class="preason">${escapeHtml(p.reason)}</div>` : ""}
        `;
        const actions = row.querySelector(".pactions");
        if (actions && !p.builtIn) {
          const toggle = document.createElement("button");
          toggle.textContent = p.enabled ? "Disable" : "Enable";
          toggle.addEventListener("click", async () => {
            try {
              if (p.enabled) await fetchJson(`/api/plugins/${encodeURIComponent(p.id)}/disable`, { method: "POST" });
              else await fetchJson(`/api/plugins/${encodeURIComponent(p.id)}/enable`, { method: "POST" });
              await renderPlugins();
            } catch (error) { showError(error); }
          });
          actions.appendChild(toggle);
          const remove = document.createElement("button");
          remove.textContent = "Remove";
          remove.addEventListener("click", async () => {
            try {
              await fetchJson(`/api/plugins/${encodeURIComponent(p.id)}`, { method: "DELETE" });
              await renderPlugins();
            } catch (error) { showError(error); }
          });
          actions.appendChild(remove);
        }
        list.appendChild(row);
      }
    }
    const providers = byId("provider-list");
    if (providers) {
      providers.innerHTML = "";
      const providerPlugins = cachedPlugins.filter((p) => p.kind === "provider");
      if (providerPlugins.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sub";
        empty.textContent = "No providers.";
        providers.appendChild(empty);
      }
      for (const p of providerPlugins) {
        const row = document.createElement("div");
        row.className = "plugin-row";
        row.innerHTML = `
          <span class="pname">${escapeHtml(p.name || p.id)}</span>
          <span class="pmeta">${escapeHtml(p.id)}</span>
          <span class="pstatus accepted">detected on box, not used yet</span>
          <div class="preason">${escapeHtml(p.reason || "detected on box, not used yet")}</div>
        `;
        providers.appendChild(row);
      }
    }
  };
  let cachedSkills = [];
  let skillResults = [];
  let skillChip = "all";
  const renderInstalledSkills = () => {
    const list = byId("skill-installed");
    if (!list) return;
    list.innerHTML = "";
    if (cachedSkills.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = "No skills installed.";
      list.appendChild(empty);
      return;
    }
    for (const skill of cachedSkills) {
      const row = document.createElement("div");
      row.className = "plugin-row";
      row.innerHTML = `
        <span class="pname">${escapeHtml(skill.name)}</span>
        <span class="pmeta">${escapeHtml(skill.origin || "")}</span>
        <span class="pstatus ${skill.enabled ? "accepted" : "disabled"}">${skill.enabled ? "enabled" : "disabled"}</span>
        <div class="pactions"></div>
        ${skill.description ? `<div class="preason">${escapeHtml(skill.description)}</div>` : ""}
      `;
      const actions = row.querySelector(".pactions");
      const toggle = document.createElement("button");
      toggle.textContent = skill.enabled ? "Disable" : "Enable";
      toggle.addEventListener("click", async () => {
        try {
          await fetchJson("/api/skills/toggle", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ name: skill.name, enabled: !skill.enabled }) });
          await fetchSkills();
        } catch (error) { showError(error); }
      });
      actions.appendChild(toggle);
      const remove = document.createElement("button");
      remove.textContent = "Remove";
      remove.addEventListener("click", async () => {
        try {
          await fetchJson(`/api/skills/${encodeURIComponent(skill.name)}`, { method: "DELETE" });
          await fetchSkills();
        } catch (error) { showError(error); }
      });
      actions.appendChild(remove);
      list.appendChild(row);
    }
  };
  const fetchSkills = async () => {
    try {
      const data = await fetchJson("/api/skills");
      cachedSkills = Array.isArray(data?.skills) ? data.skills : [];
    } catch {
      cachedSkills = [];
    }
    renderInstalledSkills();
  };
  const inspectSkillPack = async () => {
    const input = byId("skill-pack-input");
    const value = input?.value?.trim();
    if (!value) return;
    const list = byId("skill-pack-list");
    if (list) list.textContent = "Loading...";
    try {
      const data = await fetchJson("/api/skills/pack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: value.includes("/") && !value.startsWith("/") ? { type: "github", repo: value } : { type: "local", path: value } }) });
      const skills = data?.skills || [];
      if (list) {
        list.innerHTML = skills.map((s) => `<label style="display:block;margin:4px 0;"><input type="checkbox" class="pack-skill" value="${escapeHtml(s.name)}" checked /> ${escapeHtml(s.name)} <span class="sub">${escapeHtml(s.description || "")}</span></label>`).join("") + `<div class="row" style="margin-top:8px;"><button id="pack-install-all" type="button" class="primary">Install whole pack</button><button id="pack-install-selected" type="button">Install selected</button></div>`;
        const install = async (all) => {
          const selected = all ? skills.map((s) => s.name) : Array.from(list.querySelectorAll(".pack-skill:checked")).map((c) => c.value);
          try {
            await fetchJson("/api/skills/pack/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: value.includes("/") && !value.startsWith("/") ? { type: "github", repo: value } : { type: "local", path: value }, selected }) });
            await fetchSkills();
            if (list) list.insertAdjacentHTML("beforeend", `<div class="sub" style="color:var(--ok);">Installed.</div>`);
          } catch (error) {
            if (list) list.insertAdjacentHTML("beforeend", `<div class="sub" style="color:var(--danger);">${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`);
          }
        };
        byId("pack-install-all")?.addEventListener("click", () => install(true));
        byId("pack-install-selected")?.addEventListener("click", () => install(false));
      }
    } catch (error) {
      if (list) list.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  byId("skill-pack-inspect")?.addEventListener("click", inspectSkillPack);

  const fetchMarketplace = async () => {
    const list = byId("mp-list");
    const status = byId("mp-status");
    if (status) status.textContent = "Loading...";
    try {
      const params = new URLSearchParams();
      const q = byId("mp-search")?.value?.trim();
      const cat = byId("mp-category")?.value;
      const src = byId("mp-source")?.value;
      const supported = byId("mp-supported")?.checked;
      if (q) params.set("q", q);
      if (cat) params.set("category", cat);
      if (src) params.set("source", src);
      if (supported) params.set("supported", "1");
      const data = await fetchJson(`/api/plugins/marketplace?${params.toString()}`);
      const entries = data?.entries || [];
      if (list) {
        list.innerHTML = entries.map((e) => `<div class="card" style="margin-bottom:6px;"><strong>${escapeHtml(e.name)}</strong> <span class="sub">${escapeHtml(e.description || "")}</span><div class="sub">${escapeHtml(e.author || "")} · ${escapeHtml(e.category || "")} · <span class="pstatus accepted">${escapeHtml(e.sourceBadge || e.sourceType || "")}</span></div><div class="row" style="margin-top:6px;"><button class="mp-install" data-name="${escapeHtml(e.name)}" type="button" class="primary">Install</button></div></div>`).join("") || "<div class=\"sub\">No plugins.</div>";
        list.querySelectorAll(".mp-install").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const entry = entries.find((e) => e.name === btn.getAttribute("data-name"));
            if (!entry) return;
            try {
              await fetchJson("/api/plugins/marketplace/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: entry.installSource }) });
              if (status) status.textContent = "Installed (disabled until enabled).";
            } catch (error) {
              if (status) status.textContent = error instanceof Error ? error.message : String(error);
            }
          });
        });
      }
      // populate filters
      const cats = [...new Set(entries.map((e) => e.category).filter(Boolean))];
      const srcs = [...new Set(entries.map((e) => e.sourceType).filter(Boolean))];
      const catSel = byId("mp-category");
      const srcSel = byId("mp-source");
      if (catSel && catSel.options.length <= 1) cats.forEach((c) => { const o = document.createElement("option"); o.value = c; o.textContent = c; catSel.append(o); });
      if (srcSel && srcSel.options.length <= 1) srcs.forEach((s) => { const o = document.createElement("option"); o.value = s; o.textContent = s; srcSel.append(o); });
      if (status) status.textContent = `${entries.length} plugins`;
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  byId("mp-refresh")?.addEventListener("click", fetchMarketplace);
  byId("mp-search")?.addEventListener("input", () => { clearTimeout(window.__mpTimer); window.__mpTimer = setTimeout(fetchMarketplace, 300); });
  byId("mp-category")?.addEventListener("change", fetchMarketplace);
  byId("mp-source")?.addEventListener("change", fetchMarketplace);
  byId("mp-supported")?.addEventListener("change", fetchMarketplace);
  byId("mp-add")?.addEventListener("click", async () => {
    const url = byId("mp-url")?.value?.trim();
    if (!url) return;
    try { await fetchJson("/api/plugins/marketplace/add", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) }); fetchMarketplace(); } catch (error) { showError(error); }
  });

  const renderSkillResults = () => {
    const list = byId("skill-results");
    if (!list) return;
    list.innerHTML = "";
    const filtered = skillResults.filter((r) => skillChip === "all" || r.source === skillChip);
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = "No results.";
      list.appendChild(empty);
      return;
    }
    for (const result of filtered) {
      const row = document.createElement("div");
      row.className = "plugin-row";
      const installed = cachedSkills.some((s) => s.name === result.name);
      row.innerHTML = `
        <span class="pname">${escapeHtml(result.name)}</span>
        <span class="pmeta">${escapeHtml(result.source || "")}${result.repo ? ` · ${escapeHtml(result.repo)}` : ""}${result.installs ? ` · ${escapeHtml(result.installs)} installs` : ""}</span>
        <div class="pactions"></div>
        ${result.description ? `<div class="preason">${escapeHtml(result.description)}</div>` : ""}
      `;
      const actions = row.querySelector(".pactions");
      const installBtn = document.createElement("button");
      installBtn.textContent = installed ? "Installed" : "Install";
      installBtn.disabled = installed;
      installBtn.addEventListener("click", async () => {
        try {
          await fetchJson("/api/skills/install", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ source: result.installSource }) });
          await fetchSkills();
          renderSkillResults();
        } catch (error) { showError(error); }
      });
      actions.appendChild(installBtn);
      list.appendChild(row);
    }
  };
  let skillSearchTimer = 0;
  const searchSkills = async () => {
    const status = byId("skill-search-status");
    const q = byId("skill-search")?.value?.trim() || "";
    if (status) status.textContent = "Searching…";
    try {
      const data = await fetchJson(`/api/skills/search?q=${encodeURIComponent(q)}`);
      skillResults = Array.isArray(data?.results) ? data.results : skillResults;
      if (status) {
        const errors = Array.isArray(data?.errors) ? data.errors : [];
        status.textContent = errors.length ? errors.join("; ") : `${skillResults.length} results.`;
      }
      renderSkillResults();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  const debouncedSkillSearch = () => {
    clearTimeout(skillSearchTimer);
    skillSearchTimer = setTimeout(() => searchSkills(), 300);
  };
  const renderCustomize = () => {
    renderPlugins();
    fetchSkills();
    loadGatewayConfig();
  };
  const loadGatewayConfig = async () => {
    try {
      const data = await fetchJson("/api/config");
      const token = data?.token || "";
      const el = byId("c-token");
      if (el) {
        // keep buttons
        const buttons = el.querySelectorAll("button");
        el.textContent = token || "—";
        buttons.forEach((b) => el.append(" ", b));
      }
      const cfg = data?.config?.gateway || {};
      const req = byId("c-require-auth");
      if (req) req.checked = !!cfg.requireAuthForLocal;
      const all = byId("c-approve-all");
      if (all) all.checked = !!cfg.approveAll;
    } catch (error) {
      // ignore
    }
  };
  byId("c-token-copy")?.addEventListener("click", async () => {
    const data = await fetchJson("/api/config").catch(() => null);
    if (data?.token) { try { await navigator.clipboard.writeText(data.token); } catch {} }
  });
  byId("c-token-regen")?.addEventListener("click", async () => {
    try {
      const data = await fetchJson("/api/gateway/token/regenerate", { method: "POST" });
      const el = byId("c-token");
      if (el && data?.token) {
        const buttons = el.querySelectorAll("button");
        el.textContent = data.token;
        buttons.forEach((b) => el.append(" ", b));
      }
    } catch (error) { showError(error); }
  });
  byId("c-require-auth")?.addEventListener("change", async (event) => {
    try { await fetchJson("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gateway: { requireAuthForLocal: event.target.checked } }) }); }
    catch (error) { showError(error); }
  });
  byId("c-approve-all")?.addEventListener("change", async (event) => {
    try { await fetchJson("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gateway: { approveAll: event.target.checked } }) }); }
    catch (error) { showError(error); }
  });
  byId("c-theme")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });
  byId("c-refresh")?.addEventListener("click", () => refresh());
  byId("login-btn")?.addEventListener("click", async () => {
    const token = byId("login-token")?.value?.trim();
    const err = byId("login-error");
    try {
      await fetchJson("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      setToken(token);
      hideLogin();
      refresh();
    } catch (error) {
      if (err) err.textContent = error instanceof Error ? error.message : String(error);
    }
  });
  byId("skill-search-btn")?.addEventListener("click", () => searchSkills());
  byId("skill-search")?.addEventListener("input", debouncedSkillSearch);
  byId("skill-search")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); searchSkills(); } });
  document.querySelectorAll("#skill-chips button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#skill-chips button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      skillChip = btn.getAttribute("data-skillchip") || "all";
      renderSkillResults();
    });
  });
  byId("skill-install-btn")?.addEventListener("click", async () => {
    const input = byId("skill-install-input");
    const value = input?.value?.trim();
    if (!value) return;
    const status = byId("skill-search-status");
    if (status) status.textContent = "Installing…";
    try {
      await fetchJson("/api/skills/install", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ source: { type: "local", path: value } }) });
      if (status) status.textContent = "Installed.";
      if (input) input.value = "";
      await fetchSkills();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  });
  byId("skill-create-btn")?.addEventListener("click", async () => {
    const status = byId("skill-search-status");
    try {
      await fetchJson("/api/skills/create", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({
        name: byId("skill-new-name")?.value?.trim(),
        description: byId("skill-new-description")?.value?.trim(),
        body: byId("skill-new-body")?.value || "",
      }) });
      if (status) status.textContent = "Created.";
      await fetchSkills();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  });

  byId("plugin-install-btn")?.addEventListener("click", async () => {
    const input = byId("plugin-install-input");
    const value = input?.value?.trim();
    if (!value) return;
    const status = byId("plugin-install-status");
    if (status) status.textContent = "Installing…";
    try {
      const body = value.startsWith("http") ? { url: value } : { path: value };
      await fetchJson("/api/plugins/install", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (status) status.textContent = "Installed.";
      if (input) input.value = "";
      await renderPlugins();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  });

  // memory view uses notes already

  // reconnect pill demo: show when fetch fails
  // (kept hidden by default)

  // polling
  const boot = async () => {
    try {
      const status = await fetchJson("/api/auth/status");
      if (status && status.authenticated) { hideLogin(); refresh(); }
      else showLogin();
    } catch {
      showLogin();
    }
  };
  boot();
  setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, 5000);
  setInterval(() => { if (document.visibilityState !== "hidden" && currentView === "chat") fetchChat(); }, 4000);
  setInterval(() => { if (document.visibilityState !== "hidden" && currentView === "screen") refreshScreen(); }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refresh();
      if (currentView === "screen") refreshScreen();
    }
  });
  refreshScreen();

  showView("chat");
})();
