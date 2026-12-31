import { procoreApiCall } from "../../api/client.js";
import type { ApiCallOptions, ProcoreApiResponse } from "../../api/types.js";
import {
  httpErrorResult,
  thrownErrorResult,
  type ToolTextResult,
} from "../error-hints.js";

/** Only describe pages and sizes established by the request or the response. */
export function paginationLines(p: NonNullable<ProcoreApiResponse["pagination"]>): string[] {
  const lines: string[] = [];
  const values = [];
  if (p.current_page !== undefined) values.push(`page ${p.current_page}`);
  if (p.per_page !== undefined) values.push(`${p.per_page} per page`);
  if (values.length) lines.push(`\nPagination: ${values.join(", ")}`);
  if (p.total !== undefined) lines.push(`Total items: ${p.total}`);
  if (p.next_page !== undefined) {
    lines.push(`Has more pages — call again with page=${p.next_page}`);
  } else if (p.has_next) {
    lines.push("More results are available. Check the endpoint's pagination parameters.");
  } else if (p.has_next === false) {
    lines.push("No more pages.");
  }
  return lines;
}

export async function handleCallApi(args: {
  method: string;
  path: string;
  path_params?: Record<string, string>;
  query_params?: ApiCallOptions["queryParams"];
  body?: Record<string, unknown>;
  company_id?: number;
  page?: number;
  per_page?: number;
}): Promise<ToolTextResult> {
  const options: ApiCallOptions = {
    method: args.method,
    path: args.path,
    pathParams: args.path_params,
    queryParams: args.query_params,
    body: args.body,
    companyId: args.company_id,
    page: args.page,
    perPage: args.per_page,
  };

  try {
    const response = await procoreApiCall(options);

    const parts: string[] = [];

    // Status
    if (response.status >= 200 && response.status < 300) {
      parts.push(`Status: ${response.status} OK`);
    } else {
      parts.push(`Status: ${response.status}`);
    }
    if (response.notice) parts.push(response.notice);

    // Data
    const dataStr = JSON.stringify(response.data, null, 2);
    if (dataStr.length > 50000) {
      parts.push(
        `\nResponse (truncated to 50KB):\n${dataStr.slice(0, 50000)}\n... (truncated)`
      );
    } else {
      parts.push(`\nResponse:\n${dataStr}`);
    }

    // Pagination
    if (response.pagination) parts.push(...paginationLines(response.pagination));

    // Rate limit warning
    if (response.rate_limit && response.rate_limit.remaining < 20) {
      parts.push(
        `\n⚠ Rate limit: ${response.rate_limit.remaining}/${response.rate_limit.limit} requests remaining`
      );
    }

    const text = parts.join("\n");
    if (response.status >= 400) {
      return httpErrorResult(response.status, response.data, response.notice, text);
    }
    return { content: [{ type: "text", text }] };
  } catch (err) {
    return thrownErrorResult(err);
  }
}
