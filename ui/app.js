(() => {
  "use strict";

  const THEME_KEY = "nightclaw.theme";
  const DEFAULT_THEME = "dark";

  /** @param {string} id */
  const byId = (id) => document.getElementById(id);

  /** @param {string | null | undefined} value */
  const text = (value) => (value === null || value === undefined || value === "" ? "—" : String(value));

  /** @param {number} timestampMs */
  const formatTime = (timestampMs) => {
    if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs)) {
      return "—";
    }
    return new Date(timestampMs).toLocaleString();
  };

  /** @param {number | undefined} hours */
  const formatHours = (hours) => `${Number(hours ?? 0).toFixed(2)}h`;

  /** @param {string} theme */
  const applyTheme = (theme) => {
    const resolved = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = resolved;
    const menuBtn = byId("menu-theme");
    if (menuBtn) {
      menuBtn.textContent = resolved === "dark" ? "Switch to light" : "Switch to dark";
    }
  };

  applyTheme(localStorage.getItem(THEME_KEY) || DEFAULT_THEME);

  /** @param {string} id @param {string} value */
  const setText = (id, value) => {
    const node = byId(id);
    if (node) {
      node.textContent = value;
    }
  };

  /** @param {unknown} error */
  const showError = (error) => {
    const banner = byId("error-banner");
    if (!banner) {
      return;
    }
    if (!error) {
      banner.classList.remove("show");
      banner.textContent = "";
      return;
    }
    banner.textContent = error instanceof Error ? error.message : String(error);
    banner.classList.add("show");
  };

  /** @param {string} url @param {RequestInit} [options] */
  const fetchJson = async (url, options) => {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      ...options,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error((payload && payload.error) || `Request failed: HTTP ${response.status}`);
    }
    return payload;
  };

  /** Escape HTML. @param {string} s */
  const escapeHtml = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  /** Inline markdown. @param {string} s (already escaped) */
  const inlineMd = (s) => {
    let out = s;
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return out;
  };

  /** Render markdown to HTML. @param {string} text */
  const renderMarkdown = (text) => {
    const lines = String(text ?? "").split(/\n/);
    let html = "";
    let inCode = false;
    const codeLines = [];
    let listType = null;
    const closeList = () => {
      if (listType) {
        html += `</${listType}>`;
        listType = null;
      }
    };
    const flushCode = () => {
      html += `<pre><code>${codeLines.join("\n")}</code></pre>`;
      codeLines.length = 0;
    };
    for (const rawLine of lines) {
      if (/^```/.test(rawLine.trim())) {
        if (inCode) {
          flushCode();
          inCode = false;
        } else {
          closeList();
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeLines.push(escapeHtml(rawLine));
        continue;
      }
      const trimmed = rawLine.trim();
      if (trimmed === "") {
        closeList();
        continue;
      }
      const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = heading[1].length;
        html += `<h${level}>${inlineMd(escapeHtml(heading[2]))}</h${level}>`;
        continue;
      }
      const ol = trimmed.match(/^\d+\.\s+(.*)$/);
      if (ol) {
        if (listType !== "ol") {
          closeList();
          html += "<ol>";
          listType = "ol";
        }
        html += `<li>${inlineMd(escapeHtml(ol[1]))}</li>`;
        continue;
      }
      const ul = trimmed.match(/^[-*]\s+(.*)$/);
      if (ul) {
        if (listType !== "ul") {
          closeList();
          html += "<ul>";
          listType = "ul";
        }
        html += `<li>${inlineMd(escapeHtml(ul[1]))}</li>`;
        continue;
      }
      closeList();
      html += `<p>${inlineMd(escapeHtml(trimmed))}</p>`;
    }
    closeList();
    if (inCode) {
      flushCode();
    }
    return html;
  };

  /** Copy text to clipboard. @param {string} value */
  const copyText = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // ignore
    }
  };

  // navigation / views
  const views = ["chat", "screen", "overview", "details", "notes"];
  let currentView = "chat";

  /** @param {string} view */
  const showView = (view) => {
    if (!views.includes(view)) {
      view = "chat";
    }
    currentView = view;
    document.querySelectorAll(".view").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-view") === view);
    });
    const composer = byId("composer");
    if (composer) {
      composer.style.display = view === "chat" ? "" : "none";
    }
    // highlight rail icons
    document.querySelectorAll(".rail button.icon[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-view") === view);
    });
    if (view === "screen") {
      refreshScreen();
    }
  };

  // drawer (mobile)
  const openDrawer = () => {
    byId("rail")?.classList.add("open");
    byId("sessions-sheet")?.classList.add("open");
    byId("backdrop")?.classList.add("show");
  };
  const closeDrawer = () => {
    byId("rail")?.classList.remove("open");
    byId("sessions-sheet")?.classList.remove("open");
    byId("backdrop")?.classList.remove("show");
  };

  byId("hamburger")?.addEventListener("click", () => {
    if (byId("rail")?.classList.contains("open")) {
      closeDrawer();
    } else {
      openDrawer();
    }
  });
  byId("backdrop")?.addEventListener("click", closeDrawer);

  // rail icon clicks
  document.querySelectorAll(".rail button.icon").forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.getAttribute("data-view");
      if (view) {
        showView(view);
      }
      if (btn.getAttribute("data-action") === "sessions") {
        const sheet = byId("sessions-sheet");
        if (sheet) {
          sheet.classList.toggle("hidden");
        }
      }
      if (window.matchMedia("(max-width: 767px)").matches) {
        closeDrawer();
      }
    });
  });

  // sessions sheet default visible on desktop
  const sheet = byId("sessions-sheet");
  if (sheet && window.matchMedia("(min-width: 768px)").matches) {
    sheet.classList.remove("hidden");
  } else if (sheet) {
    sheet.classList.add("hidden");
  }

  // actions menu
  const actionsMenu = byId("actions-menu");
  const toggleMenu = () => {
    if (!actionsMenu) return;
    actionsMenu.hidden = !actionsMenu.hidden;
  };
  byId("actions-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  document.addEventListener("click", (e) => {
    if (actionsMenu && !actionsMenu.hidden) {
      const target = e.target;
      if (target !== actionsMenu && !actionsMenu.contains(target) && target !== byId("actions-btn")) {
        actionsMenu.hidden = true;
      }
    }
  });

  const startLoop = async () => {
    try {
      await fetchJson("/api/loop/start", { method: "POST" });
      await refresh();
    } catch (error) {
      showError(error);
    }
  };
  const stopLoop = async () => {
    try {
      await fetchJson("/api/loop/stop", { method: "POST" });
      await refresh();
    } catch (error) {
      showError(error);
    }
  };

  byId("menu-start")?.addEventListener("click", () => {
    actionsMenu.hidden = true;
    startLoop();
  });
  byId("menu-stop")?.addEventListener("click", () => {
    actionsMenu.hidden = true;
    stopLoop();
  });
  byId("menu-refresh")?.addEventListener("click", () => {
    actionsMenu.hidden = true;
    refresh();
  });
  byId("menu-theme")?.addEventListener("click", () => {
    actionsMenu.hidden = true;
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  byId("start-loop")?.addEventListener("click", startLoop);
  byId("stop-loop")?.addEventListener("click", stopLoop);
  byId("reset-view")?.addEventListener("click", () => refresh());

  byId("theme-toggle")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  /** Render sessions list. @param {any} status */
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
    menuBtn.addEventListener("click", (e) => e.stopPropagation());
    row.appendChild(menuBtn);
    list.appendChild(row);

    const title = byId("session-title");
    if (title) {
      title.textContent = "Main session";
    }
  };

  /** @param {any} status */
  const renderStatus = (status) => {
    const state = status.state || {};
    const loopRunning = Boolean(status.loopProcess && status.loopProcess.running);
    const dot = document.querySelector(".rail .avatar .dot");
    // update loop pill not present; use nothing

    setText("session-id", text(status.sessionId));
    setText("day-key", `Day ${text(status.dayKey)}`);
    setText(
      "loop-state",
      status.loopProcess?.running ? "Running" : state.stopReason ? String(state.stopReason) : "Idle",
    );
    setText(
      "loop-detail",
      state.lastError ? `Error: ${state.lastError}` : state.consecutiveErrors ? `${state.consecutiveErrors} consecutive errors` : "No error",
    );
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
    setText(
      "process-info",
      status.loopProcess?.running
        ? `PID ${status.loopProcess.pid ?? "?"} · started ${formatTime(status.loopProcess.startedAt)}`
        : status.loopProcess?.error
          ? `Error: ${status.loopProcess.error}`
          : "Not started",
    );
    setText("state-file", text(status.paths?.stateFile));
    setText("stop-file", text(status.paths?.stopFile));

    const startButton = byId("start-loop");
    const stopButton = byId("stop-loop");
    if (startButton) {
      startButton.disabled = loopRunning;
    }
    if (stopButton) {
      stopButton.disabled = !loopRunning;
    }

    renderSessions(status);
  };

  /** @param {any} notes */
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

  /** Build a message card. @param {any} message */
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
      t.textContent = formatTime(message.time);
      meta.appendChild(t);
    }
    card.appendChild(meta);

    if (Array.isArray(message?.toolCalls) && message.toolCalls.length > 0) {
      for (const call of message.toolCalls) {
        const tc = document.createElement("div");
        tc.className = "toolcall-row";
        const args = String(call?.args ?? "");
        const summary = document.createElement("div");
        summary.textContent = `${call?.name ?? ""}(${args.length > 80 ? args.slice(0, 79) + "…" : args})`;
        tc.appendChild(summary);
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
        body.innerHTML = renderMarkdown(message.text);
        card.appendChild(body);
      }
    }

    // action buttons row (only for non-tool)
    if (!isTool) {
      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const mkBtn = (label, svg, onClick) => {
        const b = document.createElement("button");
        b.type = "button";
        b.title = label;
        b.setAttribute("aria-label", label);
        b.innerHTML = svg;
        if (onClick) {
          b.addEventListener("click", onClick);
        }
        return b;
      };
      const replySvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>';
      const backSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>';
      const copySvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
      const reactSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>';
      actions.appendChild(mkBtn("Reply", replySvg, () => {
        const input = byId("chat-input");
        if (input) {
          input.focus();
        }
      }));
      actions.appendChild(mkBtn("Back", backSvg, null));
      actions.appendChild(mkBtn("Copy markdown", copySvg, () => {
        copyText(String(message?.text ?? ""));
      }));
      actions.appendChild(mkBtn("React", reactSvg, null));
      card.appendChild(actions);
    }

    return card;
  };

  /** Append a failed reply card. @param {string} originalText @param {unknown} error */
  const appendFailedReply = (originalText, error) => {
    const log = byId("chat-log");
    if (!log) return;
    const card = document.createElement("div");
    card.className = "failed-reply";
    const head = document.createElement("div");
    head.className = "fr-head";
    const icon = document.createElement("div");
    icon.className = "fr-icon";
    icon.textContent = "!";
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
      if (input) {
        input.value = originalText;
      }
      await sendChat();
    });
    acts.appendChild(retryBtn);
    card.appendChild(acts);
    log.appendChild(card);
    log.scrollTop = log.scrollHeight;
  };

  /** @param {any} payload */
  const renderChat = (payload) => {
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
    for (const message of messages) {
      log.appendChild(buildMessageCard(message));
    }
    log.scrollTop = log.scrollHeight;
  };

  const fetchChat = async () => {
    try {
      const payload = await fetchJson("/api/chat");
      renderChat(payload);
    } catch (error) {
      // keep usable
    }
  };

  let refreshTimer = null;
  const refresh = async () => {
    try {
      const [status, notes] = await Promise.all([fetchJson("/api/status"), fetchJson("/api/notes")]);
      renderStatus(status);
      renderNotes(notes);
      const input = byId("chat-input");
      const send = byId("chat-send");
      const loopRunning = Boolean(status?.loopProcess?.running);
      if (input) {
        input.disabled = !loopRunning;
      }
      if (send) {
        send.disabled = !loopRunning;
      }
      await fetchChat();
      showError(null);
    } catch (error) {
      showError(error);
    }
  };

  byId("refresh")?.addEventListener("click", () => refresh());

  const sendChat = async () => {
    const input = byId("chat-input");
    const value = input?.value?.trim();
    if (!value) return;
    try {
      await fetchJson("/api/chat", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ text: value }),
      });
      if (input) {
        input.value = "";
      }
      await fetchChat();
    } catch (error) {
      showError(error);
      appendFailedReply(value, error);
    }
  };
  byId("chat-send")?.addEventListener("click", sendChat);
  byId("chat-input")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendChat();
    }
  });

  // screen
  const refreshScreen = () => {
    const img = byId("screen-img");
    const status = byId("screen-status");
    if (!img) return;
    img.onload = () => {
      img.style.display = "block";
      if (status) status.textContent = "Display captured";
    };
    img.onerror = () => {
      img.style.display = "none";
      if (status) status.textContent = "No display available";
    };
    img.src = `/api/screen?ts=${Date.now()}`;
  };

  byId("screen-refresh")?.addEventListener("click", refreshScreen);
  byId("screen-click")?.addEventListener("click", async () => {
    const x = Number(byId("screen-x")?.value);
    const y = Number(byId("screen-y")?.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    try {
      await fetchJson("/api/screen/click", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ x, y }),
      });
      refreshScreen();
    } catch (error) {
      showError(error);
    }
  });
  byId("screen-type")?.addEventListener("click", async () => {
    const value = byId("screen-text")?.value?.trim();
    if (!value) return;
    try {
      await fetchJson("/api/screen/type", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ text: value }),
      });
      const input = byId("screen-text");
      if (input) input.value = "";
      refreshScreen();
    } catch (error) {
      showError(error);
    }
  });

  // polling with visibility pause
  refresh();
  setInterval(() => {
    if (document.visibilityState !== "hidden") {
      refresh();
    }
  }, 5000);
  setInterval(() => {
    if (document.visibilityState !== "hidden" && currentView === "chat") {
      fetchChat();
    }
  }, 4000);
  setInterval(() => {
    if (document.visibilityState !== "hidden" && currentView === "screen") {
      refreshScreen();
    }
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refresh();
      if (currentView === "screen") {
        refreshScreen();
      }
    }
  });
  refreshScreen();

  showView("chat");
})();
