import { TokenData, readTokens, writeTokens, isTokenExpired } from "./token-store.js";

const ENVIRONMENTS = {
  production: { auth: "https://login.procore.com", api: "https://api.procore.com" },
  sandbox: { auth: "https://login-sandbox.procore.com", api: "https://sandbox.procore.com" },
  "sandbox-monthly": {
    auth: "https://login-sandbox-monthly.procore.com",
    api: "https://api-monthly.procore.com",
  },
} as const;

export type Environment = keyof typeof ENVIRONMENTS;

/**
 * Which Procore environment this process talks to: `production`, `sandbox`, or
 * `sandbox-monthly`. Unset or empty stays `production` (unchanged default). The value
 * is case-insensitive, and an unrecognized value is rejected: it used to fall through
 * to production silently, so a typo sent credentials to the wrong environment.
 */
export function getEnvironment(): Environment {
  const raw = (process.env.PROCORE_ENV || "production").trim().toLowerCase();
  if (raw in ENVIRONMENTS) return raw as Environment;
  throw new Error(
    `PROCORE_ENV must be one of ${Object.keys(ENVIRONMENTS).join(", ")} (got "${raw}")`
  );
}

function getTokenUrl(): string {
  return `${ENVIRONMENTS[getEnvironment()].auth}/oauth/token`;
}

export function getAuthBaseUrl(): string {
  return ENVIRONMENTS[getEnvironment()].auth;
}

export function getApiBaseUrl(): string {
  return ENVIRONMENTS[getEnvironment()].api;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  created_at: number;
}

export type GrantType = "authorization_code" | "client_credentials";

/**
 * Which OAuth grant this process authenticates with.
 * `authorization_code` (default): interactive user login via `npm run auth`, tokens
 * persisted to disk and refreshed with a rotating refresh token.
 * `client_credentials`: app-level token for a Procore Developer Managed Service
 * Account (DMSA). No browser step, nothing persisted; the token is held in memory and
 * re-minted on expiry because the grant issues no refresh token.
 * Any other value is rejected rather than silently falling back.
 */
export function getGrantType(): GrantType {
  const raw = (process.env.PROCORE_GRANT_TYPE || "authorization_code").trim();
  if (raw === "authorization_code" || raw === "client_credentials") return raw;
  throw new Error(
    `PROCORE_GRANT_TYPE must be "authorization_code" or "client_credentials" (got "${raw}")`
  );
}

interface ClientCredentialsResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

let appToken: { access_token: string; expires_at: number } | null = null;
type AppToken = { access_token: string; expires_at: number };
let appTokenInFlight: Promise<AppToken> | null = null;
let userRefreshInFlight: Promise<TokenData> | null = null;

async function mintClientCredentialsToken(): Promise<AppToken> {
  const { clientId, clientSecret } = getClientCredentials();

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  });

  const res = await fetch(getTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Client-credentials token request failed (${res.status}): ${text.slice(0, 200)}`
    );
  }

  const data = (await res.json()) as ClientCredentialsResponse;
  if (!data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
    throw new Error("Client-credentials token response missing access_token or expires_in");
  }
  // Local clock + expires_in, not created_at: immune to clock skew with Procore.
  const minted: AppToken = {
    access_token: data.access_token,
    expires_at: Date.now() + data.expires_in * 1000,
  };
  appToken = minted;
  return minted;
}

/** Mint (or re-mint) the app token; concurrent callers share one request. */
function acquireClientCredentialsToken(): Promise<AppToken> {
  appTokenInFlight ??= mintClientCredentialsToken().finally(() => {
    appTokenInFlight = null;
  });
  return appTokenInFlight;
}

function getClientCredentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.PROCORE_CLIENT_ID;
  const clientSecret = process.env.PROCORE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "PROCORE_CLIENT_ID and PROCORE_CLIENT_SECRET environment variables are required"
    );
  }
  return { clientId, clientSecret };
}

/** Only replace stored credentials once the complete rotated pair is usable. */
async function readUserTokens(res: Response, action: "exchange" | "refresh"): Promise<TokenData> {
  const invalid = new Error(`Token ${action} failed: invalid OAuth token response.`);
  let resp: TokenResponse;
  try {
    resp = (await res.json()) as TokenResponse;
  } catch {
    // Parser diagnostics can include pieces of the token response.
    throw invalid;
  }
  if (
    typeof resp?.access_token !== "string" || !resp.access_token.trim() ||
    typeof resp.refresh_token !== "string" || !resp.refresh_token.trim() ||
    !Number.isFinite(resp.created_at) || resp.created_at <= 0 ||
    !Number.isFinite(resp.expires_in) || resp.expires_in <= 0
  ) throw invalid;
  const expiresAt = (resp.created_at + resp.expires_in) * 1000;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw invalid;
  return {
    access_token: resp.access_token,
    refresh_token: resp.refresh_token,
    expires_at: expiresAt,
  };
}

export async function exchangeCodeForTokens(
  code: string,
  redirectUri: string
): Promise<TokenData> {
  const { clientId, clientSecret } = getClientCredentials();

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetch(getTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token exchange failed (${res.status}): ${text}`);
  }

  const tokens = await readUserTokens(res, "exchange");
  writeTokens(tokens);
  return tokens;
}

export async function refreshAccessToken(): Promise<TokenData> {
  if (getGrantType() === "client_credentials") {
    // No refresh token exists for this grant: discard the cached token and re-mint.
    appToken = null;
    const minted = await acquireClientCredentialsToken();
    // Callers (api/client.ts 401 path) only need the cache refreshed; return shape
    // is kept for the authorization_code contract.
    return { ...minted, refresh_token: "" };
  }

  // Expiry and 401 recovery can race. A rotating refresh token may be used only once.
  userRefreshInFlight ??= rotateUserTokens().finally(() => {
    userRefreshInFlight = null;
  });
  return userRefreshInFlight;
}

async function rotateUserTokens(): Promise<TokenData> {
  const current = readTokens();
  if (!current) {
    throw new Error(
      "No tokens found. Run 'npm run auth' from source or 'procore-mcp-server auth' after installation."
    );
  }

  const { clientId, clientSecret } = getClientCredentials();

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: current.refresh_token,
  });

  const res = await fetch(getTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401 || res.status === 400) {
      throw new Error(
        `Token refresh failed. Run 'npm run auth' from source or 'procore-mcp-server auth' after installation.\nDetails: ${text}`
      );
    }
    throw new Error(`Token refresh failed (${res.status}): ${text}`);
  }

  const tokens = await readUserTokens(res, "refresh");
  writeTokens(tokens); // Procore rotates refresh tokens, must persist new one
  return tokens;
}

export async function getValidAccessToken(): Promise<string> {
  if (getGrantType() === "client_credentials") {
    // 60-second buffer, same as isTokenExpired for the authorization_code path.
    if (appToken && Date.now() < appToken.expires_at - 60_000) {
      return appToken.access_token;
    }
    return (await acquireClientCredentialsToken()).access_token;
  }

  // A 401 can trigger a refresh before the recorded expiration time.
  if (userRefreshInFlight) return (await userRefreshInFlight).access_token;
  let tokens = readTokens();
  if (!tokens) {
    throw new Error(
      "No Procore tokens found. Run 'npm run auth' from source or 'procore-mcp-server auth' after installation."
    );
  }

  if (isTokenExpired(tokens)) {
    tokens = await refreshAccessToken();
  }

  return tokens.access_token;
}
