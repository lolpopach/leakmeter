import { CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, computeTurnActualCostUsd, resolveModelRate, resolveProviderBillingProfile } from "./pricing.mjs";

// No Node imports in this file: the Claude Code panel (hooks/register.tsx) runs it too.

const MIN_TOKENS = 5_000; // smaller rewrites are normal

export const contextOf = (t) => t.uncachedInput + t.cacheRead + t.cacheWrite;
export const isAnthropic = (t) => (t.provider ?? "anthropic") === "anthropic";

/** Price of writing to the cache, relative to normal input. */
export function writeMultOf(t) {
  if (isAnthropic(t)) return t.eph1h > t.eph5m ? CACHE_WRITE_1H_MULT : CACHE_WRITE_5M_MULT;
  return resolveProviderBillingProfile(t.provider, t.model, { nowMs: t.ts }).defaultWriteMult ?? 1;
}

export function costUsd(t, model = t.model) {
  if (!isAnthropic(t)) {
    const rate = resolveModelRate(model, contextOf(t));
    const input = t.uncachedInput + t.cacheRead * rate.cacheReadMult + t.cacheWrite * writeMultOf(t);
    return (input * rate.inputPerM + t.output * rate.outputPerM) / 1e6;
  }
  return computeTurnActualCostUsd(
    {
      inputTokens: t.uncachedInput,
      cacheReadTokens: t.cacheRead,
      cacheCreationTokens: t.cacheWrite,
      eph5m: t.eph5m,
      eph1h: t.eph1h,
      outputTokens: t.output,
    },
    resolveModelRate(model, contextOf(t)),
  );
}

/**
 * What one request paid on top because the text of the request before it had dropped out of the cache.
 * Null when nothing was wasted: new text, or a conversation that was cut (/compact, a rewind), has to be paid for.
 * `reason` is "break" (longer than the cache lives), "model" (another model) or "changed" (anything else).
 */
export function wasteOf(prev, t) {
  const cached = prev.cacheRead + prev.cacheWrite + (prev.cacheWrite > 0 || t.cacheWrite > 0 ? 0 : prev.uncachedInput);
  if (contextOf(t) < contextOf(prev) * 0.6 || t.cacheRead >= cached * 0.5) return null;
  const lost = Math.min(cached - t.cacheRead, t.cacheWrite > 0 ? t.cacheWrite : t.uncachedInput);
  if (lost < MIN_TOKENS) return null;
  const rate = resolveModelRate(t.model, contextOf(t));
  const paid = t.cacheWrite > 0 ? writeMultOf(t) : 1;
  const lives = prev.eph1h > prev.eph5m ? 3_600_000 : 300_000;
  return {
    usd: (lost * rate.inputPerM * (paid - rate.cacheReadMult)) / 1e6,
    reason: resolveModelRate(prev.model, 0).label !== resolveModelRate(t.model, 0).label ? "model" : t.ts - prev.ts > lives ? "break" : "changed",
  };
}
