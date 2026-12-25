/**
 * Resolve an OpenAI-compatible chat completions URL from a base URL.
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveChatCompletionsUrl(baseUrl) {
  const trimmed = String(baseUrl ?? "").trim().replace(/\/+$/u, "");
  if (!trimmed) {
    throw new Error("Model baseUrl is not set");
  }
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function normalizeContent(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && typeof (/** @type {any} */ (part).text) === "string") {
          return /** @type {any} */ (part).text;
        }
        return "";
      })
      .join("");
  }
  if (content === null || content === undefined) {
    return "";
  }
  return String(content);
}

/**
 * Normalize an OpenAI-compatible assistant message.
 * @param {any} message
 */
export function normalizeAssistantMessage(message) {
  if (!message || typeof message !== "object") {
    throw new Error("model response has no message");
  }
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls = rawCalls
    .filter((call) => call && typeof call === "object")
    .map((call, index) => {
      const fn = call.function && typeof call.function === "object" ? call.function : {};
      const name = typeof fn.name === "string" ? fn.name : "";
      const args =
        typeof fn.arguments === "string"
          ? fn.arguments
          : JSON.stringify(fn.arguments ?? {});
      return {
        id: typeof call.id === "string" && call.id ? call.id : `call_${index + 1}`,
        type: "function",
        function: { name, arguments: args },
      };
    })
    .filter((call) => call.function.name);
  /** @type {any} */
  const normalized = {
    role: "assistant",
    content: normalizeContent(message.content),
  };
  if (toolCalls.length > 0) {
    normalized.tool_calls = toolCalls;
  }
  return normalized;
}

/**
 * Call the configured OpenAI-compatible chat completions endpoint.
 * @param {{
 *   config: any,
 *   messages: any[],
 *   tools?: any[],
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number
 * }} options
 */
export async function chatCompletion(options) {
  const config = options.config;
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = resolveChatCompletionsUrl(config.model.baseUrl);
  const timeoutMs = Math.max(1000, Number(options.timeoutMs ?? config.model.timeoutMs ?? 120000));
  const controller = new AbortController();
  const onAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    controller.abort(options.signal.reason);
  } else {
    options.signal?.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error(`model request timed out after ${timeoutMs}ms`)), timeoutMs);

  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "application/json" };
  if (config.model.apiKey) {
    headers.Authorization = `Bearer ${config.model.apiKey}`;
  }
  /** @type {Record<string, any>} */
  const body = {
    model: config.model.model,
    messages: options.messages,
    stream: false,
    temperature: config.agent?.temperature ?? 0.2,
    max_tokens: config.agent?.maxTokens ?? 2048,
  };
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  }

  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) {
        throw new Error("model request aborted");
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`model request failed (${url}): ${message}`);
    }
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.text()).slice(0, 800);
      } catch {
        detail = "";
      }
      throw new Error(`model request failed (HTTP ${response.status}): ${detail || response.statusText}`);
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error("model response is not valid JSON");
    }
    const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined;
    if (!choice || !choice.message) {
      throw new Error("model response has no choices[0].message");
    }
    return normalizeAssistantMessage(choice.message);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
