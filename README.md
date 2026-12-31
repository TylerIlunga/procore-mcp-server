# Procore MCP Server

[![procore-mcp-server MCP server](https://glama.ai/mcp/servers/TylerIlunga/procore-mcp-server/badges/card.svg)](https://glama.ai/mcp/servers/TylerIlunga/procore-mcp-server)

Independent community MCP server for the [Procore](https://www.procore.com/) REST API. Built with TypeScript and the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk).

Review [Procore's API Usage Guidelines](https://developers.procore.com/documentation/content/api-usage-guidelines)
before connecting project data to an external assistant. Procore directs customers to
[Procore AI MCP](https://developers.procore.com/documentation/content/developer-mcp) for that use.

Works with **Claude Desktop**, **Claude Code**, and any MCP-compatible client.

## What it does

Seven meta tools let an assistant search the bundled Procore API catalog and make supported requests. Discovery includes deprecated endpoints and operations that need a different client. Check the warnings in `procore_get_endpoint_details` before making a call.

| Tool | Purpose |
|------|---------|
| `procore_discover_categories` | List API categories with endpoint counts |
| `procore_discover_endpoints` | List endpoints in a category |
| `procore_search_endpoints` | Full-text search across all endpoints |
| `procore_get_endpoint_details` | Inspect catalog parameters, format warnings and response summaries |
| `procore_call_api` | Execute a Procore API request within the configured access mode |
| `procore_get_config` | Show API access mode, company, project and auth status |
| `procore_set_config` | Set runtime config (company_id, project_id) |

> **Renamed:** `procore_call_api` was called `procore_api_call` before. Calls to
> the old name still work: the server routes them to `procore_call_api` and logs
> a deprecation notice to stderr. The old name is no longer listed, though. If you
> pre-approved it in a client permission list (for example
> `mcp__procore__procore_api_call` in Claude Code's `allowedTools`), add
> `mcp__procore__procore_call_api` there too.

## Prerequisites

- Node.js 20+ (22 or 24 LTS recommended; CI tests 20, 22 and 24)
- A [Procore Developer Portal](https://developers.procore.com/) account
- An OAuth app with **Authorization Code** grant type
- Set your redirect URI to `http://localhost`
- (Alternative, for unattended use) a Developer Managed Service Account app; see
  [Service-account mode](#service-account-client-credentials-mode)

## Setup

### Install from GitHub Releases

Download `procore-mcp-server-3.0.0.tgz` from the [v3.0.0 release](https://github.com/TylerIlunga/procore-mcp-server/releases/tag/v3.0.0).
In the download directory, install the archive and check the version.

```bash
npm install --global ./procore-mcp-server-3.0.0.tgz
procore-mcp-server --version
```

Set `PROCORE_CLIENT_ID`, `PROCORE_CLIENT_SECRET` and `PROCORE_ENV` in your shell
and your MCP client's server environment. Start with `PROCORE_ENV=sandbox` and
`PROCORE_READ_ONLY=true`. Keep credentials out of command arguments and source control.
For browser login, run `procore-mcp-server auth` once. Service accounts skip this step.

Set the MCP client's command to `procore-mcp-server` with no arguments. Use the
full path to the executable if the client cannot find it. The package includes
the compiled server and catalog. The `npm run` commands below are for source checkouts.

### Install from source

```bash
git clone https://github.com/TylerIlunga/procore-mcp-server.git
cd procore-mcp-server
npm ci
npx tsc
```

This compiles the server to `dist/src/index.js` using the catalog in the repository. No OpenAPI download is needed. Copy the example environment file and fill in your credentials.

```bash
cp .env.example .env
```

```env
PROCORE_CLIENT_ID=your_client_id
PROCORE_CLIENT_SECRET=your_client_secret
PROCORE_COMPANY_ID=your_company_id
```

`PROCORE_ENV` selects the Procore environment:

| Value | Auth host | API host |
|---|---|---|
| `production` (default) | `login.procore.com` | `api.procore.com` |
| `sandbox` | `login-sandbox.procore.com` | `sandbox.procore.com` |
| `sandbox-monthly` | `login-sandbox-monthly.procore.com` | `api-monthly.procore.com` |

**If it is unset the server uses production**, so set it explicitly. The value is
case-insensitive; any other value is rejected at startup rather than silently falling
back to production. The server logs the resolved environment and API host on start.

```env
PROCORE_ENV=sandbox
```

### Read-only mode

To restrict Procore API requests to GET, set this in `.env` or the MCP client's
server environment and restart the server.

```env
PROCORE_READ_ONLY=true
```

Check `procore_get_config` for `API access: read-only (GET only)`. The setting applies
to both tool modes, including the old `procore_api_call` name. The local catalog
remains searchable. In `all` mode only GET tools are registered alongside the seven
meta tools. OAuth login and token refresh still work. You can switch company or
project defaults with `procore_set_config`, but it cannot enable writes.

**Writes are enabled by default** when the variable is absent or set to `false`.
The server accepts `true` and `false` case-insensitively and rejects other values at
startup. Read-only mode still allows access to data the account can read.

### Company context

An explicit company ID overrides the session default and `PROCORE_COMPANY_ID`.
The server uses the same ID for the company path and the `Procore-Company-Id` header.
Supplying conflicting company IDs fails locally. See
[session defaults](docs/RELIABILITY.md#session-defaults-procore_set_config) for details.

### Service-account (client credentials) mode

To run unattended with a Procore Developer Managed Service Account (DMSA) app instead
of a user login, set:

```env
PROCORE_GRANT_TYPE=client_credentials
```

There is no `npm run auth` step in this mode: the server requests an app-level token at
startup (so bad credentials fail immediately), keeps it in memory only, and requests a
new one when it expires. Nothing is written to `~/.procore-mcp/tokens.json`. The token
acts as the service account, so data visibility is whatever that account has been
granted in the company it is installed in, not any individual user's. The default is
`authorization_code`, unchanged.

### Tool modes

By default the server exposes **7 meta tools**, including `procore_call_api`.
To also register thousands of dedicated tools for supported operations, opt in with the following setting. Check your client's tool and context limits first.

```env
PROCORE_TOOL_MODE=all
```

Both modes respect `PROCORE_READ_ONLY`. If you switch to `all` and are migrating from before v2.0.0, see
`data/tool-renames.json` for the old -> new tool name map.

**Upgrading from v2.4.0** — The seven default tools are unchanged. In `all`
mode, check saved tool names against the [v3 migration map](https://github.com/TylerIlunga/procore-mcp-server/blob/v3.0.0/data/tool-renames-v2.4.0-to-v3.0.0.json).
Of 200 omitted names, 104 have limited alternatives through `procore_call_api`
and 96 require a different client. All 3,391 operations remain discoverable.

### Sign in and start

For user login, run the following command and finish sign-in in the browser window
it opens. The server checks a single-use OAuth state value before exchanging the
code. If the callback is invalid, use the original window or restart the login.

```bash
npm run auth
```

Start the server:

```bash
npm start
```

### Supported requests

- Send a JSON object with POST, PUT or PATCH. The server rejects multipart-only uploads, merge patch, top-level array bodies, and GET or DELETE bodies. For endpoints that accept both JSON and multipart, verify the JSON fields in Procore's reference. The two schemas can differ.
- The default seven tools remain available. In `all` mode, 200 of the 3,151 named tools in this snapshot are omitted because their request formats or inputs cannot be represented reliably. Check `npm run catalog:report` for the affected names and which requests can still use `procore_call_api`.
- For `procore_call_api`, pass an array to repeat a query key or a single string for comma-separated values. For example, `{"filters__id":[11,22]}` sends two `filters[id]` parameters. Check the endpoint details for the required encoding. Named tools use the catalog's array settings.
- The server reads JSON and text. Download binary files through Procore. If a write returned an unsupported response, check the record before repeating it.
- Page hints use the actual query and response headers. If Procore supplies a next-page link, the server uses its page number when present. It avoids guessing a page number for cursor-based links.
- Search and discovery show recorded deprecations, sunset dates and newer versions of the same route when available. Check current availability and compare parameters before switching. The server never automatically substitutes another API version.

## Claude Desktop configuration

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "procore": {
      "command": "node",
      "args": ["/absolute/path/to/procore-mcp-server/dist/src/index.js"],
      "env": {
        "PROCORE_CLIENT_ID": "your_client_id",
        "PROCORE_CLIENT_SECRET": "your_client_secret",
        "PROCORE_COMPANY_ID": "your_company_id"
      }
    }
  }
}
```

## Claude Code configuration

Add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "procore": {
      "command": "node",
      "args": ["/absolute/path/to/procore-mcp-server/dist/src/index.js"],
      "env": {
        "PROCORE_CLIENT_ID": "your_client_id",
        "PROCORE_CLIENT_SECRET": "your_client_secret",
        "PROCORE_COMPANY_ID": "your_company_id"
      }
    }
  }
}
```

## Maintaining the catalog

Run `npm run catalog:report` for current UTC counts, upcoming sunsets and named tools omitted from registration. To reproduce a review, supply a date such as `npm run catalog:report -- 2026-12-30`.

Only maintainers regenerating the catalog need the OpenAPI export. Place your authorized export at `specs/combined_OAS.json`, run `npm run build` and review the generated changes and [quality checks](docs/QUALITY.md). The source export stays outside Git.

## Project structure

```
src/
  auth/       OAuth token exchange, refresh, storage
  api/        HTTP client with auth, rate limits, retries
  catalog/    Endpoint catalog loading, search, filtering
  tools/      MCP tool handlers and registration
scripts/
  generate-catalog.ts          Parse OAS into catalog
  generate-tools-manifest.ts   Generate per-endpoint MCP tools
  catalog/, manifest/          Rules behind the two generators
  validate-catalog.ts          Validate catalog integrity
data/         Committed catalog, endpoint details, format indexes and tools manifest
specs/        Source OAS file (gitignored — too large for the repo)
```

## How it works

1. **Build time.** The November 2026 snapshot contains 3,391 operations. The manifest contains 3,151 entries after version deduplication and OAuth exclusions. The server omits named tools with unsupported request formats or required inputs it cannot represent.
2. **Authentication.** Browser login stores tokens at `~/.procore-mcp/tokens.json` by default. Service-account tokens stay in memory.
3. **Runtime.** The server checks the method, company context and request format before an API call. It adds authentication headers, handles rate limits and pagination, and returns the response.

## License

MIT
