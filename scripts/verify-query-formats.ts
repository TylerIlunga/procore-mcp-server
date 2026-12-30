/** Verify OAS query encoding rules and the compact index without requiring the source OAS. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectParams, queryFormatsOf, type QueryFormat } from "./catalog/operation-params.js";
import type { CatalogEntry, EndpointDetail } from "./catalog/types.js";

// Preserve shared and operation-level parameters. A missing explode flag is
// distinct from false, and only arrays of scalars can use comma separation.
const ids = { type: "array", items: { type: "integer" } };
const object = { type: "object" };
const params = collectParams(
  [{ name: "shared", in: "query", schema: object }],
  {
    operationId: "test",
    parameters: [
      { name: "filters[id]", in: "query", schema: ids, style: "form", explode: false },
      { name: "other_ids", in: "query", schema: ids, explode: false },
      { name: "ids[]", in: "query", schema: ids, explode: true },
      { name: "ids", in: "query", schema: ids },
      { name: "filters", in: "query", schema: object, style: "deepObject" },
      { name: "rows", in: "query", schema: { type: "array", items: object }, explode: false },
      { name: "groups", in: "query", schema: { type: "array", items: ids } },
      { name: "page", in: "query", schema: { type: "integer" }, explode: false },
      { name: "path_id", in: "path", schema: ids, explode: false },
    ],
  }
);
assert.deepEqual(queryFormatsOf(params), {
  shared: "form",
  "filters[id]": "csv",
  other_ids: "csv",
  filters: "deepObject",
  rows: "nested",
  groups: "nested",
});

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), "utf8"));
}
const index = load<Record<string, Record<string, QueryFormat>>>("query-formats");
const unmatched = new Set(Object.keys(index));
for (const { operationId } of load<CatalogEntry[]>("catalog")) {
  const formats = index[operationId] ?? {};
  const names = new Set(Object.keys(formats));
  if (unmatched.delete(operationId)) assert(names.size, `Empty query entry for ${operationId}`);
  const { parameters } = load<EndpointDetail>(`endpoint-details/${operationId}`);
  for (const { name, schema, in: location } of parameters) {
    if (location !== "query") continue;
    const format = formats[name];
    const label = `${operationId} query ${name}`;
    const items = schema.items as { type?: string } | undefined;
    if (schema.type === "object") {
      assert(format === "deepObject" || format === "form", label);
    } else if (schema.type === "array" && (items?.type === "object" || items?.type === "array")) {
      assert.equal(format, "nested", label);
    } else if (schema.type === "array") {
      assert(format === undefined || format === "csv", label);
    } else {
      assert.equal(format, undefined, label);
    }
    names.delete(name);
  }
  assert.deepEqual([...names], [], `Unknown query names for ${operationId}`);
}
assert.deepEqual([...unmatched], [], "Unknown operations in the query format index");

// The committed detail schemas do not retain style/explode. Pin representative cases.
assert.equal(index.RestV11ProjectsGet["filters[id]"], "csv");
assert.equal(index.RestV11ProjectsGet["filters[custom_fields]"], "form");
assert.equal(index.RestV20CompaniesCompanyIdProjectsProjectIdSubmittalsGet.filters, "deepObject");
assert.equal(index.RestV20CompaniesCompanyIdProjectsProjectIdBudgetViewsBudgetViewIdSummaryRowsGet.filters, "nested");
assert.equal(index.RestV20CompaniesCompanyIdProjectsProjectIdWorkflowsInstancesIdHistoryGet?.["filters[activity_types][]"], undefined);

console.log(`verify-query-formats: checked query serialization metadata for ${Object.keys(index).length} operations`);
