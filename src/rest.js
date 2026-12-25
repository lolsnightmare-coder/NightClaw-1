export const DEFAULT_WORK_MINUTES = 50;
export const DEFAULT_REST_MINUTES = 10;

/**
 * @param {Record<string, any>} [loop]
 */
export function resolveRestConfig(loop = {}) {
  const workMinutes = Number(loop.workMinutes ?? DEFAULT_WORK_MINUTES);
  const restMinutes = Number(loop.restMinutes ?? DEFAULT_REST_MINUTES);
  return {
    workMinutes: Number.isFinite(workMinutes) ? Math.max(1, workMinutes) : DEFAULT_WORK_MINUTES,
    restMinutes: Number.isFinite(restMinutes) ? Math.max(1, restMinutes) : DEFAULT_REST_MINUTES,
  };
}

/**
 * @param {number} now
 * @param {number} restMinutes
 * @returns {number}
 */
export function calculateNextWakeTime(now, restMinutes) {
  return now + Math.max(1, restMinutes) * 60_000;
}

/**
 * Decide whether the agent must rest now.
 * @param {{
 *   now?: number,
 *   workMsSinceRest?: number,
 *   workMinutes?: number,
 *   restMinutes?: number,
 *   progressComplete?: boolean,
 *   urgent?: boolean
 * }} [input]
 */
export function decideRest(input = {}) {
  const now = input.now ?? Date.now();
  const { workMinutes, restMinutes } = resolveRestConfig({
    workMinutes: input.workMinutes,
    restMinutes: input.restMinutes,
  });
  const workLimitMs = workMinutes * 60_000;
  const restMs = restMinutes * 60_000;
  const workElapsedMs = Math.max(0, input.workMsSinceRest ?? 0);

  let shouldRest = false;
  let reason = "continue working";
  if (input.urgent === true) {
    reason = "urgent work remains";
  } else if (workElapsedMs >= workLimitMs) {
    shouldRest = true;
    reason = `work limit reached (${workMinutes}m)`;
  } else if (input.progressComplete === true) {
    shouldRest = true;
    reason = "progress complete";
  }
  return {
    shouldRest,
    reason,
    workElapsedMs,
    workLimitMs,
    restMs,
    nextWakeAt: shouldRest ? calculateNextWakeTime(now, restMinutes) : null,
  };
}
