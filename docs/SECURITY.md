# Security

## Credentials

| Secret | Where it lives | Never |
|---|---|---|
| `PROCORE_CLIENT_ID` / `PROCORE_CLIENT_SECRET` | `.env` (gitignored) or the MCP client's env config | committed; logged |
| User OAuth tokens (`authorization_code`) | `~/.procore-mcp/tokens.json` (or `PROCORE_TOKEN_PATH`), file mode `0600`, dir `0700` | inside the repo |
| Service-account token (`client_credentials`) | Process memory only; never written to disk | persisted anywhere |
| MCP client config with secrets | `.mcp.json` (gitignored) | committed |

`./scripts/quality-scan.sh` fails CI if `.env`/`.mcp.json` aren't gitignored or a
`tokens.json` is tracked.

## Trust model

- Browser login uses a fresh 256-bit OAuth `state` per attempt. The callback
  listener binds to `127.0.0.1:80` for the registered `http://localhost` redirect.
  A valid callback consumes the state before token exchange, including when a
  user denies access. Missing, mismatched and repeated callbacks cannot obtain tokens.
- Set `PROCORE_READ_ONLY=true` to limit the shared API client to GET before
  token acquisition or network calls. This covers generic calls, retired names
  and generated tools. OAuth token requests are separate. The flag defaults to
  off and cannot be changed through MCP. Limit account permissions as well,
  since GET responses can contain sensitive data.
- The client resolves one numeric Procore company ID for the URL and routing
  header. Contradictory explicit company IDs fail before a request is sent.
  Session defaults can be overridden and do not restrict access to one company.
- Single identity. The server acts as exactly one Procore principal: the user who ran
  `npm run auth`, or, with `client_credentials`, the service account (DMSA). A
  service-account token carries no per-user identity, and its data visibility is
  whatever that account was granted in the company. There is no multi-tenant isolation, so don't expose it over a network
  transport without adding auth.
- `procore_call_api` accepts arbitrary paths. Requests always go to the configured
  Procore API base, never to arbitrary hosts. Hosts come from a fixed table keyed by
  `PROCORE_ENV` (`production`, `sandbox`, `sandbox-monthly`). An unrecognized value is
  rejected at startup, so a typo can't silently send credentials to production.
- Procore responses are untrusted data passed back to the model. Tool output
  should never be treated as instructions.

## PR checklist

- [ ] No secrets, tokens, or real customer data committed (including test fixtures)
- [ ] New outbound requests go only to Procore hosts
- [ ] Writes and deletes carry accurate MCP annotations (`destructiveHint`, `idempotentHint`)
- [ ] No credential values in error messages or logs
