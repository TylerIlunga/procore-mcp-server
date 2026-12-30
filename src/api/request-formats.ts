import { readFileSync } from "node:fs";
import { localValidationError } from "./local-validation.js";

export type RequestFormat =
  | "multipart/form-data"
  | "application/merge-patch+json"
  | "required-body"
  | "optional-body";

// Both tsx (src/api) and compiled code (dist/src/api) use the committed index.
const root = new URL(import.meta.url.endsWith(".ts") ? "../../" : "../../../", import.meta.url);
const formats: Record<string, RequestFormat> = JSON.parse(
  readFileSync(new URL("data/request-formats.json", root), "utf8")
);

// Match literal API calls too, without treating version dots or other path
// punctuation as regular expressions. A placeholder consumes one segment only.
const rules = Object.entries(formats).map(([key, format]) => ({
  parts: key.split("/"),
  format,
}));

function lookup(method: string, path: string, literal = false): RequestFormat | undefined {
  const key = `${method.toUpperCase()} ${path.split(/[?#]/, 1)[0].replace(/\/+$/, "")}`;
  // Catalog templates have canonical placeholder names. Actual request values
  // can themselves contain encoded braces, so match those as ordinary IDs.
  if (formats[key] || (!literal && key.includes("{"))) return formats[key];
  const parts = key.split("/");
  return rules.find((r) =>
    r.parts.length === parts.length &&
    r.parts.every((part, i) => part.startsWith("{") ? !!parts[i] : part === parts[i])
  )?.format;
}

function warning(method: string, format: RequestFormat): string {
  if (format === "optional-body") {
    return `Only bodyless ${method} requests are supported here. Use another client if you need a body.`;
  }
  if (format === "required-body") {
    return `This endpoint requires a ${method} body. Use a client that supports sending one.`;
  }
  return `This endpoint requires ${format}. Use a client that supports this media type. This server sends JSON only.`;
}

/** Optional body and mixed-format endpoints remain available without those features. */
export function requestFormatWarning(method: string, path: string, contentType?: string | null): string | undefined {
  const format = lookup(method, path);
  if (format) return warning(method.toUpperCase(), format);
  if (contentType === "multipart/form-data") return "Use JSON only. Multipart uploads are unsupported here.";
}

export function isRequestUnsupported(method: string, path: string): boolean {
  const format = lookup(method, path);
  return format !== undefined && format !== "optional-body";
}

/** Validate the final, substituted URL before token acquisition. */
export function assertRequestFormat(method: string, url: string, body: unknown): void {
  let path: string;
  try {
    path = decodeURI(new URL(url).pathname);
  } catch {
    throw localValidationError("Invalid API path. Check the URL encoding.");
  }
  const format = lookup(method, path, true);
  if (format && format !== "optional-body") throw localValidationError(warning(method, format));
  if (body !== undefined && !["POST", "PUT", "PATCH"].includes(method)) {
    throw localValidationError(`${method} bodies are unsupported. Use a client that can send the full request.`);
  }
}
