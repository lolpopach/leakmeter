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
