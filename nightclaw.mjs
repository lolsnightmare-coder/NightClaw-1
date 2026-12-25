#!/usr/bin/env node
import { main } from "./src/cli.js";

try {
  const code = await main(process.argv.slice(2));
  if (typeof code === "number") {
    process.exitCode = code;
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`nightclaw: ${message}\n`);
  process.exitCode = 1;
}
