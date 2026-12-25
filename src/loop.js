import {
  appendTextFile,
  fileExists,
  oneLine,
  readJsonFile,
  sleep as defaultSleep,
  truncate,
  writeJsonFile,
} from "./util.js";
import { createLoopPaths } from "./config.js";
import {
  buildTurnMessage,
  detectStopMarker,
  formatLoopMemoryNote,
  formatRestNote,
  localDayKey,
  nextLocalMidnight,
} from "./mission.js";
import {
  createFreshState,
  readLoopState,
  writeLoopState,
} from "./loop-state.js";
import { decideRest, resolveRestConfig } from "./rest.js";
import { dailyQuotaReached, totalGoalReached } from "./quota.js";

export const STOP_MARKERS = ["QUOTA DONE", "DAY DONE", "TASK COMPLETE"];

const DEFAULT_SESSION_PREFIX = "nightclaw-loop";
const DEFAULT_TURN_TIMEOUT_MS = 900_000;
const DEFAULT_IDLE_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_HISTORY_ENTRIES = 50;
const MAX_LAST_OUTPUT_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 240;

/**
 * @param {string} reason
 * @returns {boolean}
 */
function isMarker(reason) {
  return reason === "QUOTA DONE" || reason === "DAY DONE" || reason === "TASK COMPLETE";
}

/**
 * Run the persistent NightClaw agent loop with one steady session per local
 * day.
 *
 * @param {{
 *   config?: any,
 *   paths?: ReturnType<typeof createLoopPaths>,
 *   stateDir?: string,
 *   mission: string,
 *   runTurn: (request: { sessionId: string, message: string, timeoutMs: number, turn: number }) => Promise<{ output: string, exitCode?: number | null, timedOut?: boolean, error?: string }>,
 *   now?: () => number,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   onEvent?: (event: any) => void,
 *   signal?: AbortSignal,
 *   turnTimeoutMs?: number,
 *   idleMs?: number,
 *   maxTurns?: number,
 *   once?: boolean,
 *   waitForWake?: boolean
 * }} options
 */
export async function runNightclawLoop(options) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const emit = options.onEvent ?? (() => undefined);
  const config = options.config ?? {};
  const paths = options.paths ?? createLoopPaths(options.stateDir ?? config.stateDir ?? ".", config);
  const loopConfig = config.loop ?? {};
  const sessionPrefix =
    String(config.agent?.sessionPrefix || "").trim() || DEFAULT_SESSION_PREFIX;
  const turnTimeoutMs = Math.max(
    1_000,
    options.turnTimeoutMs ??
      (Number(config.agent?.turnTimeoutSeconds ?? 900) || 900) * 1_000,
  );
  const idleMs = Math.max(0, options.idleMs ?? Number(loopConfig.idleMs ?? DEFAULT_IDLE_MS));
  const maxTurns = Math.max(0, options.maxTurns ?? 0);
  const once = options.once === true;
  const waitForWake = options.waitForWake === true;
  const restConfig = resolveRestConfig(loopConfig);
  const mission = String(options.mission ?? "").trim();
  if (!mission) {
    throw new Error("nightclaw agent loop requires a non-empty mission prompt");
  }

  /** @type {any} */
  let state = await readLoopState(paths.stateFile);
  let turnsRun = 0;
  const signal = options.signal;

  /**
   * @param {string} reason
   * @param {number} at
   * @param {any} current
   * @param {{ skipNote?: boolean }} [extra]
   */
  const finish = async (reason, at, current, extra = {}) => {
    current.stopReason = reason;
    await writeLoopState(paths.stateFile, current);
    if (!extra.skipNote && isMarker(reason)) {
      await appendTextFile(
        paths.memoryFile,
        `${formatLoopMemoryNote(current, reason, at, config)}\n`,
      );
    }
    emit({ type: "stop", reason, wakeAt: current.wakeAt });
    return {
      stopped: true,
      reason,
      state: current,
      sessionId: current.sessionId,
      turnsRun,
    };
  };

  /**
   * Record a marker or quota stop. When waitForWake is on and the wake time is
   * in the future, write the memory note, sleep until the wake, clear the stop
   * and continue with the next day. Returns null when the loop must continue.
   * @param {"QUOTA DONE" | "DAY DONE" | "TASK COMPLETE"} reason
   * @param {number} at
   * @param {any} current
   * @param {number | null} wakeAt
   */
  const stopOrWait = async (reason, at, current, wakeAt) => {
    current.stopReason = reason;
    current.wakeAt = wakeAt;
    await writeLoopState(paths.stateFile, current);
    await appendTextFile(
      paths.memoryFile,
      `${formatLoopMemoryNote(current, reason, at, config)}\n`,
    );
    await appendTextFile(
      paths.logFile,
      `${new Date(at).toISOString()} session=${current.sessionId} marker=${reason} wake=${wakeAt ? new Date(wakeAt).toISOString() : "-"}\n`,
    );
    emit({ type: "stop", reason, wakeAt });
    if (waitForWake && wakeAt !== null && wakeAt > at && !signal?.aborted) {
      emit({ type: "idle", sleepMs: wakeAt - at });
      await sleep(wakeAt - at, signal);
      if (signal?.aborted) {
        return null;
      }
      current.stopReason = null;
      current.wakeAt = null;
      current.restingUntil = null;
      await writeLoopState(paths.stateFile, current);
      return null;
    }
    return {
      stopped: true,
      reason,
      state: current,
      sessionId: current.sessionId,
      turnsRun,
    };
  };

  while (true) {
    const nowMs = now();
    const dayKey = localDayKey(nowMs);
    if (!state) {
      state = createFreshState(dayKey, sessionPrefix);
    } else if (state.dayKey !== dayKey) {
      const previousDayKey = state.dayKey;
      state.dayKey = dayKey;
      state.sessionId = `${sessionPrefix}-${dayKey}`;
      state.turnsToday = 0;
      state.workMsToday = 0;
      state.workMsSinceRest = 0;
      state.restingUntil = null;
      state.stopReason = null;
      state.wakeAt = null;
      state.consecutiveErrors = 0;
      state.lastError = null;
      emit({ type: "day-reset", previousDayKey, dayKey, sessionId: state.sessionId });
      await writeLoopState(paths.stateFile, state);
    }
    const current = state;

    if (signal?.aborted) {
      return finish("aborted", now(), current, { skipNote: true });
    }

    // Honor a stop marker saved by an earlier process. The mission stays
    // complete until the state file is reset. Quota and day stops wait for
    // their wake time.
    if (current.stopReason && isMarker(current.stopReason)) {
      if (current.stopReason === "TASK COMPLETE" && current.wakeAt === null) {
        emit({ type: "stop", reason: "TASK COMPLETE", wakeAt: null });
        return {
          stopped: true,
          reason: "TASK COMPLETE",
          state: current,
          sessionId: current.sessionId,
          turnsRun,
        };
      }
      if (typeof current.wakeAt === "number" && current.wakeAt > nowMs) {
        emit({ type: "idle", sleepMs: current.wakeAt - nowMs });
        await sleep(current.wakeAt - nowMs, signal);
        continue;
      }
      current.stopReason = null;
      current.wakeAt = null;
      await writeLoopState(paths.stateFile, current);
    } else if (current.stopReason) {
      current.stopReason = null;
      current.wakeAt = null;
    }

    // Honor a rest schedule saved by an earlier process.
    if (typeof current.restingUntil === "number") {
      if (current.restingUntil > nowMs) {
        emit({ type: "idle", sleepMs: current.restingUntil - nowMs });
        await sleep(current.restingUntil - nowMs, signal);
        if (signal?.aborted) {
          return finish("aborted", now(), current, { skipNote: true });
        }
      }
      current.restingUntil = null;
      current.workMsSinceRest = 0;
      await writeLoopState(paths.stateFile, current);
      emit({ type: "rest-end", at: now() });
      continue;
    }

    if (paths.stopFile && (await fileExists(paths.stopFile))) {
      return finish("stop-file", now(), current, { skipNote: true });
    }

    if (totalGoalReached(current.workMsTotal, loopConfig)) {
      const stopped = await stopOrWait("TASK COMPLETE", now(), current, null);
      if (stopped) {
        return stopped;
      }
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      continue;
    }
    if (dailyQuotaReached(current.workMsToday, loopConfig)) {
      const stopped = await stopOrWait("QUOTA DONE", now(), current, nextLocalMidnight(now()));
      if (stopped) {
        return stopped;
      }
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      continue;
    }
    if (maxTurns > 0 && turnsRun >= maxTurns) {
      return finish("max-turns", now(), current, { skipNote: true });
    }
    if (once && turnsRun >= 1) {
      return finish("once", now(), current, { skipNote: true });
    }

    const turnNumber = current.turnsToday + 1;
    let message = buildTurnMessage(mission, current, turnNumber, config);
    try {
      const pending = await readJsonFile(paths.chatInputFile, []);
      const inputs = Array.isArray(pending)
        ? pending
            .map((entry) => (entry && typeof entry.text === "string" ? entry.text.trim() : ""))
            .filter(Boolean)
        : [];
      if (inputs.length > 0) {
        message += `\n\n---\nUser messages since last turn:\n${inputs
          .map((text, index) => `${index + 1}. ${text}`)
          .join("\n")}`;
      }
      await writeJsonFile(paths.chatInputFile, []);
    } catch {
      // Keep the turn running even if the chat input file is unreadable.
    }
    emit({ type: "turn-start", dayKey: current.dayKey, sessionId: current.sessionId, turn: turnNumber });
    const turnStartedAt = now();
    /** @type {{ output: string, exitCode?: number | null, timedOut?: boolean, error?: string }} */
    let result;
    try {
      result = await options.runTurn({
        sessionId: current.sessionId,
        message,
        timeoutMs: turnTimeoutMs,
        turn: turnNumber,
      });
    } catch (error) {
      result = { output: "", error: error instanceof Error ? error.message : String(error) };
    }
    turnsRun += 1;
    const finishedAt = now();
    const elapsedMs = Math.max(0, finishedAt - turnStartedAt);
    current.workMsToday += elapsedMs;
    current.workMsTotal += elapsedMs;
    current.workMsSinceRest += elapsedMs;

    const failed =
      result.timedOut === true ||
      Boolean(result.error) ||
      (typeof result.exitCode === "number" && result.exitCode !== 0);

    if (failed) {
      current.consecutiveErrors += 1;
      current.lastError = result.timedOut
        ? `turn timed out after ${turnTimeoutMs}ms`
        : result.error ?? `agent turn exited with code ${result.exitCode}`;
      current.lastTurnAt = finishedAt;
      await writeLoopState(paths.stateFile, current);
      await appendTextFile(
        paths.logFile,
        `${new Date(finishedAt).toISOString()} session=${current.sessionId} turn=${turnNumber} day=${current.dayKey} error=${JSON.stringify(current.lastError)}\n`,
      );
      const retryInMs = Math.min(
        Math.max(idleMs, 1_000) * 2 ** Math.min(current.consecutiveErrors - 1, 6),
        MAX_BACKOFF_MS,
      );
      emit({
        type: "turn-error",
        dayKey: current.dayKey,
        sessionId: current.sessionId,
        turn: turnNumber,
        error: current.lastError,
        timedOut: result.timedOut === true,
        retryInMs,
      });
      await sleep(retryInMs, signal);
      continue;
    }

    const marker = detectStopMarker(result.output);
    const summary = oneLine(result.output, MAX_SUMMARY_CHARS);
    current.consecutiveErrors = 0;
    current.lastError = null;
    current.lastTurnAt = finishedAt;
    current.lastOutput = truncate(result.output, MAX_LAST_OUTPUT_CHARS);
    current.turnsTotal += 1;
    current.turnsToday += 1;
    current.history = [
      ...current.history,
      { dayKey: current.dayKey, turn: turnNumber, at: finishedAt, summary },
    ].slice(-MAX_HISTORY_ENTRIES);
    await writeLoopState(paths.stateFile, current);
    await appendTextFile(
      paths.logFile,
      `${new Date(finishedAt).toISOString()} session=${current.sessionId} turn=${turnNumber} day=${current.dayKey} marker=${marker ?? "-"} output=${JSON.stringify(summary)}\n`,
    );
    emit({
      type: "turn-complete",
      dayKey: current.dayKey,
      sessionId: current.sessionId,
      turn: turnNumber,
      marker,
      output: summary,
    });

    if (marker) {
      const wakeAt = marker === "TASK COMPLETE" ? null : nextLocalMidnight(finishedAt);
      const stopped = await stopOrWait(marker, finishedAt, current, wakeAt);
      if (stopped) {
        return stopped;
      }
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      continue;
    }

    if (totalGoalReached(current.workMsTotal, loopConfig)) {
      const stopped = await stopOrWait("TASK COMPLETE", finishedAt, current, null);
      if (stopped) {
        return stopped;
      }
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      continue;
    }
    if (dailyQuotaReached(current.workMsToday, loopConfig)) {
      const stopped = await stopOrWait("QUOTA DONE", finishedAt, current, nextLocalMidnight(finishedAt));
      if (stopped) {
        return stopped;
      }
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      continue;
    }

    if (once) {
      return finish("once", finishedAt, current, { skipNote: true });
    }

    const restDecision = decideRest({
      now: finishedAt,
      workMsSinceRest: current.workMsSinceRest,
      workMinutes: restConfig.workMinutes,
      restMinutes: restConfig.restMinutes,
    });
    if (restDecision.shouldRest && restDecision.nextWakeAt !== null) {
      const wakeAt = restDecision.nextWakeAt;
      current.restingUntil = wakeAt;
      await writeLoopState(paths.stateFile, current);
      await appendTextFile(
        paths.memoryFile,
        `${formatRestNote(current, finishedAt, wakeAt, config)}\n`,
      );
      await appendTextFile(
        paths.logFile,
        `${new Date(finishedAt).toISOString()} session=${current.sessionId} rest=${new Date(wakeAt).toISOString()} reason=${JSON.stringify(restDecision.reason)}\n`,
      );
      emit({ type: "rest-start", wakeAt, reason: restDecision.reason });
      await sleep(Math.max(0, wakeAt - now()), signal);
      if (signal?.aborted) {
        return finish("aborted", now(), current, { skipNote: true });
      }
      current.restingUntil = null;
      current.workMsSinceRest = 0;
      await writeLoopState(paths.stateFile, current);
      emit({ type: "rest-end", at: now() });
      continue;
    }

    emit({ type: "idle", sleepMs: idleMs });
    await sleep(idleMs, signal);
  }
}
