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
    const button = byId("theme-toggle");
    if (button) {
      button.textContent = resolved === "dark" ? "Light theme" : "Dark theme";
    }
  };

  applyTheme(localStorage.getItem(THEME_KEY) || DEFAULT_THEME);

  byId("theme-toggle")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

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

  /** @param {string} width */
  const setBar = (id, percent) => {
    const node = byId(id);
    if (node) {
      node.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    }
  };

  /** @param {any} status */
  const renderStatus = (status) => {
    const state = status.state || {};
    const quota = status.quota || {};
    const loopRunning = Boolean(status.loopProcess && status.loopProcess.running);
    const dot = byId("loop-dot");
    if (dot) {
      dot.className = `dot ${loopRunning ? "on" : status.loopProcess && status.loopProcess.error ? "err" : "off"}`;
    }
    setText("loop-pill-text", loopRunning ? "Loop running" : "Loop idle");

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
    setText(
      "quota-today",
      `Quota ${quota.dailyHoursMin ?? 0}–${quota.dailyHoursMax ?? 0}h, ${formatHours(quota.remainingTodayHours)} left today`,
    );
    const dailyPercent = quota.dailyHoursMax > 0 ? (Number(status.hoursToday ?? 0) / quota.dailyHoursMax) * 100 : 0;
    setBar("bar-today", dailyPercent);

    setText("hours-total", formatHours(status.hoursTotal));
    setText("quota-total", `Goal ${quota.totalHoursGoal ?? 0}h, ${formatHours(quota.remainingTotalHours)} left`);
    const totalPercent = quota.totalHoursGoal > 0 ? (Number(status.hoursTotal ?? 0) / quota.totalHoursGoal) * 100 : 0;
    setBar("bar-total", totalPercent);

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
    setText("version", `NightClaw ${status.version ?? ""}`);
    const startButton = byId("start-loop");
    const stopButton = byId("stop-loop");
    if (startButton) {
      startButton.disabled = loopRunning;
    }
    if (stopButton) {
      stopButton.disabled = !loopRunning;
    }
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

  let loopRunning = false;

  /** @param {any} payload */
  const renderChat = (payload) => {
    const log = byId("chat-log");
    if (!log) {
      return;
    }
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    log.innerHTML = "";
    if (messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = "No messages yet.";
      log.appendChild(empty);
      return;
    }
    const makeCollapsible = (text) => {
      const wrap = document.createElement("div");
      const LIMIT = 400;
      const full = String(text ?? "");
      const short = full.length > LIMIT ? `${full.slice(0, LIMIT)}…` : full;
      const body = document.createElement("div");
      body.className = "chat-text";
      body.textContent = full.length > LIMIT ? short : full;
      wrap.appendChild(body);
      if (full.length > LIMIT) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chat-more";
        btn.textContent = "Show more";
        let expanded = false;
        btn.addEventListener("click", () => {
          expanded = !expanded;
          body.textContent = expanded ? full : short;
          btn.textContent = expanded ? "Show less" : "Show more";
        });
        wrap.appendChild(btn);
      }
      return wrap;
    };
    for (const message of messages) {
      const row = document.createElement("div");
      const role = String(message?.role ?? "");
      row.className = `chat-row ${role === "user" ? "user" : role === "tool" ? "tool" : "assistant"}`;
      const meta = document.createElement("div");
      meta.className = "meta";
      const label =
        role === "assistant" ? "Agent" : role === "user" ? "You" : role === "tool" ? `Tool${message?.name ? " · " + message.name : ""}` : role;
      meta.textContent = `${label}${message?.time ? " · " + formatTime(message.time) : ""}`;
      row.appendChild(meta);
      if (Array.isArray(message?.toolCalls)) {
        for (const call of message.toolCalls) {
          const callEl = document.createElement("div");
          callEl.className = "toolcall";
          const args = String(call?.args ?? "");
          callEl.textContent = `${call?.name ?? ""}(${args.length > 80 ? args.slice(0, 79) + "…" : args})`;
          row.appendChild(callEl);
        }
      }
      if (typeof message?.text === "string" && message.text.trim() !== "") {
        if (role === "tool") {
          const summary = message.text.split(/\n/)[0].slice(0, 120);
          const summaryEl = document.createElement("div");
          summaryEl.className = "tool-summary";
          summaryEl.textContent = summary || "(no output)";
          row.appendChild(summaryEl);
          const details = document.createElement("details");
          details.className = "tool-details";
          const s = document.createElement("summary");
          s.textContent = "Show output";
          details.appendChild(s);
          const out = document.createElement("pre");
          out.className = "tool-output";
          out.textContent = message.text.length > 4000 ? `${message.text.slice(0, 4000)}…` : message.text;
          details.appendChild(out);
          row.appendChild(details);
        } else {
          row.appendChild(makeCollapsible(message.text));
        }
      }
      log.appendChild(row);
    }
    log.scrollTop = log.scrollHeight;
  };

  const fetchChat = async () => {
    try {
      const payload = await fetchJson("/api/chat");
      renderChat(payload);
    } catch (error) {
      // Keep the UI usable even if chat loading fails.
    }
  };

  const refresh = async () => {
    try {
      const [status, notes] = await Promise.all([fetchJson("/api/status"), fetchJson("/api/notes")]);
      renderStatus(status);
      renderNotes(notes);
      loopRunning = Boolean(status?.loopProcess?.running);
      const input = byId("chat-input");
      const send = byId("chat-send");
      const chatStatus = byId("chat-status");
      if (input) {
        input.disabled = !loopRunning;
      }
      if (send) {
        send.disabled = !loopRunning;
      }
      if (chatStatus) {
        chatStatus.textContent = loopRunning ? "Loop running" : "Loop idle";
      }
      await fetchChat();
      showError(null);
    } catch (error) {
      showError(error);
    }
  };

  byId("refresh")?.addEventListener("click", () => {
    refresh();
  });

  const updateNav = () => {
    const hash = (location.hash || "#chat").toLowerCase();
    document.querySelectorAll(".sidebar-nav a").forEach((link) => {
      link.classList.toggle("active", link.getAttribute("href") === hash);
    });
  };
  window.addEventListener("hashchange", updateNav);
  updateNav();
  byId("reset-view")?.addEventListener("click", () => {
    refresh();
  });
  byId("start-loop")?.addEventListener("click", async () => {
    try {
      await fetchJson("/api/loop/start", { method: "POST" });
      await refresh();
    } catch (error) {
      showError(error);
    }
  });
  byId("stop-loop")?.addEventListener("click", async () => {
    try {
      await fetchJson("/api/loop/stop", { method: "POST" });
      await refresh();
    } catch (error) {
      showError(error);
    }
  });

  const sendChat = async () => {
    const input = byId("chat-input");
    const text = input?.value?.trim();
    if (!text) {
      return;
    }
    try {
      await fetchJson("/api/chat", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (input) {
        input.value = "";
      }
      await fetchChat();
    } catch (error) {
      showError(error);
    }
  };
  byId("chat-send")?.addEventListener("click", sendChat);
  byId("chat-input")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendChat();
    }
  });

  const refreshScreen = () => {
    const img = byId("screen-img");
    const status = byId("screen-status");
    if (!img) {
      return;
    }
    img.onload = () => {
      img.style.display = "block";
      if (status) {
        status.textContent = "Display captured";
      }
    };
    img.onerror = () => {
      img.style.display = "none";
      if (status) {
        status.textContent = "No display available";
      }
    };
    img.src = `/api/screen?ts=${Date.now()}`;
  };

  byId("screen-refresh")?.addEventListener("click", refreshScreen);
  byId("screen-click")?.addEventListener("click", async () => {
    const x = Number(byId("screen-x")?.value);
    const y = Number(byId("screen-y")?.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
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
    const text = byId("screen-text")?.value?.trim();
    if (!text) {
      return;
    }
    try {
      await fetchJson("/api/screen/type", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const input = byId("screen-text");
      if (input) {
        input.value = "";
      }
      refreshScreen();
    } catch (error) {
      showError(error);
    }
  });

  refresh();
  setInterval(refresh, 5000);
  setInterval(() => {
    if (document.visibilityState !== "hidden") {
      fetchChat();
      refreshScreen();
    }
  }, 4000);
  setInterval(() => {
    if (document.visibilityState !== "hidden") {
      refreshScreen();
    }
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      fetchChat();
      refreshScreen();
    }
  });
  refreshScreen();
})();
