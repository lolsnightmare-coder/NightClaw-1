# NightClaw

NightClaw is an AI assistant that runs on your own devices and meets you in the chats you already use: Discord, iMessage, Slack, Teams, Telegram, WhatsApp, and more. It is an independent fork of OpenClaw.

## What it does

- Runs a local Gateway that holds sessions, tools, events, and channel connections.
- Connects to 20+ messaging platforms and native companion apps.
- Works with hosted and local model providers. Swap models and agent harnesses without changing anything else.
- Keeps state, memory, and credentials on your hardware.

## Why it matters

Your data stays with you. There is no paid tier, hosted service, or token. The architecture is a trusted gateway with untrusted execution and policy enforced by code.

## Run it in under five minutes

Install (macOS / Linux / WSL2):

```bash
curl -fsSL https://openclaw.ai/install.sh | bash
```

Windows (PowerShell):

```powershell
iwr -useb https://openclaw.ai/install.ps1 | iex
```

Or with npm (Node 24.16.0+):

```bash
npm install -g openclaw@latest --allow-scripts=openclaw
openclaw onboard --install-daemon
openclaw gateway status
openclaw dashboard
```

## Platforms

Native companion apps and nodes are provided for:

- Android (`apps/android`)
- iOS (`apps/ios`)
- Linux (`apps/linux`)
- macOS (`apps/macos`)
- Windows (via WSL2 and the Windows CI/release path)

## Development

```bash
git clone https://github.com/lolsnightmare-coder/NightClaw-1.git
cd NightClaw-1
pnpm install
pnpm build
pnpm ui:build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

## Security

Treat inbound messages as untrusted input. Read the [security guide](https://docs.openclaw.ai/gateway/security) before exposing the Gateway remotely.

## Origin

NightClaw is an independent fork of OpenClaw. It is not affiliated with, endorsed by, or sponsored by OpenClaw or the OpenClaw Foundation. NightClaw was built for Molty, a space lobster AI assistant, by Peter Steinberger and the community.

## License

MIT. See [LICENSE](LICENSE).
