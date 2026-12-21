# NightClaw

NightClaw is your own AI assistant. It runs on your devices and talks to you in the chats you already use. It is an independent fork of OpenClaw.

## What the project is

NightClaw is a personal AI assistant that you run yourself. It is not a cloud service. It runs on your own computer or server. It keeps your data, memory, and credentials on your hardware.

The project has these parts:

- A local Gateway that manages sessions, tools, events, and connections.
- A command line tool (`nightclaw`) for setup, control, and owner tasks.
- A Control UI you open in a browser.
- Skills that teach the assistant how to do specific tasks.
- Optional desktop control tools for human-like computer work.

## Why the project was made

NightClaw was made for people who want an assistant that:

- Keeps data on their own machine.
- Works with both hosted and local model providers.
- Can run long tasks without losing track.
- Can work on the desktop like a careful human.
- Can improve itself in a safe and bounded way.

The main goal is to give you one assistant that can plan, remember, act, and recover, while staying under your control.

## How the project works

1. You install NightClaw and run the onboarding wizard.
2. The wizard starts a local Gateway on your machine.
3. The Gateway holds sessions, memory, and tool connections.
4. You talk to the assistant through a chat channel or the Control UI.
5. The assistant uses tools to read, write, search, and control the desktop.
6. State is saved in SQLite, so work survives restarts and context limits.

The assistant can run goals on a schedule. It can pause when you are busy and resume when you are idle. It can also work in a separate copy of a repository before changing the main one.

## Core features

### Local Gateway

- Runs on your machine.
- Manages sessions, tools, events, and connections.
- Keeps state in SQLite.

### Model providers

- Works with hosted providers and local models.
- You can swap models without changing the rest of the setup.

### Memory and state

- Stores facts, sessions, and checkpoints on disk.
- Uses SQLite for core state; dreaming state and copywriting use JSON and SQLite files.
- Survives restarts and context compaction.

### Goals and scheduling

- The assistant can pursue goals over time.
- Goals are bounded by token, runtime, and active-hour limits.
- Idle dreaming runs only during quiet hours and only when no urgent goal is active.

### Controlled self-improvement

- Changes happen in a separate checkout (shadow workspace).
- The change must pass isolated build and health checks.
- The switch is atomic and rolls back automatically if it fails.

### Desktop control

- Human-like typing with natural pacing.
- Curved pointer paths with small jitter.
- Reading dwell before the next action.
- Display lock detection, including Xvfb displays.
- Action checks that verify the screen changed before continuing.
- Yield Desk: stop and record when the owner returns.

### Copywriting workspace

- Stores brand voices, audiences, research sources, and briefs.
- Drafts versions and platform-specific output.
- Fact-checks claims against linked research sources.
- Renders output for platforms like X, LinkedIn, and blog.
- Learns typing styles from a text sample and applies them to rendered output and fact-check results.

### Typing styles

- Learn a typing style from a sample of text.
- The style captures punctuation, common words, sentence length, and capitalization.
- Apply the style to copywriting output and fact-check results.

### Window-to-window copy typing

- Read text from one window and type it slowly into another window.
- Useful when the clipboard is not available.
- Falls back to manual copy or clipboard when the desktop driver is missing.

### Idle dreaming

- Runs during quiet hours (default 01:00 to 05:00).
- Merges duplicate facts.
- Drops secrets and tool output.
- Summarizes and archives completed cards.
- Writes short quirks for later use.

### Shadow workspace experiments

- Creates an isolated git worktree.
- Applies a change and runs tests there.
- Keeps the main repository untouched until the change is approved.

### Remote access

- Control UI over Tailscale Funnel.
- Password authentication.
- Browser pairing.

### Host validation

Run the desktop checks on an Instabox cloud VM:

1. `npx instabox@latest create --template agent-browser --name nightclaw-cua`
2. `npx instabox@latest push nightclaw-cua /workspace/chats/<chat-id> /data/workspace --all`
3. `npx instabox@latest exec nightclaw-cua -- bash -lc 'Xvfb :1 -screen 0 1024x768x24 &; DISPLAY=:1 cua-driver serve &'`
4. `npx instabox@latest exec nightclaw-cua -- bash -lc 'DISPLAY=:1 cua-driver call start_session "{\"session_label\":\"test\"}"'`
5. Run the cua-computer and window-copy tests with `DISPLAY=:1`.
6. `npx instabox@latest rm nightclaw-cua --yes`

The code keeps a safe fallback for locked displays on Xvfb. When no lock tool is available, it treats the virtual display as unlocked and logs a warning.

## Security

- Treat inbound messages as untrusted input.
- Owner approval is required for sensitive actions.
- Secrets stay on your hardware.

## Platforms

NightClaw runs on Linux, macOS, and Windows (via WSL2). Native companion apps exist for Android and iOS.

## Run it in under five minutes

From source:

```bash
git clone https://github.com/lolsnightmare-coder/NightClaw-1.git
cd NightClaw-1
pnpm install
pnpm build
pnpm ui:build
pnpm openclaw onboard --install-daemon
pnpm openclaw gateway status
pnpm openclaw dashboard
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

## Security

Read the security guide before exposing the Gateway remotely. Treat inbound messages as untrusted input.

## Origin

NightClaw is an independent fork of OpenClaw. It is not affiliated with, endorsed by, or sponsored by OpenClaw or the OpenClaw Foundation.

## License

MIT. See [LICENSE](LICENSE).