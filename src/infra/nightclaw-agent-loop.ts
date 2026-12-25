import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type NightclawAgentLoopStopMarker = "QUOTA DONE" | "DAY DONE" | "TASK COMPLETE";

export type NightclawAgentLoopStopReason =
  | NightclawAgentLoopStopMarker
  | "stop-file"
  | "max-turns"
  | "once"
  | "aborted";

export type NightclawAgentTurnRequest = {
  sessionId: string;
  message: string;
  timeoutMs: number;
  turn: number;
};

export type NightclawAgentTurnResult = {
  output: string;
  exitCode?: number | null;
  timedOut?: boolean;
  error?: string;
};

export type NightclawAgentLoopHistoryEntry = {
  dayKey: string;
  turn: number;
  at: number;
  summary: string;
};

export type NightclawAgentLoopState = {
  version: 1;
  dayKey: string;
  sessionId: string;
  turnsTotal: number;
  turnsToday: number;
  consecutiveErrors: number;
  lastTurnAt: number | null;
  lastOutput: string;
  lastError: string | null;
  stopReason: NightclawAgentLoopStopReason | null;
  wakeAt: number | null;
  history: NightclawAgentLoopHistoryEntry[];
};

export type NightclawAgentLoopEvent =
  | { type: "turn-start"; dayKey: string; sessionId: string; turn: number }
  | {
      type: "turn-complete";
      dayKey: string;
      sessionId: string;
      turn: number;
      marker: NightclawAgentLoopStopMarker | null;
      output: string;
    }
  | {
      type: "turn-error";
      dayKey: string;
      sessionId: string;
      turn: number;
      error: string;
      timedOut: boolean;
      retryInMs: number;
    }
  | { type: "day-reset"; previousDayKey: string; dayKey: string; sessionId: string }
  | { type: "stop"; reason: NightclawAgentLoopStopReason; wakeAt: number | null }
  | { type: "idle"; sleepMs: number };

export type NightclawAgentLoopResult = {
  stopped: true;
  reason: NightclawAgentLoopStopReason;
  state: NightclawAgentLoopState;
  sessionId: string;
  turnsRun: number;
};

export type NightclawAgentLoopOptions = {
  mission: string;
  stateFile: string;
  logFile: string;
  memoryFile?: string;
  stopFile?: string;
  sessionPrefix?: string;
  turnTimeoutMs?: number;
  idleMs?: number;
  maxTurns?: number;
  once?: boolean;
  now?: () => number;
  runTurn: (request: NightclawAgentTurnRequest) => Promise<NightclawAgentTurnResult>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  fileExists?: (filePath: string) => Promise<boolean>;
  readTextFile?: (filePath: string) => Promise<string>;
  writeTextFile?: (filePath: string, content: string) => Promise<void>;
  appendTextFile?: (filePath: string, content: string) => Promise<void>;
  signal?: AbortSignal;
  onEvent?: (event: NightclawAgentLoopEvent) => void;
};

export type NightclawAgentLoopPaths = {
  stateDir: string;
  stateFile: string;
  logFile: string;
  memoryFile: string;
  stopFile: string;
};

const DEFAULT_SESSION_PREFIX = "nightclaw-loop";
const DEFAULT_TURN_TIMEOUT_MS = 900_000;
const DEFAULT_IDLE_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_HISTORY_ENTRIES = 50;
const MAX_LAST_OUTPUT_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 240;

const STOP_MARKERS: readonly NightclawAgentLoopStopMarker[] = [
  "QUOTA DONE",
  "DAY DONE",
  "TASK COMPLETE",
];

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function truncate(value: string, limit: number): string {
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 1)}…`;
}

function oneLine(value: string, limit: number): string {
  return truncate(value.replace(/\s+/gu, " "), limit);
}

export function localDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function nextLocalMidnight(timestampMs: number): number {
  const date = new Date(timestampMs);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0).getTime();
}

export function detectNightclawStopMarker(text: string): NightclawAgentLoopStopMarker | null {
  const upper = text.toUpperCase();
  let best: { marker: NightclawAgentLoopStopMarker; index: number } | null = null;
  for (const marker of STOP_MARKERS) {
    const index = upper.lastIndexOf(marker);
    if (index < 0) {
      continue;
    }
    if (!best || index > best.index) {
      best = { marker, index };
    }
  }
  return best?.marker ?? null;
}

export function extractNightclawMission(text: string): string {
  const lines = text.split(/\r?\n/u);
  const startIndex = lines.findIndex((line) =>
    /^\s{0,3}#{0,6}\s*YOUR MISSION\b/iu.test(line),
  );
  if (startIndex < 0) {
    return text.trim();
  }
  const heading = /^\s{0,3}(#{1,6})\s+/u.exec(lines[startIndex] ?? "");
  const level = heading ? heading[1]?.length ?? 0 : 0;
  let endIndex = lines.length;
  if (level > 0) {
    for (let index = startIndex + 1; index < lines.length; index += 1) {
      const match = /^\s{0,3}(#{1,6})\s+/u.exec(lines[index] ?? "");
      if (match && (match[1]?.length ?? 0) <= level) {
        endIndex = index;
        break;
      }
    }
  }
  return lines.slice(startIndex, endIndex).join("\n").trim();
}

export function buildNightclawAgentTurnMessage(
  mission: string,
  state: NightclawAgentLoopState,
  turnNumber: number,
): string {
  const lastResult = state.lastOutput.trim();
  const progressLines = [
    `Day: ${state.dayKey}`,
    `Session: ${state.sessionId}`,
    `Turn: ${turnNumber}`,
    `Completed turns today: ${state.turnsToday}`,
    lastResult ? `Last turn result:\n${truncate(lastResult, 1_500)}` : "Last turn result: none yet",
    state.wakeAt ? `Scheduled wake: ${new Date(state.wakeAt).toISOString()}` : "",
  ].filter(Boolean);
  return [
    mission.trim(),
    "",
    "---",
    "NightClaw loop progress:",
    ...progressLines,
    "",
    "Continue the mission from this progress without repeating finished work.",
    "Reply with a short status. End with QUOTA DONE, DAY DONE, or TASK COMPLETE only when it is true for this mission.",
  ].join("\n");
}

export function formatNightclawAgentLoopMemoryNote(
  state: NightclawAgentLoopState,
  reason: NightclawAgentLoopStopReason,
  at: number,
): string {
  return [
    "# NightClaw loop memory note",
    "",
    `- Day: ${state.dayKey}`,
    `- Session: ${state.sessionId}`,
    `- Stopped at: ${new Date(at).toISOString()}`,
    `- Reason: ${reason}`,
    `- Turns today: ${state.turnsToday} (total ${state.turnsTotal})`,
    state.wakeAt
      ? `- Scheduled wake: ${new Date(state.wakeAt).toISOString()}`
      : "- Scheduled wake: none",
    "",
    "## Last result",
    state.lastOutput.trim() || "(none)",
    "",
  ].join("\n");
}

export function resolveNightclawAgentLoopStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NIGHTCLAW_LOOP_STATE_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".openclaw", "nightclaw-loop");
}

export function createNightclawAgentLoopPaths(stateDir: string): NightclawAgentLoopPaths {
  const resolved = path.resolve(stateDir);
  return {
    stateDir: resolved,
    stateFile: path.join(resolved, "state.json"),
    logFile: path.join(resolved, "agent_decisions.log"),
    memoryFile: path.join(resolved, "memory-note.md"),
    stopFile: path.join(resolved, "STOP"),
  };
}

function createFreshState(dayKey: string, sessionPrefix: string): NightclawAgentLoopState {
  return {
    version: 1,
    dayKey,
    sessionId: `${sessionPrefix}-${dayKey}`,
    turnsTotal: 0,
    turnsToday: 0,
    consecutiveErrors: 0,
    lastTurnAt: null,
    lastOutput: "",
    lastError: null,
    stopReason: null,
    wakeAt: null,
    history: [],
  };
}

function normalizeState(value: unknown): NightclawAgentLoopState | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Partial<NightclawAgentLoopState>;
  if (
    record.version !== 1 ||
    typeof record.dayKey !== "string" ||
    typeof record.sessionId !== "string"
  ) {
    return null;
  }
  return {
    version: 1,
    dayKey: record.dayKey,
    sessionId: record.sessionId,
    turnsTotal: typeof record.turnsTotal === "number" ? record.turnsTotal : 0,
    turnsToday: typeof record.turnsToday === "number" ? record.turnsToday : 0,
    consecutiveErrors:
      typeof record.consecutiveErrors === "number" ? record.consecutiveErrors : 0,
    lastTurnAt: typeof record.lastTurnAt === "number" ? record.lastTurnAt : null,
    lastOutput: typeof record.lastOutput === "string" ? record.lastOutput : "",
    lastError: typeof record.lastError === "string" ? record.lastError : null,
    stopReason: typeof record.stopReason === "string" ? record.stopReason : null,
    wakeAt: typeof record.wakeAt === "number" ? record.wakeAt : null,
    history: Array.isArray(record.history)
      ? record.history
          .filter(
            (entry): entry is NightclawAgentLoopHistoryEntry =>
              Boolean(entry) &&
              typeof entry === "object" &&
              typeof (entry as NightclawAgentLoopHistoryEntry).summary === "string",
          )
          .slice(-MAX_HISTORY_ENTRIES)
      : [],
  };
}

export async function readNightclawAgentLoopState(
  stateFile: string,
  readTextFile: (filePath: string) => Promise<string> = (filePath) => fs.readFile(filePath, "utf8"),
): Promise<NightclawAgentLoopState | null> {
  try {
    const raw = await readTextFile(stateFile);
    return normalizeState(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function writeState(
  writeTextFile: (filePath: string, content: string) => Promise<void>,
  stateFile: string,
  state: NightclawAgentLoopState,
): Promise<void> {
  await writeTextFile(stateFile, `${JSON.stringify(state, null, 2)}\n`);
}

export async function runNightclawAgentLoop(
  options: NightclawAgentLoopOptions,
): Promise<NightclawAgentLoopResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const fileExists =
    options.fileExists ??
    (async (filePath: string) => {
      try {
        await fs.access(filePath);
        return true;
      } catch {
        return false;
      }
    });
  const readTextFile =
    options.readTextFile ?? ((filePath: string) => fs.readFile(filePath, "utf8"));
  const writeTextFile =
    options.writeTextFile ??
    (async (filePath: string, content: string) => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, content, "utf8");
    });
  const appendTextFile =
    options.appendTextFile ??
    (async (filePath: string, content: string) => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.appendFile(filePath, content, "utf8");
    });
  const emit = options.onEvent ?? (() => undefined);
  const sessionPrefix = options.sessionPrefix?.trim() || DEFAULT_SESSION_PREFIX;
  const turnTimeoutMs = Math.max(1_000, options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS);
  const idleMs = Math.max(0, options.idleMs ?? DEFAULT_IDLE_MS);
  const maxTurns = Math.max(0, options.maxTurns ?? 0);
  const mission = options.mission.trim();
  if (!mission) {
    throw new Error("nightclaw agent loop requires a non-empty mission prompt");
  }

  let state = await readNightclawAgentLoopState(options.stateFile, readTextFile);
  let turnsRun = 0;

  const finish = async (
    reason: NightclawAgentLoopStopReason,
    at: number,
    current: NightclawAgentLoopState,
  ): Promise<NightclawAgentLoopResult> => {
    current.stopReason = reason;
    await writeState(writeTextFile, options.stateFile, current);
    if (
      options.memoryFile &&
      (reason === "QUOTA DONE" || reason === "DAY DONE" || reason === "TASK COMPLETE")
    ) {
      await appendTextFile(
        options.memoryFile,
        `${formatNightclawAgentLoopMemoryNote(current, reason, at)}\n`,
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
      state.stopReason = null;
      state.wakeAt = null;
      state.consecutiveErrors = 0;
      state.lastError = null;
      emit({ type: "day-reset", previousDayKey, dayKey, sessionId: state.sessionId });
    }
    const current = state;
    if (options.signal?.aborted) {
      return finish("aborted", nowMs, current);
    }
    // A new process run resumes the same day thread instead of staying stopped.
    state.stopReason = null;

    if (options.stopFile && (await fileExists(options.stopFile))) {
      return finish("stop-file", nowMs, current);
    }
    if (maxTurns > 0 && turnsRun >= maxTurns) {
      return finish("max-turns", nowMs, current);
    }
    if (options.once && turnsRun >= 1) {
      return finish("once", nowMs, current);
    }

    const turnNumber = state.turnsToday + 1;
    const message = buildNightclawAgentTurnMessage(mission, state, turnNumber);
    emit({ type: "turn-start", dayKey, sessionId: state.sessionId, turn: turnNumber });

    let result: NightclawAgentTurnResult;
    try {
      result = await options.runTurn({
        sessionId: state.sessionId,
        message,
        timeoutMs: turnTimeoutMs,
        turn: turnNumber,
      });
    } catch (error) {
      result = { output: "", error: error instanceof Error ? error.message : String(error) };
    }
    turnsRun += 1;
    const finishedAt = now();
    const failed =
      result.timedOut === true ||
      Boolean(result.error) ||
      (typeof result.exitCode === "number" && result.exitCode !== 0);

    if (failed) {
      state.consecutiveErrors += 1;
      state.lastError = result.timedOut
        ? `turn timed out after ${turnTimeoutMs}ms`
        : result.error ?? `agent turn exited with code ${result.exitCode}`;
      state.lastTurnAt = finishedAt;
      await writeState(writeTextFile, options.stateFile, state);
      await appendTextFile(
        options.logFile,
        `${new Date(finishedAt).toISOString()} session=${state.sessionId} turn=${turnNumber} day=${state.dayKey} error=${JSON.stringify(state.lastError)}\n`,
      );
      const retryInMs = Math.min(
        Math.max(idleMs, 1_000) * 2 ** Math.min(state.consecutiveErrors - 1, 6),
        MAX_BACKOFF_MS,
      );
      emit({
        type: "turn-error",
        dayKey: state.dayKey,
        sessionId: state.sessionId,
        turn: turnNumber,
        error: state.lastError,
        timedOut: result.timedOut === true,
        retryInMs,
      });
      await sleep(retryInMs, options.signal);
      continue;
    }

    const marker = detectNightclawStopMarker(result.output);
    const summary = oneLine(result.output, MAX_SUMMARY_CHARS);
    state.consecutiveErrors = 0;
    state.lastError = null;
    state.lastTurnAt = finishedAt;
    state.lastOutput = truncate(result.output, MAX_LAST_OUTPUT_CHARS);
    state.turnsTotal += 1;
    state.turnsToday += 1;
    state.history = [
      ...state.history,
      { dayKey: state.dayKey, turn: turnNumber, at: finishedAt, summary },
    ].slice(-MAX_HISTORY_ENTRIES);
    if (marker) {
      state.stopReason = marker;
      state.wakeAt = marker === "TASK COMPLETE" ? null : nextLocalMidnight(finishedAt);
    }
    await writeState(writeTextFile, options.stateFile, state);
    await appendTextFile(
      options.logFile,
      `${new Date(finishedAt).toISOString()} session=${state.sessionId} turn=${turnNumber} day=${state.dayKey} marker=${marker ?? "-"} output=${JSON.stringify(summary)}\n`,
    );
    emit({
      type: "turn-complete",
      dayKey: state.dayKey,
      sessionId: state.sessionId,
      turn: turnNumber,
      marker,
      output: summary,
    });
    if (marker) {
      return finish(marker, finishedAt, current);
    }
    if (options.once) {
      return finish("once", finishedAt, current);
    }
    emit({ type: "idle", sleepMs: idleMs });
    await sleep(idleMs, options.signal);
  }
}
