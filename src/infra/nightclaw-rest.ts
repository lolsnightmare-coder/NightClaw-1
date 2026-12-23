import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

export type NightclawRestConfig = {
  workMinutes?: number;
  restMinutes?: number;
};

export type RestDecisionInput = {
  now?: number;
  lastWorkStartMs?: number;
  savedLastWorkStartMs?: number;
  stateLastWorkStartMs?: number;
  restStateLastWorkStartMs?: number;
  stateFile?: string;
  workMinutes?: number;
  restMinutes?: number;
  // real progress: number of completed tasks / total, 0..1
  progressRatio?: number;
  // true if there is urgent work that must continue
  urgent?: boolean;
};

export type RestDecision = {
  shouldRest: boolean;
  reason: string;
  lastWorkStartMsMissing?: boolean;
  lastWorkStartMsSource?: "provided" | "saved" | "missing";
  workElapsedMs: number;
  workLimitMs: number;
  restMs: number;
  nextWakeTime: number | null;
};

const DEFAULT_WORK_MINUTES = 50;
const DEFAULT_REST_MINUTES = 10;

export function resolveRestConfig(config?: NightclawRestConfig): { workMinutes: number; restMinutes: number } {
  const workMinutes = config?.workMinutes ?? DEFAULT_WORK_MINUTES;
  const restMinutes = config?.restMinutes ?? DEFAULT_REST_MINUTES;
  return { workMinutes: Math.max(1, workMinutes), restMinutes: Math.max(1, restMinutes) };
}

export function calculateNextWakeTime(now: number, restMinutes: number): number {
  return now + Math.max(1, restMinutes) * 60 * 1000;
}

export function decideRest(input: RestDecisionInput = {}): RestDecision {
  const now = input.now ?? Date.now();
  const { workMinutes, restMinutes } = resolveRestConfig({
    workMinutes: input.workMinutes,
    restMinutes: input.restMinutes,
  });
  const workLimitMs = workMinutes * 60 * 1000;
  const restMs = restMinutes * 60 * 1000;

  let savedLastWorkStartMs = input.savedLastWorkStartMs ?? input.stateLastWorkStartMs ?? input.restStateLastWorkStartMs;
  if (savedLastWorkStartMs === undefined && typeof input.stateFile === "string") {
    try {
      const raw = fsSync.readFileSync(input.stateFile, "utf8");
      const parsed = JSON.parse(raw) as { lastWorkStartMs?: unknown };
      if (typeof parsed.lastWorkStartMs === "number") savedLastWorkStartMs = parsed.lastWorkStartMs;
    } catch {
      // ignore
    }
  }

  const provided = typeof input.lastWorkStartMs === "number";
  const saved = !provided && typeof savedLastWorkStartMs === "number";
  const lastWorkStartMsMissing = !provided && !saved;
  const resolvedLastStart = provided
    ? input.lastWorkStartMs!
    : saved
      ? savedLastWorkStartMs!
      : now;
  const lastStart = resolvedLastStart;
  const workElapsedMs = Math.max(0, now - lastStart);
  const lastWorkStartMsSource: "provided" | "saved" | "missing" = provided ? "provided" : saved ? "saved" : "missing";

  let shouldRest = false;
  let reason = "continue working";
  if (input.urgent === true) {
    reason = "urgent work remains";
  } else if (workElapsedMs >= workLimitMs) {
    shouldRest = true;
    reason = `work limit reached (${workMinutes}m)`;
  } else if (typeof input.progressRatio === "number" && input.progressRatio >= 1) {
    shouldRest = true;
    reason = "task complete";
  }
  if (lastWorkStartMsMissing && !shouldRest && reason === "continue working") {
    reason = "last work start missing";
  }

  const nextWakeTime = shouldRest ? calculateNextWakeTime(now, restMinutes) : null;
  return {
    shouldRest,
    reason,
    workElapsedMs,
    workLimitMs,
    restMs,
    nextWakeTime,
    lastWorkStartMsMissing,
    lastWorkStartMsSource,
  };
}

export async function saveNextWakeTime(
  filePath: string,
  nextWakeTime: number,
  lastWorkStartMs?: number,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(
    filePath,
    JSON.stringify({ nextWakeTime, lastWorkStartMs, savedAt: Date.now() }),
    "utf8",
  );
}

export async function readNextWakeTime(filePath: string): Promise<number | null> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as { nextWakeTime?: number };
    return typeof parsed.nextWakeTime === "number" ? parsed.nextWakeTime : null;
  } catch {
    return null;
  }
}

export type RestState = { nextWakeTime: number | null; lastWorkStartMs?: number };

export async function readRestState(filePath: string): Promise<RestState | null> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as { nextWakeTime?: unknown; lastWorkStartMs?: unknown };
    const nextWakeTime = typeof parsed.nextWakeTime === "number" ? parsed.nextWakeTime : null;
    const lastWorkStartMs =
      typeof parsed.lastWorkStartMs === "number" ? parsed.lastWorkStartMs : undefined;
    return { nextWakeTime, lastWorkStartMs };
  } catch {
    return null;
  }
}

export async function clearRestState(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // ignore
  }
}

export function isResting(now: number, nextWakeTime: number): boolean {
  return now < nextWakeTime;
}

export function logRestStart(nextWakeTime: number): string {
  return `rest start; next wake at ${new Date(nextWakeTime).toISOString()}`;
}

export function logRestEnd(): string {
  return "rest end; resuming work";
}