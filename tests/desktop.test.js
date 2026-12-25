import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildKeyboardPlan,
  buildMousePlan,
  buildScreenshotPlan,
} from "../src/desktop.js";
import { createToolExecutor } from "../src/tools.js";
import { makeConfig, makeLoopPaths, makeTempDir } from "./helpers.js";

function finder(map) {
  return async (name) => map[name] ?? null;
}

test("screenshot plans cover Linux, Wayland, macOS and Windows", async () => {
  const scrot = await buildScreenshotPlan({
    platform: "linux",
    env: {},
    outputPath: "/tmp/out.png",
    executable: finder({ scrot: "/usr/bin/scrot" }),
  });
  assert.equal(scrot.tool, "/usr/bin/scrot");
  assert.deepEqual(scrot.steps[0].args, ["-o", "/tmp/out.png"]);

  const region = await buildScreenshotPlan({
    platform: "linux",
    env: {},
    outputPath: "/tmp/out.png",
    region: { x: 10, y: 20, width: 300, height: 200 },
    executable: finder({ scrot: "/usr/bin/scrot" }),
  });
  assert.deepEqual(region.steps[0].args, ["-o", "-a", "10,20,300,200", "/tmp/out.png"]);

  const grim = await buildScreenshotPlan({
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-0" },
    outputPath: "/tmp/w.png",
    region: { x: 0, y: 0, width: 640, height: 480 },
    executable: finder({ grim: "/usr/bin/grim", scrot: "/usr/bin/scrot" }),
  });
  assert.equal(grim.tool, "/usr/bin/grim");
  assert.deepEqual(grim.steps[0].args, ["-g", "0,0 640x480", "/tmp/w.png"]);

  const imagemagick = await buildScreenshotPlan({
    platform: "linux",
    env: {},
    outputPath: "/tmp/i.png",
    executable: finder({ import: "/usr/bin/import" }),
  });
  assert.deepEqual(imagemagick.steps[0].args, ["-window", "root", "/tmp/i.png"]);

  const mac = await buildScreenshotPlan({
    platform: "darwin",
    env: {},
    outputPath: "/tmp/m.png",
    region: { x: 1, y: 2, width: 30, height: 40 },
    executable: finder({ screencapture: "/usr/sbin/screencapture" }),
  });
  assert.deepEqual(mac.steps[0].args, ["-x", "-R", "1,2,30,40", "/tmp/m.png"]);

  const win = await buildScreenshotPlan({
    platform: "win32",
    env: {},
    outputPath: "C:\\temp\\w.png",
    executable: finder({}),
  });
  assert.equal(win.tool, "powershell.exe");
  assert.match(win.steps[0].args.join(" "), /CopyFromScreen/);

  await assert.rejects(
    () =>
      buildScreenshotPlan({
        platform: "linux",
        env: {},
        outputPath: "/tmp/out.png",
        executable: finder({}),
      }),
    /needs a Linux capture tool/,
  );
  await assert.rejects(
    () =>
      buildScreenshotPlan({
        platform: "linux",
        env: {},
        outputPath: "/tmp/out.png",
        region: { x: 0, y: 0, width: 0, height: 10 },
        executable: finder({ scrot: "/usr/bin/scrot" }),
      }),
    /region requires/,
  );
});

test("mouse plans cover xdotool, cliclick and PowerShell", async () => {
  const xdotool = finder({ xdotool: "/usr/bin/xdotool" });
  const move = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "move", x: 10, y: 20 },
    executable: xdotool,
  });
  assert.deepEqual(move.steps.map((step) => step.args), [["mousemove", "10", "20"]]);

  const click = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "click", x: 5, y: 6 },
    executable: xdotool,
  });
  assert.deepEqual(click.steps.map((step) => step.args), [
    ["mousemove", "5", "6"],
    ["click", "1"],
  ]);

  const doubleClick = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "double_click", x: 5, y: 6 },
    executable: xdotool,
  });
  assert.deepEqual(doubleClick.steps[1].args, ["click", "--repeat", "2", "--delay", "80", "1"]);

  const rightClick = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "right_click", x: 5, y: 6 },
    executable: xdotool,
  });
  assert.deepEqual(rightClick.steps[1].args, ["click", "3"]);

  const scroll = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "scroll", amount: -2 },
    executable: xdotool,
  });
  assert.deepEqual(scroll.steps.map((step) => step.args), [["click", "--repeat", "2", "5"]]);

  const drag = await buildMousePlan({
    platform: "linux",
    env: {},
    params: { action: "drag", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    executable: xdotool,
  });
  assert.deepEqual(drag.steps.map((step) => step.args), [
    ["mousemove", "1", "2"],
    ["mousedown", "1"],
    ["mousemove", "3", "4"],
    ["mouseup", "1"],
  ]);

  const mac = await buildMousePlan({
    platform: "darwin",
    env: {},
    params: { action: "double_click", x: 5, y: 6 },
    executable: finder({ cliclick: "/usr/local/bin/cliclick" }),
  });
  assert.deepEqual(mac.steps[0].args, ["dc:5,6"]);

  const macDrag = await buildMousePlan({
    platform: "darwin",
    env: {},
    params: { action: "drag", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    executable: finder({ cliclick: "/usr/local/bin/cliclick" }),
  });
  assert.deepEqual(macDrag.steps[0].args, ["dd:1,2", "du:3,4"]);

  const win = await buildMousePlan({
    platform: "win32",
    env: {},
    params: { action: "click", x: 5, y: 6 },
    executable: finder({}),
  });
  assert.match(win.steps[0].args.join(" "), /SetCursorPos\(5, 6\)/);

  await assert.rejects(
    () =>
      buildMousePlan({
        platform: "linux",
        env: {},
        params: { action: "click", x: 1, y: 2 },
        executable: finder({}),
      }),
    /needs xdotool/,
  );
  await assert.rejects(
    () =>
      buildMousePlan({
        platform: "linux",
        env: {},
        params: { action: "fly" },
        executable: xdotool,
      }),
    /mouse action must be one of/,
  );
  await assert.rejects(
    () =>
      buildMousePlan({
        platform: "linux",
        env: {},
        params: { action: "drag", from: { x: 1, y: 2 } },
        executable: xdotool,
      }),
    /from \{x,y\} and to \{x,y\}/,
  );
});

test("keyboard plans cover xdotool, cliclick and SendKeys", async () => {
  const xdotool = finder({ xdotool: "/usr/bin/xdotool" });
  const type = await buildKeyboardPlan({
    platform: "linux",
    env: {},
    params: { action: "type", text: "hello world" },
    executable: xdotool,
  });
  assert.deepEqual(type.steps[0].args, ["type", "--clearmodifiers", "--", "hello world"]);

  const key = await buildKeyboardPlan({
    platform: "linux",
    env: {},
    params: { action: "key", key: "Return" },
    executable: xdotool,
  });
  assert.deepEqual(key.steps[0].args, ["key", "--clearmodifiers", "Return"]);

  const hotkey = await buildKeyboardPlan({
    platform: "linux",
    env: {},
    params: { action: "hotkey", keys: ["ctrl", "shift", "t"] },
    executable: xdotool,
  });
  assert.deepEqual(hotkey.steps[0].args, ["key", "--clearmodifiers", "ctrl+shift+t"]);

  const mac = await buildKeyboardPlan({
    platform: "darwin",
    env: {},
    params: { action: "hotkey", keys: ["cmd", "c"] },
    executable: finder({ cliclick: "/usr/local/bin/cliclick" }),
  });
  assert.deepEqual(mac.steps[0].args, ["kd:cmd", "t:c", "ku:cmd"]);

  const win = await buildKeyboardPlan({
    platform: "win32",
    env: {},
    params: { action: "hotkey", keys: ["ctrl", "t"] },
    executable: finder({}),
  });
  assert.match(win.steps[0].args.join(" "), /\^t/);

  await assert.rejects(
    () =>
      buildKeyboardPlan({
        platform: "linux",
        env: {},
        params: { action: "type", text: "" },
        executable: xdotool,
      }),
    /non-empty text/,
  );
});

test(
  "fake xdotool and scrot binaries run through the desktop tools",
  { skip: process.platform !== "linux" },
  async () => {
    const tmp = await makeTempDir();
    try {
      const binDir = path.join(tmp, "bin");
      const logFile = path.join(tmp, "fake.log");
      await fs.mkdir(binDir, { recursive: true });
      const script = [
        "#!/bin/sh",
        'name="${0##*/}"',
        `printf '%s %s\\n' "$name" "$*" >> "${logFile}"`,
        'for last in "$@"; do :; done',
        'if [ "$name" = "scrot" ]; then printf "fake-png" > "$last"; fi',
        "exit 0",
      ].join("\n");
      for (const name of ["xdotool", "scrot"]) {
        const file = path.join(binDir, name);
        await fs.writeFile(file, script, "utf8");
        await fs.chmod(file, 0o755);
      }
      const { config } = makeConfig(tmp, { tools: { shellTimeoutMs: 5000, maxOutputChars: 4000 } });
      const paths = makeLoopPaths(tmp, config);
      const env = { ...process.env, PATH: binDir, NC_FAKE_LOG: logFile };
      const executor = createToolExecutor({
        config,
        paths,
        cwd: config.loop.workspaceDir,
        env,
        platform: "linux",
        now: () => new Date(2026, 11, 25, 12, 0, 0).getTime(),
      });
      const shot = await executor.execute("screen_screenshot", {});
      assert.equal(shot.ok, true);
      assert.equal(shot.tool, path.join(binDir, "scrot"));
      assert.ok(shot.path.startsWith(paths.screenshotsDir));
      assert.equal(await fs.readFile(shot.path, "utf8"), "fake-png");

      const mouse = await executor.execute("mouse", { action: "click", x: 100, y: 200 });
      assert.equal(mouse.ok, true);
      const keyboard = await executor.execute("keyboard", { action: "hotkey", keys: ["ctrl", "t"] });
      assert.equal(keyboard.ok, true);
      const log = await fs.readFile(logFile, "utf8");
      assert.match(log, /xdotool mousemove 100 200/);
      assert.match(log, /xdotool click 1/);
      assert.match(log, /xdotool key --clearmodifiers ctrl\+t/);
      assert.match(log, /scrot -o /);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  },
);
