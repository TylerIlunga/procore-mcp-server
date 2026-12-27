/** Verify the client guard and the tools advertised over MCP, with no network or user tokens. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { procoreApiCall } from "../src/api/client.js";
import { isReadOnly } from "../src/api/read-only.js";
import { registerAutoTools, type ToolManifestEntry } from "../src/tools/auto-register.js";
import { registerTools } from "../src/tools/registry.js";
import { withToolAliases } from "../src/tools/tool-aliases.js";

Object.assign(process.env, {
  PROCORE_ENV: "sandbox",
  PROCORE_CLIENT_ID: "test-id",
  PROCORE_CLIENT_SECRET: "test-secret",
  PROCORE_GRANT_TYPE: "client_credentials",
  PROCORE_TOKEN_PATH: join(tmpdir(), `procore-read-only-${process.pid}.json`),
  PROCORE_COMPANY_ID: "11",
});
delete process.env.PROCORE_REQUEST_TIMEOUT_MS;
const sent: string[] = [];
globalThis.fetch = async (url, init) => {
  sent.push(`${init?.method} ${url}`);
  return String(url).endsWith("/oauth/token")
    ? Response.json({ access_token: "mock", expires_in: 3600, token_type: "Bearer" })
    : Response.json([]);
};

const path = "/rest/v1.0/projects/{project_id}/rfis";
const resolved = "https://sandbox.procore.com/rest/v1.0/projects/42/rfis";
const manifest: ToolManifestEntry[] = JSON.parse(
  readFileSync(new URL("../data/tools-manifest.json", import.meta.url), "utf8")
);
const entries = manifest.filter((e) => e.path === path);
assert(entries.some((e) => e.toolName === "create_rfi"));

async function connect() {
  const server = new McpServer({ name: "test-server", version: "0" });
  registerTools(server);
  registerAutoTools(server, entries);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(withToolAliases(serverSide));
  const client = new Client({ name: "verify-read-only", version: "0" });
  await client.connect(clientSide);
  return client;
}

for (const value of ["typo", " "]) {
  process.env.PROCORE_READ_ONLY = value;
  assert.throws(isReadOnly, /PROCORE_READ_ONLY/);
}
process.env.PROCORE_READ_ONLY = "TrUe";
assert.equal(isReadOnly(), true);

const client = await connect();
try {
  const tools = (await client.listTools()).tools;
  const api = tools.find((t) => t.name === "procore_call_api");
  assert(api);
  assert.equal(api.annotations?.readOnlyHint, true);
  assert.equal(api.annotations?.destructiveHint, false);
  const methodSchema = api.inputSchema.properties?.method as { enum?: string[]; const?: string };
  assert.deepEqual(methodSchema.enum ?? [methodSchema.const], ["GET"]);
  assert.equal(api.inputSchema.properties?.body, undefined);
  assert(tools.some((t) => t.name === "list_rfis"));
  for (const entry of entries.filter((e) => e.method !== "GET")) {
    assert(!tools.some((t) => t.name === entry.toolName), `Unexpected tool ${entry.toolName}`);
  }

  const set = (key: string, value: string) =>
    client.callTool({ name: "procore_set_config", arguments: { key, value } });
  assert.notEqual((await set("project_id", "42")).isError, true);
  assert.equal((await set("read_only", "false")).isError, true);
  const config = await client.callTool({ name: "procore_get_config", arguments: {} });
  assert.match(JSON.stringify(config.content), /read.only/i);

  // Exercise the HTTP guard directly as well as schema validation and retired-name routing.
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post", "UNKNOWN"]) {
    await assert.rejects(procoreApiCall({ method, path }), /PROCORE_READ_ONLY/);
    const result = await client.callTool({ name: "procore_call_api", arguments: { method, path } });
    assert.equal(result.isError, true, `${method} unexpectedly passed`);
  }
  const originalError = console.error;
  try {
    console.error = () => {}; // Expected retired-name notice.
    const alias = await client.callTool({ name: "procore_api_call", arguments: { method: "POST", path } });
    assert.equal(alias.isError, true);
    assert.match(JSON.stringify(alias.content), /procore_call_api/);
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(sent, [], "blocked writes must not trigger token minting or API requests");

  const read = await client.callTool({ name: "procore_call_api", arguments: { method: "GET", path } });
  assert.notEqual(read.isError, true);
  assert.notEqual((await client.callTool({ name: "list_rfis", arguments: {} })).isError, true);
  assert.deepEqual(sent, [
    "POST https://login-sandbox.procore.com/oauth/token",
    `GET ${resolved}`,
    `GET ${resolved}`,
  ]);
} finally {
  await client.close();
}

// Existing installations retain write access, as do explicit opt-outs.
for (const value of [undefined, "false"]) {
  if (value === undefined) delete process.env.PROCORE_READ_ONLY;
  else process.env.PROCORE_READ_ONLY = value;
  assert.equal(isReadOnly(), false);
  const writable = await connect();
  try {
    assert((await writable.listTools()).tools.some((t) => t.name === "create_rfi"));
    sent.length = 0;
    const result = await writable.callTool({
      name: "procore_call_api",
      arguments: { method: "POST", path, path_params: { project_id: "42" } },
    });
    assert.notEqual(result.isError, true);
    assert.deepEqual(sent, [`POST ${resolved}`]);
  } finally {
    await writable.close();
  }
}
console.log("verify-read-only: GET-only enforcement, tool visibility and default write access passed");
