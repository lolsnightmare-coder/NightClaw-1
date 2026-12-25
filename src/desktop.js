import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: Record<string, string | undefined>, timeoutMs?: number }} [options]
 */
export async function runCommand(command, args, options = {}) {
  const { stdout, stderr } = await execFileAsync(command, args, {
    env: /** @type {NodeJS.ProcessEnv} */ (options.env ?? process.env),
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 10 * 1024 * 1024,
    encoding: "utf8",
  });
  return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
}

/**
 * Find an executable in PATH without a shell call.
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<string | null>}
 */
export async function findExecutable(name, env = process.env) {
  const pathValue = env.PATH ?? "";
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) {
      continue;
    }
    const candidate = path.join(directory, name);
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep searching.
    }
  }
  return null;
}

/**
 * @param {string} text
 * @returns {string}
 */
function psQuote(text) {
  return `'${String(text).replace(/'/gu, "''")}'`;
}

/**
 * @param {{ x: number, y: number, width: number, height: number } | undefined} region
 */
function normalizeRegion(region) {
  if (!region) {
    return undefined;
  }
  const x = Math.trunc(Number(region.x));
  const y = Math.trunc(Number(region.y));
  const width = Math.trunc(Number(region.width));
  const height = Math.trunc(Number(region.height));
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error("region requires numeric x, y and positive width, height");
  }
  return { x, y, width, height };
}

/**
 * Build the screenshot command plan for the current platform.
 * @param {{
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   outputPath: string,
 *   region?: { x: number, y: number, width: number, height: number },
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 * @returns {Promise<{ tool: string, steps: Array<{ command: string, args: string[] }> }>}
 */
export async function buildScreenshotPlan(options) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const find = options.executable ?? ((name) => findExecutable(name, env));
  const region = normalizeRegion(options.region);
  const outputPath = options.outputPath;

  if (platform === "darwin") {
    const tool = await find("screencapture");
    if (!tool) {
      throw new Error("screen_screenshot needs screencapture on macOS");
    }
    const args = ["-x"];
    if (region) {
      args.push("-R", `${region.x},${region.y},${region.width},${region.height}`);
    }
    args.push(outputPath);
    return { tool, steps: [{ command: tool, args }] };
  }

  if (platform === "win32") {
    const tool = "powershell.exe";
    const source = region
      ? `[System.Windows.Forms.Screen]::PrimaryScreen.Bounds` // handled below with explicit bounds
      : `[System.Windows.Forms.Screen]::PrimaryScreen.Bounds`;
    const widthExpr = region ? String(region.width) : `${source}.Width`;
    const heightExpr = region ? String(region.height) : `${source}.Height`;
    const sourceX = region ? String(region.x) : "0";
    const sourceY = region ? String(region.y) : "0";
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      `$bmp = New-Object System.Drawing.Bitmap ${widthExpr}, ${heightExpr}`,
      "$g = [System.Drawing.Graphics]::FromImage($bmp)",
      `$g.CopyFromScreen(${sourceX}, ${sourceY}, 0, 0, $bmp.Size)`,
      `$bmp.Save(${psQuote(outputPath)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
      "$g.Dispose()",
      "$bmp.Dispose()",
    ].join("; ");
    return { tool, steps: [{ command: tool, args: ["-NoProfile", "-NonInteractive", "-Command", script] }] };
  }

  const hasWayland = Boolean(env.WAYLAND_DISPLAY);
  const candidates = [];
  if (hasWayland) {
    candidates.push("grim");
  }
  candidates.push("scrot", "import", "maim", "gnome-screenshot", "spectacle");
  if (!hasWayland) {
    candidates.push("grim");
  }
  for (const name of candidates) {
    const tool = await find(name);
    if (!tool) {
      continue;
    }
    if (name === "grim") {
      const args = [];
      if (region) {
        args.push("-g", `${region.x},${region.y} ${region.width}x${region.height}`);
      }
      args.push(outputPath);
      return { tool, steps: [{ command: tool, args }] };
    }
    if (name === "scrot") {
      const args = ["-o"];
      if (region) {
        args.push("-a", `${region.x},${region.y},${region.width},${region.height}`);
      }
      args.push(outputPath);
      return { tool, steps: [{ command: tool, args }] };
    }
    if (name === "import") {
      const args = ["-window", "root"];
      if (region) {
        args.push("-crop", `${region.width}x${region.height}+${region.x}+${region.y}`);
      }
      args.push(outputPath);
      return { tool, steps: [{ command: tool, args }] };
    }
    if (name === "maim") {
      const args = ["-x"];
      if (region) {
        args.push("-g", `${region.width}x${region.height}+${region.x}+${region.y}`);
      }
      args.push(outputPath);
      return { tool, steps: [{ command: tool, args }] };
    }
    if (name === "gnome-screenshot") {
      return { tool, steps: [{ command: tool, args: ["-f", outputPath] }] };
    }
    return { tool, steps: [{ command: tool, args: ["-b", "-n", "-o", outputPath] }] };
  }
  throw new Error(
    "screen_screenshot needs a Linux capture tool: install scrot, imagemagick (import), maim, gnome-screenshot or grim",
  );
}

/**
 * @param {Record<string, unknown>} params
 * @param {string} key
 */
function requireNumber(params, key) {
  const value = Number(params[key]);
  if (!Number.isFinite(value)) {
    throw new Error(`mouse requires numeric ${key}`);
  }
  return Math.trunc(value);
}

/**
 * @param {Record<string, unknown>} params
 */
function parsePoint(params) {
  const point = params.point ?? params.from ?? params.to;
  if (point && typeof point === "object" && !Array.isArray(point)) {
    const record = /** @type {Record<string, unknown>} */ (point);
    return { x: requireNumber(record, "x"), y: requireNumber(record, "y") };
  }
  return { x: requireNumber(params, "x"), y: requireNumber(params, "y") };
}

/**
 * @param {Record<string, unknown>} params
 */
function parseDrag(params) {
  const from = params.from;
  const to = params.to;
  if (
    !from ||
    !to ||
    typeof from !== "object" ||
    typeof to !== "object" ||
    Array.isArray(from) ||
    Array.isArray(to)
  ) {
    throw new Error("mouse drag requires from {x,y} and to {x,y}");
  }
  const fromRecord = /** @type {Record<string, unknown>} */ (from);
  const toRecord = /** @type {Record<string, unknown>} */ (to);
  return {
    from: { x: requireNumber(fromRecord, "x"), y: requireNumber(fromRecord, "y") },
    to: { x: requireNumber(toRecord, "x"), y: requireNumber(toRecord, "y") },
  };
}

/**
 * @param {Record<string, unknown>} params
 */
function validateMouseParams(params) {
  const action = String(params.action ?? "").trim();
  const allowed = ["move", "click", "double_click", "right_click", "middle_click", "scroll", "drag"];
  if (!allowed.includes(action)) {
    throw new Error(`mouse action must be one of ${allowed.join(", ")}`);
  }
  if (action === "drag") {
    return { action, drag: parseDrag(params) };
  }
  if (action === "scroll") {
    const amount = Math.trunc(Number(params.amount ?? 1));
    if (!Number.isFinite(amount) || amount === 0) {
      throw new Error("mouse scroll requires a non-zero numeric amount");
    }
    return { action, amount, hasPoint: params.x !== undefined || params.y !== undefined ? parsePoint(params) : undefined };
  }
  if (action === "move") {
    return { action, point: parsePoint(params) };
  }
  const hasPoint = params.x !== undefined || params.y !== undefined || params.point !== undefined;
  return { action, point: hasPoint ? parsePoint(params) : undefined };
}

/**
 * Build the mouse command plan for the current platform.
 * @param {{
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   params: Record<string, unknown>,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 * @returns {Promise<{ tool: string, steps: Array<{ command: string, args: string[] }> }>}
 */
export async function buildMousePlan(options) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const find = options.executable ?? ((name) => findExecutable(name, env));
  const parsed = validateMouseParams(options.params);

  if (platform === "linux") {
    const tool = (await find("xdotool")) ?? (await find("ydotool"));
    if (!tool) {
      throw new Error("mouse needs xdotool on Linux (install xdotool)");
    }
    const isYdotool = path.basename(tool) === "ydotool";
    /** @type {Array<{ command: string, args: string[] }>} */
    const steps = [];
    const add = (args) => steps.push({ command: tool, args });
    if (parsed.action === "move") {
      const point = /** @type {{x:number,y:number}} */ (parsed.point);
      add(isYdotool ? ["mousemove", "--absolute", "-x", String(point.x), "-y", String(point.y)] : ["mousemove", String(point.x), String(point.y)]);
      return { tool, steps };
    }
    if (parsed.action === "drag") {
      const drag = /** @type {{from:{x:number,y:number},to:{x:number,y:number}}} */ (parsed.drag);
      if (isYdotool) {
        throw new Error("mouse drag is not supported through ydotool; install xdotool");
      }
      add(["mousemove", String(drag.from.x), String(drag.from.y)]);
      add(["mousedown", "1"]);
      add(["mousemove", String(drag.to.x), String(drag.to.y)]);
      add(["mouseup", "1"]);
      return { tool, steps };
    }
    if (parsed.action === "scroll") {
      const scroll = /** @type {{amount:number, hasPoint?:{x:number,y:number}}} */ (parsed);
      if (isYdotool) {
        throw new Error("mouse scroll is not supported through ydotool; install xdotool");
      }
      if (scroll.hasPoint) {
        add(["mousemove", String(scroll.hasPoint.x), String(scroll.hasPoint.y)]);
      }
      const button = scroll.amount > 0 ? 4 : 5;
      add(["click", "--repeat", String(Math.abs(scroll.amount)), String(button)]);
      return { tool, steps };
    }
    const point = /** @type {{x:number,y:number}|undefined} */ (parsed.point);
    if (point) {
      add(isYdotool ? ["mousemove", "--absolute", "-x", String(point.x), "-y", String(point.y)] : ["mousemove", String(point.x), String(point.y)]);
    }
    const button = parsed.action === "right_click" ? 3 : parsed.action === "middle_click" ? 2 : 1;
    if (isYdotool) {
      if (parsed.action === "double_click") {
        throw new Error("double click is not supported through ydotool; install xdotool");
      }
      add(["click", button === 1 ? "0xC0" : button === 3 ? "0xC1" : "0xC2"]);
    } else if (parsed.action === "double_click") {
      add(["click", "--repeat", "2", "--delay", "80", String(button)]);
    } else {
      add(["click", String(button)]);
    }
    return { tool, steps };
  }

  if (platform === "darwin") {
    const tool = await find("cliclick");
    if (!tool) {
      throw new Error("mouse needs cliclick on macOS (install cliclick)");
    }
    /** @type {string[]} */
    const args = [];
    if (parsed.action === "move") {
      const point = /** @type {{x:number,y:number}} */ (parsed.point);
      args.push(`m:${point.x},${point.y}`);
    } else if (parsed.action === "drag") {
      const drag = /** @type {{from:{x:number,y:number},to:{x:number,y:number}}} */ (parsed.drag);
      args.push(`dd:${drag.from.x},${drag.from.y}`, `du:${drag.to.x},${drag.to.y}`);
    } else if (parsed.action === "scroll") {
      throw new Error("mouse scroll is not supported on macOS with cliclick");
    } else {
      const point = /** @type {{x:number,y:number}|undefined} */ (parsed.point);
      if (!point) {
        throw new Error("mouse click on macOS requires x and y");
      }
      const command =
        parsed.action === "click"
          ? "c"
          : parsed.action === "double_click"
            ? "dc"
            : parsed.action === "right_click"
              ? "rc"
              : "mc";
      args.push(`${command}:${point.x},${point.y}`);
    }
    return { tool, steps: [{ command: tool, args }] };
  }

  if (platform === "win32") {
    const tool = "powershell.exe";
    const script = buildWindowsMouseScript(parsed);
    return { tool, steps: [{ command: tool, args: ["-NoProfile", "-NonInteractive", "-Command", script] }] };
  }

  throw new Error(`mouse is not supported on platform ${platform}`);
}

/**
 * @param {any} parsed
 * @returns {string}
 */
function buildWindowsMouseScript(parsed) {
  const header = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NC { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, UIntPtr e); }'",
  ];
  const steps = [...header];
  if (parsed.action === "move") {
    steps.push(`[NC]::SetCursorPos(${parsed.point.x}, ${parsed.point.y})`);
  } else if (parsed.action === "drag") {
    steps.push(`[NC]::SetCursorPos(${parsed.drag.from.x}, ${parsed.drag.from.y})`);
    steps.push("[NC]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)");
    steps.push(`[NC]::SetCursorPos(${parsed.drag.to.x}, ${parsed.drag.to.y})`);
    steps.push("[NC]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)");
  } else if (parsed.action === "scroll") {
    const delta = parsed.amount > 0 ? 120 : -120;
    for (let index = 0; index < Math.abs(parsed.amount); index += 1) {
      steps.push(`[NC]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero)`);
    }
  } else {
    if (parsed.point) {
      steps.push(`[NC]::SetCursorPos(${parsed.point.x}, ${parsed.point.y})`);
    }
    const down = parsed.action === "right_click" || parsed.action === "middle_click" ? (parsed.action === "right_click" ? 8 : 32) : 2;
    const up = down * 2;
    const count = parsed.action === "double_click" ? 2 : 1;
    for (let index = 0; index < count; index += 1) {
      steps.push(`[NC]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero)`);
      steps.push(`[NC]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero)`);
    }
  }
  return steps.join("; ");
}

/**
 * @param {Record<string, unknown>} params
 * @returns {{ action: "type", text: string } | { action: "key", key: string } | { action: "hotkey", keys: string[] }}
 */
function validateKeyboardParams(params) {
  const action = String(params.action ?? "type").trim();
  if (!["type", "key", "hotkey"].includes(action)) {
    throw new Error("keyboard action must be type, key or hotkey");
  }
  if (action === "type") {
    const text = params.text;
    if (typeof text !== "string" || text.length === 0) {
      throw new Error("keyboard type requires non-empty text");
    }
    return { action: "type", text };
  }
  if (action === "key") {
    const key = params.key;
    if (typeof key !== "string" || !key.trim()) {
      throw new Error("keyboard key requires a key name");
    }
    return { action: "key", key: key.trim() };
  }
  const rawKeys = params.keys ?? params.key;
  /** @type {string[]} */
  let keys = [];
  if (Array.isArray(rawKeys)) {
    keys = rawKeys.map((value) => String(value).trim()).filter((value) => value.length > 0);
  } else if (typeof rawKeys === "string") {
    keys = rawKeys
      .split("+")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }
  if (keys.length === 0) {
    throw new Error("keyboard hotkey requires keys");
  }
  return { action: "hotkey", keys };
}

/**
 * Build the keyboard command plan for the current platform.
 * @param {{
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   params: Record<string, unknown>,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 * @returns {Promise<{ tool: string, steps: Array<{ command: string, args: string[] }> }>}
 */
export async function buildKeyboardPlan(options) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const find = options.executable ?? ((name) => findExecutable(name, env));
  const parsed = validateKeyboardParams(options.params);

  if (platform === "linux") {
    const tool = (await find("xdotool")) ?? (await find("ydotool"));
    if (!tool) {
      throw new Error("keyboard needs xdotool on Linux (install xdotool)");
    }
    const isYdotool = path.basename(tool) === "ydotool";
    if (parsed.action === "type") {
      return {
        tool,
        steps: [
          {
            command: tool,
            args: isYdotool ? ["type", "--", parsed.text] : ["type", "--clearmodifiers", "--", parsed.text],
          },
        ],
      };
    }
    if (parsed.action === "key") {
      return {
        tool,
        steps: [
          { command: tool, args: isYdotool ? ["key", parsed.key] : ["key", "--clearmodifiers", parsed.key] },
        ],
      };
    }
    const combo = parsed.keys.join("+");
    return {
      tool,
      steps: [{ command: tool, args: isYdotool ? ["key", combo] : ["key", "--clearmodifiers", combo] }],
    };
  }

  if (platform === "darwin") {
    const tool = await find("cliclick");
    if (!tool) {
      throw new Error("keyboard needs cliclick on macOS (install cliclick)");
    }
    if (parsed.action === "type") {
      return { tool, steps: [{ command: tool, args: [`t:${parsed.text}`] }] };
    }
    if (parsed.action === "key") {
      return { tool, steps: [{ command: tool, args: [`kp:${parsed.key.toLowerCase()}`] }] };
    }
    const modifiers = new Set(["ctrl", "alt", "shift", "cmd"]);
    const keys = parsed.keys;
    const args = [];
    for (const key of keys.slice(0, -1)) {
      if (modifiers.has(key.toLowerCase())) {
        args.push(`kd:${key.toLowerCase()}`);
      }
    }
    args.push(`t:${keys[keys.length - 1]}`);
    for (const key of keys.slice(0, -1).reverse()) {
      if (modifiers.has(key.toLowerCase())) {
        args.push(`ku:${key.toLowerCase()}`);
      }
    }
    return { tool, steps: [{ command: tool, args }] };
  }

  if (platform === "win32") {
    const tool = "powershell.exe";
    let sendKeys;
    if (parsed.action === "type") {
      sendKeys = parsed.text.replace(/([+^%~()[\]{}])/gu, "{$1}");
    } else if (parsed.action === "key") {
      sendKeys = windowsKeyName(parsed.key);
    } else {
      const keys = parsed.keys;
      const prefix = keys
        .slice(0, -1)
        .map((key) => {
          const lower = key.toLowerCase();
          return lower === "ctrl" || lower === "control"
            ? "^"
            : lower === "alt"
              ? "%"
              : lower === "shift"
                ? "+"
                : "";
        })
        .join("");
      sendKeys = `${prefix}${windowsKeyName(keys[keys.length - 1])}`;
    }
    const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psQuote(sendKeys)})`;
    return { tool, steps: [{ command: tool, args: ["-NoProfile", "-NonInteractive", "-Command", script] }] };
  }

  throw new Error(`keyboard is not supported on platform ${platform}`);
}

/**
 * @param {string} key
 * @returns {string}
 */
function windowsKeyName(key) {
  const map = {
    enter: "{ENTER}",
    return: "{ENTER}",
    tab: "{TAB}",
    esc: "{ESC}",
    escape: "{ESC}",
    space: " ",
    backspace: "{BACKSPACE}",
    delete: "{DELETE}",
    up: "{UP}",
    down: "{DOWN}",
    left: "{LEFT}",
    right: "{RIGHT}",
    home: "{HOME}",
    end: "{END}",
    pageup: "{PGUP}",
    pagedown: "{PGDN}",
  };
  return map[key.toLowerCase()] ?? key;
}

/**
 * Capture the screen to a PNG file.
 * @param {{
 *   outputPath: string,
 *   region?: { x: number, y: number, width: number, height: number },
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 */
export async function captureScreenshot(options) {
  const env = options.env ?? process.env;
  await fs.mkdir(path.dirname(options.outputPath), { recursive: true });
  const plan = await buildScreenshotPlan({
    platform: options.platform,
    env,
    outputPath: options.outputPath,
    region: options.region,
    executable: options.executable,
  });
  for (const step of plan.steps) {
    await runCommand(step.command, step.args, { env, timeoutMs: 60_000 });
  }
  try {
    await fs.access(options.outputPath);
  } catch {
    throw new Error(`screenshot tool ${plan.tool} did not create ${options.outputPath}`);
  }
  return { path: options.outputPath, tool: plan.tool };
}

/**
 * Run a mouse action.
 * @param {{
 *   params: Record<string, unknown>,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 */
export async function runMouseAction(options) {
  const env = options.env ?? process.env;
  const plan = await buildMousePlan({
    platform: options.platform,
    env,
    params: options.params,
    executable: options.executable,
  });
  for (const step of plan.steps) {
    await runCommand(step.command, step.args, { env, timeoutMs: 30_000 });
  }
  return { action: String(options.params.action ?? ""), tool: plan.tool };
}

/**
 * Run a keyboard action.
 * @param {{
 *   params: Record<string, unknown>,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   executable?: (name: string) => Promise<string | null>
 * }} options
 */
export async function runKeyboardAction(options) {
  const env = options.env ?? process.env;
  const plan = await buildKeyboardPlan({
    platform: options.platform,
    env,
    params: options.params,
    executable: options.executable,
  });
  for (const step of plan.steps) {
    await runCommand(step.command, step.args, { env, timeoutMs: 30_000 });
  }
  return { action: String(options.params.action ?? "type"), tool: plan.tool };
}
