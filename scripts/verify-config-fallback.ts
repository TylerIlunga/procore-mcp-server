/**
 * procore_set_config session defaults, as an MCP client sees them
 * (src/api/request-context.ts):
 *
 *   - generated tools whose description says "company_id and project_id default
 *     to the values set by procore_set_config when omitted" really let the model
 *     omit them (schema) and really fill them in (request URL)
 *   - procore_call_api fills {company_id}/{project_id} placeholders the same way
 *   - URL and Procore-Company-Id agree, even with conflicting defaults
 *   - contradictory explicit IDs fail before auth or HTTP
 *   - explicit arguments always win; with no default, the call is rejected
 *     locally with a hint naming procore_set_config, and nothing is sent
 *
 * Real in-memory MCP Client; fetch is mocked; never touches the network or the
 * real ~/.procore-mcp/tokens.json. Run by `npm test`.
 */
import { readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN_PATH = join(tmpdir(), `procore-mcp-verify-config-${process.pid}.json`);
process.env.PROCORE_ENV = "sandbox";
process.env.PROCORE_CLIENT_ID = "test-id";
process.env.PROCORE_CLIENT_SECRET = "test-secret";
process.env.PROCORE_TOKEN_PATH = TOKEN_PATH;
process.env.PROCORE_GRANT_TYPE = "client_credentials";
process.env.PROCORE_READ_ONLY = "false";
delete process.env.PROCORE_COMPANY_ID;

const TOKEN_URL = "https://login-sandbox.procore.com/oauth/token";
type Sent = { url: string; company: string | null };
let sent: Sent[] = [];
let mints = 0;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) === TOKEN_URL) {
    mints++;
    return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 5400 }), {
      headers: { "content-type": "application/json" },
    });
  }
  sent.push({ url: String(url), company: new Headers(init?.headers).get("Procore-Company-Id") });
  return new Response("[]", {
    headers: { "content-type": "application/json", "X-Rate-Limit-Remaining": "3600", "X-Rate-Limit-Limit": "3600" },
  });
}) as typeof fetch;

const { registerTools } = await import("../src/tools/registry.js");
const { registerAutoTools } = await import("../src/tools/auto-register.js");
const { resetRuntimeConfig } = await import("../src/api/request-context.js");
type Entry = import("../src/tools/auto-register.js").ToolManifestEntry;

const manifest = JSON.parse(readFileSync(join(ROOT, "data", "tools-manifest.json"), "utf8")) as Entry[];
const pick = (method: string, path: string): Entry => {
  const entry = manifest.find((e) => e.method === method && e.path === path);
  if (!entry) throw new Error(`manifest has no ${method} ${path}`);
  return entry;
};
const RFIS = "/rest/v1.0/projects/{project_id}/rfis";
const rfis = pick("GET", RFIS);
const WORKFLOWS = "/rest/v2.0/companies/{company_id}/workflows/tools";
const workflows = pick("GET", WORKFLOWS);
const projects = pick("GET", "/rest/v1.1/projects");
const history = pick("GET", "/rest/v2.0/companies/{company_id}/projects/{project_id}/workflows/instances/{id}/history");
const weather = pick("GET", "/rest/v1.0/projects/{project_id}/weather_logs/conditions");
const transfer = pick("GET", "/rest/v2.0/companies/{company_id}/projects/{project_id}/materials_mgmt/transfers/{id}/line_items");

const server = new McpServer({ name: "verify-config", version: "0" });
registerTools(server);
registerAutoTools(server, [rfis, workflows, projects, history, weather, transfer]);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "verify-config", version: "0" });
await client.connect(clientSide);

const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  if (!ok) failures.push(msg);
};
const text = (r: Awaited<ReturnType<typeof client.callTool>>) =>
  (r.content as Array<{ text: string }>).map((c) => c.text).join("\n");
const setConfig = (key: string, value: string) =>
  client.callTool({ name: "procore_set_config", arguments: { key, value } });
const raw = (args: Record<string, unknown>) =>
  client.callTool({ name: "procore_call_api", arguments: { method: "GET", path: WORKFLOWS, ...args } });

async function checkCompany(
  label: string,
  expected: string,
  call: () => ReturnType<typeof raw>,
  target = `/companies/${expected}/workflows/tools`
) {
  sent = [];
  const result = await call();
  check(!result.isError, `${label}: ${text(result).slice(0, 200)}`);
  check(sent.length === 1 && sent[0].url.endsWith(target), `${label}: wrong URL ${sent[0]?.url}`);
  check(sent[0]?.company === expected, `${label}: expected company ${expected}, got ${sent[0]?.company}`);
}

try {
  // Schema: the generated tool lets the model omit the config-backed id.
  const listed = await client.listTools();
  const tool = listed.tools.find((t) => t.name === rfis.toolName);
  check(!!tool, `${rfis.toolName} not registered`);
  check(
    !(tool?.inputSchema.required ?? []).includes("project_id"),
    `${rfis.toolName} schema still requires project_id although its description says it defaults`
  );
  check(
    (tool?.description ?? "").includes("procore_set_config"),
    `${rfis.toolName} description no longer mentions the procore_set_config default`
  );

  // No default yet: rejected locally, with the hint, nothing sent.
  resetRuntimeConfig();
  sent = [];
  let r = await client.callTool({ name: rfis.toolName, arguments: {} });
  check(r.isError === true, "omitted project_id with no default must be an error");
  check(text(r).includes("procore_set_config"), `hint must name procore_set_config: ${text(r).slice(0, 200)}`);
  check(sent.length === 0, "nothing may be sent with an unfilled placeholder");

  const filtered = "/rest/v1.1/projects?filters[name]=What?&company_id=22";
  for (const args of [
    { path: "rest/v2.0/companies/22/workflows/tools" },
    { path_params: { company_id: "22" }, company_id: 11 },
    { path: "/rest/v2.0/companies/22/workflows/tools", company_id: 11 },
    { path_params: { company_id: "22" }, query_params: { company_id: "11" } },
    { path: "/rest/v1.1/projects?company_id=22", company_id: 11 },
    { path: filtered, company_id: 11 },
    { path: "/rest/v1.1/projects", query_params: { company_id: [11, 22] } },
    { path: "/rest/v1.0/projects", method: "POST", body: { company_id: 22 }, company_id: 11 },
    { path_params: { company_id: "12abc" } },
    { path_params: { company_id: "0" } },
  ]) {
    r = await raw(args);
    check(r.isError === true && text(r).includes("local_validation"), `invalid IDs: ${text(r).slice(0, 200)}`);
  }
  r = await client.callTool({ name: projects.toolName, arguments: { company_id: Number.MAX_SAFE_INTEGER + 1 } });
  check(r.isError === true, "unsafe numeric company IDs must be rejected before conversion to strings");
  check(mints === 0 && sent.length === 0, "invalid IDs must not trigger token or API requests");
  await checkCompany("explicit header without defaults", "22", () => raw({ company_id: 22 }));

  // Session defaults fill the generated tool's path and the company header.
  await setConfig("project_id", "4242");
  await setConfig("company_id", "77");
  sent = [];
  r = await client.callTool({ name: rfis.toolName, arguments: {} });
  check(r.isError !== true, `generated tool with defaults failed: ${text(r).slice(0, 200)}`);
  check(sent[0]?.url.endsWith("/rest/v1.0/projects/4242/rfis") ?? false, `wrong URL: ${sent[0]?.url}`);
  check(sent[0]?.company === "77", `Procore-Company-Id should follow procore_set_config: ${sent[0]?.company}`);

  await checkCompany("session default", "77", () => raw({}));
  await checkCompany("generated path", "22", () =>
    client.callTool({ name: workflows.toolName, arguments: { company_id: "22" } })
  );
  await checkCompany("generic path", "22", () => raw({ path_params: { company_id: "22" } }));
  await checkCompany("matching arguments", "22", () => raw({ company_id: 22, path_params: { company_id: "22" } }));
  await checkCompany("header override", "22", () => raw({ company_id: 22 }));
  await checkCompany("literal path", "22", () => raw({ path: WORKFLOWS.replace("{company_id}", "22") }));
  await checkCompany("inline company with pagination", "22", () =>
    raw({ path: "/rest/v1.1/projects?company_id=22", page: 2 }), "/projects?company_id=22&page=2");
  await checkCompany("question mark in a filter", "22", () => raw({ path: filtered }), filtered);
  // A repeated filter must keep the original keys, order and distinct typed values.
  await checkCompany("repeated raw values", "77", () =>
    raw({ path: RFIS, query_params: { filters__assignees__: ["person:7", "role:7"] } }),
    "/rfis?filters%5Bassignees%5D%5B%5D=person%3A7&filters%5Bassignees%5D%5B%5D=role%3A7");
  await checkCompany("generated filters", "77", () =>
    client.callTool({ name: rfis.toolName, arguments: { filters__status: "open", sort__direction: "asc" } }),
    "/rfis?filters%5Bstatus%5D=open&sort%5Bdirection%5D=asc");
  await checkCompany("generated array", "77", () =>
    client.callTool({ name: history.toolName, arguments: { id: "8", filters__activity_types__: ["a,b", "c"] } }),
    "/8/history?filters%5Bactivity_types%5D%5B%5D=a%2Cb&filters%5Bactivity_types%5D%5B%5D=c");
  await checkCompany("generated pagination", "77", () =>
    client.callTool({ name: weather.toolName, arguments: { page: 2, per_page: 5 } }),
    "/conditions?page=2&per_page=5");
  await checkCompany("generated CSV array", "22", () =>
    client.callTool({ name: projects.toolName, arguments: { company_id: 22, filters__id: [11, 22] } }),
    "/projects?company_id=22&filters%5Bid%5D=11%2C22");
  await checkCompany("generated nested filter", "77", () =>
    client.callTool({ name: transfer.toolName, arguments: { id: "8", filters__properties: { color: "red" } } }),
    "/8/line_items?filters%5Bproperties%5D%5Bcolor%5D=red");
  sent = [];
  r = await client.callTool({ name: projects.toolName, arguments: { company_id: 22, filters__id: ["a,b"] } });
  check(r.isError === true && sent.length === 0, "CSV filters must not split an embedded comma into multiple IDs");
  await checkCompany("query scope", "22", () =>
    client.callTool({ name: projects.toolName, arguments: { company_id: 22 } }),
    "/projects?company_id=22"
  );
  await checkCompany("body scope", "22", () =>
    raw({ path: "/rest/v1.0/projects", method: "POST", body: { company_id: 22 } }), "/projects");
  await checkCompany("ignore nested data", "77", () =>
    raw({ path: "/rest/v1.0/projects", method: "POST", body: { vendor: { company_id: 22 } } }), "/projects");
  const legacy = "0472d820-8847-4913-8f46-e26d3bcc0f63";
  await checkCompany("Workforce Planning legacy ID", "77", () =>
    raw({ path: "/rest/v1.0/workforce-planning/v2/companies/{company_id}/tags", path_params: { company_id: legacy } }),
    `/companies/${legacy}/tags`
  );

  // An explicit argument beats the default.
  sent = [];
  await client.callTool({ name: rfis.toolName, arguments: { project_id: 9 } });
  check(sent[0]?.url.endsWith("/projects/9/rfis") ?? false, `explicit project_id must win: ${sent[0]?.url}`);

  // procore_call_api: placeholders filled from the defaults too.
  sent = [];
  r = await client.callTool({ name: "procore_call_api", arguments: { method: "GET", path: RFIS } });
  check(r.isError !== true, `procore_call_api with defaults failed: ${text(r).slice(0, 200)}`);
  check(sent[0]?.url.endsWith("/rest/v1.0/projects/4242/rfis") ?? false, `call_api wrong URL: ${sent[0]?.url}`);

  // PROCORE_COMPANY_ID env is the company fallback when nothing was set.
  resetRuntimeConfig();
  process.env.PROCORE_COMPANY_ID = "55";
  sent = [];
  await client.callTool({
    name: "procore_call_api",
    arguments: { method: "GET", path: "/rest/v1.0/companies/{company_id}/users" },
  });
  check(sent[0]?.url.endsWith("/companies/55/users") ?? false, `env company fallback: ${sent[0]?.url}`);
  check(sent[0]?.company === "55", `env company header: ${sent[0]?.company}`);

  const large = "9007199254740993";
  await checkCompany("large explicit ID", large, () => raw({ path_params: { company_id: large } }));
  await setConfig("company_id", large);
  check((await setConfig("company_id", "22oops")).isError === true, "malformed company ID must fail");
  check((await setConfig("project_id", "42oops")).isError === true, "malformed project ID must fail");
  await checkCompany("large session ID survives rejected override", large, () => raw({}));
  resetRuntimeConfig();
  process.env.PROCORE_COMPANY_ID = "55oops";
  sent = [];
  r = await raw({});
  check(r.isError === true && text(r).includes("PROCORE_COMPANY_ID"), "invalid env company must fail");
  check(sent.length === 0, "partial company IDs must not route to a different company");
} finally {
  delete process.env.PROCORE_COMPANY_ID;
  await client.close();
  rmSync(TOKEN_PATH, { force: true });
}

if (failures.length > 0) {
  console.error(`Config fallback verification FAILED (${failures.length} problem(s)):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("verify-config-fallback: procore_set_config defaults fill omitted company_id/project_id in schema, URL and header");
