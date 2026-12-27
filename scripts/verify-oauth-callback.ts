/** Browser login tests with a mocked OAuth provider. No network, server or browser. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthorizationFlow } from "../src/auth/authorization-flow.js";
import { readTokens } from "../src/auth/token-store.js";

const dir = mkdtempSync(join(tmpdir(), "procore-oauth-"));
const clientId = "test+client";
const redirectUri = "http://localhost";
process.env.PROCORE_TOKEN_PATH = join(dir, "tokens.json");
process.env.PROCORE_ENV = "sandbox";
process.env.PROCORE_CLIENT_ID = clientId;
process.env.PROCORE_CLIENT_SECRET = "test-secret";

const calls: { url: string; body: URLSearchParams }[] = [];
globalThis.fetch = async (url, init) => {
  const body = new URLSearchParams(String(init?.body));
  calls.push({ url: String(url), body });
  if (body.get("code") === "expired") {
    return new Response("sensitive provider error", { status: 400 });
  }
  return Response.json({
    access_token: "mock",
    refresh_token: "refresh",
    expires_in: 3600,
    created_at: Math.floor(Date.now() / 1000),
  });
};

function login() {
  const { authorizationUrl, handleCallback } = createAuthorizationFlow(clientId, redirectUri);
  const url = new URL(authorizationUrl);
  assert.equal(url.origin + url.pathname, "https://login-sandbox.procore.com/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), clientId);
  assert.equal(url.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(url.searchParams.get("response_type"), "code");
  const state = url.searchParams.get("state");
  assert.ok(state && Buffer.from(state, "base64url").length === 32);
  return { handleCallback, state };
}

try {
  const { handleCallback, state } = login();
  const other = login();
  assert.notEqual(state, other.state);

  const valid = `/?code=one%2Btwo&state=${state}`;
  assert.equal((await handleCallback("GET", "/")).kind, "waiting");
  assert.equal((await handleCallback("POST", valid)).kind, "invalid");
  for (const target of [
    "/?code=one",
    "/?error=denied",
    "/?code=one&state=",
    `/?code=one&state=${other.state}`,
    `/?error=denied&state=${other.state}`,
    `/?state=${state}`,
    `/?code=&state=${state}`,
    `${valid}&state=${state}`,
    `${valid}&code=two`,
    `${valid}&error=denied`,
    `/wrong${valid}`,
  ]) {
    assert.equal((await handleCallback("GET", target)).kind, "invalid");
  }
  assert.equal(calls.length, 0);
  assert.equal(readTokens(), null);

  // Both callbacks start before the first exchange can complete.
  const [first, concurrent] = await Promise.all([
    handleCallback("GET", valid),
    handleCallback("GET", valid),
  ]);
  assert.deepEqual(first, { kind: "authorized", accessToken: "mock" });
  assert.equal(concurrent.kind, "invalid");
  assert.equal((await handleCallback("GET", valid)).kind, "invalid");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://login-sandbox.procore.com/oauth/token");
  assert.equal(calls[0].body.get("code"), "one+two");
  assert.equal(calls[0].body.get("redirect_uri"), redirectUri);
  assert.equal(readTokens()?.access_token, "mock");

  // Denials and failed exchanges consume the state and never echo provider text.
  const deny = `/?error=untrusted&state=${other.state}`;
  assert.deepEqual(await other.handleCallback("GET", deny), { kind: "denied" });
  assert.equal((await other.handleCallback("GET", deny)).kind, "invalid");
  assert.equal(calls.length, 1);

  const expired = login();
  const fail = `/?code=expired&state=${expired.state}`;
  assert.deepEqual(await expired.handleCallback("GET", fail), { kind: "failed" });
  assert.equal((await expired.handleCallback("GET", fail)).kind, "invalid");
  assert.equal(calls.length, 2);
  console.log("verify-oauth-callback: state validation and one-time exchange passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
