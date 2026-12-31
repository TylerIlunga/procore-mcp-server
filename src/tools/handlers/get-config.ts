import { getRuntimeConfig } from "../../api/client.js";
import { isReadOnly } from "../../api/read-only.js";
import { readTokens, isTokenExpired } from "../../auth/token-store.js";
import { getGrantType } from "../../auth/oauth.js";

export async function handleGetConfig(): Promise<string> {
  const runtimeConfig = getRuntimeConfig();
  const tokens = readTokens();

  const lines: string[] = ["## Procore MCP Server Configuration\n"];
  lines.push(`API access: ${isReadOnly() ? "read-only (GET only)" : "read/write"}`);

  // Auth status
  if (getGrantType() === "client_credentials") {
    // App-level token lives in memory and is minted on demand; there is no token file.
    lines.push("Auth: client_credentials grant (token held in memory, re-minted on expiry)");
  } else if (tokens) {
    const expired = isTokenExpired(tokens);
    lines.push(
      `Auth: ${expired ? "Token expired (will auto-refresh on next call)" : "Authenticated"}`
    );
    const expiresAt = new Date(tokens.expires_at).toISOString();
    lines.push(`Token expires: ${expiresAt}`);
  } else {
    lines.push("Auth: Not authenticated. Run `procore-mcp-server auth` or `npm run auth` from source.");
  }

  // Company ID
  const companyId =
    runtimeConfig.company_id || process.env.PROCORE_COMPANY_ID;
  lines.push(
    `\nDefault Company ID: ${companyId || "Not set"}`
  );

  // Runtime overrides
  if (runtimeConfig.project_id) {
    lines.push(`Default Project ID: ${runtimeConfig.project_id}`);
  }

  // Additional runtime config
  const otherKeys = Object.keys(runtimeConfig).filter(
    (k) => k !== "company_id" && k !== "project_id"
  );
  if (otherKeys.length > 0) {
    lines.push("\nRuntime config:");
    for (const key of otherKeys) {
      lines.push(`  ${key}: ${runtimeConfig[key]}`);
    }
  }

  lines.push(
    "\nUse procore_set_config to change runtime settings (company_id, project_id)."
  );

  return lines.join("\n");
}
