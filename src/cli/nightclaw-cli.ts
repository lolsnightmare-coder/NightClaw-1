import path from "node:path";
import type { Command } from "commander";
import { loadConfig } from "../config/config.js";
import {
  disableNightclawRemote,
  enableNightclawRemote,
  formatNightclawRemoteStatus,
  getNightclawRemoteStatus,
  probeNightclawTailscale,
  rotateNightclawRemotePassword,
} from "../infra/nightclaw-remote.js";
import { createNightclawRemoteDeps } from "../infra/nightclaw-remote-runtime.js";
import { runExec } from "../process/exec.js";
import {
  readNightclawCurrentRelease,
  rollbackNightclawRelease,
} from "../update/nightclaw-release.js";

async function printRemoteStatus(json: boolean): Promise<void> {
  const config = await loadConfig();
  const password = await createNightclawRemoteDeps().readPassword();
  let dnsName: string | undefined;
  try {
    const probe = await probeNightclawTailscale((command, args) => runExec(command, args));
    dnsName = probe.dnsName;
  } catch {}
  const status = getNightclawRemoteStatus({
    config,
    passwordConfigured: Boolean(password),
    ...(dnsName ? { dnsName } : {}),
  });
  console.log(json ? JSON.stringify(status) : formatNightclawRemoteStatus(status));
}

export function registerNightclawCli(program: Command): void {
  const nightclaw = program
    .command("nightclaw")
    .description("NightClaw owner remote access and self-release helpers");

  const remote = nightclaw
    .command("remote")
    .description("Owner-only Control UI link over Tailscale Funnel with password auth");

  remote
    .command("status")
    .description("Show remote access state without the password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      await printRemoteStatus(options.json === true);
    });

  remote
    .command("on")
    .description("Enable the owner-only public HTTPS link")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const result = await enableNightclawRemote(createNightclawRemoteDeps());
      if (!result.ok) {
        if (options.json === true) {
          console.log(JSON.stringify(result));
        } else {
          console.error(result.setup);
        }
        process.exitCode = 1;
        return;
      }
      if (options.json === true) {
        console.log(JSON.stringify(result));
        return;
      }
      console.log(`Remote access is on: ${result.url}`);
      console.log("Gateway bind: loopback. Auth mode: password. Password is never put in the URL.");
      if (result.passwordGenerated && result.password) {
        console.log(`Password (shown once, store it safely): ${result.password}`);
      } else {
        console.log("Using the existing gateway password.");
      }
    });

  remote
    .command("off")
    .description("Disable Funnel, revoke paired browser tokens, and clear the password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const status = await disableNightclawRemote(createNightclawRemoteDeps());
      console.log(options.json === true ? JSON.stringify(status) : formatNightclawRemoteStatus(status));
    });

  remote
    .command("rotate")
    .description("Rotate the remote access password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const result = await rotateNightclawRemotePassword(createNightclawRemoteDeps());
      if (!result.ok) {
        if (options.json === true) {
          console.log(JSON.stringify(result));
        } else {
          console.error(result.reason);
        }
        process.exitCode = 1;
        return;
      }
      if (options.json === true) {
        console.log(JSON.stringify(result));
        return;
      }
      console.log("Remote password rotated. Pair browsers again if needed.");
      console.log(`New password (shown once, store it safely): ${result.password}`);
    });

  const release = nightclaw
    .command("release")
    .description("Inspect or roll back a NightClaw staged release");

  release
    .command("status")
    .description("Show the active release")
    .option("--install-root <dir>", "Install directory with current and releases/", ".")
    .option("--json", "Print JSON")
    .action(async (options: { installRoot: string; json?: boolean }) => {
      const installRoot = path.resolve(options.installRoot);
      const active = await readNightclawCurrentRelease(installRoot);
      const payload = { installRoot, activeReleaseId: active ?? null };
      console.log(options.json === true ? JSON.stringify(payload) : `Active release: ${active ?? "unknown"}`);
    });

  release
    .command("rollback")
    .description("Point current back to the previous release and restart the Gateway")
    .option("--install-root <dir>", "Install directory with current and releases/", ".")
    .option("--json", "Print JSON")
    .action(async (options: { installRoot: string; json?: boolean }) => {
      const installRoot = path.resolve(options.installRoot);
      const result = await rollbackNightclawRelease({
        installRoot,
        supervisor: {
          restart: async () => {
            await runExec("openclaw", ["gateway", "restart"], { timeoutMs: 60_000 });
          },
        },
      });
      console.log(options.json === true ? JSON.stringify(result) : JSON.stringify(result));
      if (!result.rolledBack) {
        process.exitCode = 1;
      }
    });
}
