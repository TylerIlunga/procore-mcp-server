/** The page reported to MCP must match the request on the wire. No live OAuth or HTTP. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerAutoTools, type ToolManifestEntry } from "../src/tools/auto-register.js";
import { registerTools } from "../src/tools/registry.js";

Object.assign(process.env, {
  PROCORE_ENV: "sandbox",
  PROCORE_CLIENT_ID: "test-id",
  PROCORE_CLIENT_SECRET: "test-secret",
  PROCORE_GRANT_TYPE: "client_credentials",
  PROCORE_TOKEN_PATH: join(tmpdir(), `procore-pagination-${process.pid}.json`),
  PROCORE_READ_ONLY: "true",
  PROCORE_COMPANY_ID: "11",
});
const path = "/rest/v1.0/projects/42/rfis";
let headers: Record<string, string> = { Link: `<${path}?page=3>; rel="next"`, Total: "99" };
let sent = new URLSearchParams();
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/oauth/token")) return Response.json({ access_token: "mock", expires_in: 3600 });
  sent = new URL(String(url)).searchParams;
  return Response.json([], { headers });
};

const server = new McpServer({ name: "test-server", version: "0" });
registerTools(server);
const manifest: ToolManifestEntry[] = JSON.parse(readFileSync(new URL("../data/tools-manifest.json", import.meta.url), "utf8"));
const generated = ["list_rfis", "list_accepted_weather_conditions_weather_logs"];
assert.equal(registerAutoTools(server, manifest.filter((t) => generated.includes(t.toolName))), 2);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "verify-pagination", version: "0" });
await client.connect(clientSide);

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert(!result.isError, text);
  return text;
}
const raw = (args: Record<string, unknown>) => call("procore_call_api", { method: "GET", path, ...args });
const paging = { page: 2, per_page: 5 };
function checkPage(text: string) {
  assert.deepEqual(sent.getAll("page"), ["2"]);
  assert.deepEqual(sent.getAll("per_page"), ["5"]);
  assert.match(text, /Pagination: page 2, 5/);
  assert.match(text, /page=3/);
}
try {
  // Both manifest-declared and automatically added fields reach the same client.
  for (const name of generated) checkPage(await call(name, { project_id: 42, ...paging }));
  checkPage(await raw(paging));
  checkPage(await raw({ query_params: { page: "2", per_page: "5" } }));
  checkPage(await raw({ path: path + "?page=2&per_page=5" }));
  checkPage(await raw({ path: path + "?page=1", query_params: { per_page: 10 }, ...paging }));

  headers = { Link: `<${path}?page=1>; rel="prev", <${path}?filters[id]=1,2&page=4>; rel="next"`, "Per-Page": "8" };
  const linked = await raw(paging);
  assert.match(linked, /page 2, 8/);
  assert.match(linked, /page=4/);
  assert.doesNotMatch(linked, /No more pages/);
  headers = { Total: "99" };
  checkPage(await raw(paging));
  headers = { Total: "10" };
  assert.match(await raw(paging), /No more pages/);
  headers = { Total: "99", "Per-Page": "invalid" };
  assert.doesNotMatch(await raw({ page: 2 }), /per page|NaN|undefined|No more pages/);
  headers = { Link: `<${path}?page=1>; rel=next` };
  assert.match(await raw({ page: 0 }), /Pagination: page 0[\s\S]*page=1/);
  headers = { Link: `<${path}?cursor=opaque>; rel="next"` };
  assert.doesNotMatch(await raw({}), /page=|No more pages|opaque|undefined/);
  headers = {};
  assert.doesNotMatch(await raw({}), /Pagination:|No more pages/);
} finally {
  await client.close();
}
console.log("verify-pagination: generated and raw page metadata, next links and unknown sizes passed");
