export type CuaSessionStateLike = {
  desktopUnlocked?: boolean;
  display?: string;
};

export type ActionPacingOptions = {
  enabled?: boolean;
  wordsPerMinute?: number;
  maxMs?: number;
};

export function isDisplayLocked(state: CuaSessionStateLike | undefined): boolean {
  if (state?.desktopUnlocked === false) {
    return true;
  }
  return /lock|sleep|off/i.test(state?.display ?? "");
}

export function assertDisplayUnlocked(state: CuaSessionStateLike | undefined): void {
  if (isDisplayLocked(state)) {
    throw new Error("COMPUTER_BLOCKED: blocked: display locked");
  }
}

export function computeReadingDwellMs(
  previousText: string | undefined,
  currentText: string | undefined,
  options: ActionPacingOptions = {},
): number {
  if (options.enabled === false) {
    return 0;
  }
  const previous = previousText?.trim() ?? "";
  const current = currentText?.trim() ?? "";
  if (previous === current) {
    return 0;
  }
  const words = current.split(/\s+/u).filter(Boolean).length;
  const wordsPerMinute = Math.max(60, options.wordsPerMinute ?? 250);
  const milliseconds = Math.round((words / wordsPerMinute) * 60_000);
  return Math.min(options.maxMs ?? 4_000, Math.max(0, milliseconds));
}

export async function dwellBeforeAction(
  milliseconds: number,
  signal?: AbortSignal,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  if (milliseconds <= 0) {
    return;
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("COMPUTER_ABORTED: action pacing was stopped");
  }
  await sleep(milliseconds);
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("COMPUTER_ABORTED: action pacing was stopped");
  }
}
