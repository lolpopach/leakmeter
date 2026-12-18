export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS: AssetsFetcher;
  ERA_KV?: KVStore;
}

const VALID_TOOLS = new Set([
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "other",
]);
const VALID_LANGS = new Set(["en", "ko"]);
const VALID_GRADES = new Set(["S", "A", "B", "C", "D", "F"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

async function readInt(kv: KVStore | undefined, key: string): Promise<number> {
  if (!kv) return 0;
  const raw = await kv.get(key);
  if (!raw) return 0;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

async function getStats(env: Env) {
  const [auditsCount, tokensSavedTotal, waitlistCount] = await Promise.all([
    readInt(env.ERA_KV, "audits_count"),
    readInt(env.ERA_KV, "tokens_saved_total"),
    readInt(env.ERA_KV, "waitlist_count"),
  ]);
  return { auditsCount, tokensSavedTotal, waitlistCount };
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/stats") {
      if (request.method === "GET") {
        const stats = await getStats(env);
        return jsonResponse(stats);
      }

      if (request.method === "POST") {
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body" }, 400);
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return jsonResponse({ error: "Expected JSON object" }, 400);
        }

        const rawSaved = (body as Record<string, unknown>).tokensSaved;
        if (
          rawSaved !== undefined &&
          (typeof rawSaved !== "number" || !Number.isFinite(rawSaved))
        ) {
          return jsonResponse({ error: "Invalid tokensSaved value" }, 400);
        }
        const deltaSaved =
          typeof rawSaved === "number"
            ? Math.max(0, Math.min(500_000, Math.round(rawSaved)))
            : 0;

        const current = await getStats(env);
        const next = {
          auditsCount: current.auditsCount + 1,
          tokensSavedTotal: current.tokensSavedTotal + deltaSaved,
          waitlistCount: current.waitlistCount,
        };

        if (env.ERA_KV) {
          await Promise.all([
            env.ERA_KV.put("audits_count", String(next.auditsCount)),
            env.ERA_KV.put(
              "tokens_saved_total",
              String(next.tokensSavedTotal),
            ),
          ]);
        }

        return jsonResponse(next);
      }

      return jsonResponse({ error: "Method Not Allowed" }, 405, {
        Allow: "GET, POST",
      });
    }

    if (url.pathname === "/api/waitlist") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "Method Not Allowed" }, 405, {
          Allow: "POST",
        });
      }

      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ error: "Expected JSON object" }, 400);
      }

      const data = body as Record<string, unknown>;
      const rawEmail =
        typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
      if (!rawEmail || rawEmail.length > 200 || !EMAIL_RE.test(rawEmail)) {
        return jsonResponse({ error: "Valid email is required" }, 400);
      }

      const tool =
        typeof data.tool === "string" && VALID_TOOLS.has(data.tool)
          ? data.tool
          : "other";
      const lang =
        typeof data.lang === "string" && VALID_LANGS.has(data.lang)
          ? data.lang
          : "en";
      const grade =
        typeof data.grade === "string" && VALID_GRADES.has(data.grade)
          ? data.grade
          : undefined;

      const emailHash = await sha256Hex(rawEmail);
      const kvKey = `waitlist:${emailHash}`;

      if (env.ERA_KV) {
        const existing = await env.ERA_KV.get(kvKey);
        if (existing) {
          return jsonResponse({ ok: true, status: "already_registered" }, 200);
        }

        const record = {
          email: rawEmail,
          tool,
          lang,
          grade: grade ?? null,
          createdAt: new Date().toISOString(),
        };
        const currentCount = await readInt(env.ERA_KV, "waitlist_count");
        await Promise.all([
          env.ERA_KV.put(kvKey, JSON.stringify(record)),
          env.ERA_KV.put("waitlist_count", String(currentCount + 1)),
        ]);
      }

      return jsonResponse({ ok: true, status: "created" }, 201);
    }

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Not Found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
