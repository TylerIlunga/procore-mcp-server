# Quality

## Gates (all run in CI)

| Gate | Command | Catches |
|---|---|---|
| Type check | `npx tsc --noEmit` | Type errors |
| Catalog validation | `npm run validate` | Malformed or inconsistent `data/` artifacts |
| Manifest, auth and client invariants | `npm test` | Description overclaims, wrong verbs, name collisions, pagination mismatches; token selection and refresh; HTTP client timeout, retry and 401-refresh paths (mocked `fetch`, no real waits) |
| Meta-tool names | `npm test` | A meta tool not named `procore_<verb>_<noun>`, a retired name (`procore_api_call`) listed in tools/list, or an alias that no longer routes |
| Request safety and browser login | `npm test` | Company routing conflicts, writes in read-only mode, invalid or reused OAuth callbacks |
| Lifecycle and formats | `npm test` | Missing sunset warnings, stale format rules, unsupported bodies, incorrect filter encoding, binary response retries |
| Architecture | `./scripts/arch-lint.sh` | `src/` imports against the module direction |
| Conventions | `./scripts/quality-scan.sh` | Files over 300 lines in `src/` and `scripts/`, stdout writes in server code, secrets |
| Docs | `./scripts/doc-check.sh` | Missing docs, template placeholders, broken links |

Glama independently scores tool definitions and repository maintenance. Local tests do not establish the public score.

## Catalog review

Run `npm run catalog:report` or pass a UTC date with `npm run catalog:report -- YYYY-MM-DD`.
The report lists recorded sunset dates and named tools excluded by request format or required inputs.
Compare those routes with saved prompts and actual integration usage before retiring them. Review version changes, beta operations and tool renames when refreshing the source export.

## Known gaps

- The catalog is a snapshot. A recorded sunset does not establish whether an endpoint is still available. Live authorization, account permissions and Procore's current API behavior need separate verification.
- JSON requests cannot cover multipart uploads, merge patch or GET and DELETE bodies. The server rejects known unsupported requests locally. Mixed-format endpoints show the bundled schema, which can describe multipart fields even when sending JSON. Verify the JSON shape separately.
- Named tools omit complex query inputs without a supported encoding. The generic caller accepts explicit query keys with scalar or repeated scalar values.
- Responses with an advertised binary media type require a separate download client. Remote writes may have succeeded before response decoding failed.
