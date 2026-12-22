export type ToolCallValidationResult = {
  ok: boolean;
  args: Record<string, unknown>;
  error?: string;
};

const TIMEOUT_DEFAULT_MS = 30_000;

export function validateToolCallArguments(
  toolName: string,
  rawArgs: unknown,
  required: string[] = [],
): ToolCallValidationResult {
  if (rawArgs === null || rawArgs === undefined) {
    return { ok: false, args: {}, error: `${toolName}: arguments are required` };
  }
  if (typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, args: {}, error: `${toolName}: arguments must be an object` };
  }
  const args = rawArgs as Record<string, unknown>;
  for (const field of required) {
    if (args[field] === undefined || args[field] === null) {
      return { ok: false, args, error: `${toolName}: missing required field "${field}"` };
    }
  }
  return { ok: true, args };
}

export function normalizeToolTimeout(value: unknown, fallback = TIMEOUT_DEFAULT_MS): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(value, 10 * 60 * 1000);
}

export function isToolTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return msg.includes("timeout") || msg.includes("timed out") || msg.includes("aborted");
}

export function formatToolError(toolName: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (isToolTimeoutError(error)) {
    return `${toolName} timed out: ${message}`;
  }
  return `${toolName} failed: ${message}`;
}

export function shouldRetryToolCall(error: unknown, attempt: number, maxRetries = 2): boolean {
  if (attempt >= maxRetries) return false;
  if (isToolTimeoutError(error)) return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return msg.includes("econn") || msg.includes("network") || msg.includes("503");
}