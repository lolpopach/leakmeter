import { describe, expect, it } from "vitest";
import worker, { type AssetsFetcher, type Env, type KVStore } from "../worker/index";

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
  it("handles GET/POST /api/stats and rejects invalid input", async () => {
    const env = createMockEnv();

    const r1 = await worker.fetch(new Request("https://example.com/api/stats"), env);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({
      auditsCount: 0,
      tokensSavedTotal: 0,
      waitlistCount: 0,
    });

    const r2 = await worker.fetch(
      new Request("https://example.com/api/stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tokensSaved: 18500 }),
      }),
      env,
    );
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({
      auditsCount: 1,
      tokensSavedTotal: 18500,
      waitlistCount: 0,
    });

    const rBad = await worker.fetch(
      new Request("https://example.com/api/stats", {
        method: "POST",
        body: "not-json",
      }),
      env,
    );
    expect(rBad.status).toBe(400);
  });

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

    const badStatsMethod = await worker.fetch(
      new Request("https://example.com/api/stats", { method: "DELETE" }),
      env,
    );
    expect(badStatsMethod.status).toBe(405);
    expect(badStatsMethod.headers.get("Allow")).toBe("GET, POST");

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

  it("clamps oversized tokensSaved stats updates cleanly", async () => {
    const env = createMockEnv();
    const res = await worker.fetch(
      new Request("https://example.com/api/stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tokensSaved: 99_999_999 }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { tokensSavedTotal: number };
    expect(data.tokensSavedTotal).toBe(500_000);
  });
});
