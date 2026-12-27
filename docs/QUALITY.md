# Quality

## Gates (all run in CI)

| Gate | Command | Catches |
|---|---|---|
| Type check | `npx tsc --noEmit` | Type errors |
| Catalog validation | `npm run validate` | Malformed or inconsistent `data/` artifacts |
| Manifest, auth and client invariants | `npm test` | Description overclaims, wrong verbs, name collisions, pagination mismatches; token selection and refresh; HTTP client timeout, retry and 401-refresh paths (mocked `fetch`, no real waits) |
| Meta-tool names | `npm test` | A meta tool not named `procore_<verb>_<noun>`, a retired name (`procore_api_call`) listed in tools/list, or an alias that no longer routes |
| Request safety and browser login | `npm test` | Company routing conflicts, writes in read-only mode, invalid or reused OAuth callbacks |
| Architecture | `./scripts/arch-lint.sh` | `src/` imports against the module direction |
| Conventions | `./scripts/quality-scan.sh` | Files over 300 lines in `src/` and `scripts/`, stdout writes in server code, secrets |
| Docs | `./scripts/doc-check.sh` | Missing docs, template placeholders, broken links |

External signal: Glama scores tool definitions (TDQS, currently A) and repo
maintenance (commit activity over 12 weeks, releases, issue response).

## Known gaps

None tracked.
