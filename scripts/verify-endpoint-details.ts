/** Verify the response guidance an MCP client sees, entirely from the bundled catalog. */
import assert from "node:assert/strict";
import { getEndpointDetails } from "../src/catalog/service.js";
import { handleGetEndpointDetails } from "../src/tools/handlers/get-endpoint-details.js";

process.env.PROCORE_READ_ONLY = "false";

async function checkResponses(operation_id: string) {
  const detail = getEndpointDetails(operation_id);
  assert(detail, operation_id);
  const text = await handleGetEndpointDetails({ operation_id });
  const sections = text.split(/^### /m);
  const section = (name: string) => sections.find((part) => part.startsWith(name + "\n")) ?? "";
  const success = section("Success Response");
  const other = section("Other Responses");
  const errors = section("Error Codes");
  for (const [code, response] of Object.entries(detail.responses)) {
    const expected = /^2/.test(code) ? success : /^[45]/.test(code) ? errors : other;
    assert(expected.includes(`**${code}** — ${response.description}`), `${operation_id} ${code}`);
  }
  assert.doesNotMatch(errors, /^\*\*(?:[123]\d\d|default)\*\*/m);
  const blocks = [...success.matchAll(/^```json\n([\s\S]*?)\n```$/gm)];
  assert.equal(blocks.length, success.match(/^```json$/gm)?.length ?? 0, "unclosed JSON fence");
  return { success, schemas: blocks.map((match) => JSON.parse(match[1])), detail };
}

// 202, 204, 207, redirects, 304, default and explicit error responses.
for (const operationId of [
  "RestV20CompaniesCompanyIdProjectsProjectIdWorkflowsInstancesBulkCreatePost",
  "RestV20CompaniesCompanyIdProjectsProjectIdWorkflowsInstancesIdResponsesPost",
  "RestV20CompaniesCompanyIdWebhooksHooksHookIdTriggersBulkPost",
  "RestV21CompaniesCompanyIdTelematicsAempPost",
  "RestV20CompaniesCompanyIdProjectsProjectIdPrimeContractsPrimeContractIdPdfGet",
  "RestV10ProjectsProjectIdTimeAndMaterialEntriesIdChangeHistoryGet",
]) await checkResponses(operationId);

const small = await checkResponses("RestV20CompaniesCompanyIdWorkflowsToolsGet");
assert.deepEqual(small.schemas, [small.detail.responses["200"].schema]);
const envelope = await checkResponses("RestV20CompaniesCompanyIdWorkflowsTemplatesGet");
assert.match(envelope.success, /large schema omitted.*Top-level fields include data.*data item include id, name/);
assert.deepEqual(envelope.schemas, []);
const array = await checkResponses("RestV10ProjectsProjectIdWorkLogsGet");
assert.match(array.success, /large schema omitted.*Returns an array.*Item fields include/);
assert.deepEqual(array.schemas, []);

console.log("verify-endpoint-details: status grouping and complete response schema fences passed");
