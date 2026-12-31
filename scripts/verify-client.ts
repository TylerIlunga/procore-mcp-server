/**
 * HTTP client invariants (src/api/client.ts): timeout, retry and refresh paths.
 * `fetch` is mocked and the backoff wait is replaced with an instant one, so
 * nothing touches the network or waits in real time. Run by `npm test`.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { getRequestTimeoutMs } from "../src/api/request-timeout.js";
import { isIdempotent, isRetryable } from "../src/api/retry-policy.js";
import type { ProcoreApiResponse } from "../src/api/types.js";
import { verifyRetryRaces } from "./verify-retry-races.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN_PATH = join(tmpdir(), `procore-mcp-verify-client-${process.pid}.json`);
process.env.PROCORE_ENV = "sandbox";
process.env.PROCORE_CLIENT_ID = "test-id";
process.env.PROCORE_CLIENT_SECRET = "test-secret";
process.env.PROCORE_TOKEN_PATH = TOKEN_PATH; // never the real ~/.procore-mcp/tokens.json
process.env.PROCORE_GRANT_TYPE = "client_credentials"; // token comes from the mocked endpoint
delete process.env.PROCORE_REQUEST_TIMEOUT_MS;
delete process.env.PROCORE_COMPANY_ID;
delete process.env.PROCORE_READ_ONLY;

const TOKEN_URL = "https://login-sandbox.procore.com/oauth/token";
const PATH = "/rest/v1.0/projects";

type ApiCall = { url: string; method?: string; authorization: string | null; signal?: AbortSignal | null };
type Step = () => Response;
let apiCalls: ApiCall[] = [];
let mints = 0;
let tokenSeq = 0;
let script: Step[] = [];

globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) === TOKEN_URL) {
    mints++;
    return json({ access_token: `tok-${++tokenSeq}`, token_type: "Bearer", expires_in: 5400 });
  }
  apiCalls.push({
    url: String(url),
    method: init?.method,
    authorization: new Headers(init?.headers).get("authorization"),
    signal: init?.signal,
  });
  const step = script.shift();
  if (!step) throw new Error(`unscripted API call #${apiCalls.length} to ${String(url)}`);
  return step();
}) as typeof fetch;

const json = (obj: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...headers } });
const reply = (status: number, headers: Record<string, string> = {}): Step => () => json({ status }, status, headers);
/** What fetch rejects with when its `AbortSignal.timeout` fires. */
const timedOut: Step = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};
const networkDown: Step = () => {
  throw new TypeError("fetch failed");
};

// Fresh client module (fresh rate-limit state) per case, with an instant, recording delay.
let delays: number[] = [];
let n = 0;
type Client = typeof import("../src/api/client.js");
async function load(): Promise<Client> {
  const client = (await import(`../src/api/client.js?case=${n++}`)) as Client;
  client.setDelayFn(async (ms) => {
    delays.push(ms);
  });
  apiCalls = [];
  delays = [];
  mints = 0;
  return client;
}
type Outcome = { value?: ProcoreApiResponse; error?: Error; leftover: number };
async function call(method: string, steps: Step[]): Promise<Outcome> {
  const client = await load();
  script = [...steps];
  // Settle before asserting so a leftover step is reported as such.
  const settled = await client.procoreApiCall({ method, path: PATH }).then(
    (value) => ({ value }),
    (error: Error) => ({ error })
  );
  return { ...settled, leftover: script.length };
}
function statusOf(r: Outcome): number {
  assert.ok(r.value, `expected a response, got: ${r.error?.message}`);
  return r.value.status;
}
function errorOf(r: Outcome): string {
  assert.ok(r.error, `expected an error, got status ${r.value?.status}`);
  return r.error.message;
}

async function main(): Promise<void> {
  // Warm the shared token cache so mint counts below measure refreshes only.
  await (await import("../src/auth/oauth.js")).getValidAccessToken();

  // ---- PROCORE_REQUEST_TIMEOUT_MS parsing ----
  assert.equal(getRequestTimeoutMs(), 30_000, "unset means the 30s default");
  for (const [raw, want] of [["", 30_000], ["  ", 30_000], ["5000", 5000], [" 1 ", 1], ["2147483647", 2147483647]] as const) {
    process.env.PROCORE_REQUEST_TIMEOUT_MS = raw;
    assert.equal(getRequestTimeoutMs(), want, `value ${JSON.stringify(raw)}`);
  }
  for (const bad of ["0", "-5", "abc", "1.5", "30s", "1e4", "0x10", "2147483648", "99999999999999999999"]) {
    process.env.PROCORE_REQUEST_TIMEOUT_MS = bad;
    assert.throws(() => getRequestTimeoutMs(), /PROCORE_REQUEST_TIMEOUT_MS must be a positive integer/, `"${bad}" must be rejected`);
  }

  // An invalid value fails the call itself, before any request goes out.
  process.env.PROCORE_REQUEST_TIMEOUT_MS = "soon";
  let r = await call("GET", [reply(200)]);
  assert.match(errorOf(r), /PROCORE_REQUEST_TIMEOUT_MS must be a positive integer/);
  assert.equal(apiCalls.length, 0, "no request with an invalid timeout");

  // Invalid settings fail before auth, with no output on the protocol channel.
  for (const [key, value, expected] of [
    ["PROCORE_REQUEST_TIMEOUT_MS", "-1", /^ERROR: PROCORE_REQUEST_TIMEOUT_MS must be a positive integer.*"-1"/m],
    ["PROCORE_READ_ONLY", "maybe", /^ERROR: PROCORE_READ_ONLY must be true or false/m],
    ["PROCORE_COMPANY_ID", "12oops", /^ERROR: PROCORE_COMPANY_ID must be a positive integer/m],
  ] as const) {
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env, PROCORE_GRANT_TYPE: "authorization_code", PROCORE_REQUEST_TIMEOUT_MS: "1000",
        PROCORE_READ_ONLY: "true", PROCORE_COMPANY_ID: "11", [key]: value,
      },
    });
    assert.equal(child.status, 1, `startup must exit 1, stderr: ${child.stderr}`);
    assert.match(child.stderr, expected);
    assert.equal(child.stdout, "", "nothing on stdout (the MCP protocol channel)");
  }
  delete process.env.PROCORE_REQUEST_TIMEOUT_MS;

  // ---- every request carries a live timeout signal ----
  r = await call("GET", [reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.ok(apiCalls[0].signal instanceof AbortSignal, "fetch must get an AbortSignal");
  assert.equal(apiCalls[0].signal.aborted, false);
  assert.equal(apiCalls[0].url, `https://sandbox.procore.com${PATH}`);

  // ---- GET: 503 then success is retried with backoff ----
  r = await call("GET", [reply(503), reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.equal(apiCalls.length, 2);
  assert.deepEqual(delays, [1000]);

  // ---- GET: a timeout is retried like any transient failure ----
  r = await call("GET", [timedOut, reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.equal(apiCalls.length, 2);

  // ---- GET: timeouts until retries run out name the timeout, method and path ----
  r = await call("GET", [timedOut, timedOut, timedOut, timedOut]);
  assert.equal(apiCalls.length, 4, "1 attempt + 3 retries");
  assert.equal(r.leftover, 0);
  assert.match(errorOf(r), /timed out after 30000 ms: GET \/rest\/v1\.0\/projects/);
  assert.match(errorOf(r), /gave up after 4 attempts/);
  assert.deepEqual(delays, [1000, 2000, 4000]);

  process.env.PROCORE_REQUEST_TIMEOUT_MS = "5000";
  r = await call("DELETE", [timedOut, timedOut, timedOut, timedOut]);
  assert.match(errorOf(r), /timed out after 5000 ms: DELETE \/rest\/v1\.0\/projects/, "the configured value is the one reported");
  delete process.env.PROCORE_REQUEST_TIMEOUT_MS;

  // ---- GET: network errors are retried, and the exhausted error keeps the cause ----
  r = await call("GET", [networkDown, reply(200)]);
  assert.equal(statusOf(r), 200);
  r = await call("GET", [networkDown, networkDown, networkDown, networkDown]);
  assert.match(errorOf(r), /request failed: GET \/rest\/v1\.0\/projects: fetch failed/);
  assert.doesNotMatch(errorOf(r), /timed out/, "a network error is not reported as a timeout");

  // ---- 401: exactly one refresh, then a retry with the new token ----
  r = await call("GET", [reply(401), reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.equal(mints, 1, "one token refresh");
  assert.equal(apiCalls.length, 2);
  assert.notEqual(apiCalls[0].authorization, apiCalls[1].authorization);
  assert.equal(apiCalls[1].authorization, `Bearer tok-${tokenSeq}`, "retry uses the refreshed token");

  for (const first of [reply(503), reply(429, { "Retry-After": "0" }), timedOut]) {
    r = await call("GET", [first, reply(401), reply(200)]);
    assert.equal(statusOf(r), 200, "a prior retry must not consume the one refresh");
    assert.equal(mints, 1);
    assert.notEqual(apiCalls[1].authorization, apiCalls[2].authorization);
  }
  r = await call("GET", [reply(503), timedOut, networkDown, reply(401)]);
  assert.equal(statusOf(r), 401);
  assert.equal(mints, 0, "no unused refresh on the last attempt");

  const discarded: number[] = [];
  const streamed = (status: number): Step => () => new Response(new ReadableStream({
    cancel() { discarded.push(status); },
  }), { status, headers: { "Retry-After": "0" } });
  r = await call("GET", [streamed(429), streamed(401), streamed(503), reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.deepEqual(discarded, [429, 401, 503]);

  r = await call("GET", [reply(401), reply(401)]);
  assert.equal(statusOf(r), 401, "a second 401 is returned, not refreshed again");
  assert.equal(mints, 1);
  assert.equal(apiCalls.length, 2);

  // 401 refresh-and-retry-once applies to every method: the request was never executed.
  r = await call("POST", [reply(401), reply(201)]);
  assert.equal(statusOf(r), 201);
  assert.equal(mints, 1);
  assert.equal(apiCalls.length, 2);

  // ---- retry policy (pure) ----
  const kinds = ["rate_limited", "server_error", "timeout", "network_error"] as const;
  for (const m of ["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "get", " delete "]) {
    assert.equal(isIdempotent(m), true, m);
    for (const k of kinds) assert.equal(isRetryable(m, k), true, `${m} ${k}`);
  }
  for (const m of ["POST", "PATCH", "patch", "TRACE", ""]) {
    assert.equal(isIdempotent(m), false, m);
    assert.equal(isRetryable(m, "rate_limited"), true, `${m} 429 is retryable`);
    for (const k of kinds.slice(1)) assert.equal(isRetryable(m, k), false, `${m} ${k}`);
  }

  // ---- POST/PATCH: a 5xx, timeout or network error is returned at once, never re-sent ----
  const NOT_RETRIED = /Not retried: (POST|PATCH) is not idempotent, and Procore may already have applied the request/;
  for (const m of ["POST", "PATCH"]) {
    r = await call(m, [reply(503), reply(201)]);
    assert.equal(apiCalls.length, 1, `${m} on 503: exactly 1 fetch`);
    assert.equal(statusOf(r), 503, "the 503 itself goes back to the caller");
    assert.match(r.value?.notice ?? "", NOT_RETRIED);
    assert.deepEqual(delays, [], "no backoff wait");
  }
  for (const m of ["POST", "PATCH"]) {
    r = await call(m, [timedOut, reply(200)]);
    assert.equal(apiCalls.length, 1, `${m} on timeout: exactly 1 fetch`);
    assert.match(errorOf(r), new RegExp(`timed out after 30000 ms: ${m} /rest/v1\\.0/projects`));
    assert.match(errorOf(r), NOT_RETRIED);
    r = await call(m, [networkDown, reply(200)]);
    assert.equal(apiCalls.length, 1, `${m} on network error: exactly 1 fetch`);
    assert.match(errorOf(r), /fetch failed/);
    assert.match(errorOf(r), NOT_RETRIED);
  }
  // Idempotent writes keep retrying on 5xx; a retried GET's error carries no such notice.
  for (const m of ["PUT", "DELETE"]) {
    r = await call(m, [reply(502), reply(200)]);
    assert.equal(statusOf(r), 200);
    assert.equal(apiCalls.length, 2, `${m} on 502 is retried`);
  }
  r = await call("GET", [reply(500), reply(500), reply(500), reply(500)]);
  assert.equal(statusOf(r), 500, "exhausted GET 5xx returns the last response");
  assert.equal(apiCalls.length, 4);
  assert.equal(r.value?.notice, undefined);

  // ---- 429 is retried for every method, after waiting out Retry-After ----
  r = await call("POST", [reply(429, { "Retry-After": "7" }), reply(201)]);
  assert.equal(statusOf(r), 201);
  assert.equal(apiCalls.length, 2, "429 on POST is retried");
  assert.equal(delays.length, 1, "one wait: Retry-After, with no backoff on top");
  assert.ok(delays[0] > 6900 && delays[0] <= 7100, `waited ${delays[0]} ms for Retry-After: 7`);
  r = await call("PATCH", [reply(429), reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.ok(delays[0] > 9900 && delays[0] <= 10100, `no Retry-After means 10s, waited ${delays[0]}`);
  const later = new Date(Date.now() + 120_000).toUTCString();
  r = await call("GET", [reply(429, { "Retry-After": later }), reply(200)]);
  assert.equal(statusOf(r), 200);
  assert.ok(delays[0] > 118_000 && delays[0] <= 120_100, `HTTP date waited ${delays[0]}`);
  r = await call("GET", [reply(429, { "Retry-After": "3x" }), reply(200)]);
  assert.ok(delays[0] > 9900 && delays[0] <= 10100, "invalid delay must use the fallback");

  // ---- the tool handler shows the notice to the agent ----
  const { setDelayFn } = await import("../src/api/client.js");
  setDelayFn(async () => {});
  const { handleCallApi } = await import("../src/tools/handlers/call-api.js");
  script = [reply(500)];
  const result = await handleCallApi({ method: "POST", path: PATH, body: { name: "x" } });
  assert.equal(result.isError, true, "a 500 is a tool error");
  assert.match(result.content[0].text, /\nStatus: 500\nNot retried: POST is not idempotent/);

  await verifyRetryRaces(await load());
  console.log("verify-client: all invariants hold");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => rmSync(TOKEN_PATH, { force: true }));
