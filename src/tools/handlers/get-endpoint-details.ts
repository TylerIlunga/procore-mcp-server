import { getEndpointDetails } from "../../catalog/service.js";
import { isReadOnly } from "../../api/read-only.js";
import { isRequestUnsupported, requestFormatWarning } from "../../api/request-formats.js";
import { lifecycleNote } from "../lifecycle-note.js";
import { queryGuidance } from "../endpoint-input.js";

const RESPONSE_SCHEMA_LIMIT = 2000;

/** Keep a complete JSON document or describe the shape in plain text. */
function responseSchema(schema: Record<string, unknown>): string {
  const json = JSON.stringify(schema, null, 2);
  if (json.length <= RESPONSE_SCHEMA_LIMIT) return ["```json", json, "```"].join("\n");

  const summary = ["Response schema summary (large schema omitted)."];
  const fields = (label: string, value: unknown) => {
    if (!value || typeof value !== "object") return;
    const names = Object.keys(value);
    if (names.length) summary.push(`${label} include ${names.slice(0, 10).join(", ")}.`);
  };
  if (schema.type === "array") {
    summary.push("Returns an array.");
    const items = schema.items as Record<string, unknown> | undefined;
    fields("Item fields", items?.properties);
  } else if (schema.type === "object") {
    summary.push("Returns an object.");
    fields("Top-level fields", schema.properties);
    const properties = schema.properties as Record<string, { type?: string; items?: { properties?: unknown } }> | undefined;
    if (properties?.data?.type === "array") fields("Fields on each data item", properties.data.items?.properties);
  }
  return summary.join(" ");
}

export async function handleGetEndpointDetails(args: {
  operation_id: string;
}): Promise<string> {
  const detail = getEndpointDetails(args.operation_id);

  if (!detail) {
    return `Endpoint not found: ${args.operation_id}. Use procore_search_endpoints or procore_discover_endpoints to find valid operationIds.`;
  }

  const lines: string[] = [
    `## ${detail.method} ${detail.path}`,
    `**${detail.summary}**`,
    "",
  ];

  if (detail.deprecated) lines.push(lifecycleNote(detail), "");
  const warning = requestFormatWarning(detail.method, detail.path, detail.requestBody?.contentType);
  if (warning) lines.push(warning, "");
  const query = queryGuidance(detail.operationId);
  if (query) lines.push(query, "");

  if (detail.description) {
    lines.push(detail.description, "");
  }

  // Parameters
  if (detail.parameters.length > 0) {
    lines.push("### Parameters");
    for (const p of detail.parameters) {
      const req = p.required ? " **(required)**" : "";
      const schemaStr = p.schema.type
        ? ` (${p.schema.type}${p.schema.format ? `, ${p.schema.format}` : ""})`
        : "";
      lines.push(
        `- \`${p.name}\` [${p.in}]${schemaStr}${req}: ${p.description}`
      );
      if (p.schema.enum) {
        lines.push(
          `  Values: ${(p.schema.enum as unknown[]).map((v) => `\`${v}\``).join(", ")}`
        );
      }
    }
    lines.push("");
  }

  // Request body
  if (detail.requestBody?.contentType === "multipart/form-data" && !isRequestUnsupported(detail.method, detail.path)) {
    lines.push("The bundled multipart schema is omitted. Check Procore's JSON request schema before calling.", "");
  } else if (detail.requestBody) {
    lines.push(`### Request Body (${detail.requestBody.contentType})`);
    if (detail.requestBody.required) {
      lines.push("**Required**");
    }
    lines.push("```json");
    lines.push(JSON.stringify(detail.requestBody.schema, null, 2));
    lines.push("```");
    lines.push("");
  }

  // A response can succeed without a JSON body. Preserve redirects and
  // OpenAPI's catch-all "default" separately from HTTP failures.
  const success: string[] = [];
  const other: string[] = [];
  const errors: string[] = [];
  for (const [code, response] of Object.entries(detail.responses)) {
    const line = `**${code}** — ${response.description}`;
    if (code.startsWith("2")) {
      success.push(line);
      if (response.schema) success.push(responseSchema(response.schema));
    } else if (/^[45]/.test(code)) {
      errors.push(line);
    } else {
      other.push(line);
    }
  }
  if (success.length) lines.push("### Success Response", ...success, "");
  if (other.length) lines.push("### Other Responses", ...other, "");
  if (errors.length) lines.push("### Error Codes", ...errors, "");

  if (isReadOnly() && detail.method !== "GET") {
    lines.push("This operation is unavailable in read-only mode. Only GET is allowed.");
  } else if (isRequestUnsupported(detail.method, detail.path)) {
    lines.push("This request format is unavailable through procore_call_api.");
  } else if (!detail.deprecated) {
    lines.push("Use procore_call_api to execute this endpoint.");
  }

  return lines.join("\n");
}
