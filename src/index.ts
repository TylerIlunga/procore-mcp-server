import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerTools } from "./tools/registry.js";
import { registerAutoTools } from "./tools/auto-register.js";
import { withToolAliases } from "./tools/tool-aliases.js";
import { loadCatalog, loadCategories } from "./catalog/repository.js";
import { tokensExist } from "./auth/token-store.js";
import {
  getGrantType,
  getValidAccessToken,
  getEnvironment,
  getApiBaseUrl,
  type GrantType,
} from "./auth/oauth.js";
import { getRequestTimeoutMs } from "./api/request-timeout.js";
import { isReadOnly } from "./api/read-only.js";
import { defaultCompanyId } from "./api/request-context.js";
import { loadEnv } from "./auth/env.js";
import { packageVersion } from "./version.js";

async function main(): Promise<void> {
  loadEnv();

  // Validate required env vars
  const clientId = process.env.PROCORE_CLIENT_ID;
  const clientSecret = process.env.PROCORE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error(
      "ERROR: PROCORE_CLIENT_ID and PROCORE_CLIENT_SECRET are required.\n" +
        "Set them in .env or pass via Claude Desktop/Code config."
    );
    process.exit(1);
  }

  let grant: GrantType;
  try {
    grant = getGrantType();
    const timeoutMs = getRequestTimeoutMs();
    const readOnly = isReadOnly();
    defaultCompanyId();
    console.error(`Procore environment: ${getEnvironment()} (${getApiBaseUrl()})`);
    console.error(`Procore API access: ${readOnly ? "read-only (GET only)" : "read/write"}`);
    console.error(`Procore request timeout: ${timeoutMs} ms`);
  } catch (err) {
    console.error(`ERROR: ${(err as Error).message}`);
    process.exit(1);
  }

  if (grant === "client_credentials") {
    // App-level (DMSA) token: no browser step. Mint now so bad credentials fail at
    // startup, not on the first tool call.
    try {
      await getValidAccessToken();
      console.error("Authenticated with the client_credentials grant");
    } catch (err) {
      console.error(`ERROR: ${(err as Error).message}`);
      process.exit(1);
    }
  } else if (!tokensExist()) {
    // Check tokens exist
    console.error(
      "ERROR: No Procore auth tokens found.\n" +
        "Run 'procore-mcp-server auth' or, in a source checkout, 'npm run auth'."
    );
    process.exit(1);
  }

  // Pre-load catalog into memory
  try {
    const catalog = loadCatalog();
    const categories = loadCategories();
    console.error(
      `Catalog loaded: ${catalog.length} endpoints, ${Object.keys(categories.categories).length} categories`
    );
  } catch (err) {
    console.error(
      "ERROR: Failed to load catalog. Reinstall the package or restore the data directory.\n" +
        (err as Error).message
    );
    process.exit(1);
  }

  // Create MCP server
  const server = new McpServer({
    name: "procore",
    version: packageVersion(),
  });

  // Register 7 meta/discovery tools
  registerTools(server);

  // Dedicated tools are opt-in. The same HTTP policy applies in both modes.
  let autoCount = 0;
  if ((process.env.PROCORE_TOOL_MODE || "meta").toLowerCase() === "all") {
    autoCount = registerAutoTools(server);
    console.error(`Auto-registered ${autoCount} endpoint tools`);
  } else {
    console.error("Serving the 7 meta tools. Set PROCORE_TOOL_MODE=all to add dedicated tools.");
  }

  // Connect via stdio transport. withToolAliases keeps retired tool names
  // (procore_api_call) callable without listing them a second time.
  const transport = withToolAliases(new StdioServerTransport());
  await server.connect(transport);

  console.error(`Procore MCP server running — ${autoCount + 7} total tools`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
