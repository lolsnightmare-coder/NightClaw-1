import { clearRestState, decideRest, logRestEnd, logRestStart, readNextWakeTime, saveNextWakeTime } from "./nightclaw-rest.js";

export type RestSchedulerOptions = {
  honorSavedWake?: boolean;
  workMinutes?: number;
  restMinutes?: number;
  lastWorkStartMs?: number;
  savedLastWorkStartMs?: number;
  progressRatio?: number;
  urgent?: boolean;
  stateFile?: string;
  onRestStart?: (message: string, nextWakeTime: number) => void;
  onRestEnd?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  abortSignal?: AbortSignal;
};

export async function runRestCycle(options: RestSchedulerOptions = {}): Promise<{ rested: boolean; nextWakeTime: number | null }> {
  const baseSleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const signal = options.abortSignal;
  const sleep = async (ms: number) => {
    if (signal?.aborted) return;
    await Promise.race([
      baseSleep(ms),
      new Promise<void>((resolve) => {
        if (!signal) return;
        const onAbort = () => resolve();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  };
  // If a wake time was already saved (by the agent's own rest decision),
  // resume from it instead of deciding again. Interactive turns may opt out
  // of honoring a stale saved wake so a user request is not blocked.
  if (options.stateFile && options.honorSavedWake !== false) {
    const savedWake = await readNextWakeTime(options.stateFile);
    if (savedWake !== null && savedWake > Date.now()) {
      const startMsg = logRestStart(savedWake);
      options.onRestStart?.(startMsg, savedWake);
      console.log(startMsg);
      const remaining = Math.max(0, savedWake - Date.now());
      await sleep(remaining);
      if (!signal?.aborted) {
        await clearRestState(options.stateFile);
      }
      const endMsg = logRestEnd();
      options.onRestEnd?.(endMsg);
      console.log(endMsg);
      return { rested: !signal?.aborted, nextWakeTime: savedWake };
    }
  }
  const decision = decideRest({
    now: Date.now(),
    lastWorkStartMs: options.lastWorkStartMs,
    savedLastWorkStartMs: options.savedLastWorkStartMs,
    stateFile: options.stateFile,
    workMinutes: options.workMinutes,
    restMinutes: options.restMinutes,
    progressRatio: options.progressRatio,
    urgent: options.urgent,
  });
  if (!decision.shouldRest || decision.nextWakeTime === null) {
    return { rested: false, nextWakeTime: decision.nextWakeTime };
  }
  if (options.stateFile) {
    await saveNextWakeTime(options.stateFile, decision.nextWakeTime, options.lastWorkStartMs);
  }
  const startMsg = logRestStart(decision.nextWakeTime);
  options.onRestStart?.(startMsg, decision.nextWakeTime);
  console.log(startMsg);

  const remaining = Math.max(0, decision.nextWakeTime - Date.now());
  await sleep(remaining);
  if (!signal?.aborted) {
    if (options.stateFile) await clearRestState(options.stateFile);
  }

  const endMsg = logRestEnd();
  options.onRestEnd?.(endMsg);
  console.log(endMsg);
  return { rested: !signal?.aborted, nextWakeTime: decision.nextWakeTime };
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