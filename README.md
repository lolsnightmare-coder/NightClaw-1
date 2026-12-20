# NightClaw

NightClaw is your own AI assistant. It runs on your devices and talks to you in the chats you already use. It is an independent fork of OpenClaw.

## What it does

- Runs a local Gateway for sessions, tools, events, and connections.
- Works with hosted and local model providers. Swap models without changing the rest.
- Keeps state, memory, and credentials on your hardware.

## What makes NightClaw different

- Purpose-built for long-running work. It uses goals, session state, Workboard checkpoints, and scheduled continuations to survive restarts and context compaction.
- Low-memory local operation. It aims to fit 4 GB machines, choosing models based on real memory, disk, hardware, tool capability, and load tests.
- Desktop-first rather than chat-first. Human-like typing and desktop observation are primary capabilities. Chat channels are secondary or removable.
- Cross-repository code work. Existing project cloning and worktrees support isolated porting and self-development across repositories.
- Autonomous but bounded goals. The bot can schedule and pursue goals within owner-set token, runtime, idle, and active-hour limits.
- Controlled self-improvement. Changes happen in a separate checkout, pass isolated build and health checks, switch atomically, and rollback automatically.
- Owner-protected authority. Authentication, approvals, policy, secrets, update logic, and audit controls require owner approval and cannot be widened by the agent.
- Existing Control UI over Tailscale Funnel. Remote access uses password authentication and browser pairing instead of a separate guest-facing application.
- Human-oriented computer habits. It verifies UI results, handles unexpected dialogs, paces typing naturally, and prefers terminal or patch tools for large code changes.
- Lean by construction. It keeps only a selected core and plugins, reducing weight from messaging, media, voice, mobile, and QA surfaces.

The main differentiator is the combination of persisted autonomous goals, limited local hardware, desktop control, cross-repository work, and protected self-updating in one system.

## Why it matters

Your data stays with you. There is no paid tier, hosted service, or token.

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

## Platforms

NightClaw ships native companion apps for Android, iOS, Linux, and macOS. Windows runs via WSL2.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

## Security

Treat inbound messages as untrusted input. Read the security guide before exposing the Gateway remotely.

## Origin

NightClaw is an independent fork of OpenClaw. It is not affiliated with, endorsed by, or sponsored by OpenClaw or the OpenClaw Foundation.

## License

MIT. See [LICENSE](LICENSE).
