export interface GlobalStats {
  auditsCount: number;
  tokensSavedTotal: number;
  waitlistCount: number;
}

const LOCAL_STATS_KEY = "leakmeter_local_stats_v1";

function readLocalFallback(): GlobalStats {
  if (typeof window === "undefined") {
    return { auditsCount: 0, tokensSavedTotal: 0, waitlistCount: 0 };
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_STATS_KEY);
    if (!raw) return { auditsCount: 0, tokensSavedTotal: 0, waitlistCount: 0 };
    const p = JSON.parse(raw) as Partial<GlobalStats>;
    return {
      auditsCount: typeof p.auditsCount === "number" ? p.auditsCount : 0,
      tokensSavedTotal:
        typeof p.tokensSavedTotal === "number" ? p.tokensSavedTotal : 0,
      waitlistCount: typeof p.waitlistCount === "number" ? p.waitlistCount : 0,
    };
  } catch {
    return { auditsCount: 0, tokensSavedTotal: 0, waitlistCount: 0 };
  }
}

function writeLocalFallback(stats: GlobalStats): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchGlobalStats(): Promise<GlobalStats> {
  try {
    const res = await fetch("/api/stats", { method: "GET" });
    if (!res.ok) throw new Error("Stats endpoint unavailable");
    const data = (await res.json()) as Partial<GlobalStats>;
    const normalized = {
      auditsCount: Number(data.auditsCount ?? 0),
      tokensSavedTotal: Number(data.tokensSavedTotal ?? 0),
      waitlistCount: Number(data.waitlistCount ?? 0),
    };
    writeLocalFallback(normalized);
    return normalized;
  } catch {
    return readLocalFallback();
  }
}

export async function recordAuditStat(tokensSaved: number): Promise<GlobalStats> {
  const safeTokens = Math.max(0, Math.min(500_000, Math.round(tokensSaved)));
  try {
    const res = await fetch("/api/stats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tokensSaved: safeTokens }),
    });
    if (!res.ok) throw new Error("Stats POST unavailable");
    const data = (await res.json()) as Partial<GlobalStats>;
    const normalized = {
      auditsCount: Number(data.auditsCount ?? 0),
      tokensSavedTotal: Number(data.tokensSavedTotal ?? 0),
      waitlistCount: Number(data.waitlistCount ?? 0),
    };
    writeLocalFallback(normalized);
    return normalized;
  } catch {
    const cur = readLocalFallback();
    const updated = {
      ...cur,
      auditsCount: cur.auditsCount + 1,
      tokensSavedTotal: cur.tokensSavedTotal + safeTokens,
    };
    writeLocalFallback(updated);
    return updated;
  }
}

export interface WaitlistSubmitResult {
  ok: boolean;
  status: "created" | "already_registered" | "local_saved" | "invalid";
}

export async function submitWaitlist(payload: {
  email: string;
  tool: string;
  lang: "en" | "ko";
  grade?: string;
}): Promise<WaitlistSubmitResult> {
  const email = payload.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, status: "invalid" };
  }

  try {
    const res = await fetch("/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        tool: payload.tool,
        lang: payload.lang,
        grade: payload.grade,
      }),
    });
    if (!res.ok) throw new Error("Waitlist API error");
    const data = (await res.json()) as { status?: string };
    return {
      ok: true,
      status:
        data.status === "already_registered" ? "already_registered" : "created",
    };
  } catch {
    // Graceful local-dev fallback when running pure `next dev` without Wrangler Worker
    if (typeof window !== "undefined") {
      try {
        const key = "leakmeter_local_waitlist_v1";
        const list = JSON.parse(
          window.localStorage.getItem(key) ?? "[]",
        ) as string[];
        if (list.includes(email)) {
          return { ok: true, status: "already_registered" };
        }
        list.push(email);
        window.localStorage.setItem(key, JSON.stringify(list));
      } catch {
        // ignore
      }
    }
    return { ok: true, status: "local_saved" };
  }
}
