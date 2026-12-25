import test from "node:test";
import assert from "node:assert/strict";
import {
  MS_PER_HOUR,
  dailyQuotaReached,
  formatHours,
  hoursFromMs,
  normalizeQuota,
  summarizeQuota,
  totalGoalReached,
} from "../src/quota.js";
import {
  calculateNextWakeTime,
  decideRest,
  resolveRestConfig,
} from "../src/rest.js";
import {
  buildSystemPrompt,
  buildTurnMessage,
  detectStopMarker,
  extractMission,
  formatLoopMemoryNote,
  formatRestNote,
  localDayKey,
  nextLocalMidnight,
} from "../src/mission.js";

test("quota helpers track daily and total hours", () => {
  const loop = { dailyHoursMin: 10, dailyHoursMax: 13, totalHoursGoal: 184 };
  assert.equal(hoursFromMs(MS_PER_HOUR), 1);
  assert.equal(formatHours(1.5 * MS_PER_HOUR), "1.50h");
  assert.equal(dailyQuotaReached(12 * MS_PER_HOUR, loop), false);
  assert.equal(dailyQuotaReached(13 * MS_PER_HOUR, loop), true);
  assert.equal(totalGoalReached(183 * MS_PER_HOUR, loop), false);
  assert.equal(totalGoalReached(184 * MS_PER_HOUR, loop), true);
  const summary = summarizeQuota({ workMsToday: 5 * MS_PER_HOUR, workMsTotal: 100 * MS_PER_HOUR }, loop);
  assert.equal(summary.hoursToday, 5);
  assert.equal(summary.hoursTotal, 100);
  assert.equal(summary.remainingTodayHours, 8);
  assert.equal(summary.remainingTotalHours, 84);
  assert.equal(normalizeQuota({ dailyHoursMin: 12, dailyHoursMax: 8 }).dailyHoursMax, 12);
});

test("rest decisions use work blocks, rest length and next wake time", () => {
  const now = 1_000_000;
  assert.deepEqual(resolveRestConfig({}), { workMinutes: 50, restMinutes: 10 });
  assert.equal(calculateNextWakeTime(now, 10), now + 10 * 60_000);
  const notYet = decideRest({ now, workMsSinceRest: 10 * 60_000, workMinutes: 50, restMinutes: 10 });
  assert.equal(notYet.shouldRest, false);
  assert.equal(notYet.nextWakeAt, null);
  const due = decideRest({ now, workMsSinceRest: 50 * 60_000, workMinutes: 50, restMinutes: 10 });
  assert.equal(due.shouldRest, true);
  assert.equal(due.reason, "work limit reached (50m)");
  assert.equal(due.nextWakeAt, now + 10 * 60_000);
  const urgent = decideRest({ now, workMsSinceRest: 60 * 60_000, urgent: true });
  assert.equal(urgent.shouldRest, false);
  const complete = decideRest({ now, workMsSinceRest: 1, progressComplete: true });
  assert.equal(complete.shouldRest, true);
  assert.equal(complete.reason, "progress complete");
});

test("mission extraction, stop markers, day boundaries and prompts", () => {
  const text = [
    "# Agent notes",
    "Intro text.",
    "",
    "## YOUR MISSION",
    "Code 10 to 13 hours a day until 184 hours total.",
    "Stop at your daily quota.",
    "",
    "## Other section",
    "Ignore this.",
  ].join("\n");
  const mission = extractMission(text);
  assert.match(mission, /YOUR MISSION/);
  assert.match(mission, /10 to 13 hours/);
  assert.doesNotMatch(mission, /Ignore this/);
  assert.equal(extractMission("  Build the game.  "), "Build the game.");

  assert.equal(detectStopMarker("All done. QUOTA DONE"), "QUOTA DONE");
  assert.equal(detectStopMarker("TASK COMPLETE"), "TASK COMPLETE");
  assert.equal(detectStopMarker("DAY DONE and QUOTA DONE"), "QUOTA DONE");
  assert.equal(detectStopMarker("still working"), null);

  const noon = new Date(2026, 11, 25, 12, 0, 0).getTime();
  assert.equal(localDayKey(noon), "2026-12-25");
  assert.equal(localDayKey(nextLocalMidnight(noon)), "2026-12-26");

  const config = {
    loop: {
      dailyHoursMin: 10,
      dailyHoursMax: 13,
      totalHoursGoal: 184,
      workspaceDir: "/work/game",
    },
  };
  const state = {
    version: 1,
    dayKey: "2026-12-25",
    sessionId: "nightclaw-loop-2026-12-25",
    turnsTotal: 2,
    turnsToday: 2,
    consecutiveErrors: 0,
    lastTurnAt: 1,
    lastOutput: "Fixed the timer.",
    lastError: null,
    stopReason: null,
    wakeAt: null,
    restingUntil: null,
    workMsTotal: 2 * MS_PER_HOUR,
    workMsToday: MS_PER_HOUR,
    workMsSinceRest: 0,
    history: [],
  };
  const message = buildTurnMessage("YOUR MISSION: ship", state, 3, config);
  assert.match(message, /YOUR MISSION: ship/);
  assert.match(message, /Fixed the timer\./);
  assert.match(message, /Completed turns today: 2/);
  assert.match(message, /Hours today: 1\.00h of 13h daily cap/);
  assert.match(message, /Hours total: 2\.00h of 184h goal/);
  assert.match(message, /green timer/iu);
  assert.match(message, /devlog only when the game loads with no error/iu);

  const system = buildSystemPrompt({ config, paths: { stateDir: "/state" }, cwd: "/work" });
  assert.match(system, /You are NightClaw/);
  assert.match(system, /\/work\/game/);
  assert.match(system, /QUOTA DONE, DAY DONE, or TASK COMPLETE/);
  assert.match(system, /memory_note/);

  const stopNote = formatLoopMemoryNote({ ...state, stopReason: "QUOTA DONE", wakeAt: 42 }, "QUOTA DONE", 1000, config);
  assert.match(stopNote, /Reason: QUOTA DONE/);
  assert.match(stopNote, /Hours today: 1\.00h of 13h/);
  assert.match(stopNote, /Scheduled wake: 1970-01-01T00:00:00\.042Z/);
  const restNote = formatRestNote(state, 1000, 2000, config);
  assert.match(restNote, /rest memory note/);
  assert.match(restNote, /Scheduled wake: 1970-01-01T00:00:02\.000Z/);
});
