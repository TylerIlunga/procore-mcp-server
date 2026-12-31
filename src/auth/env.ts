import { readFileSync } from "node:fs";

// Both entry points use the package root. Never load a client's working directory.
export function loadEnv(): void {
  const root = import.meta.url.endsWith(".ts") ? "../../" : "../../../";
  const envPath = new URL(root + ".env", import.meta.url);
  try {
    const content = readFileSync(envPath, "utf8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx < 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const value = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) {
        process.env[key] = value;
      }
    }
  } catch {
    // .env file not found, rely on existing env vars
  }
}
