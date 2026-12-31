/** Exercise catalog ordering and warnings over MCP, without credentials or network access. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isCalendarDay, lifecycleStatus, newerVersions } from "../src/catalog/lifecycle.js";
import { loadCatalog } from "../src/catalog/repository.js";
import { discoverEndpoints, getEndpointByOperationId, searchEndpoints } from "../src/catalog/service.js";
import type { ToolManifestEntry } from "../src/tools/auto-register.js";
import { buildDescription } from "../src/tools/description-builder.js";
import { handleDiscoverEndpoints } from "../src/tools/handlers/discover-endpoints.js";
import { handleGetEndpointDetails } from "../src/tools/handlers/get-endpoint-details.js";
import { lifecycleNote } from "../src/tools/lifecycle-note.js";
import { registerTools } from "../src/tools/registry.js";

const oldId = "RestV10CompaniesCompanyIdBidsGet";
const newId = "RestV20CompaniesCompanyIdBidsGet";
const obsolete = getEndpointByOperationId(oldId);
const current = getEndpointByOperationId(newId);
assert(obsolete && current);

// Keep boundary checks independent of the test runner's calendar and time zone.
assert(isCalendarDay("2028-02-29"));
assert(!isCalendarDay("2027-02-29"));
assert(!isCalendarDay("2027-1-2"));
assert.equal(lifecycleStatus(current, "2027-01-23"), "active");
assert.equal(lifecycleNote(current), "");
assert.equal(lifecycleStatus(obsolete, "2027-01-22"), "deprecated");
assert.equal(lifecycleStatus(obsolete, "2027-01-23"), "past-sunset");
assert.doesNotMatch(lifecycleNote(obsolete, "2027-01-21"), /has passed/);
assert.match(lifecycleNote(obsolete, "2027-01-23"), /2027-01-22.*has passed/);
assert.deepEqual(newerVersions(obsolete).map((e) => e.operationId), [newId]);
assert.deepEqual(newerVersions(current), []);
assert.deepEqual(newerVersions({ method: "DELETE", path: obsolete.path }), []);

// A broad discovery must leave the shared cache in the original order.
const original = loadCatalog().map((entry) => entry.operationId);
const discovered = discoverEndpoints({});
assert.equal(discovered.length, original.length);
const firstDeprecated = discovered.findIndex((entry) => entry.deprecated);
assert(firstDeprecated > 0 && discovered.slice(firstDeprecated).every((entry) => entry.deprecated));
assert.deepEqual(loadCatalog().map((entry) => entry.operationId), original);
const webhooks = searchEndpoints("List Webhooks Resources");
assert(!webhooks[0].deprecated, "an exact deprecated title should not displace a current full match");
assert(webhooks.some((entry) => entry.operationId === "RestV10WebhooksResourcesGet"));
assert.deepEqual(searchEndpoints("   "), []);
assert(searchEndpoints("List").length <= 50);

process.env.PROCORE_READ_ONLY = "true";

// Catch drift between catalog metadata, detail files and runtime descriptions.
const all = await handleDiscoverEndpoints({});
for (const entry of discovered.filter((e) => e.deprecated)) {
  const notice = lifecycleNote(entry);
  assert(all.includes(`[${entry.operationId}]\n  ${notice}`), entry.operationId);
  const details = await handleGetEndpointDetails({ operation_id: entry.operationId });
  assert(details.includes(notice), entry.operationId);
}
const manifest: ToolManifestEntry[] = JSON.parse(
  readFileSync(new URL("../data/tools-manifest.json", import.meta.url), "utf8")
);
for (const tool of manifest.filter((e) => e.deprecated)) {
  const entry = getEndpointByOperationId(tool.operationId);
  assert(entry?.deprecated, tool.toolName);
  assert(buildDescription(tool).includes(lifecycleNote(entry)), tool.toolName);
}

const server = new McpServer({ name: "test-server", version: "0" });
registerTools(server);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "verify-lifecycle", version: "0" });
await client.connect(clientSide);

async function call(name: string, args: Record<string, string>) {
  const result = await client.callTool({ name, arguments: args });
  assert(!result.isError);
  return (result.content as Array<{ text: string }>)[0].text;
}

try {
  const endpoints = await call("procore_discover_endpoints", {
    search: "/companies/{company_id}/bids",
    method_filter: "GET",
  });
  const search = await call("procore_search_endpoints", { query: "List Bids within a Company" });
  for (const result of [endpoints, search]) {
    assert(result.includes(newId) && result.includes(oldId));
    assert(result.indexOf(newId) < result.indexOf(oldId));
    assert(result.includes(lifecycleNote(obsolete)));
  }
  const detail = (operation_id: string) => call("procore_get_endpoint_details", { operation_id });
  assert((await detail(oldId)).includes(lifecycleNote(obsolete)));
  assert.doesNotMatch(await detail(newId), /DEPRECATED/);
  assert.match(await detail("RestV10BimModelsIdChangeHistoryGet"), /No sunset date recorded/);
  assert.match(await detail("unknownOperationId"), /Endpoint not found/);

  // An exact title with no current full match remains findable, with no invented successor.
  const bim = await call("procore_search_endpoints", { query: "Show BIM Geometry File Bundle" });
  const banner = bim.split("\n").find((line) => line.includes("DEPRECATED since 2024-11-04"));
  assert(banner && banner.includes("2025-11-30"));
  assert(!banner.includes("Compare parameters"));
} finally {
  await client.close();
}

console.log("verify-lifecycle: endpoint ranking, UTC sunset boundaries and migration guidance passed");
