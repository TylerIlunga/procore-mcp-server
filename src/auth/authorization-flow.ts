import { randomBytes } from "node:crypto";
import { exchangeCodeForTokens, getAuthBaseUrl } from "./oauth.js";

type CallbackResult =
  | { kind: "waiting" | "invalid" | "denied" | "failed" }
  | { kind: "authorized"; accessToken: string };

/** One browser login, with a single-use state kept only in the CLI process. */
export function createAuthorizationFlow(clientId: string, redirectUri: string) {
  let state: string | undefined = randomBytes(32).toString("base64url");
  const url = new URL("/oauth/authorize", getAuthBaseUrl());
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  }).toString();

  async function handleCallback(
    method: string | undefined,
    target: string | undefined
  ): Promise<CallbackResult> {
    if (method !== "GET" || !state) return { kind: "invalid" };
    if (target === "/") return { kind: "waiting" };
    if (!target?.startsWith("/?")) return { kind: "invalid" };

    const params = new URLSearchParams(target.slice(2));
    const states = params.getAll("state");
    const codes = params.getAll("code");
    const errors = params.getAll("error");
    if (states.length !== 1 || states[0] !== state) return { kind: "invalid" };
    if (codes.length + errors.length !== 1 || !(codes[0] || errors[0])?.trim()) {
      return { kind: "invalid" };
    }

    // Consume before any await. A second request can arrive during token exchange.
    state = undefined;
    if (errors.length) return { kind: "denied" };
    try {
      const tokens = await exchangeCodeForTokens(codes[0], redirectUri);
      return { kind: "authorized", accessToken: tokens.access_token };
    } catch {
      // Token endpoint errors may contain sensitive response text.
      return { kind: "failed" };
    }
  }

  return { authorizationUrl: url.href, handleCallback };
}
