import fs from "node:fs/promises";
import path from "node:path";

export type NightclawRestConfig = {
  workMinutes?: number;
  restMinutes?: number;
};

export type RestDecisionInput = {
  now?: number;
  lastWorkStartMs?: number;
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
  const lastStart = input.lastWorkStartMs ?? now;
  const workElapsedMs = Math.max(0, now - lastStart);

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

  const nextWakeTime = shouldRest ? calculateNextWakeTime(now, restMinutes) : null;
  return { shouldRest, reason, workElapsedMs, workLimitMs, restMs, nextWakeTime };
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