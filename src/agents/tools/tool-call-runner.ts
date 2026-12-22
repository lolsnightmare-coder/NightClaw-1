import { validateToolCallArguments, formatToolError, shouldRetryToolCall } from "./tool-call-validation.js";

export type ToolLike = {
  name: string;
  execute: (id: string, args: unknown) => Promise<unknown>;
};

export async function runToolWithValidation(
  tool: ToolLike,
  toolCallId: string,
  rawArgs: unknown,
  required: string[] = [],
  maxRetries = 2,
  extraArgs: unknown[] = [],
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const validation = validateToolCallArguments(tool.name, rawArgs, required);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }
  const args = validation.args;
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      const result = await (tool.execute as (...a: any[]) => Promise<unknown>)(toolCallId, args, ...extraArgs);
      return { ok: true, result };
    } catch (error) {
      lastError = error;
      if (!shouldRetryToolCall(error, attempt, maxRetries)) break;
      attempt += 1;
    }
  }
  return { ok: false, error: formatToolError(tool.name, lastError) };
}