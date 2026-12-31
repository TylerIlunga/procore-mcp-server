# Reliability

How the server behaves when Procore or the network misbehaves. Source:
`src/api/client.ts` and `src/auth/oauth.ts`.

## HTTP client

Retry safety depends on the method (`src/api/retry-policy.ts`). A 5xx, a timeout
or a dropped connection does not tell us whether Procore applied the request, so
only **idempotent** methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`) are re-sent.
`POST` and `PATCH` are not: a retry could create a duplicate or apply a change twice.

| Condition | Idempotent methods | `POST`, `PATCH` |
|---|---|---|
| `429 Too Many Requests` | Honors `Retry-After` in seconds or as an HTTP date. Missing or invalid values default to 10 seconds. Concurrent quota updates cannot shorten the wait. | Same behavior |
| `401 Unauthorized` | Retries once with a newer token, refreshing if needed. This works after a previous transient failure if the call has retries left. | Same behavior |
| `5xx` | Retries with exponential backoff from `RETRY_BASE_MS` (1s, 2s, 4s), up to 3 times, then returns the last response | Returned at once, with a notice that it was not retried because the method is not idempotent and Procore may already have applied it |
| Timeout | Retried with the same backoff. Once retries run out, the error says `timed out after N ms` with the method and path, so it reads differently from an HTTP error | Fails at once with the same timeout message plus the not-retried notice |
| Network error | Retried with the same backoff. The exhausted error names the method, path and underlying cause | Fails at once with the cause plus the not-retried notice |
| Other `4xx` | Not retried. The status and Procore's error body go back to the caller | Same |
| Rate-limit headers | Tracked in memory (`remaining`, `limit`, `resetAt`). When `remaining` hits 0, the next attempt waits until `resetAt` | Same |

The client makes at most four API attempts per call across all retry conditions.
It cancels discarded response bodies before retrying.
Every request carries `AbortSignal.timeout(PROCORE_REQUEST_TIMEOUT_MS)` (default
30000 ms), which bounds the headers and the body read. Worst case for an idempotent
call that keeps timing out: 4 attempts x the timeout, plus 7s of backoff.

## Session defaults (`procore_set_config`)

Both tool modes resolve IDs in `src/api/request-context.ts`. Explicit arguments
take priority over `procore_set_config`, then `PROCORE_COMPANY_ID` (company only).
The generic caller's `company_id` fills an omitted company path ID and sets the
`Procore-Company-Id` header. An explicit path ID also supplies the header.
Top-level `company_id` in the query or a submitted JSON body participates in
this check. Filters and nested fields do not select a company.

Conflicting company IDs, malformed IDs and missing path parameters fail locally.
Use positive decimal IDs. For large company IDs, pass a string through
`path_params` or `procore_set_config` to preserve precision. Workforce Planning
paths using a legacy LaborChart UUID need a separate numeric Procore company ID
for the header. See `scripts/verify-config-fallback.ts`.

## Formats and filters

Before fetching a token for a request, the client checks the resolved method and path against
`data/request-formats.json`. It rejects unsupported media types, required array payloads and GET or DELETE bodies locally.
For raw query parameters, an array repeats the same key. A comma-separated string stays a single value.
Named tools use `data/query-formats.json` to distinguish comma-separated arrays, repeated keys and explicit nested fields.

## Pagination

The server reads page and size from valid response headers, then from the final URL.
Top-level paging arguments override `query_params`, which override inline values.
A next link takes priority over calculations from totals. The server does not
follow that link. Where the endpoint's starting index is unknown, the server
reports a next or final page from totals only when both possible indexes agree.

## Error results

Both `procore_call_api` and the per-endpoint tools build failures through
`src/tools/error-hints.ts`, so the two can't drift. Any Procore response with
status >= 400, and any thrown failure, comes back with `isError: true`. Empty 2xx responses are valid.
If the server cannot decode a successful response, it returns `unsupported_response`
without retrying. Check the record before repeating a write.
An error result opens with a machine-readable line, then the usual
status, notice and Procore body, then a `Suggestion:` for the category:

```
Error category: permission (not retryable as-is)
Status: 403
...
Suggestion: The Procore user or service account lacks permission ... Procore error code: TOOL_NOT_ACTIVATED.
```

| Category | Cause | Recovery hint |
|---|---|---|
| `validation` | 400, 422 | Check params and body against `procore_get_endpoint_details` |
| `auth` | 401 after the one refresh, or no usable token | `npm run auth`, or check the client credentials |
| `permission` | 403 | Missing permission or the tool isn't enabled; Procore's `code` (e.g. `TOOL_NOT_ACTIVATED`) is named |
| `not_found` | 404 | Check the path, the ids, and company_id/project_id |
| `rate_limited` | 429 after retries | Wait and retry later |
| `server_error` | 5xx | Transient, retry later. POST/PATCH (not retried): check whether the write landed before resending |
| `client_error` | other 4xx | Read Procore's body |
| `timeout` | `timed out after N ms` | Transient, retry later or raise `PROCORE_REQUEST_TIMEOUT_MS`. POST/PATCH: check first |
| `network` | connection failed | Transient connectivity. POST/PATCH: check first |
| `unsupported_response` | Successful HTTP response with an unsupported media type or invalid JSON | Use Procore for downloads. Verify the record before repeating a write. |
| `local_validation` | bad arguments, e.g. an unfilled `{placeholder}` in the path | Fix the input; nothing was sent |
| `config` | invalid `PROCORE_*` environment | Fix the configuration and restart |

The retry label is one of `not retryable as-is`, `retryable later` or
`check before resending`. `scripts/verify-tool-errors.ts` covers this.

## Tokens

The behavior depends on `PROCORE_GRANT_TYPE`.

**`authorization_code` (default, user login)**
- Access tokens refresh automatically when they expire (60s buffer).
- Concurrent calls in the same server process share one refresh, including recovery
  after a 401. A later call can retry if the refresh fails.
- Procore **rotates refresh tokens**, so each refresh persists the new pair at once
  (`writeTokens`). Losing it forces a re-auth.
- Login and refresh validate both tokens and their expiry before replacing the
  stored credentials. A malformed response leaves the existing file intact.
- If the refresh token is rejected, the error tells the user to run `npm run auth`.

**`client_credentials` (service account / DMSA app)**
- The token is minted at startup, so bad credentials fail before the server accepts calls.
- It is held in memory only. The grant issues no refresh token, so the server re-mints
  on expiry (60s buffer) and on a `401`.
- Concurrent callers share one in-flight mint.
- A failed mint or refresh clears the cached token, so the next call retries cleanly
  instead of reusing a rejected token.
- A token response without a usable `access_token`/`expires_in` is rejected, not cached.

## Startup

The server exits with a clear stderr message, before any tool call is accepted, when:
- `PROCORE_CLIENT_ID`/`PROCORE_CLIENT_SECRET` are missing
- `PROCORE_ENV` is not `production`, `sandbox`, or `sandbox-monthly`
- `PROCORE_GRANT_TYPE` is not `authorization_code` or `client_credentials`
- `PROCORE_READ_ONLY` is set to anything except `true` or `false` (case-insensitive)
- a nonempty `PROCORE_COMPANY_ID` is not a positive decimal integer
- `PROCORE_REQUEST_TIMEOUT_MS` is set but is not a positive integer (1 to 2147483647)
- `authorization_code`: no token file exists. `client_credentials`: the startup mint fails

It logs the resolved environment and API host on start. It never starts half-configured.

## Logging

stdout is the MCP protocol channel, so all diagnostics go to **stderr**
(`console.error`). `./scripts/quality-scan.sh` fails CI on stdout writes in
server code.

## Known gaps

See [QUALITY.md](./QUALITY.md#known-gaps). Timeouts and the retry and refresh
paths are covered by `scripts/verify-client.ts` (`npm test`).
