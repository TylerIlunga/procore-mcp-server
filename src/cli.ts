#!/usr/bin/env node
// Only the interactive auth command may write user-facing output to stdout.
const args = process.argv.slice(2);
const command = args.length === 1 ? args[0] : undefined;

if (args.length === 0) {
  await import("./index.js");
} else if (command === "auth") {
  await import("./auth/setup.js");
} else if (command === "--version" || command === "-v") {
  const { packageVersion } = await import("./version.js");
  console.error(packageVersion());
} else {
  console.error("Usage: procore-mcp-server [auth | --version | --help]");
  console.error("Run without arguments for MCP over stdio. Use auth for browser sign-in.");
  if (command !== "--help" && command !== "-h") process.exitCode = 1;
}

export {};
