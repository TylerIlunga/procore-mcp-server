import { getValidAccessToken, getApiBaseUrl } from "../auth/oauth.js";
import { resolveRequestContext } from "./request-context.js";
import { assertMethodAllowed } from "./read-only.js";
import type { ProcoreApiResponse, ApiCallOptions } from "./types.js";
import { getRequestTimeoutMs, isTimeoutError } from "./request-timeout.js";
import { isRetryable, notRetriedNotice, retryDeadline } from "./retry-policy.js";
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1000;

type DelayFn = (ms: number) => Promise<void>;
// A very long Retry-After must not overflow a Node timer into a 1 ms wait.
const realDelay: DelayFn = async (ms) => {
  while (ms > 0) {
    const chunk = Math.min(ms, 2_147_483_647);
    await new Promise((resolve) => setTimeout(resolve, chunk));
    ms -= chunk;
  }
};
let delay: DelayFn = realDelay;

/**
 * Replace the wait used for backoff and rate limiting. Tests pass an instant
 * function so retry paths run without real-time waits; pass nothing to restore.
 */
export function setDelayFn(fn?: DelayFn): void {
  delay = fn ?? realDelay;
}


// In-memory rate limit state
let rateLimitState = {
  remaining: Infinity,
  limit: 0,
  resetAt: 0,
};

function parseLinkHeader(
  header: string | null
): { next?: string; total?: string } {
  if (!header) return {};
  const result: Record<string, string> = {};
  const parts = header.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="(\w+)"/);
    if (match) result[match[2]] = match[1];
  }
  return result;
}

function substitutePath(
  path: string,
  params?: Record<string, string>
): string {
  if (!params) return path;
  let result = path;
  for (const [key, value] of Object.entries(params)) {
    result = result.replaceAll(`{${key}}`, encodeURIComponent(value));
  }
  return result;
}

function buildQueryString(
  params?: Record<string, string | number | boolean>,
  page?: number,
  perPage?: number
): string {
  const qs = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (key.includes("__")) {
        // Convert filters__field back to filters[field]
        const parts = key.split("__");
        const converted = parts[0] + "[" + parts.slice(1).join("][") + "]";
        qs.set(converted, String(value));
      } else {
        qs.set(key, String(value));
      }
    }
  }
  if (page !== undefined) qs.set("page", String(page));
  if (perPage !== undefined) qs.set("per_page", String(perPage));
  return qs.toString();
}

// Concurrent responses may update the quota but cannot cancel another call's 429.
let retryAfterUntil = 0;
async function waitForRateLimit(): Promise<void> {
  let waitedUntil = 0;
  while (true) {
    const until = Math.max(retryAfterUntil, rateLimitState.remaining <= 0 ? rateLimitState.resetAt : 0);
    const now = Date.now();
    if (!(until > now && until > waitedUntil)) return;
    const waitMs = until - now + 100;
    console.error(
      `Rate limited. Waiting ${(waitMs / 1000).toFixed(1)}s...`
    );
    await delay(waitMs);
    waitedUntil = until; // Check for a newer 429 received during the wait.
  }
}

export async function procoreApiCall(
  options: ApiCallOptions
): Promise<ProcoreApiResponse> {
  const { method, queryParams, body, page, perPage } = options;
  assertMethodAllowed(method);
  const { pathParams, companyId } = resolveRequestContext(options);
  const path = substitutePath(options.path, pathParams);

  // Build full URL
  const qs = buildQueryString(queryParams, page, perPage);
  const suffix = qs ? (path.includes("?") ? "&" : "?") + qs : "";
  const url = `${getApiBaseUrl()}${path}${suffix}`;

  // Validated on every call (and at startup in src/index.ts): a bad value throws.
  const timeoutMs = getRequestTimeoutMs();
  const verb = method.toUpperCase();

  // Get auth token
  const token = await getValidAccessToken();

  // Build headers
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  if (companyId !== undefined) headers["Procore-Company-Id"] = companyId;

  // Which failures may be re-sent is decided by retry-policy.ts: 5xx, timeouts
  // and network errors only for idempotent methods; 429 and 401 for all.
  let lastError: Error | null = null;
  let recoveredAuthorization = false;
  let backoffMs = 0;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Before every attempt, so a 429's Retry-After is honoured on the retry.
    if (backoffMs > 0) await delay(backoffMs);
    await waitForRateLimit();
    // Exponential backoff before the next attempt if this one fails transiently.
    backoffMs = RETRY_BASE_MS * Math.pow(2, attempt);
    const canRetry = attempt < MAX_RETRIES;

    try {
      // The signal also bounds reading the body below, not just the headers.
      const res = await fetch(url, {
        method: verb,
        headers,
        body:
          body && ["POST", "PUT", "PATCH"].includes(verb)
            ? JSON.stringify(body)
            : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      // Update rate limit state
      const rlRemaining = res.headers.get("X-Rate-Limit-Remaining");
      const rlLimit = res.headers.get("X-Rate-Limit-Limit");
      const rlReset = res.headers.get("X-Rate-Limit-Reset");
      if (rlRemaining !== null) {
        rateLimitState = {
          remaining: parseInt(rlRemaining, 10),
          limit: rlLimit ? parseInt(rlLimit, 10) : rateLimitState.limit,
          resetAt: rlReset ? parseInt(rlReset, 10) * 1000 : rateLimitState.resetAt,
        };
      }

      // Handle 429 rate limit
      if (res.status === 429) {
        const deadline = retryDeadline(res.headers.get("Retry-After"), Date.now());
        retryAfterUntil = Math.max(retryAfterUntil, deadline);
        rateLimitState.remaining = 0;
        rateLimitState.resetAt = retryAfterUntil;
        if (canRetry && isRetryable(verb, "rate_limited")) {
          await res.body?.cancel().catch(() => {});
          backoffMs = 0; // waitForRateLimit already waits out Retry-After
          continue;
        }
      }

      // Handle 401 — try token refresh once
      if (res.status === 401 && canRetry && !recoveredAuthorization) {
        recoveredAuthorization = true;
        const { refreshAccessToken } = await import("../auth/oauth.js");
        try {
          // A concurrent call might already have replaced the rejected credential.
          const current = await getValidAccessToken();
          const newToken = current === token ? (await refreshAccessToken()).access_token : current;
          headers.Authorization = `Bearer ${newToken}`;
          await res.body?.cancel().catch(() => {});
          backoffMs = 0;
          continue;
        } catch {
          // Refresh failed, return the 401
        }
      }

      // 5xx: the request may have executed, so only idempotent methods retry.
      let notice: string | undefined;
      if (res.status >= 500) {
        if (!isRetryable(verb, "server_error")) notice = notRetriedNotice(verb);
        else if (canRetry) {
          await res.body?.cancel().catch(() => {});
          continue;
        }
      }

      // Parse response
      const contentType = res.headers.get("content-type") || "";
      let data: unknown;
      if (contentType.includes("application/json")) {
        data = await res.json();
      } else {
        data = await res.text();
      }

      // Parse pagination from Link header
      const linkHeader = res.headers.get("Link");
      const totalHeader = res.headers.get("Total");
      const perPageHeader = res.headers.get("Per-Page");
      const links = parseLinkHeader(linkHeader);

      const pagination =
        linkHeader || totalHeader
          ? {
              current_page: page || 1,
              per_page: perPageHeader
                ? parseInt(perPageHeader, 10)
                : perPage || 20,
              has_next: !!links.next,
              total: totalHeader ? parseInt(totalHeader, 10) : undefined,
            }
          : undefined;

      const result: ProcoreApiResponse = {
        status: res.status,
        data,
        pagination,
        rate_limit: {
          remaining: rateLimitState.remaining,
          limit: rateLimitState.limit,
          reset_at: rateLimitState.resetAt,
        },
        ...(notice ? { notice } : {}),
      };

      return result;
    } catch (err) {
      // A timeout is transient, like a dropped connection: same retry rule.
      const timedOut = isTimeoutError(err);
      lastError = timedOut
        ? new Error(`Procore request timed out after ${timeoutMs} ms: ${verb} ${path}`)
        : new Error(`Procore request failed: ${verb} ${path}: ${(err as Error).message}`, {
            cause: err,
          });
      if (!isRetryable(verb, timedOut ? "timeout" : "network_error")) {
        throw new Error(`${lastError.message}. ${notRetriedNotice(verb)}`, { cause: err });
      }
      if (canRetry) continue;
    }
  }

  throw new Error(
    `${lastError?.message ?? `Procore request failed: ${verb} ${path}`} ` +
      `(gave up after ${MAX_RETRIES + 1} attempts)`,
    { cause: lastError }
  );
}

// The procore_set_config store lives in request-context.ts, next to the
// fallback logic that reads it; re-exported for existing importers.
export { getRuntimeConfig, setRuntimeConfig } from "./request-context.js";
