import { readJsonFile, writeJsonFile } from "./util.js";

export const LOOP_STATE_VERSION = 1;
const MAX_HISTORY_ENTRIES = 50;

/**
 * @param {string} dayKey
 * @param {string} sessionPrefix
 */
export function createFreshState(dayKey, sessionPrefix) {
  return {
    version: LOOP_STATE_VERSION,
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
    restingUntil: null,
    workMsTotal: 0,
    workMsToday: 0,
    workMsSinceRest: 0,
    history: [],
  };
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function numberOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Normalize a saved loop state. Accepts version 1 states written by older
 * NightClaw loop builds and adds the hours and rest fields when they are
 * missing.
 * @param {unknown} value
 */
export function normalizeLoopState(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = /** @type {Record<string, any>} */ (value);
  if (
    record.version !== LOOP_STATE_VERSION ||
    typeof record.dayKey !== "string" ||
    typeof record.sessionId !== "string"
  ) {
    return null;
  }
  const history = Array.isArray(record.history)
    ? record.history
        .filter(
          (entry) =>
            Boolean(entry) &&
            typeof entry === "object" &&
            typeof entry.summary === "string",
        )
        .slice(-MAX_HISTORY_ENTRIES)
    : [];
  return {
    version: LOOP_STATE_VERSION,
    dayKey: record.dayKey,
    sessionId: record.sessionId,
    turnsTotal: numberOr(record.turnsTotal, 0),
    turnsToday: numberOr(record.turnsToday, 0),
    consecutiveErrors: numberOr(record.consecutiveErrors, 0),
    lastTurnAt: typeof record.lastTurnAt === "number" ? record.lastTurnAt : null,
    lastOutput: typeof record.lastOutput === "string" ? record.lastOutput : "",
    lastError: typeof record.lastError === "string" ? record.lastError : null,
    stopReason: typeof record.stopReason === "string" ? record.stopReason : null,
    wakeAt: typeof record.wakeAt === "number" ? record.wakeAt : null,
    restingUntil: typeof record.restingUntil === "number" ? record.restingUntil : null,
    workMsTotal: Math.max(0, numberOr(record.workMsTotal, 0)),
    workMsToday: Math.max(0, numberOr(record.workMsToday, 0)),
    workMsSinceRest: Math.max(0, numberOr(record.workMsSinceRest, 0)),
    history,
  };
}

/**
 * @param {string} stateFile
 */
export async function readLoopState(stateFile) {
  return normalizeLoopState(await readJsonFile(stateFile, null));
}

/**
 * @param {string} stateFile
 * @param {any} state
 */
export async function writeLoopState(stateFile, state) {
  await writeJsonFile(stateFile, state);
}
