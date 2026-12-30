/**
 * Session defaults for the identifiers most Procore paths need.
 *
 * `procore_set_config` stores company_id / project_id here, and every request
 * path (procore_call_api and the generated per-endpoint tools) falls back to
 * them when the caller omits the value. Tool descriptions promise exactly this
 * ("company_id and project_id default to the values set by procore_set_config
 * when omitted"), so the fallback has to live in one place both paths share.
 *
 * Precedence: explicit argument > procore_set_config > PROCORE_COMPANY_ID env
 * (company_id only).
 */

import { localValidationError } from "./local-validation.js";
import type { ApiCallOptions } from "./types.js";

/** Path identifiers the server can supply itself. */
export const CONFIG_BACKED_PARAMS: ReadonlySet<string> = new Set(["company_id", "project_id"]);

let runtimeConfig: Record<string, string | number> = {};

export function getRuntimeConfig(): Record<string, string | number> {
  return { ...runtimeConfig };
}

export function setRuntimeConfig(key: string, value: string | number): void {
  runtimeConfig[key] = value;
}

/** Test hook: forget every session default. */
export function resetRuntimeConfig(): void {
  runtimeConfig = {};
}

/** The session default for a config-backed identifier, if one is known. */
export function contextDefault(key: string): string | undefined {
  const value =
    runtimeConfig[key] ?? (key === "company_id" ? process.env.PROCORE_COMPANY_ID : undefined);
  if (value === undefined || value === "") return undefined;
  return String(value);
}

/** Preserve string IDs exactly. Rounding or partial parsing can change the target. */
export function isPositiveId(value: unknown): value is string | number {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0;
  return typeof value === "string" && /^[1-9]\d*$/.test(value);
}

export function defaultCompanyId(): string | undefined {
  const value = contextDefault("company_id");
  if (value !== undefined && !isPositiveId(value)) {
    throw new Error("PROCORE_COMPANY_ID must be a positive integer.");
  }
  return value;
}

// Workforce Planning accepts a legacy LaborChart UUID in the path. Its
// Procore-Company-Id header still requires a separate numeric Procore ID.
const LABORCHART_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Resolve the company once, before auth, for both the URL and the routing header. */
function resolveCompanyId(options: ApiCallOptions): string | undefined {
  const { path, pathParams, queryParams, body, method, companyId } = options;
  // Only the first question mark separates the path. Later ones can be part of a filter.
  const [target] = path.split("#", 1);
  const separator = target.indexOf("?");
  const pathname = separator < 0 ? target : target.slice(0, separator);
  const query = separator < 0 ? "" : target.slice(separator + 1);
  const segment = pathname.match(/\/companies\/([^/]+)/)?.[1];
  const key = segment?.match(/^\{([^}]+)\}$/)?.[1];
  const pathId = key ? pathParams?.[key] : segment;
  const legacy = pathname.includes("/workforce-planning/") && !!pathId && LABORCHART_UUID.test(pathId);

  // Only the top-level company_id scopes a legacy API request. Nested
  // fields and filters may refer to other companies.
  const candidates: unknown[] = [
    companyId,
    pathId,
    pathParams?.company_id,
    queryParams?.company_id,
    ...new URLSearchParams(query).getAll("company_id").filter((id) => id !== "{company_id}"),
    ["POST", "PUT", "PATCH"].includes(method.toUpperCase()) ? body?.company_id : undefined,
  ];
  let explicit: string | undefined;
  for (const value of candidates) {
    if (value === undefined || (legacy && value === pathId)) continue;
    if (!isPositiveId(value)) throw localValidationError("company_id must be a positive integer.");
    if (explicit !== undefined && explicit !== String(value)) {
      throw localValidationError("Conflicting company_id values. Use the same company in the path, parameters and header.");
    }
    explicit = String(value);
  }
  const resolved = explicit ?? defaultCompanyId();
  if (legacy && !resolved) {
    throw localValidationError("A LaborChart UUID requires a numeric Procore company_id. Set it with procore_set_config.");
  }
  return resolved;
}

/** Both generic and generated tools use this check before the first network call. */
export function resolveRequestContext(options: ApiCallOptions) {
  if (!options.path.startsWith("/") || options.path.startsWith("//")) {
    throw localValidationError("Use a Procore API path starting with a single slash.");
  }
  const companyId = resolveCompanyId(options);
  const pathParams = { ...options.pathParams };
  if (companyId !== undefined && options.path.includes("{company_id}")) pathParams.company_id ??= companyId;
  if (options.path.includes("{project_id}") && pathParams.project_id === undefined) {
    const projectId = contextDefault("project_id");
    if (projectId !== undefined) pathParams.project_id = projectId;
  }
  const missing = [...options.path.matchAll(/\{([^}]+)\}/g)]
    .map((match) => match[1])
    .filter((name) => !Object.hasOwn(pathParams, name) || pathParams[name] == null);
  if (missing.length > 0) {
    throw localValidationError(
      `Missing required path parameter(s): ${missing.join(", ")}.` + missingContextHint(missing)
    );
  }
  return { pathParams, companyId };
}

/** Hint for an unfilled config-backed placeholder: name the tool that sets it. */
export function missingContextHint(missing: string[]): string {
  const backed = missing.filter((name) => CONFIG_BACKED_PARAMS.has(name));
  if (backed.length === 0) return "";
  return (
    ` Pass ${backed.join(" and ")} explicitly, or set a session default once with ` +
    `procore_set_config (e.g. { "key": "${backed[0]}", "value": "123" }).`
  );
}
