import type { ProcoreApiResponse } from "./types.js";

/** Explicit arguments and query_params override page fields in an inline URL.
 *  Preserve repeated filters and the original encoding when there is no overlap. */
export function normalizePagination(url: string): string {
  const parsed = new URL(url);
  let changed = false;
  for (const key of ["page", "per_page"]) {
    const values = parsed.searchParams.getAll(key);
    if (values.length > 1) {
      parsed.searchParams.set(key, values[values.length - 1]);
      changed = true;
    }
  }
  return changed ? parsed.href : url;
}

function integer(value: string | null, min = 0): number | undefined {
  if (!value || !/^\d+$/.test(value)) return;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : undefined;
}

/** Commas inside a URL, e.g. filters[id]=1,2, are not link separators. */
function nextLink(header: string | null): string | undefined {
  if (!header) return;
  for (const [, target, params] of header.matchAll(/<([^>]+)>([^<]*)/g)) {
    const rel = params.match(/;\s*rel\s*=\s*(?:"([^"]+)"|([^;,\s]+))/i);
    if ((rel?.[1] ?? rel?.[2])?.toLowerCase().split(/\s+/).includes("next")) return target;
  }
}

/** Derive both raw and generated calls' page information from the actual request. */
export function readPagination(url: string, headers: Headers): ProcoreApiResponse["pagination"] {
  const link = headers.get("Link");
  const total = integer(headers.get("Total"));
  const size = integer(headers.get("Per-Page"), 1);
  const page = integer(headers.get("Page"));
  if (!link && total === undefined && size === undefined && page === undefined) return;

  const query = new URL(url).searchParams;
  const current_page = page ?? integer(query.get("page"));
  const per_page = size ?? integer(query.get("per_page"), 1);
  const next = nextLink(link);
  let has_next: boolean | undefined;
  let next_page: number | undefined;
  if (next) {
    // Never follow or echo a server-supplied link. Some endpoints use cursors.
    has_next = true;
    const separator = next.indexOf("?");
    if (separator >= 0) {
      const params = new URLSearchParams(next.slice(separator + 1).split("#", 1)[0]);
      next_page = integer(params.get("page"));
    }
  } else if (total === 0) {
    has_next = false;
  } else if (total !== undefined && per_page !== undefined && current_page !== undefined && !query.has("cursor")) {
    // Procore has both zero- and one-based endpoints. Use totals only if both
    // interpretations agree, or page zero explicitly establishes the base.
    if (total <= Math.max(current_page, 1) * per_page) has_next = false;
    if (total > (current_page + 1) * per_page) {
      has_next = true;
      next_page = current_page + 1;
    }
  }
  return { current_page, per_page, has_next, next_page, total };
}
