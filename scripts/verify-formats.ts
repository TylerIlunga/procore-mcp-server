/** Format index integrity, local request checks and response decoding. No network or user tokens. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { requestFormatOf } from "./catalog/operation-params.js";
import type { CatalogEntry, EndpointDetail } from "./catalog/types.js";
import { procoreApiCall, setDelayFn } from "../src/api/client.js";
import { LOCAL_VALIDATION_ERROR } from "../src/api/local-validation.js";
import { isRequestUnsupported, requestFormatWarning } from "../src/api/request-formats.js";
import { UnsupportedResponseError } from "../src/api/response-format.js";
import type { ApiCallOptions } from "../src/api/types.js";
import { handleCallApi } from "../src/tools/handlers/call-api.js";
import { registerAutoTools, type ToolManifestEntry } from "../src/tools/auto-register.js";
import { registerTools } from "../src/tools/registry.js";

Object.assign(process.env, {
  PROCORE_ENV: "sandbox",
  PROCORE_CLIENT_ID: "test-id",
  PROCORE_CLIENT_SECRET: "test-secret",
  PROCORE_GRANT_TYPE: "client_credentials",
  PROCORE_TOKEN_PATH: join(tmpdir(), `procore-formats-${process.pid}.json`),
  PROCORE_COMPANY_ID: "11",
  PROCORE_READ_ONLY: "false",
});
delete process.env.PROCORE_REQUEST_TIMEOUT_MS;
setDelayFn(async () => {});
let mints = 0;
const sent: RequestInit[] = [];
let respond = () => Response.json({ ok: true });
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith("/oauth/token")) {
    mints++;
    return Response.json({ access_token: "mock", expires_in: 3600, token_type: "Bearer" });
  }
  sent.push(init ?? {});
  return respond();
};

// The detail file selects multipart when offered. Check the original media
// choices in the generator so a JSON-capable operation is never blocked.
const multipart = { "multipart/form-data": {} };
const json = { "application/json": {} };
const format = (content: Record<string, object>) =>
  requestFormatOf("POST", { operationId: "test", requestBody: { content } });
assert.equal(format(multipart), "multipart/form-data");
assert.equal(format({ ...multipart, ...json }), undefined);
assert.equal(format({ ...json, ...multipart }), undefined);
assert.equal(format({}), undefined);
assert.equal(format({ "application/json": { schema: { type: "array" } } }), "optional-array");
assert.equal(format({ ...multipart, "application/json": { schema: { type: "object" } } }), "optional-raw-json");
const objectMedia = (key: string, description: string) => ({
  schema: { type: "object", properties: { [key]: { type: "string", description } } },
});
assert.equal(format({
  "multipart/form-data": objectMedia("attachment", "file"),
  "application/json": objectMedia("upload_id", "id"),
}), "optional-raw-json");
assert.equal(format({
  "multipart/form-data": objectMedia("subject", "title"),
  "application/json": objectMedia("subject", "text"),
}), undefined, "a prose difference alone must not hide a compatible named tool");
assert.equal(format({ "application/json": { schema: { oneOf: [{ type: "object" }] } } }), "optional-raw-json");

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), "utf8"));
}
const index = load<Record<string, string>>("request-formats");
const unmatched = new Set(Object.keys(index));
let blocked = 0;
for (const entry of load<CatalogEntry[]>("catalog")) {
  const { method, path, operationId, contentType } = entry;
  const key = `${method} ${path}`;
  if (entry.hasRequestBody && (method === "GET" || method === "DELETE")) {
    const { requestBody } = load<EndpointDetail>(`endpoint-details/${operationId}`);
    assert(requestBody, key);
    assert.equal(index[key], requestBody.required ? "required-body" : "optional-body", key);
  } else if (index[key]?.endsWith("-array") || index[key]?.endsWith("-raw-json")) {
    const { requestBody } = load<EndpointDetail>(`endpoint-details/${operationId}`);
    assert(requestBody, key);
    assert.equal(requestBody.required, index[key].startsWith("required-"), key);
    if (index[key].endsWith("-array")) assert.equal(requestBody.schema.type, "array", key);
  } else if (contentType === "application/merge-patch+json" || index[key]) {
    assert.equal(index[key], contentType, key);
    assert(["multipart/form-data", "application/merge-patch+json"].includes(index[key]), key);
  }
  if (!unmatched.delete(key)) continue;
  const required = ["multipart/form-data", "application/merge-patch+json", "required-array", "required-body"].includes(index[key]);
  assert(requestFormatWarning(method, path, contentType), key);
  assert.equal(isRequestUnsupported(method, path), required, key);
  const target = path.replaceAll(/\{[^}]+\}/g, "11");
  assert.equal(isRequestUnsupported(method, target + "/?page=2"), required, key);
  if (required) {
    blocked++;
    await reject({ method, path: target }, /requires/);
  } else if (index[key] === "required-raw-json") {
    await reject({ method, path: target }, /requires a JSON object/);
  } else if (index[key] === "optional-array") {
    await reject({ method, path: target, body: {} }, /JSON array/);
  }
}
assert.deepEqual([...unmatched], [], "request format rules must match current catalog operations");

async function reject(options: ApiCallOptions, message: RegExp): Promise<void> {
  await assert.rejects(procoreApiCall(options), { name: LOCAL_VALIDATION_ERROR, message });
}
const upload = "/rest/v1.1/projects/{project_id}/drawing_uploads";
const bulk = "/rest/v1.0/projects/42/materials/bulk_destroy";
const optional = "/rest/v2.0/companies/11/webhooks/hooks/2/triggers/bulk";
const body = { ids: [1, 2] };
await reject({ method: "post", path: upload, pathParams: { project_id: "42" }, body }, /multipart\/form-data/);
await reject({ method: "PATCH", path: "/rest/v2.0/companies/11/estimating/settings", body }, /merge-patch/);
await reject({ method: "DELETE", path: bulk + "/?a=b" }, /requires a DELETE body/);
await reject({ method: "DELETE", path: bulk.replace("bulk", "%62ulk") }, /requires a DELETE body/);
await reject({ method: "DELETE", path: bulk.replace("42", "%7B42%7D") }, /requires a DELETE body/);
await reject({ method: "DELETE", path: optional, body }, /DELETE bodies/);
await reject({ method: "DELETE", path: "/rest/v1.0/projects/1", body: {} }, /DELETE bodies/);
await reject({ method: "GET", path: "/rest/v1.1/change_events", body }, /GET bodies/);
const invalid = await handleCallApi({ method: "DELETE", path: bulk, body });
assert.equal(invalid.isError, true);
assert.match(invalid.content[0].text, /local_validation/);
assert.equal(mints, 0, "unsupported requests must fail before OAuth");
assert.equal(sent.length, 0, "unsupported requests must never reach Procore");

await procoreApiCall({ method: "DELETE", path: optional });
await procoreApiCall({ method: "DELETE", path: bulk.replace("bulk_destroy", "13") });
assert(sent.every((request) => request.body === undefined));
const mixed = "/rest/v1.0/projects/42/work_logs/9";
assert.match(requestFormatWarning("PATCH", mixed, "multipart/form-data") ?? "", /JSON only/);
await procoreApiCall({ method: "PATCH", path: mixed, body });
assert.equal(sent.at(-1)?.body, JSON.stringify(body));
assert.equal(new Headers(sent.at(-1)?.headers).get("Content-Type"), "application/json");

const read = () => procoreApiCall({ method: "GET", path: "/rest/v1.0/projects/42" });
for (const type of ["application/octet-stream", "application/pdf", "image/png"]) {
  const count: number = sent.length;
  let cancelled = false;
  respond = () => new Response(new ReadableStream({ cancel: () => { cancelled = true; } }), {
    headers: { "Content-Type": type },
  });
  await assert.rejects(read(), UnsupportedResponseError);
  assert(cancelled, type);
  assert.equal(sent.length, count + 1, "binary responses must not trigger retries");
}
respond = () => new Response("[]", { headers: { "Content-Type": "Application/Vnd.Result+JSON; charset=utf-8" } });
assert.deepEqual((await read()).data, []);
respond = () => new Response(new TextEncoder().encode("[]"));
assert.deepEqual((await read()).data, []);
respond = () => new Response(new Uint8Array([0, 255]), { headers: { "Content-Type": "application/json" } });
await assert.rejects(read(), UnsupportedResponseError);
respond = () => new Response("header\nrow", { headers: { "Content-Type": "text/csv" } });
assert.equal((await read()).data, "header\nrow");
respond = () => new Response(null, { status: 204 });
assert.equal((await read()).status, 204);
respond = () => new Response("", { headers: { "Content-Type": "application/json" } });
assert.equal((await read()).data, null);
respond = () => new Response(new Uint8Array([0, 255]), { status: 403, headers: { "Content-Type": "application/pdf" } });
assert.equal((await read()).status, 403, "preserve HTTP error status for binary errors");

// Inspect the exact tools a client sees. Hidden operations stay discoverable.
const server = new McpServer({ name: "test-server", version: "0" });
registerTools(server);
const samples = ["create_drawing_upload", "update_estimating_settings", "bulk_delete_materials",
  "bulk_delete_company_webhooks_triggers", "update_work_log",
  "remove_values_from_custom_field", "list_specification_configurations",
  "create_attachment_witness_statements", "bulk_create_tax_codes"];
const entries = load<ToolManifestEntry[]>("tools-manifest").filter((e) => samples.includes(e.toolName));
assert.equal(entries.length, samples.length);
assert.equal(registerAutoTools(server, entries), 1);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "verify-formats", version: "0" });
await client.connect(clientSide);
try {
  const { tools } = await client.listTools();
  for (const entry of entries) {
    const tool = tools.find((t) => t.name === entry.toolName);
    if (entry.toolName === "bulk_delete_company_webhooks_triggers") {
      assert.match(tool?.description ?? "", /bodyless DELETE/);
    } else assert(!tool, entry.toolName);
  }
  async function invoke(name: string, args: Record<string, string>, expectError = false) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(!!result.isError, expectError, name);
    return (result.content as Array<{ text: string }>)[0].text;
  }
  const drawing = entries.find((e) => e.path === upload);
  assert(drawing);
  const witness = entries.find((e) => e.toolName === "create_attachment_witness_statements")!;
  const guidance = await invoke("procore_get_endpoint_details", { operation_id: witness.operationId });
  assert.match(guidance, /Use JSON only via procore_call_api/);
  assert.doesNotMatch(guidance, /Request Body \(multipart/);
  const details = await invoke("procore_get_endpoint_details", { operation_id: drawing.operationId });
  assert.doesNotMatch(details, /Use procore_call_api to execute/);
  for (const result of [
    details,
    await invoke("procore_discover_endpoints", { search: "drawing_uploads" }),
    await invoke("procore_search_endpoints", { query: drawing.summary }),
  ]) {
    assert.match(result, /requires multipart\/form-data/);
  }
  respond = () => new Response("mock", { headers: { "Content-Type": "application/pdf" } });
  const binary = await invoke("procore_call_api", { method: "GET", path: "/rest/v1.0/projects" }, true);
  assert.match(binary, /unsupported_response/);
  assert.doesNotMatch(binary, /no request was sent/i);
} finally {
  await client.close();
}

console.log(`verify-formats: ${Object.keys(index).length} rules checked, ${blocked} requests blocked before auth, response checks passed`);
