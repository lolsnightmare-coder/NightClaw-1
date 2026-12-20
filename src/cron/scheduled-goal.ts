export const SCHEDULED_GOAL_MARKER_PREFIX = "[nightclaw-scheduled-goal ";

export type ScheduledGoalSpec = {
  goalId: string;
  endsAt?: number;
  tokenBudget?: number;
  runtimeBudgetMs?: number;
};

export type ScheduledGoalJobParams = {
  sessionKey: string;
  goalId: string;
  objective?: string;
  intervalMs?: number;
  cronExpr?: string;
  tz?: string;
  endsAt?: number;
  tokenBudget?: number;
  runtimeBudgetMs?: number;
  timeoutSeconds?: number;
  idleOnly?: boolean;
  name?: string;
};

export type ScheduledGoalRunState = {
  activeRunId?: string;
  consecutiveNoProgress: number;
  totalRuntimeMs: number;
  lastBlocker?: string;
  lastStateHash?: string;
};

export type ScheduledGoalGateInput = {
  now: number;
  jobEnabled: boolean;
  spec: ScheduledGoalSpec;
  goal?: { id: string; status: string; tokensUsed: number; tokenBudget?: number; origin?: "owner" | "bot" };
  session: { idle: boolean };
  grant: { valid: boolean; reason?: string };
  state: ScheduledGoalRunState;
  limits?: {
    dailyTokenLimit?: number;
    dailyRuntimeLimitMs?: number;
    usedTodayTokens?: number;
    usedTodayRuntimeMs?: number;
  };
};

export type ScheduledGoalDecision =
  | { action: "run"; continuation: "goal"; goalId: string; reason: string }
  | { action: "skip"; reason: string }
  | { action: "disable"; reason: string };

export const MAX_CONSECUTIVE_NO_PROGRESS_RUNS = 3;

export function createScheduledGoalRunState(): ScheduledGoalRunState {
  return { consecutiveNoProgress: 0, totalRuntimeMs: 0 };
}

function scheduledGoalMessage(spec: ScheduledGoalSpec, objective?: string): string {
  const marker = `${SCHEDULED_GOAL_MARKER_PREFIX}${JSON.stringify(spec)}]`;
  return [
    "Continue the active goal for this session. Read its goal state first, do one bounded step, update the Workboard checkpoint, and stop when blocked or finished.",
    objective ? `Goal: ${objective}` : undefined,
    marker,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function buildScheduledGoalJobParams(
  params: ScheduledGoalJobParams,
): Record<string, unknown> {
  const sessionKey = params.sessionKey.trim();
  if (!sessionKey) {
    throw new Error("sessionKey required");
  }
  const goalId = params.goalId.trim();
  if (!goalId) {
    throw new Error("goalId required");
  }
  const hasEvery = params.intervalMs !== undefined;
  const hasCron = params.cronExpr !== undefined;
  if (hasEvery === hasCron) {
    throw new Error("set exactly one of intervalMs or cronExpr");
  }
  if (hasEvery && (!Number.isFinite(params.intervalMs) || (params.intervalMs ?? 0) <= 0)) {
    throw new Error("intervalMs must be positive");
  }
  const spec: ScheduledGoalSpec = {
    goalId,
    ...(params.endsAt !== undefined ? { endsAt: params.endsAt } : {}),
    ...(params.tokenBudget !== undefined ? { tokenBudget: params.tokenBudget } : {}),
    ...(params.runtimeBudgetMs !== undefined
      ? { runtimeBudgetMs: params.runtimeBudgetMs }
      : {}),
  };
  const schedule = hasEvery
    ? { kind: "every", everyMs: Math.floor(params.intervalMs as number) }
    : { kind: "cron", expr: params.cronExpr as string, ...(params.tz ? { tz: params.tz } : {}) };
  return {
    name: params.name ?? `Scheduled goal ${goalId}`,
    schedule,
    sessionTarget: `session:${sessionKey}`,
    wakeMode: "now",
    idleOnly: params.idleOnly ?? true,
    payload: {
      kind: "agentTurn",
      message: scheduledGoalMessage(spec, params.objective),
      ...(params.timeoutSeconds !== undefined ? { timeoutSeconds: params.timeoutSeconds } : {}),
    },
  };
}

export function parseScheduledGoalMessage(message: string): ScheduledGoalSpec | undefined {
  const start = message.lastIndexOf(SCHEDULED_GOAL_MARKER_PREFIX);
  if (start < 0) {
    return undefined;
  }
  const rest = message.slice(start + SCHEDULED_GOAL_MARKER_PREFIX.length);
  const end = rest.indexOf("]");
  if (end < 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(rest.slice(0, end));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("goalId" in parsed) ||
      typeof (parsed as { goalId?: unknown }).goalId !== "string" ||
      !(parsed as { goalId: string }).goalId.trim()
    ) {
      return undefined;
    }
    return parsed as ScheduledGoalSpec;
  } catch {
    return undefined;
  }
}

export function resolveScheduledGoalMessage(message: string): ScheduledGoalSpec | undefined {
  return parseScheduledGoalMessage(message);
}

export function evaluateScheduledGoalRun(input: ScheduledGoalGateInput): ScheduledGoalDecision {
  const { now, spec, goal, session, grant, state, limits } = input;
  if (!input.jobEnabled) {
    return { action: "skip", reason: "schedule is disabled" };
  }
  if (spec.endsAt !== undefined && now >= spec.endsAt) {
    return { action: "disable", reason: "schedule reached its end time" };
  }
  if (!grant.valid) {
    return {
      action: "disable",
      reason: `access revoked${grant.reason ? `: ${grant.reason}` : ""}`,
    };
  }
  if (!goal || goal.id !== spec.goalId) {
    return { action: "disable", reason: "goal no longer exists" };
  }
  if (goal.status === "complete") {
    return { action: "disable", reason: "goal is complete" };
  }
  if (goal.status === "blocked") {
    return { action: "disable", reason: "goal is blocked" };
  }
  if (goal.status !== "active") {
    return { action: "skip", reason: `goal is ${goal.status}` };
  }
  if (state.activeRunId) {
    return { action: "skip", reason: "a scheduled goal run is already active" };
  }
  if (!session.idle) {
    return { action: "skip", reason: "owning session is busy" };
  }
  if (spec.tokenBudget !== undefined && goal.tokensUsed >= spec.tokenBudget) {
    return { action: "skip", reason: "goal token budget reached" };
  }
  if (spec.runtimeBudgetMs !== undefined && state.totalRuntimeMs >= spec.runtimeBudgetMs) {
    return { action: "disable", reason: "goal runtime budget reached" };
  }
  if (
    goal.origin === "bot" &&
    limits &&
    ((limits.dailyTokenLimit !== undefined &&
      (limits.usedTodayTokens ?? 0) >= limits.dailyTokenLimit) ||
      (limits.dailyRuntimeLimitMs !== undefined &&
        (limits.usedTodayRuntimeMs ?? 0) >= limits.dailyRuntimeLimitMs))
  ) {
    return { action: "skip", reason: "bot-owned goal daily limit reached" };
  }
  if (state.consecutiveNoProgress >= MAX_CONSECUTIVE_NO_PROGRESS_RUNS) {
    return {
      action: "disable",
      reason:
        "paused after 3 scheduled runs with no progress; flagged for owner review on the Workboard card",
    };
  }
  return {
    action: "run",
    continuation: "goal",
    goalId: goal.id,
    reason: "goal is active and the owning session is idle",
  };
}

export function recordScheduledGoalOutcome(params: {
  state: ScheduledGoalRunState;
  outcome: { blocker?: string; stateHash?: string; changed: boolean; runtimeMs?: number };
}): ScheduledGoalRunState {
  const { state, outcome } = params;
  const sameBlocker =
    outcome.blocker !== undefined && outcome.blocker === state.lastBlocker;
  const sameHash =
    outcome.stateHash !== undefined && outcome.stateHash === state.lastStateHash;
  const noProgress = !outcome.changed || sameBlocker || sameHash;
  return {
    ...state,
    activeRunId: undefined,
    consecutiveNoProgress: noProgress ? state.consecutiveNoProgress + 1 : 0,
    totalRuntimeMs: state.totalRuntimeMs + Math.max(0, outcome.runtimeMs ?? 0),
    ...(outcome.blocker !== undefined ? { lastBlocker: outcome.blocker } : {}),
    ...(outcome.stateHash !== undefined ? { lastStateHash: outcome.stateHash } : {}),
  };
}
