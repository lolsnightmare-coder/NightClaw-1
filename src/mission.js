import { formatHours, normalizeQuota } from "./quota.js";
import { truncate } from "./util.js";

export const STOP_MARKERS = ["QUOTA DONE", "DAY DONE", "TASK COMPLETE"];

/**
 * @param {number} timestampMs
 * @returns {string}
 */
export function localDayKey(timestampMs) {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * @param {number} timestampMs
 * @returns {number}
 */
export function nextLocalMidnight(timestampMs) {
  const date = new Date(timestampMs);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0).getTime();
}

/**
 * @param {string} text
 * @returns {"QUOTA DONE" | "DAY DONE" | "TASK COMPLETE" | null}
 */
export function detectStopMarker(text) {
  const upper = String(text ?? "").toUpperCase();
  /** @type {{ marker: "QUOTA DONE" | "DAY DONE" | "TASK COMPLETE", index: number } | null} */
  let best = null;
  for (const marker of STOP_MARKERS) {
    const index = upper.lastIndexOf(marker);
    if (index < 0) {
      continue;
    }
    if (!best || index > best.index) {
      best = { marker: /** @type {"QUOTA DONE" | "DAY DONE" | "TASK COMPLETE"} */ (marker), index };
    }
  }
  return best?.marker ?? null;
}

/**
 * Extract the YOUR MISSION section from AGENTS.md. Falls back to the full text
 * when no section heading exists.
 * @param {string} text
 * @returns {string}
 */
export function extractMission(text) {
  const lines = String(text ?? "").split(/\r?\n/u);
  const startIndex = lines.findIndex((line) => /^\s{0,3}#{0,6}\s*YOUR MISSION\b/iu.test(line));
  if (startIndex < 0) {
    return String(text ?? "").trim();
  }
  const heading = /^\s{0,3}(#{1,6})\s+/u.exec(lines[startIndex] ?? "");
  const level = heading ? (heading[1]?.length ?? 0) : 0;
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

/**
 * @param {{ config?: any, paths: { stateDir: string }, cwd?: string }} context
 * @returns {string}
 */
export function buildSystemPrompt(context) {
  const loop = context.config?.loop ?? {};
  const quota = normalizeQuota(loop);
  const workspaceDir = loop.workspaceDir || context.cwd || process.cwd();
  return [
    "You are NightClaw, an autonomous coding agent.",
    `Workspace: ${workspaceDir}`,
    `Loop state folder: ${context.paths.stateDir}`,
    `Daily quota: ${quota.dailyHoursMin} to ${quota.dailyHoursMax} hours of coding each day. Total goal: ${quota.totalHoursGoal} hours. Check the green timer.`,
    "",
    "Rules:",
    "- Follow the YOUR MISSION section in the user message.",
    "- Fix your own errors. Re-read the error, change the code or command, and test again.",
    "- Write the devlog only when the game loads with no error. After that, wait for GitHub sync.",
    "- Check the green timer. Stop at your own daily quota.",
    "- Before a rest, write a memory note. The loop schedules the wake.",
    "- Use tools for real work. Do not claim a check passed unless you ran it and saw the result.",
    "- End your final reply with exactly one stop marker only when it is true: QUOTA DONE, DAY DONE, or TASK COMPLETE.",
    "- Stop when the stop file exists or the loop stops. Do not work around a stop.",
    "",
    "Tools: screen_screenshot, mouse, keyboard, read_file, write_file, shell, memory_note.",
  ].join("\n");
}

/**
 * @param {string} mission
 * @param {any} state
 * @param {number} turnNumber
 * @param {any} [config]
 * @returns {string}
 */
export function buildTurnMessage(mission, state, turnNumber, config) {
  const loop = config?.loop ?? {};
  const quota = normalizeQuota(loop);
  const lastResult = String(state.lastOutput ?? "").trim();
  const lines = [
    String(mission).trim(),
    "",
    "---",
    "NightClaw loop progress:",
    `Day: ${state.dayKey}`,
    `Session: ${state.sessionId}`,
    `Turn: ${turnNumber}`,
    `Completed turns today: ${state.turnsToday}`,
    `Hours today: ${formatHours(state.workMsToday ?? 0)} of ${quota.dailyHoursMax}h daily cap (minimum ${quota.dailyHoursMin}h)`,
    `Hours total: ${formatHours(state.workMsTotal ?? 0)} of ${quota.totalHoursGoal}h goal`,
    `Green timer: check it now. Your own daily quota is yours to track within ${quota.dailyHoursMin}-${quota.dailyHoursMax}h.`,
    lastResult ? `Last turn result:\n${truncate(lastResult, 1_500)}` : "Last turn result: none yet",
    typeof state.wakeAt === "number"
      ? `Scheduled wake: ${new Date(state.wakeAt).toISOString()}`
      : "",
    "",
    "Continue the mission from this progress without repeating finished work.",
    "Fix your own errors. Write the devlog only when the game loads with no error, then wait for GitHub sync.",
    "Reply with a short status. End with QUOTA DONE, DAY DONE, or TASK COMPLETE only when it is true for this mission.",
  ].filter((line) => line !== "");
  return lines.join("\n");
}

/**
 * @param {any} state
 * @param {string} reason
 * @param {number} at
 * @param {any} [config]
 * @returns {string}
 */
export function formatLoopMemoryNote(state, reason, at, config) {
  const quota = normalizeQuota(config?.loop ?? {});
  return [
    "# NightClaw loop memory note",
    "",
    `- Day: ${state.dayKey}`,
    `- Session: ${state.sessionId}`,
    `- Stopped at: ${new Date(at).toISOString()}`,
    `- Reason: ${reason}`,
    `- Turns today: ${state.turnsToday} (total ${state.turnsTotal})`,
    `- Hours today: ${formatHours(state.workMsToday ?? 0)} of ${quota.dailyHoursMax}h`,
    `- Hours total: ${formatHours(state.workMsTotal ?? 0)} of ${quota.totalHoursGoal}h`,
    state.wakeAt
      ? `- Scheduled wake: ${new Date(state.wakeAt).toISOString()}`
      : "- Scheduled wake: none",
    "",
    "## Last result",
    String(state.lastOutput ?? "").trim() || "(none)",
    "",
  ].join("\n");
}

/**
 * @param {any} state
 * @param {number} at
 * @param {number} wakeAt
 * @param {any} [config]
 * @returns {string}
 */
export function formatRestNote(state, at, wakeAt, config) {
  const quota = normalizeQuota(config?.loop ?? {});
  return [
    "# NightClaw rest memory note",
    "",
    `- Day: ${state.dayKey}`,
    `- Session: ${state.sessionId}`,
    `- Rest started at: ${new Date(at).toISOString()}`,
    `- Scheduled wake: ${new Date(wakeAt).toISOString()}`,
    `- Turns today: ${state.turnsToday} (total ${state.turnsTotal})`,
    `- Hours today: ${formatHours(state.workMsToday ?? 0)} of ${quota.dailyHoursMax}h`,
    `- Hours total: ${formatHours(state.workMsTotal ?? 0)} of ${quota.totalHoursGoal}h`,
    "",
    "## Last result",
    String(state.lastOutput ?? "").trim() || "(none)",
    "",
  ].join("\n");
}
