/** Simulate out-of-order replies with the test client's warm, mocked service token. */
import assert from "node:assert/strict";

type Client = typeof import("../src/api/client.js");

export async function verifyRetryRaces(client: Client) {
  const previous = globalThis.fetch;
  const call = () => client.procoreApiCall({ method: "GET", path: "/rest/v1.0/projects" });
  const ok = () => Response.json([], { headers: { "X-Rate-Limit-Remaining": "9" } });
  try {
    for (const status of [401, 429]) {
      let arrive!: () => void;
      const started = new Promise<void>((resolve) => { arrive = resolve; });
      let finish!: (response: Response) => void;
      const held = new Promise<Response>((resolve) => { finish = resolve; });
      const waits: number[] = [];
      client.setDelayFn(async (ms) => { waits.push(ms); });
      let requests = 0;
      let mints = 0;
      globalThis.fetch = async (url) => {
        if (String(url).endsWith("/oauth/token")) {
          mints++;
          return Response.json({ access_token: "new-" + mints, expires_in: 5400, token_type: "Bearer" });
        }
        if (++requests === 1) {
          arrive();
          return held;
        }
        if (requests === 2) return Response.json({}, { status, headers: { "Retry-After": "60" } });
        return ok();
      };
      const first = call();
      await started;
      assert.equal((await call()).status, 200);
      finish(status === 401 ? Response.json({}, { status }) : ok());
      assert.equal((await first).status, 200);
      if (status === 401) {
        assert.equal(mints, 1, "late 401 must reuse the replacement credential");
      } else {
        // The instant delay does not advance the clock, so the 429 is still in effect.
        await call();
        assert.equal(waits.length, 2, "stale quota headers cannot shorten Retry-After");
      }
    }
  } finally {
    globalThis.fetch = previous;
  }
}
