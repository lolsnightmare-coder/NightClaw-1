import { decideRest, logRestEnd, logRestStart, readNextWakeTime, saveNextWakeTime } from "./nightclaw-rest.js";

export type RestSchedulerOptions = {
  workMinutes?: number;
  restMinutes?: number;
  lastWorkStartMs?: number;
  progressRatio?: number;
  urgent?: boolean;
  stateFile?: string;
  onRestStart?: (message: string, nextWakeTime: number) => void;
  onRestEnd?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
};

export async function runRestCycle(options: RestSchedulerOptions = {}): Promise<{ rested: boolean; nextWakeTime: number }> {
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  // If a wake time was already saved (by the agent's own rest decision),
  // resume from it instead of deciding again.
  if (options.stateFile) {
    const savedWake = await readNextWakeTime(options.stateFile);
    if (savedWake !== null && savedWake > Date.now()) {
      const startMsg = logRestStart(savedWake);
      options.onRestStart?.(startMsg, savedWake);
      console.log(startMsg);
      const remaining = Math.max(0, savedWake - Date.now());
      await sleep(remaining);
      const endMsg = logRestEnd();
      options.onRestEnd?.(endMsg);
      console.log(endMsg);
      return { rested: true, nextWakeTime: savedWake };
    }
  }
  const decision = decideRest({
    now: Date.now(),
    lastWorkStartMs: options.lastWorkStartMs,
    workMinutes: options.workMinutes,
    restMinutes: options.restMinutes,
    progressRatio: options.progressRatio,
    urgent: options.urgent,
  });
  if (!decision.shouldRest) {
    return { rested: false, nextWakeTime: decision.nextWakeTime };
  }
  if (options.stateFile) {
    await saveNextWakeTime(options.stateFile, decision.nextWakeTime);
  }
  const startMsg = logRestStart(decision.nextWakeTime);
  options.onRestStart?.(startMsg, decision.nextWakeTime);
  console.log(startMsg);

  const remaining = Math.max(0, decision.nextWakeTime - Date.now());
  await sleep(remaining);

  const endMsg = logRestEnd();
  options.onRestEnd?.(endMsg);
  console.log(endMsg);
  return { rested: true, nextWakeTime: decision.nextWakeTime };
}

export async function resumeIfResting(stateFile: string, now = Date.now()): Promise<boolean> {
  const nextWake = await readNextWakeTime(stateFile);
  if (nextWake === null || now >= nextWake) {
    return false;
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await sleep(nextWake - now);
  console.log(logRestEnd());
  return true;
}