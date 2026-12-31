/** Release-only smoke test. Installs the packed tarball from disk and never calls Procore. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { packageVersion } from "../src/version.js";

const version = packageVersion();
const archive = resolve(process.argv[2] ?? `procore-mcp-server-${version}.tgz`);
const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split(/\r?\n/);
const allowed = /^(?:package\.json|LICENSE|README\.md|dist\/src\/[\w/-]+\.js|data\/(?:catalog|categories|tools-manifest|request-formats|query-formats|tool-renames-v[\d.]+-to-v[\d.]+|endpoint-details\/[\w.-]+)\.json)$/;
for (const path of files) {
  assert.ok(path.startsWith("package/") && allowed.test(path.slice(8)), `Unexpected file: ${path}`);
}
const catalog: { operationId: string; path: string }[] = JSON.parse(readFileSync("data/catalog.json", "utf8"));
const packed = new Set(files);
for (const { operationId } of catalog) {
  assert.ok(packed.has(`package/data/endpoint-details/${operationId}.json`), operationId);
}

const cwd = mkdtempSync(join(tmpdir(), "procore-package-"));
try {
  assert.ok(process.env.npm_execpath, "Run this check via npm run test:package");
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  execFileSync(process.execPath, [
    process.env.npm_execpath, "install", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", archive,
  ], { cwd, stdio: "inherit" });
  const command = join(cwd, "node_modules", ".bin", "procore-mcp-server");
  const env = { PATH: process.env.PATH ?? "", HOME: cwd, PROCORE_TOKEN_PATH: join(cwd, "tokens.json") };
  const run = (arg: string) => spawnSync(command, [arg], { cwd, env, encoding: "utf8", timeout: 5000 });
  const info = run("--version");
  assert.equal(info.status, 0, info.error?.message ?? info.stderr);
  assert.equal(info.stderr.trim(), version);
  const auth = run("auth");
  assert.equal(auth.status, 1);
  assert.match(auth.stderr, /Missing PROCORE_CLIENT_ID/);
  writeFileSync(env.PROCORE_TOKEN_PATH, JSON.stringify({
    access_token: "fixture", refresh_token: "fixture", expires_at: Date.now() + 3600000,
  }), { mode: 0o600 });

  const client = new Client({ name: "release-smoke-test", version });
  try {
    await client.connect(new StdioClientTransport({
      command, cwd, env: {
        ...env, PROCORE_CLIENT_ID: "fixture", PROCORE_CLIENT_SECRET: "fixture",
        PROCORE_ENV: "sandbox", PROCORE_READ_ONLY: "true", PROCORE_GRANT_TYPE: "authorization_code",
      },
    }));
    assert.equal(client.getServerVersion()?.version, version);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 7);
    const detail = await client.callTool({
      name: "procore_get_endpoint_details", arguments: { operation_id: catalog[0].operationId },
    });
    assert.ok(!detail.isError && JSON.stringify(detail.content).includes(catalog[0].path));
  } finally {
    await client.close();
  }
  console.log(`Verified ${files.length} files, installed CLI, auth, MCP v${version} and endpoint details.`);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
