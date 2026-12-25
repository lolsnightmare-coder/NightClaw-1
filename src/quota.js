export const MS_PER_HOUR = 3_600_000;

/**
 * @param {number} ms
 * @returns {number}
 */
export function hoursFromMs(ms) {
  return Math.max(0, Number(ms) || 0) / MS_PER_HOUR;
}

/**
 * @param {number} ms
 * @returns {string}
 */
export function formatHours(ms) {
  return `${hoursFromMs(ms).toFixed(2)}h`;
}

/**
 * @param {Record<string, any>} [loop]
 */
export function normalizeQuota(loop = {}) {
  const dailyHoursMin = Number(loop.dailyHoursMin ?? 10);
  const dailyHoursMaxRaw = Number(loop.dailyHoursMax ?? 13);
  const totalHoursGoal = Number(loop.totalHoursGoal ?? 184);
  return {
    dailyHoursMin: Number.isFinite(dailyHoursMin) ? Math.max(0, dailyHoursMin) : 10,
    dailyHoursMax: Number.isFinite(dailyHoursMaxRaw)
      ? Math.max(dailyHoursMin || 0, dailyHoursMaxRaw)
      : 13,
    totalHoursGoal: Number.isFinite(totalHoursGoal) ? Math.max(0, totalHoursGoal) : 184,
  };
}

/**
 * @param {number} workMsToday
 * @param {Record<string, any>} [loop]
 */
export function dailyQuotaReached(workMsToday, loop) {
  const quota = normalizeQuota(loop);
  return quota.dailyHoursMax > 0 && workMsToday >= quota.dailyHoursMax * MS_PER_HOUR;
}

/**
 * @param {number} workMsTotal
 * @param {Record<string, any>} [loop]
 */
export function totalGoalReached(workMsTotal, loop) {
  const quota = normalizeQuota(loop);
  return quota.totalHoursGoal > 0 && workMsTotal >= quota.totalHoursGoal * MS_PER_HOUR;
}

/**
 * @param {{ workMsToday?: number, workMsTotal?: number }} state
 * @param {Record<string, any>} [loop]
 */
export function summarizeQuota(state, loop) {
  const quota = normalizeQuota(loop);
  const workMsToday = Math.max(0, Number(state.workMsToday) || 0);
  const workMsTotal = Math.max(0, Number(state.workMsTotal) || 0);
  const remainingTodayMs = Math.max(0, quota.dailyHoursMax * MS_PER_HOUR - workMsToday);
  const remainingTotalMs = Math.max(0, quota.totalHoursGoal * MS_PER_HOUR - workMsTotal);
  return {
    ...quota,
    hoursToday: hoursFromMs(workMsToday),
    hoursTotal: hoursFromMs(workMsTotal),
    remainingTodayHours: hoursFromMs(remainingTodayMs),
    remainingTotalHours: hoursFromMs(remainingTotalMs),
    dailyReached: dailyQuotaReached(workMsToday, loop),
    totalReached: totalGoalReached(workMsTotal, loop),
  };
}
