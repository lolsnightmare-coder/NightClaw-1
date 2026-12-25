import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { TOOL_DEFINITIONS, createToolExecutor } from "../src/tools.js";
import { makeConfig, makeLoopPaths, makeTempDir } from "./helpers.js";

async function setup(overrides = {}) {
  const tmp = await makeTempDir();
  const { config } = makeConfig(tmp, overrides);
  const paths = makeLoopPaths(tmp, config);
  await fs.mkdir(config.loop.workspaceDir, { recursive: true });
  const env = { ...process.env, PATH: "" };
  const now = () => new Date(2026, 11, 25, 10, 30, 0).getTime();
  const executor = createToolExecutor({
    config,
    paths,
    cwd: config.loop.workspaceDir,
    env,
    platform: "linux",
    now,
  });
  return { tmp, config, paths, executor };
}

test("tool definitions list the seven NightClaw tools", () => {
  const names = TOOL_DEFINITIONS.map((tool) => tool.function.name).sort();
  assert.deepEqual(names, [
    "keyboard",
    "memory_note",
    "mouse",
    "read_file",
    "screen_screenshot",
    "shell",
    "write_file",
  ]);
  for (const tool of TOOL_DEFINITIONS) {
    assert.equal(tool.type, "function");
    assert.equal(tool.function.parameters.type, "object");
    assert.ok(tool.function.description.length > 10);
  }
});

test("read_file and write_file work inside the workspace with limits", async () => {
  const { tmp, executor, config } = await setup();
  try {
    const written = await executor.execute("write_file", {
      path: "nested/dir/file.txt",
      content: "line1\nline2\nline3",
    });
    assert.equal(written.ok, true);
    assert.equal(written.path, path.join(config.loop.workspaceDir, "nested", "dir", "file.txt"));
    assert.equal(written.appended, false);

    const appended = await executor.execute("write_file", {
      path: "nested/dir/file.txt",
      content: "\nline4",
      append: true,
    });
    assert.equal(appended.appended, true);

    const whole = await executor.execute("read_file", { path: "nested/dir/file.txt" });
    assert.equal(whole.content, "line1\nline2\nline3\nline4");
    assert.equal(whole.totalLines, 4);
    assert.equal(whole.truncated, false);

    const slice = await executor.execute("read_file", {
      path: "nested/dir/file.txt",
      offset: 2,
      limit: 1,
    });
    assert.equal(slice.content, "line2");
    assert.equal(slice.offset, 2);
    assert.equal(slice.lines, 1);
    assert.equal(slice.truncated, true);

    const binaryPath = path.join(config.loop.workspaceDir, "binary.dat");
    await fs.writeFile(binaryPath, Buffer.from([0, 1, 2, 3]));
    await assert.rejects(
      () => executor.execute("read_file", { path: "binary.dat" }),
      /cannot read binary file/,
    );
    await assert.rejects(
      () => executor.execute("read_file", { path: "missing.txt" }),
      /ENOENT/,
    );
    await assert.rejects(() => executor.execute("write_file", { path: "x.txt" }), /content must be a string/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("shell returns exit codes, output and enforces timeout and cap", async () => {
  const { tmp, executor } = await setup({ tools: { shellTimeoutMs: 1000, maxOutputChars: 1000 } });
  try {
    const ok = await executor.execute("shell", { command: "printf hello" });
    assert.equal(ok.ok, true);
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.stdout, "hello");
    assert.equal(ok.timedOut, false);

    const failed = await executor.execute("shell", {
      command: "printf hello; printf oops >&2; exit 3",
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 3);
    assert.equal(failed.stdout, "hello");
    assert.equal(failed.stderr, "oops");

    const many = await executor.execute("shell", {
      command: "i=0; while [ $i -lt 3000 ]; do printf a; i=$((i+1)); done",
    });
    assert.equal(many.truncated, true);
    assert.match(many.stdout, /\[output truncated\]/);
    assert.ok(many.stdout.length < 1200);

    const timedOut = await executor.execute("shell", { command: "/bin/sleep 5", timeoutMs: 1000 });
    assert.equal(timedOut.timedOut, true);
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.exitCode, null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("memory_note appends to daily memory and progress without overwriting", async () => {
  const { tmp, executor, paths } = await setup();
  try {
    const progress = await executor.execute("memory_note", {
      note: "finished the timer fix",
      kind: "progress",
    });
    assert.equal(progress.ok, true);
    assert.equal(paths.progressFile, progress.progressFile);
    const decision = await executor.execute("memory_note", {
      note: "choose the green timer look",
      kind: "decision",
    });
    assert.equal(decision.progressFile, undefined);
    await executor.execute("memory_note", { note: "default kind note" });

    const dailyFile = path.join(paths.memoryDir, "2026-12-25.md");
    const daily = await fs.readFile(dailyFile, "utf8");
    assert.match(daily, /# NightClaw memory 2026-12-25/);
    assert.match(daily, /\[progress\] finished the timer fix/);
    assert.match(daily, /\[decision\] choose the green timer look/);
    assert.match(daily, /\[progress\] default kind note/);
    const progressText = await fs.readFile(paths.progressFile, "utf8");
    assert.match(progressText, /finished the timer fix/);
    assert.match(progressText, /default kind note/);
    assert.doesNotMatch(progressText, /choose the green timer look/);

    await assert.rejects(
      () => executor.execute("memory_note", { note: "x", kind: "bad" }),
      /kind must be one of/,
    );
    await assert.rejects(() => executor.execute("memory_note", {}), /note is required/);
    await assert.rejects(() => executor.execute("unknown_tool", {}), /Unknown tool/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
