# NightClaw

NightClaw is a small autonomous coding agent with its own runtime. It has no
runtime npm dependencies. It needs only Node.js 20.18 or newer and a model
endpoint that speaks the OpenAI-compatible `/chat/completions` API.

## Quick start

```sh
node nightclaw.mjs --version
node nightclaw.mjs --help
node nightclaw.mjs loop run --mission-file AGENTS.md
node nightclaw.mjs loop status
node nightclaw.mjs gateway
```

The Control UI opens at `http://127.0.0.1:18789/` by default. It starts in dark
mode and shows the NightClaw logo, loop state, quota hours, wake time, notes
and loop controls.

## Config

NightClaw reads `~/.nightclaw/nightclaw.json` (or the path in
`NIGHTCLAW_CONFIG_PATH`). The folder is `~/.nightclaw` by default. You can
change it with `NIGHTCLAW_HOME`.

On the first run, NightClaw copies an existing legacy folder (`~/.openclaw`,
including `openclaw.json`, memory files and loop state) into `~/.nightclaw`
when the new config file does not exist yet. Existing target files are never
overwritten. The old folder stays in place as a backup.

Minimal config:

```json
{
  "model": {
    "baseUrl": "http://127.0.0.1:8080/v1",
    "apiKey": "",
    "model": "local"
  },
  "gateway": { "host": "127.0.0.1", "port": 18789 },
  "loop": {
    "dailyHoursMin": 10,
    "dailyHoursMax": 13,
    "totalHoursGoal": 184,
    "workMinutes": 50,
    "restMinutes": 10,
    "workspaceDir": "/path/to/workspace"
  }
}
```

Environment overrides: `NIGHTCLAW_HOME`, `NIGHTCLAW_CONFIG_PATH`,
`NIGHTCLAW_STATE_DIR`, `NIGHTCLAW_LOOP_STATE_DIR`, `NIGHTCLAW_GATEWAY_PORT`,
`NIGHTCLAW_GATEWAY_HOST`, `NIGHTCLAW_WORKSPACE_DIR`, `NIGHTCLAW_MODEL`,
`NIGHTCLAW_MODEL_BASE_URL`, `NIGHTCLAW_MODEL_API_KEY`.

## Loop

`nightclaw loop run|status|reset` runs the agent loop:

- One session per local day (`nightclaw-loop-YYYY-MM-DD`). It resets at
  midnight and keeps the transcript in the loop state folder.
- It reads the `YOUR MISSION` section from `AGENTS.md` (or `--mission-file`).
- It tracks hours today and total hours. It stops with `QUOTA DONE` at the
  daily maximum and `TASK COMPLETE` at the total goal.
- It writes a memory note before a rest or a stop and saves the wake time. By
  default `loop run` sleeps until the wake time and starts the next day. Pass
  `--exit-on-stop` to exit at once.
- On a failed or timed-out turn it backs off and retries. It does not restart
  any other process.
- `loop reset` removes only the state file. Memory files, progress notes and
  session transcripts stay safe.

## Agent tools

`screen_screenshot`, `mouse`, `keyboard`, `read_file`, `write_file`, `shell`,
`memory_note`.

Desktop input uses system tools:

- Linux: `scrot` or `import` or `maim` or `grim` for screenshots, `xdotool`
  for mouse and keyboard.
- macOS: `screencapture` and `cliclick`.
- Windows: PowerShell screen capture and SendKeys.

## Data files

- `~/.nightclaw/nightclaw-loop/state.json`: loop state.
- `~/.nightclaw/nightclaw-loop/agent_decisions.log`: decision log.
- `~/.nightclaw/nightclaw-loop/memory-note.md`: rest and stop notes.
- `~/.nightclaw/nightclaw-loop/memory/YYYY-MM-DD.md`: daily notes from the
  `memory_note` tool.
- `~/.nightclaw/nightclaw-loop/progress.md`: progress notes.
- `~/.nightclaw/nightclaw-loop/sessions/`: one transcript per day.
- `~/.nightclaw/nightclaw-loop/screenshots/`: screen captures.

## Development

```sh
npm test
npm run typecheck
```
