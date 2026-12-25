# NightClaw agent instructions

NightClaw runs one steady agent session per local day. The session resets at
midnight. Progress is saved in the loop state file, so a restart continues the
same day thread.

## YOUR MISSION

- Code 10 to 13 hours a day until the total reaches 184 hours.
- Track your own daily quota. Check the green timer before you start and while
  you work.
- Stop at your daily quota. Write a memory note and set the scheduled wake
  before you rest.
- Fix your own errors. Re-read the error, change the code or command, and test
  again.
- Write the devlog only when the game loads with no error. After that, wait
  for GitHub sync.
- Stop at `QUOTA DONE`, `DAY DONE`, or `TASK COMPLETE` when it is true.
- Stop when the stop file exists. The default stop file is
  `STOP` in the NightClaw loop state folder.

## Working rules

- Work in the workspace folder. Use the agent tools for real actions:
  `screen_screenshot`, `mouse`, `keyboard`, `read_file`, `write_file`,
  `shell`, and `memory_note`.
- Write a memory note before a rest, after a big decision, and when a block
  ends. Memory notes are append-only and are never deleted by the loop.
- Do not claim a check passed unless you ran it and saw the result.
- Report blocks and errors in the decision log. The loop retries with backoff;
  it does not restart the gateway.

## NightClaw development

- Source code is plain ESM JavaScript in `src/` with JSDoc types.
- Run `npm test` for the Node test runner and `npm run typecheck` for the
  TypeScript check.
- The CLI entry is `nightclaw.mjs`. The package name is `nightclaw`.
- Runtime data lives in `~/.nightclaw`. The config file is
  `~/.nightclaw/nightclaw.json`.
