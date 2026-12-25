import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { expandHome, formatClock } from "./util.js";
import { localDayKey } from "./mission.js";
import { captureScreenshot, runKeyboardAction, runMouseAction } from "./desktop.js";

const READ_DEFAULT_LIMIT = 2000;
const READ_MAX_LIMIT = 5000;
const READ_MAX_BYTES = 400_000;
const SHELL_OUTPUT_TRUNCATION_MARKER = "\n…[output truncated]\n";

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "screen_screenshot",
      description:
        "Capture the screen (or a screen region) to a PNG file and return its path. Use it to see the game or desktop state.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Optional output PNG path. Default is inside the loop screenshots folder." },
          region: {
            type: "object",
            description: "Optional screen region in pixels.",
            properties: {
              x: { type: "integer" },
              y: { type: "integer" },
              width: { type: "integer" },
              height: { type: "integer" },
            },
            required: ["x", "y", "width", "height"],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mouse",
      description:
        "Move, click, double-click, right-click, middle-click, scroll or drag the mouse. Coordinates are screen pixels.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["move", "click", "double_click", "right_click", "middle_click", "scroll", "drag"],
          },
          x: { type: "integer" },
          y: { type: "integer" },
          amount: { type: "integer", description: "Scroll steps. Positive is up, negative is down." },
          from: {
            type: "object",
            properties: { x: { type: "integer" }, y: { type: "integer" } },
            required: ["x", "y"],
          },
          to: {
            type: "object",
            properties: { x: { type: "integer" }, y: { type: "integer" } },
            required: ["x", "y"],
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "keyboard",
      description:
        "Type text, press one key, or press a key combination such as ctrl+shift+t. Key names follow xdotool names on Linux (Return, ctrl, shift, alt, etc.).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["type", "key", "hotkey"] },
          text: { type: "string" },
          key: { type: "string" },
          keys: { type: "array", items: { type: "string" } },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file from the workspace. Supports offset (first line 1) and limit (lines).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path. Relative paths resolve from the workspace." },
          offset: { type: "integer", minimum: 1 },
          limit: { type: "integer", minimum: 1, maximum: READ_MAX_LIMIT },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or change a file in the workspace. Creates parent folders. Set append=true to append.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path. Relative paths resolve from the workspace." },
          content: { type: "string" },
          append: { type: "boolean" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Run a shell command in the workspace and return exit code, stdout and stderr. Use it for git, tests, builds and system checks.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          cwd: { type: "string", description: "Optional working folder. Relative paths resolve from the workspace." },
          timeoutMs: { type: "integer", minimum: 1000 },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_note",
      description:
        "Append a note to NightClaw's memory. Use it for progress, rest and decisions so work can continue after a restart.",
      parameters: {
        type: "object",
        properties: {
          note: { type: "string" },
          kind: { type: "string", enum: ["progress", "rest", "decision", "note"] },
        },
        required: ["note"],
        additionalProperties: false,
      },
    },
  },
];

/**
 * @param {string} value
 * @param {string} cwd
 * @param {string} homedir
 * @returns {string}
 */
function resolveWorkspacePath(value, cwd, homedir) {
  const expanded = expandHome(value, homedir);
  return path.resolve(cwd, expanded);
}

/**
 * @param {Record<string, unknown>} args
 * @param {string} key
 * @param {boolean} [required]
 * @returns {string | undefined}
 */
function readString(args, key, required = false) {
  const value = args[key];
  if (typeof value === "string") {
    if (value.length === 0 && required) {
      throw new Error(`${key} must not be empty`);
    }
    return value;
  }
  if (required) {
    throw new Error(`${key} is required`);
  }
  return undefined;
}

/**
 * Run a shell command with a timeout and capped output.
 * @param {{
 *   command: string,
 *   cwd: string,
 *   env: NodeJS.ProcessEnv,
 *   timeoutMs: number,
 *   maxOutputChars: number,
 *   signal?: AbortSignal
 * }} options
 */
function runShellCommand(options) {
  return new Promise((resolve) => {
    const isWindows = process.platform === "win32";
    const child = spawn(options.command, {
      cwd: options.cwd,
      env: options.env,
      shell: isWindows ? true : "/bin/sh",
      detached: !isWindows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {Buffer[]} */
    const stdoutChunks = [];
    /** @type {Buffer[]} */
    const stderrChunks = [];
    let outputBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const maxBytes = Math.max(1000, options.maxOutputChars) * 4;

    const collect = (target, chunk) => {
      if (outputBytes >= maxBytes) {
        truncated = true;
        return;
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const remaining = maxBytes - outputBytes;
      target.push(buffer.length > remaining ? buffer.subarray(0, remaining) : buffer);
      outputBytes += Math.min(buffer.length, remaining);
      if (buffer.length > remaining) {
        truncated = true;
      }
    };
    child.stdout?.on("data", (chunk) => collect(stdoutChunks, chunk));
    child.stderr?.on("data", (chunk) => collect(stderrChunks, chunk));

    /** @param {NodeJS.Signals} signal */
    const killTree = (signal) => {
      try {
        if (!isWindows && typeof child.pid === "number") {
          process.kill(-child.pid, signal);
          return;
        }
      } catch {
        // Fall through to the direct kill.
      }
      try {
        child.kill(signal);
      } catch {
        // The process already exited.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree("SIGKILL");
    }, Math.max(1000, options.timeoutMs));
    const onAbort = () => killTree("SIGKILL");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode, signal, error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      const maxChars = Math.max(1000, options.maxOutputChars);
      /** @param {Buffer[]} chunks */
      const toString = (chunks) => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.length <= maxChars) {
          return text;
        }
        truncated = true;
        return `${text.slice(0, maxChars)}${SHELL_OUTPUT_TRUNCATION_MARKER}`;
      };
      let stdout = toString(stdoutChunks);
      let stderr = toString(stderrChunks);
      if (error && !stderr) {
        stderr = error.message;
      }
      resolve({
        exitCode: timedOut ? null : exitCode,
        signal: signal ?? null,
        timedOut,
        truncated,
        stdout,
        stderr,
      });
    };
    child.on("error", (error) => finish(null, null, error));
    child.on("close", (code, signal) => finish(code, signal, null));
  });
}

/**
 * Create the NightClaw tool executor.
 * @param {{
 *   config: any,
 *   paths: { stateDir: string, logFile: string, memoryFile: string, memoryDir: string, progressFile: string, sessionsDir: string, screenshotsDir: string },
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   homedir?: string,
 *   signal?: AbortSignal,
 *   now?: () => number,
 *   platform?: string,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 */
export function createToolExecutor(options) {
  const config = options.config;
  const paths = options.paths;
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? env.HOME ?? "";
  const cwd = path.resolve(options.cwd ?? config?.loop?.workspaceDir ?? process.cwd());
  const now = options.now ?? Date.now;
  const platform = options.platform ?? process.platform;
  const signal = options.signal;
  const maxOutputChars = Number(config?.tools?.maxOutputChars ?? 20000);
  const shellTimeoutMs = Number(config?.tools?.shellTimeoutMs ?? 120000);

  /**
   * @param {string} name
   * @param {Record<string, unknown>} args
   * @returns {Promise<any>}
   */
  async function execute(name, args) {
    const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    switch (name) {
      case "screen_screenshot": {
        const requested = readString(input, "path");
        const outputPath = requested
          ? resolveWorkspacePath(requested, cwd, homedir)
          : path.join(paths.screenshotsDir, `screen-${localDayKey(now())}-${now()}.png`);
        /** @type {{ x: number, y: number, width: number, height: number } | undefined} */
        let region;
        if (input.region !== undefined) {
          if (!input.region || typeof input.region !== "object" || Array.isArray(input.region)) {
            throw new Error("region must be an object with x, y, width, height");
          }
          const record = /** @type {Record<string, unknown>} */ (input.region);
          region = {
            x: Number(record.x),
            y: Number(record.y),
            width: Number(record.width),
            height: Number(record.height),
          };
        }
        const result = await captureScreenshot({
          outputPath,
          region,
          env,
          platform,
          executable: options.executable,
        });
        return { ok: true, ...result };
      }
      case "mouse": {
        const result = await runMouseAction({
          params: input,
          env,
          platform,
          executable: options.executable,
        });
        return { ok: true, ...result };
      }
      case "keyboard": {
        const result = await runKeyboardAction({
          params: input,
          env,
          platform,
          executable: options.executable,
        });
        return { ok: true, ...result };
      }
      case "read_file": {
        const rawPath = readString(input, "path", true);
        const filePath = resolveWorkspacePath(String(rawPath), cwd, homedir);
        const offset = Math.max(1, Math.trunc(Number(input.offset ?? 1)) || 1);
        const limit = Math.min(
          READ_MAX_LIMIT,
          Math.max(1, Math.trunc(Number(input.limit ?? READ_DEFAULT_LIMIT)) || READ_DEFAULT_LIMIT),
        );
        const data = await fs.readFile(filePath);
        if (data.includes(0)) {
          throw new Error(`read_file cannot read binary file ${filePath}`);
        }
        const text = data.subarray(0, READ_MAX_BYTES).toString("utf8");
        const lines = text.split(/\r?\n/u);
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        return {
          ok: true,
          path: filePath,
          content: slice.join("\n"),
          offset,
          lines: slice.length,
          totalLines: lines.length,
          truncated: data.length > READ_MAX_BYTES || offset - 1 + limit < lines.length,
        };
      }
      case "write_file": {
        const rawPath = readString(input, "path", true);
        const content = input.content;
        if (typeof content !== "string") {
          throw new Error("content must be a string");
        }
        const filePath = resolveWorkspacePath(String(rawPath), cwd, homedir);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        if (input.append === true) {
          await fs.appendFile(filePath, content, "utf8");
        } else {
          await fs.writeFile(filePath, content, "utf8");
        }
        return {
          ok: true,
          path: filePath,
          bytes: Buffer.byteLength(content, "utf8"),
          appended: input.append === true,
        };
      }
      case "shell": {
        const command = readString(input, "command", true);
        const cwdInput = readString(input, "cwd");
        const workdir = cwdInput ? resolveWorkspacePath(cwdInput, cwd, homedir) : cwd;
        const timeoutMs = Math.max(
          1000,
          Math.min(86_400_000, Number(input.timeoutMs ?? shellTimeoutMs) || shellTimeoutMs),
        );
        const result = await runShellCommand({
          command: String(command),
          cwd: workdir,
          env,
          timeoutMs,
          maxOutputChars,
          signal,
        });
        return { ok: result.exitCode === 0 && !result.timedOut, ...result };
      }
      case "memory_note": {
        const note = readString(input, "note", true);
        const allowedKinds = ["progress", "rest", "decision", "note"];
        const kind = readString(input, "kind") ?? "progress";
        if (!allowedKinds.includes(kind)) {
          throw new Error(`memory_note kind must be one of ${allowedKinds.join(", ")}`);
        }
        const timestamp = now();
        const day = localDayKey(timestamp);
        const dailyFile = path.join(paths.memoryDir, `${day}.md`);
        await fs.mkdir(paths.memoryDir, { recursive: true });
        try {
          await fs.access(dailyFile);
        } catch {
          await fs.writeFile(dailyFile, `# NightClaw memory ${day}\n\n`, "utf8");
        }
        const line = `- ${formatClock(timestamp)} [${kind}] ${String(note).replace(/\r?\n/gu, " ").trim()}\n`;
        await fs.appendFile(dailyFile, line, "utf8");
        if (kind === "progress") {
          await fs.mkdir(path.dirname(paths.progressFile), { recursive: true });
          await fs.appendFile(paths.progressFile, `${timestamp} [${day}] ${line.trim()}\n`, "utf8");
        }
        return {
          ok: true,
          file: dailyFile,
          progressFile: kind === "progress" ? paths.progressFile : undefined,
          kind,
        };
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return { definitions: TOOL_DEFINITIONS, execute };
}
