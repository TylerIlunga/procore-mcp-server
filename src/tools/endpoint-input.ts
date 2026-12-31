import { readFileSync } from "node:fs";
import { localValidationError } from "../api/local-validation.js";
import { supportsNamedRequest } from "../api/request-formats.js";
import { CONFIG_BACKED_PARAMS } from "../api/request-context.js";
import type { QueryValue } from "../api/types.js";
import type { ToolManifestEntry } from "./auto-register.js";

type Param = ToolManifestEntry["params"][number];
type Encoding = "csv" | "deepObject" | "form" | "nested";
const root = new URL(import.meta.url.endsWith(".ts") ? "../../" : "../../../", import.meta.url);
const encodings: Record<string, Record<string, Encoding>> = JSON.parse(
  readFileSync(new URL("data/query-formats.json", root), "utf8")
);

export function bodyAllowed(method: string): boolean {
  return ["POST", "PUT", "PATCH"].includes(method);
}

export function inputKey(name: string): string {
  return name.replace(/\[/g, "__").replace(/\]/g, "").replace(/\./g, "_");
}

export function requiresInput(p: { name: string; required: boolean; source?: string }): boolean {
  return p.required && !(p.source === "path" && CONFIG_BACKED_PARAMS.has(p.name));
}

/** Complex objects without an unambiguous wire format need explicit query keys. */
export function supportsParam(entry: ToolManifestEntry, param: Param): boolean {
  if (param.source === "body") return bodyAllowed(entry.method);
  if (param.source !== "query") return true;
  const encoding = encodings[entry.operationId]?.[param.name];
  return encoding !== "nested" && encoding !== "form";
}

export function canRegisterEndpoint(entry: ToolManifestEntry): boolean {
  return supportsNamedRequest(entry.method, entry.path)
    && entry.params.every((p) => !p.required || supportsParam(entry, p));
}

export function queryGuidance(operationId: string): string {
  const formats = Object.entries(encodings[operationId] ?? {});
  const csv = formats.filter(([, encoding]) => encoding === "csv").map(([name]) => name);
  const complex = formats.filter(([, encoding]) => encoding === "form" || encoding === "nested").map(([name]) => name);
  return [
    csv.length ? `For ${csv.join(", ")}, named tools join array values with commas. Pass a comma-separated string to procore_call_api.` : "",
    complex.length ? `For ${complex.join(", ")}, use explicit query keys in procore_call_api after checking the required encoding. Named tools omit these inputs.` : "",
  ].filter(Boolean).join(" ");
}

/** Input comes from a validated generated-tool schema. The raw caller controls its own keys. */
export function encodeQuery(operationId: string, values: Record<string, unknown>): Record<string, QueryValue> {
  const result: Record<string, QueryValue> = Object.create(null);
  function add(name: string, value: QueryValue) {
    if (Object.hasOwn(result, name)) throw localValidationError(`Duplicate filter: ${name}.`);
    result[name] = value;
  }
  for (const [name, value] of Object.entries(values)) {
    const format = encodings[operationId]?.[name];
    if (format === "deepObject") {
      const fields = Object.entries(value as Record<string, QueryValue>);
      if (!fields.length) throw localValidationError(`Provide at least one field for ${name}.`);
      for (const [field, item] of fields) add(`${name}[${field}]`, item);
    } else if (format === "csv" && Array.isArray(value)) {
      if (value.some((item) => String(item).includes(","))) {
        throw localValidationError(`Values for ${name} cannot contain a comma.`);
      }
      add(name, value.join(","));
    } else {
      add(name, value as QueryValue);
    }
  }
  return result;
}
