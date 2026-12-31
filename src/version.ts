import { readFileSync } from "node:fs";

/** Report the same version in the CLI and the MCP handshake. */
export function packageVersion(): string {
  const root = import.meta.url.endsWith(".ts") ? "../" : "../../";
  const pkg = JSON.parse(readFileSync(new URL(root + "package.json", import.meta.url), "utf8"));
  return pkg.version;
}
