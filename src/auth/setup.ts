import { createServer, IncomingMessage, ServerResponse } from "http";
import { createAuthorizationFlow } from "./authorization-flow.js";
import { getAuthBaseUrl, getApiBaseUrl, getEnvironment } from "./oauth.js";
import { loadEnv } from "./env.js";

// Procore only allows http://localhost as non-HTTPS redirect URI
// We listen on port 80 (requires no special perms on modern macOS)
const PORT = 80;
const REDIRECT_URI = "http://localhost";

const SUCCESS_HTML = `<!DOCTYPE html>
<html>
<head><title>Procore Auth Success</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0a0a0a;color:#fff}
.card{text-align:center;padding:2rem;border-radius:12px;background:#1a1a1a;border:1px solid #333}
h1{color:#4ade80;margin:0 0 .5rem}p{color:#999;margin:0}</style></head>
<body><div class="card"><h1>Authenticated</h1><p>Procore tokens saved. You can close this tab.</p></div></body>
</html>`;

async function main(): Promise<void> {
  loadEnv();

  const clientId = process.env.PROCORE_CLIENT_ID;
  const clientSecret = process.env.PROCORE_CLIENT_SECRET;
  const env = getEnvironment();

  if (!clientId || !clientSecret) {
    console.error(
      "Missing PROCORE_CLIENT_ID and/or PROCORE_CLIENT_SECRET.\n" +
        "Set both variables in your environment or in the source checkout's .env file."
    );
    process.exit(1);
  }

  const authBase = getAuthBaseUrl();
  const apiBase = getApiBaseUrl();
  const { authorizationUrl: authUrl, handleCallback } = createAuthorizationFlow(clientId, REDIRECT_URI);

  console.log(`Environment: ${env}`);
  console.log(`Auth base: ${authBase}`);
  console.log(`API base: ${apiBase}`);
  console.log(`Redirect URI: ${REDIRECT_URI}`);
  console.log("");

  const server = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      const callback = await handleCallback(req.method, req.url);
      if (callback.kind === "invalid") {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid or expired callback. Complete sign-in in the original Procore window.");
        return;
      }

      if (callback.kind === "denied" || callback.kind === "failed") {
        const denied = callback.kind === "denied";
        const message = denied
          ? "Procore authorization was not granted."
          : "Could not exchange the authorization code or save tokens.";
        res.writeHead(denied ? 400 : 500, { "Content-Type": "text/plain" });
        res.end(message);
        console.error(`${message} Retry with procore-mcp-server auth or npm run auth in a source checkout.`);
        shutdown(1);
        return;
      }

      if (callback.kind === "authorized") {
        try {
          const meRes = await fetch(`${apiBase}/rest/v1.0/me`, {
            headers: { Authorization: `Bearer ${callback.accessToken}` },
          });

          if (meRes.ok) {
            const me = (await meRes.json()) as { login: string; name: string };
            console.log(`\nAuthenticated as: ${me.name} (${me.login})`);
          } else {
            console.log(`\n/me check returned ${meRes.status} (tokens still saved)`);
          }
        } catch {
          console.error("Could not verify the account with /me. Tokens were saved.");
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(SUCCESS_HTML);
        console.log("Tokens saved. Start procore-mcp-server or run npm start in a source checkout.");
        shutdown(0);
        return;
      }

      // The bare localhost URL shows the waiting page.
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!DOCTYPE html><html><head><title>Procore Auth</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0a0a0a;color:#fff}
.card{text-align:center;padding:2rem;border-radius:12px;background:#1a1a1a;border:1px solid #333}
h1{margin:0 0 .5rem}p{color:#999;margin:0}</style></head>
<body><div class="card"><h1>Waiting for Procore...</h1><p>Complete the login in the Procore window.</p></div></body></html>`);
    }
  );

  function shutdown(code: number): void {
    setTimeout(() => {
      server.close();
      process.exit(code);
    }, 1000);
  }

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Callback server listening on port ${PORT}`);
    console.log(`Opening browser to authorize...\n`);

    // Open browser (cross-platform)
    import("child_process").then(({ exec }) => {
      const opener =
        process.platform === "win32"
          ? `start "" "${authUrl}"`
          : process.platform === "darwin"
            ? `open "${authUrl}"`
            : `xdg-open "${authUrl}"`;
      exec(opener);
    });
  });

  // Handle port 80 permission error
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EACCES") {
      console.error(
        `\nPort ${PORT} requires elevated permissions.\n` +
          "Ask your administrator to allow the localhost OAuth callback on this port."
      );
      process.exit(1);
    }
    throw err;
  });

  // Timeout after 5 minutes
  setTimeout(() => {
    console.error("\nAuth flow timed out after 5 minutes.");
    shutdown(1);
  }, 5 * 60 * 1000);
}

main();
