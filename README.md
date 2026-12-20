# NightClaw

NightClaw is your own AI assistant. It runs on your devices and talks to you in the chats you already use. It is an independent fork of OpenClaw.

## What it does

- Runs a local Gateway for sessions, tools, events, and connections.
- Works with hosted and local model providers. Swap models without changing the rest.
- Keeps state, memory, and credentials on your hardware.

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

NightClaw ships native companion apps for Linux and macOS. Windows runs via WSL2.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

## Security

Treat inbound messages as untrusted input. Read the security guide before exposing the Gateway remotely.

## Origin

NightClaw is an independent fork of OpenClaw. It is not affiliated with, endorsed by, or sponsored by OpenClaw or the OpenClaw Foundation.

## License

MIT. See [LICENSE](LICENSE).
