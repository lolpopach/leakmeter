import { describe, expect, it } from "vitest";
import worker, { type AssetsFetcher, type Env, type KVStore } from "../packages/web/worker/index";

function createMockEnv(): Env {
  const store = new Map<string, string>();
  const mockKv: KVStore = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, val: string) => {
      store.set(key, val);
    },
  };

  const mockAssets: AssetsFetcher = {
    fetch: async () => new Response("<html>ok</html>", { status: 200 }),
  };

  return { ERA_KV: mockKv, ASSETS: mockAssets };
}

describe("Cloudflare Worker API", () => {
  it("handles /api/waitlist creation, deduplication, and validation", async () => {
    const env = createMockEnv();

    const invalid = await worker.fetch(
      new Request("https://example.com/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "not-an-email" }),
      }),
      env,
    );
    expect(invalid.status).toBe(400);

    const created = await worker.fetch(
      new Request("https://example.com/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "builder@example.com",
          tool: "claude-code",
          lang: "en",
          grade: "A",
        }),
      }),
      env,
    );
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ ok: true, status: "created" });

    const dup = await worker.fetch(
      new Request("https://example.com/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "BUILDER@example.com",
          tool: "cursor",
        }),
      }),
      env,
    );
    expect(dup.status).toBe(200);
    expect(await dup.json()).toEqual({
      ok: true,
      status: "already_registered",
    });
  });

  it("delegates non-API routes to ASSETS", async () => {
    const env = createMockEnv();
    const res = await worker.fetch(new Request("https://example.com/"), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>ok</html>");
  });

  it("rejects unsupported HTTP methods with Allow headers and returns 404 for unknown API routes", async () => {
    const env = createMockEnv();

    // The public stats counter was removed: anyone could inflate it, and audits stay 0-upload.
    for (const method of ["GET", "POST"]) {
      const stats = await worker.fetch(new Request("https://example.com/api/stats", { method }), env);
      expect(stats.status).toBe(404);
    }

    const badWaitlistMethod = await worker.fetch(
      new Request("https://example.com/api/waitlist", { method: "GET" }),
      env,
    );
    expect(badWaitlistMethod.status).toBe(405);
    expect(badWaitlistMethod.headers.get("Allow")).toBe("POST");

    const missingApi = await worker.fetch(
      new Request("https://example.com/api/unknown"),
      env,
    );
    expect(missingApi.status).toBe(404);
  });
});
