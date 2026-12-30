/**
 * Auto-registers individual MCP tools from the tools manifest.
 * Each endpoint in the manifest becomes a dedicated, named tool.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { procoreApiCall } from "../api/client.js";
import { isReadOnly } from "../api/read-only.js";
import { requestFormatWarning } from "../api/request-formats.js";
import { bodyAllowed, canRegisterEndpoint, encodeQuery, queryGuidance, supportsParam } from "./endpoint-input.js";
import { buildDescription } from "./description-builder.js";
import { enrichParamDescription } from "./param-descriptions.js";
import { buildAnnotations, buildTitle } from "./annotation-builder.js";
import { httpErrorResult, thrownErrorResult } from "./error-hints.js";
import { CONFIG_BACKED_PARAMS } from "../api/request-context.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = import.meta.url.endsWith(".ts") ? "../.." : "../../..";
const MANIFEST_PATH = join(__dirname, root, "data", "tools-manifest.json");

interface ToolParam {
  name: string;
  type: string;
  required: boolean;
  description: string;
  enum?: unknown[];
  source: "path" | "query" | "body";
  /** Procore repeats some identifiers in both the URL and the payload. The
   *  manifest keeps one declaration; this flag replays the value into the body. */
  alsoBody?: boolean;
}

export interface ToolManifestEntry {
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  category: string;
  module: string;
  version: string;
  contentType: string | null;
  params: ToolParam[];
  bodyWrapper?: string;
  returnsCollection?: boolean;
  /** Response property that wraps the collection array (v2.x uses "data"). */
  collectionEnvelope?: string;
  deprecated?: boolean;
  deprecatedAt?: string;
  sunset?: string;
  versionSiblings?: Array<{ toolName: string; version: string }>;
}

function buildZodType(param: ToolParam, moduleName: string): z.ZodTypeAny {
  const desc = enrichParamDescription(
    param.name,
    param.description,
    moduleName,
    param.source
  );
  let zodType: z.ZodTypeAny;

  switch (param.type) {
    case "number":
      zodType = (param.name === "company_id" ? z.number().int().positive() : z.number()).describe(desc);
      break;
    case "boolean":
      zodType = z.boolean().describe(desc);
      break;
    case "array":
      zodType = (param.source === "query"
        ? z.array(z.union([z.string(), z.number(), z.boolean()])).min(1)
        : z.array(z.unknown())).describe(desc);
      break;
    case "object":
      zodType = z.record(z.string(), z.unknown()).describe(desc);
      break;
    default:
      if (param.enum && param.enum.length > 0 && param.enum.length <= 20) {
        const enumValues = param.enum.map(String);
        zodType = z
          .enum(enumValues as [string, ...string[]])
          .describe(desc);
      } else {
        zodType = z.string().describe(desc);
      }
  }

  // company_id / project_id in the path can come from procore_set_config, so
  // the schema must let the model omit them, as the description promises.
  const configBacked = param.source === "path" && CONFIG_BACKED_PARAMS.has(param.name);
  if (!param.required || configBacked) {
    zodType = zodType.optional();
  }

  return zodType;
}

function createToolHandler(entry: ToolManifestEntry, bindings: Map<string, ToolParam>) {
  return async (args: Record<string, unknown>) => {
    const pathParams: Record<string, string> = {};
    const queryParams: Record<string, unknown> = {};
    const bodyObj: Record<string, unknown> = {};

    // Schema keys are sanitized for MCP. Retain the original Procore names on the wire.
    for (const [key, param] of bindings) {
      const value = args[key];
      if (value === undefined || value === null) continue;

      switch (param.source) {
        case "path":
          pathParams[param.name] = String(value);
          break;
        case "query":
          queryParams[param.name] = value;
          break;
        case "body":
          bodyObj[param.name] = value;
          break;
      }

      // Identifier that Procore expects in the URL *and* the payload.
      if (param.alsoBody && param.source !== "body" && bodyAllowed(entry.method)) {
        bodyObj[param.name] = value;
      }
    }

    for (const key of ["page", "per_page"]) {
      if (!bindings.has(key) && typeof args[key] === "number") queryParams[key] = args[key];
    }

    let body: Record<string, unknown> | undefined;
    if (Object.keys(bodyObj).length > 0) {
      body = entry.bodyWrapper ? { [entry.bodyWrapper]: bodyObj } : bodyObj;
    }

    try {
      const response = await procoreApiCall({
        method: entry.method,
        path: entry.path,
        pathParams,
        queryParams:
          Object.keys(queryParams).length > 0 ? encodeQuery(entry.operationId, queryParams) : undefined,
        body,
      });

      const parts: string[] = [];
      parts.push(
        response.status >= 200 && response.status < 300
          ? `Status: ${response.status} OK`
          : `Status: ${response.status}`
      );
      if (response.notice) parts.push(response.notice);

      const dataStr = JSON.stringify(response.data, null, 2);
      if (dataStr.length > 50000) {
        parts.push(
          `\nResponse (truncated):\n${dataStr.slice(0, 50000)}\n... (truncated)`
        );
      } else {
        parts.push(`\nResponse:\n${dataStr}`);
      }

      if (response.pagination) {
        const p = response.pagination;
        parts.push(`\nPagination: page ${p.current_page}, ${p.per_page}/page`);
        if (p.total !== undefined) parts.push(`Total: ${p.total}`);
        if (p.has_next)
          parts.push(`More pages available — use page=${p.current_page + 1}`);
      }

      if (response.rate_limit && response.rate_limit.remaining < 20) {
        parts.push(
          `\nRate limit: ${response.rate_limit.remaining}/${response.rate_limit.limit} remaining`
        );
      }

      const text = parts.join("\n");
      if (response.status >= 400) {
        return httpErrorResult(response.status, response.data, response.notice, text);
      }
      return { content: [{ type: "text" as const, text }] };
    } catch (err) {
      return thrownErrorResult(err);
    }
  };
}

/** `entries` defaults to the full manifest; tests pass a subset. */
export function registerAutoTools(server: McpServer, entries?: ToolManifestEntry[]): number {
  let manifest: ToolManifestEntry[];
  try {
    manifest = entries ?? JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  } catch {
    console.error(
      "Failed to load tools manifest. Run 'npm run generate' first."
    );
    return 0;
  }

  let registered = 0;
  const readOnly = isReadOnly();
  for (const entry of manifest) {
    if (readOnly && entry.method !== "GET") continue;
    if (!canRegisterEndpoint(entry)) continue;
    const shape: Record<string, z.ZodType> = {};
    const bindings = new Map<string, ToolParam>();

    // Keep required fields even when a long form lists them after optional fields.
    const pathP = entry.params.filter((p) => p.source === "path");
    const otherP = entry.params.filter((p) => p.source !== "path" && supportsParam(entry, p));
    const selectedParams = [...pathP, ...otherP.filter((p, index) => index < 30 || p.required)];

    for (const param of selectedParams) {
      const safeName = param.name
        .replace(/\[/g, "__")
        .replace(/\]/g, "")
        .replace(/\./g, "_");
      // The manifest already collapses duplicates; this guard keeps a stray
      // collision from silently replacing an earlier param's schema.
      if (shape[safeName]) continue;
      bindings.set(safeName, param);
      shape[safeName] = buildZodType(
        { ...param, name: safeName },
        entry.module
      );
    }

    // Only advertise pagination where the endpoint actually returns a
    // collection. Offering page/per_page on a singleton GET made the schema
    // corroborate a "paginated array" claim that was never true.
    if (entry.method === "GET" && entry.returnsCollection) {
      if (!shape.page) {
        shape.page = z
          .number()
          .optional()
          .describe("Page number for paginated results (default: 1, 1-indexed)");
      }
      if (!shape.per_page) {
        shape.per_page = z
          .number()
          .optional()
          .describe("Number of items per page (default: 100, max: 100)");
      }
    }

    const warning = requestFormatWarning(entry.method, entry.path, entry.contentType);
    const description = [warning, buildDescription(entry), queryGuidance(entry.operationId)].filter(Boolean).join("\n\n");
    const annotations = buildAnnotations(
      entry.method,
      entry.toolName,
      entry.summary,
      entry.deprecated
    );

    try {
      server.registerTool(
        entry.toolName,
        {
          title: buildTitle(entry.summary, entry.deprecated),
          description,
          // Strict so the JSON Schema keeps additionalProperties:false (zod 4 drops it
          // for plain objects); a parameterless tool stays a plain empty object.
          inputSchema: Object.keys(shape).length ? z.strictObject(shape) : z.object({}),
          annotations,
        },
        createToolHandler(entry, bindings)
      );
      registered++;
    } catch (err) {
      console.error(
        `Failed to register tool ${entry.toolName}: ${(err as Error).message}`
      );
    }
  }

  return registered;
}
