import path from "node:path";
import { createToolExecutor } from "./tools.js";
import { chatCompletion } from "./model.js";
import { buildSystemPrompt } from "./mission.js";
import { readJsonFile, sanitizeId, writeJsonFile } from "./util.js";

/**
 * @param {any} value
 * @returns {string}
 */
function safeOutput(value) {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Load the saved transcript for a session and refresh its system prompt.
 * @param {string} transcriptFile
 * @param {string} systemPrompt
 */
async function loadTranscript(transcriptFile, systemPrompt) {
  const saved = await readJsonFile(transcriptFile, null);
  const history = Array.isArray(saved?.messages) ? saved.messages : [];
  const withoutSystem = history.filter(
    (message) => message && typeof message === "object" && message.role !== "system",
  );
  return [{ role: "system", content: systemPrompt }, ...withoutSystem];
}

/**
 * Trim old history from the front while keeping the system prompt and the
 * latest messages.
 * @param {any[]} messages
 * @param {number} maxMessages
 */
function trimMessages(messages, maxMessages) {
  if (messages.length <= maxMessages) {
    return messages;
  }
  const system = messages.filter((message) => message.role === "system");
  const rest = messages.filter((message) => message.role !== "system");
  return [...system, ...rest.slice(-Math.max(1, maxMessages - system.length))];
}

/**
 * Run one NightClaw agent turn with model calls and tool execution.
 *
 * @param {{
 *   config: any,
 *   paths: { sessionsDir: string, stateDir: string, logFile: string, memoryFile: string, memoryDir: string, progressFile: string, screenshotsDir: string, stopFile: string, stateFile: string },
 *   sessionId: string,
 *   message: string,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   now?: () => number,
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   homedir?: string,
 *   fetchImpl?: typeof fetch,
 *   platform?: string,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 */
export async function runAgentTurn(options) {
  const config = options.config;
  const paths = options.paths;
  const now = options.now ?? Date.now;
  const timeoutMs = Math.max(
    1000,
    Number(options.timeoutMs ?? (Number(config.agent?.turnTimeoutSeconds) || 900) * 1000),
  );
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    controller.abort(options.signal.reason);
  } else {
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`turn timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const transcriptFile = path.join(paths.sessionsDir, `${sanitizeId(options.sessionId)}.json`);
  const systemPrompt = buildSystemPrompt({
    config,
    paths,
    cwd: options.cwd ?? config.loop?.workspaceDir ?? process.cwd(),
  });
  const messages = await loadTranscript(transcriptFile, systemPrompt);
  messages.push({ role: "user", content: String(options.message ?? ""), createdAt: now() });

  const tools = createToolExecutor({
    config,
    paths,
    cwd: options.cwd ?? config.loop?.workspaceDir ?? process.cwd(),
    env: options.env,
    homedir: options.homedir,
    signal: controller.signal,
    now,
    platform: options.platform,
    executable: options.executable,
  });
  const maxSteps = Math.max(1, Number(config.agent?.maxToolSteps ?? 24));
  const maxTranscriptMessages = Math.max(20, Number(config.agent?.maxTranscriptMessages ?? 160));

  const save = async () => {
    await writeJsonFile(transcriptFile, {
      sessionId: options.sessionId,
      updatedAt: now(),
      messages: trimMessages(messages, maxTranscriptMessages),
    });
  };

  try {
    for (let step = 0; step < maxSteps; step += 1) {
      if (controller.signal.aborted) {
        throw new Error(timedOut ? `turn timed out after ${timeoutMs}ms` : "turn aborted");
      }
      const assistant = await chatCompletion({
        config,
        messages: trimMessages(messages, maxTranscriptMessages),
        tools: tools.definitions,
        signal: controller.signal,
        fetchImpl: options.fetchImpl,
        timeoutMs,
      });
      const toolCalls = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
      if (toolCalls.length === 0) {
        const content = String(assistant.content ?? "");
        messages.push({ role: "assistant", content, createdAt: now() });
        await save();
        return { output: content, exitCode: 0 };
      }
      messages.push({ ...assistant, createdAt: now() });
      await save();
      for (const call of toolCalls) {
        const name = String(call.function?.name ?? "");
        /** @type {Record<string, unknown>} */
        let args = {};
        let parseError = "";
        try {
          const rawArgs = call.function?.arguments;
          const parsed = typeof rawArgs === "string" && rawArgs.trim() ? JSON.parse(rawArgs) : {};
          args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
          if (parsed && (typeof parsed !== "object" || Array.isArray(parsed))) {
            parseError = "tool arguments must be a JSON object";
          }
        } catch (error) {
          parseError = `invalid tool arguments JSON: ${error instanceof Error ? error.message : String(error)}`;
        }
        let result;
        if (parseError) {
          result = { ok: false, error: parseError };
        } else {
          try {
            result = await tools.execute(name, args);
          } catch (error) {
            result = { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        }
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name,
          content: safeOutput(result),
          createdAt: now(),
        });
        await save();
      }
    }
    throw new Error(`agent used more than ${maxSteps} tool steps without a final reply`);
  } catch (error) {
    const abortedByUser = options.signal?.aborted === true;
    const message = timedOut
      ? `turn timed out after ${timeoutMs}ms`
      : error instanceof Error
        ? error.message
        : String(error);
    return {
      output: "",
      exitCode: null,
      timedOut,
      error: abortedByUser && !timedOut ? "turn aborted" : message,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
