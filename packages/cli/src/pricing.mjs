// Official Anthropic pricing & prompt caching documentation:
// - https://platform.claude.com/docs/en/about-claude/pricing
// - https://platform.claude.com/docs/en/build-with-claude/prompt-caching
// Official OpenAI pricing & prompt caching documentation (verified 2026-12-19):
// - https://developers.openai.com/api/docs/pricing
// - https://developers.openai.com/api/docs/guides/prompt-caching
// Official Google Gemini pricing & context caching documentation (verified 2026-12-19):
// - https://aistudio.google.com/docs/pricing
// - https://aistudio.google.com/docs/caching
// Official xAI (Grok) pricing documentation (verified 2026-12-19):
// - https://docs.grok.com/developers/pricing

export const ANTHROPIC_PRICING_SOURCE_URL =
  "https://platform.claude.com/docs/en/about-claude/pricing";
export const PROMPT_CACHING_SOURCE_URL =
  "https://platform.claude.com/docs/en/build-with-claude/prompt-caching";
export const OPENAI_PRICING_SOURCE_URL =
  "https://developers.openai.com/api/docs/pricing";
export const OPENAI_CACHING_SOURCE_URL =
  "https://developers.openai.com/api/docs/guides/prompt-caching";
export const GEMINI_PRICING_SOURCE_URL =
  "https://aistudio.google.com/docs/pricing";
export const GEMINI_CACHING_SOURCE_URL =
  "https://aistudio.google.com/docs/caching";
export const XAI_PRICING_SOURCE_URL =
  "https://docs.grok.com/developers/pricing";

export const CACHE_WRITE_5M_MULT = 1.25;
export const CACHE_WRITE_1H_MULT = 2.0;
export const OPENAI_CACHE_WRITE_30M_MULT = 1.25;
export const OPENAI_CACHE_WRITE_12H_MULT = 2.5;
export const GEMINI_4_CACHE_WRITE_MULT = 1.25;
// Per https://aistudio.google.com/docs/caching#gemini-4-caching-pricing-changes:
// "Starting January 12, 2027, cache writes on all Gemini 4 models cost 1.25x your service tier's base input rate."
export const GEMINI_4_WRITE_SURCHARGE_START_MS = Date.parse(
  "2027-01-12T00:00:00Z",
);

export function normalizeProviderName(provider, modelName = "") {
  const p = String(provider || "").toLowerCase().trim();
  const m = String(modelName || "").toLowerCase().trim();
  if (p.includes("anthropic") || p.includes("claude")) return "anthropic";
  if (p.includes("openai") || p.includes("codex")) return "openai";
  if (p.includes("google") || p.includes("gemini") || p.includes("vertex")) {
    return "google";
  }
  if (p.includes("xai") || p.includes("grok")) return "xai";

  if (
    m.includes("claude") ||
    m.includes("opus") ||
    m.includes("sonnet") ||
    m.includes("haiku") ||
    m.includes("fable") ||
    m.includes("mythos")
  ) {
    return "anthropic";
  }
  if (m.includes("gpt") || m.includes("codex") || /^o[134](?:[-.]|$)/.test(m)) {
    return "openai";
  }
  if (m.includes("gemini")) return "google";
  if (m.includes("grok")) return "xai";
  return p || "unknown";
}

function isOpenAiGpt56OrLater(lower) {
  return (
    /\bgpt[-_.\s]?5[._-][6-9]/.test(lower) || /\bgpt[-_.\s]?[6-9]\b/.test(lower) || /\bgpt[-_.\s]?[6-9][._-]/.test(lower)
  );
}

/**
 * Resolve provider cache billing & TTL eviction characteristics.
 * Verified against official provider docs (2026-12-19).
 *
 * writeSurchargeMode:
 *   - "surcharge": Provider bills cache writes at a multiplier > 1.0x (not additive).
 *   - "none": Provider explicitly documents no cache-write surcharge ("N/A (할증 없음)").
 *   - "unknown": Provider docs do not clearly state write surcharge policy ("미확인").
 *
 * cacheTtlMode:
 *   - "guaranteed": Minimum TTL window documented (e.g. Anthropic 5m/1h, OpenAI 5.6+ 30m/12h, Gemini 4 from 2027-01-12).
 *   - "best-effort": Server may evict entries early based on capacity/routing (never assert "TTL 만료").
 *   - "unknown": Unknown TTL guarantee.
 */
export function resolveProviderBillingProfile(
  provider,
  modelName = "",
  options = {},
) {
  const nowMs = options.nowMs ?? Date.now();
  const prov = normalizeProviderName(provider, modelName);
  const lower = String(modelName || "").toLowerCase();

  if (prov === "anthropic") {
    return {
      provider: "anthropic",
      writeSurchargeMode: "surcharge",
      cacheTtlMode: "guaranteed",
      defaultWriteMult: CACHE_WRITE_5M_MULT,
      longWriteMult: CACHE_WRITE_1H_MULT,
      defaultTtlLabel: "5m",
      longTtlLabel: "1h",
      sourceUrl: PROMPT_CACHING_SOURCE_URL,
      noteKo: "Anthropic 공식: 쓰기 5m 1.25x / 1h 2.0x (보장 TTL)",
      noteEn: "Anthropic official: write 5m 1.25x / 1h 2.0x (guaranteed TTL)",
    };
  }

  if (prov === "openai") {
    if (isOpenAiGpt56OrLater(lower)) {
      return {
        provider: "openai",
        writeSurchargeMode: "surcharge",
        cacheTtlMode: "guaranteed",
        defaultWriteMult: OPENAI_CACHE_WRITE_30M_MULT,
        longWriteMult: OPENAI_CACHE_WRITE_12H_MULT,
        defaultTtlLabel: "30m",
        longTtlLabel: "12h",
        sourceUrl: OPENAI_CACHING_SOURCE_URL,
        noteKo:
          "OpenAI GPT-5.6+/6+: 쓰기 30m 1.25x / 12h 2.5x (가산 아님, 최소 보존 TTL)",
        noteEn:
          "OpenAI GPT-5.6+/6+: write 30m 1.25x / 12h 2.5x (total rate, min TTL)",
      };
    }
    return {
      provider: "openai",
      writeSurchargeMode: "none",
      cacheTtlMode: "best-effort",
      defaultWriteMult: 1.0,
      longWriteMult: 1.0,
      defaultTtlLabel: "in_memory (5-10m~1h)",
      longTtlLabel: "24h (~30m~24h)",
      sourceUrl: OPENAI_CACHING_SOURCE_URL,
      noteKo:
        "OpenAI GPT-5.5 이하: 추가 캐시 쓰기 할증 없음 · 캐시 보존 best-effort",
      noteEn:
        "OpenAI GPT-5.5 and earlier: no additional cache-write charge · best-effort retention",
    };
  }

  if (prov === "google") {
    const isGemini4 = /\bgemini[-_.\s]?4(?:\b|[-_.\s])/.test(lower);
    if (isGemini4) {
      const surchargeActive = nowMs >= GEMINI_4_WRITE_SURCHARGE_START_MS;
      return {
        provider: "google",
        writeSurchargeMode: surchargeActive ? "surcharge" : "none",
        cacheTtlMode: surchargeActive ? "guaranteed" : "best-effort",
        defaultWriteMult: surchargeActive ? GEMINI_4_CACHE_WRITE_MULT : 1.0,
        longWriteMult: surchargeActive ? GEMINI_4_CACHE_WRITE_MULT : 1.0,
        defaultTtlLabel: surchargeActive ? "5m" : "RAM up to 24h (best-effort)",
        longTtlLabel: null,
        sourceUrl: GEMINI_CACHING_SOURCE_URL,
        noteKo: surchargeActive
          ? "Gemini 4 (2027-01-12 이후): 쓰기 1.25x · 최소 5m TTL · 읽기 0.05x"
          : "Gemini 4: 현재(2027-01-12 이전) 쓰기 할증 없음 · best-effort (2027-01-12부터 1.25x·5m TTL 예정)",
        noteEn: surchargeActive
          ? "Gemini 4 (from 2027-01-12): 1.25x write · min 5m TTL · 0.05x read"
          : "Gemini 4: no write surcharge before 2027-01-12 · best-effort (1.25x & 5m TTL from 2027-01-12)",
      };
    }
    return {
      provider: "google",
      writeSurchargeMode: "none",
      cacheTtlMode: "best-effort",
      defaultWriteMult: 1.0,
      longWriteMult: 1.0,
      defaultTtlLabel: "RAM best-effort",
      longTtlLabel: null,
      sourceUrl: GEMINI_CACHING_SOURCE_URL,
      noteKo:
        "Gemini 3/2.5 암시적 캐시: 쓰기 할증 없음 · RAM best-effort (명시적 캐시는 별도 시간당 저장료)",
      noteEn:
        "Gemini 3/2.5 implicit cache: no write surcharge · RAM best-effort (explicit cache bills hourly storage)",
    };
  }

  if (prov === "xai") {
    return {
      provider: "xai",
      writeSurchargeMode: "unknown",
      cacheTtlMode: "best-effort",
      defaultWriteMult: null,
      longWriteMult: null,
      defaultTtlLabel: null,
      longTtlLabel: null,
      sourceUrl: XAI_PRICING_SOURCE_URL,
      noteKo: "xAI (Grok): 공식 가격 문서에 캐시 쓰기 할증/TTL 보장 미명시 (미확인)",
      noteEn: "xAI (Grok): cache-write surcharge & TTL guarantee not stated in pricing docs (unverified)",
    };
  }

  return {
    provider: prov,
    writeSurchargeMode: "unknown",
    cacheTtlMode: "unknown",
    defaultWriteMult: null,
    longWriteMult: null,
    defaultTtlLabel: null,
    longTtlLabel: null,
    sourceUrl: null,
    noteKo: "제공사 캐시 쓰기 할증 정책 미확인",
    noteEn: "Provider cache-write surcharge policy unverified",
  };
}

/**
 * Resolve per-1M-token USD rates and prompt-cache multipliers for a model ID.
 * Verified against official pricing docs fetched 2026-12-19:
 *   - Anthropic: platform.claude.com/docs/en/about-claude/pricing
 *   - OpenAI:    developers.openai.com/api/docs/pricing
 *   - Google:    aistudio.google.com/docs/pricing
 *   - xAI:       docs.grok.com/developers/pricing
 * Any model not directly confirmed in its official table is marked verified: false ("미확인").
 */
export function resolveModelRate(modelName, totalTurnInputTokens = 0) {
  const lower = String(modelName || "sonnet").toLowerCase();

  if (lower.includes("fable") || lower.includes("mythos")) {
    const family = lower.includes("mythos") ? "Mythos" : "Fable";
    if (/5[._-]2/.test(lower)) {
      return {
        label: `Claude ${family} 5.2`,
        inputPerM: 8.0,
        outputPerM: 40.0,
        cacheReadMult: 0.025,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/5[._-]1/.test(lower)) {
      return {
        label: `Claude ${family} 5.1`,
        inputPerM: 10.0,
        outputPerM: 50.0,
        cacheReadMult: 0.025,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    return {
      label: `Claude ${family} 5`,
      inputPerM: 10.0,
      outputPerM: 50.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }

  if (lower.includes("opus")) {
    if (/opus[-_.\s]?5[._-][56]/.test(lower)) {
      return {
        label: /5[._-]6/.test(lower) ? "Claude Opus 5.6" : "Claude Opus 5.5",
        inputPerM: 4.0,
        outputPerM: 20.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?5(?![._-][56])/.test(lower)) {
      return {
        label: "Claude Opus 5",
        inputPerM: 5.0,
        outputPerM: 25.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?4[._-][5-8]\b/.test(lower)) {
      return {
        label: "Claude Opus 4.5-4.8",
        inputPerM: 5.0,
        outputPerM: 25.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?4(?:[._-]1)?(?=$|[^0-9]|[._-]\d{8})/.test(lower)) {
      return {
        label: "Claude Opus 4/4.1",
        inputPerM: 15.0,
        outputPerM: 75.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?3/.test(lower)) {
      return {
        label: "Claude 3.x (미확인)",
        inputPerM: 15.0,
        outputPerM: 75.0,
        cacheReadMult: 0.1,
        verified: false,
        sourceUrl: null,
      };
    }
    return {
      label: "Claude Opus (버전 미지정 · 미확인)",
      inputPerM: 4.0,
      outputPerM: 20.0,
      cacheReadMult: 0.05,
      verified: false,
      sourceUrl: null,
    };
  }

  if (lower.includes("haiku")) {
    const isV4 = /\bhaiku[-_.\s]?4/.test(lower);
    if (isV4) {
      return {
        label: "Claude Haiku 4.5",
        inputPerM: 1.0,
        outputPerM: 5.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/haiku[-_.\s]?5[._-]5/.test(lower)) {
      const cliff = totalTurnInputTokens > 100_000;
      // Footnote 2 in Anthropic official pricing: only Opus 5.5 & Sonnet 5.5 use 0.05x; Haiku 5.5 uses 0.1x.
      return {
        label: "Claude Haiku 5.5",
        inputPerM: cliff ? 0.5 : 0.1,
        outputPerM: cliff ? 2.5 : 0.5,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/haiku[-_.\s]?3/.test(lower)) {
      return {
        label: "Claude 3.x (미확인)",
        inputPerM: 0.8,
        outputPerM: 4.0,
        cacheReadMult: 0.1,
        verified: false,
        sourceUrl: null,
      };
    }
    return {
      label: "Claude Haiku (버전 미지정 · 미확인)",
      inputPerM: 0.1,
      outputPerM: 0.5,
      cacheReadMult: 0.1,
      verified: false,
      sourceUrl: null,
    };
  }

  if (lower.includes("gpt") || lower.includes("codex")) {
    const isLongOpenAi = totalTurnInputTokens > 272_000;
    // Verified 2026-12-19 from https://developers.openai.com/api/docs/pricing
    if (/gpt[-_.\s]?6[._-]3[-_.\s]?astra/.test(lower)) {
      return {
        label: "GPT-6.3 Astra",
        inputPerM: isLongOpenAi ? 16.0 : 8.0,
        outputPerM: isLongOpenAi ? 60.0 : 40.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[._-]2[-_.\s]?astra/.test(lower)) {
      return {
        label: "GPT-6.2 Astra",
        inputPerM: isLongOpenAi ? 16.0 : 8.0,
        outputPerM: isLongOpenAi ? 60.0 : 40.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[._-]2[-_.\s]?sol/.test(lower)) {
      return {
        label: "GPT-6.2 Sol",
        inputPerM: isLongOpenAi ? 4.0 : 2.0,
        outputPerM: isLongOpenAi ? 15.0 : 10.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[._-]1[-_.\s]?sol/.test(lower)) {
      return {
        label: "GPT-6.1 Sol",
        inputPerM: isLongOpenAi ? 4.0 : 2.0,
        outputPerM: isLongOpenAi ? 15.0 : 10.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[._-]1[-_.\s]?terra/.test(lower)) {
      return {
        label: "GPT-6.1 Terra",
        inputPerM: isLongOpenAi ? 2.0 : 1.0,
        outputPerM: isLongOpenAi ? 7.5 : 5.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[-_.\s]?astra/.test(lower)) {
      return {
        label: "GPT-6 Astra",
        inputPerM: isLongOpenAi ? 20.0 : 10.0,
        outputPerM: isLongOpenAi ? 75.0 : 50.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[-_.\s]?sol/.test(lower)) {
      return {
        label: "GPT-6 Sol",
        inputPerM: isLongOpenAi ? 4.0 : 2.0,
        outputPerM: isLongOpenAi ? 15.0 : 10.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?6[-_.\s]?luna/.test(lower)) {
      return {
        label: "GPT-6 Luna",
        inputPerM: isLongOpenAi ? 0.2 : 0.1,
        outputPerM: isLongOpenAi ? 0.75 : 0.5,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]6[-_.\s]?sol/.test(lower)) {
      return {
        label: "GPT-5.6 Sol",
        inputPerM: isLongOpenAi ? 10.0 : 5.0,
        outputPerM: isLongOpenAi ? 45.0 : 30.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]6[-_.\s]?terra/.test(lower)) {
      return {
        label: "GPT-5.6 Terra",
        inputPerM: isLongOpenAi ? 4.0 : 2.0,
        outputPerM: isLongOpenAi ? 18.0 : 12.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]6[-_.\s]?luna/.test(lower)) {
      return {
        label: "GPT-5.6 Luna",
        inputPerM: isLongOpenAi ? 0.4 : 0.2,
        outputPerM: isLongOpenAi ? 1.8 : 1.2,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]5(?![-_.\s]?pro)/.test(lower)) {
      return {
        label: "GPT-5.5",
        inputPerM: isLongOpenAi ? 10.0 : 5.0,
        outputPerM: isLongOpenAi ? 45.0 : 30.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]4[-_.\s]?mini/.test(lower)) {
      return {
        label: "GPT-5.4 Mini",
        inputPerM: 0.75,
        outputPerM: 4.5,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]4[-_.\s]?nano/.test(lower)) {
      return {
        label: "GPT-5.4 Nano",
        inputPerM: 0.2,
        outputPerM: 1.25,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]4(?![-_.\s]?(?:pro|mini|nano))/.test(lower)) {
      return {
        label: "GPT-5.4",
        inputPerM: isLongOpenAi ? 5.0 : 2.5,
        outputPerM: isLongOpenAi ? 22.5 : 15.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]3[-_.\s]?codex/.test(lower)) {
      return {
        label: "GPT-5.3 Codex",
        inputPerM: 1.75,
        outputPerM: 14.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]2(?![-_.\s]?(?:pro|codex))/.test(lower)) {
      return {
        label: "GPT-5.2",
        inputPerM: 1.75,
        outputPerM: 14.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?5[._-]1(?![-_.\s]?codex)/.test(lower)) {
      return {
        label: "GPT-5.1",
        inputPerM: 1.25,
        outputPerM: 10.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?4[._-]1[-_.\s]?mini/.test(lower)) {
      return {
        label: "GPT-4.1 Mini",
        inputPerM: 0.4,
        outputPerM: 1.6,
        cacheReadMult: 0.25,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?4[._-]1\b/.test(lower)) {
      return {
        label: "GPT-4.1",
        inputPerM: 2.0,
        outputPerM: 8.0,
        cacheReadMult: 0.25,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?4o[-_.\s]?mini/.test(lower)) {
      return {
        label: "GPT-4o Mini",
        inputPerM: 0.15,
        outputPerM: 0.6,
        cacheReadMult: 0.5,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    if (/gpt[-_.\s]?4o\b/.test(lower)) {
      return {
        label: "GPT-4o",
        inputPerM: 2.5,
        outputPerM: 10.0,
        cacheReadMult: 0.5,
        verified: true,
        sourceUrl: OPENAI_PRICING_SOURCE_URL,
      };
    }
    // Unlisted legacy/codex IDs (e.g. gpt-5-codex, gpt-5.2-codex) stay marked verified: false
    return {
      label: modelName ? `${modelName} (미확인)` : "Codex / GPT-5 (미확인)",
      inputPerM: 2.5,
      outputPerM: 12.5,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }

  if (lower.includes("gemini")) {
    // Verified 2026-12-19 from https://aistudio.google.com/docs/pricing
    if (/gemini[-_.\s]?4[-_.\s]?carbon/.test(lower)) {
      return {
        label: "Gemini 4 Carbon",
        inputPerM: 4.0,
        outputPerM: 20.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    if (/gemini[-_.\s]?4[-_.\s]?neon/.test(lower)) {
      return {
        label: "Gemini 4 Neon",
        inputPerM: 3.0,
        outputPerM: 15.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    if (/gemini[-_.\s]?4[-_.\s]?hydrogen/.test(lower)) {
      return {
        label: "Gemini 4 Hydrogen",
        inputPerM: 1.5,
        outputPerM: 7.5,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    if (/gemini[-_.\s]?3[._-][68][-_.\s]?flash/.test(lower)) {
      // Official note: $0.75/$3.75/cached $0.075 through Dec 31, 2026 ($1.50/$7.50/$0.15 starting Jan 1, 2027)
      return {
        label: /3[._-]8/.test(lower) ? "Gemini 3.8 Flash" : "Gemini 3.6 Flash",
        inputPerM: 0.75,
        outputPerM: 3.75,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    if (/gemini[-_.\s]?3[._-]1[-_.\s]?pro[-_.\s]?preview/.test(lower)) {
      const isLong = totalTurnInputTokens > 200_000;
      return {
        label: "Gemini 3.1 Pro Preview",
        inputPerM: isLong ? 4.0 : 2.0,
        outputPerM: isLong ? 18.0 : 12.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    if (/gemini[-_.\s]?2[._-]5[-_.\s]?flash[-_.\s]?lite/.test(lower)) {
      return {
        label: "Gemini 2.5 Flash-Lite",
        inputPerM: 0.1,
        outputPerM: 0.4,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: GEMINI_PRICING_SOURCE_URL,
      };
    }
    // Unlisted models (e.g. gemini-2.5-pro, gemini-3-pro-preview, gemini-pro) stay verified: false
    return {
      label: modelName ? `${modelName} (미확인)` : "Gemini (미확인)",
      inputPerM: 1.25,
      outputPerM: 10.0,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }

  if (lower.includes("grok")) {
    const isLong = totalTurnInputTokens >= 200_000;
    // Verified 2026-12-19 from https://docs.grok.com/developers/pricing
    if (/grok[-_.\s]?4[._-][67]/.test(lower)) {
      return {
        label: /4[._-]7/.test(lower) ? "Grok 4.7" : "Grok 4.6",
        inputPerM: isLong ? 4.0 : 2.0,
        outputPerM: isLong ? 12.0 : 6.0,
        cacheReadMult: 0.25,
        verified: true,
        sourceUrl: XAI_PRICING_SOURCE_URL,
      };
    }
    if (/grok[-_.\s]?4[._-]5/.test(lower)) {
      return {
        label: "Grok 4.5",
        inputPerM: isLong ? 4.0 : 2.0,
        outputPerM: isLong ? 12.0 : 6.0,
        cacheReadMult: 0.15,
        verified: true,
        sourceUrl: XAI_PRICING_SOURCE_URL,
      };
    }
    if (/grok[-_.\s]?4[._-](?:3|20)/.test(lower)) {
      return {
        label: /4[._-]3/.test(lower) ? "Grok 4.3" : "Grok 4.20",
        inputPerM: isLong ? 2.5 : 1.25,
        outputPerM: isLong ? 5.0 : 2.5,
        cacheReadMult: 0.16,
        verified: true,
        sourceUrl: XAI_PRICING_SOURCE_URL,
      };
    }
    return {
      label: modelName ? `${modelName} (미확인)` : "Grok (미확인)",
      inputPerM: 2.0,
      outputPerM: 6.0,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }

  if (/claude[-_.\s]?3(?:[._-][57])?/.test(lower) || /\b3[._-][57]\b/.test(lower)) {
    return {
      label: "Claude 3.x (미확인)",
      inputPerM: 3.0,
      outputPerM: 15.0,
      cacheReadMult: 0.1,
      verified: false,
      sourceUrl: null,
    };
  }

  if (/sonnet[-_.\s]?5[._-][56]/.test(lower)) {
    return {
      label: /5[._-]6/.test(lower) ? "Claude Sonnet 5.6" : "Claude Sonnet 5.5",
      inputPerM: 2.0,
      outputPerM: 10.0,
      cacheReadMult: 0.05,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (/sonnet[-_.\s]?5(?![._-][56])/.test(lower)) {
    return {
      label: "Claude Sonnet 5",
      inputPerM: 2.0,
      outputPerM: 10.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (/\bsonnet[-_.\s]?4/.test(lower)) {
    return {
      label: "Claude Sonnet 4.x",
      inputPerM: 3.0,
      outputPerM: 15.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }

  return {
    label: modelName
      ? `${modelName} (미확인 · Sonnet 5.5 기준 추정)`
      : "미확인 모델 (Sonnet 5.5 기준 추정)",
    inputPerM: 2.0,
    outputPerM: 10.0,
    cacheReadMult: 0.05,
    verified: false,
    sourceUrl: null,
  };
}

export function computeTurnActualCostUsd(t, rate) {
  const accounted = t.eph5m + t.eph1h;
  const fallback5m = Math.max(0, t.cacheCreationTokens - accounted);
  const tokens5m = t.eph5m + fallback5m;
  const writeCost =
    (tokens5m * rate.inputPerM * CACHE_WRITE_5M_MULT +
      t.eph1h * rate.inputPerM * CACHE_WRITE_1H_MULT) /
    1_000_000;
  const regularCost =
    (t.inputTokens * rate.inputPerM +
      t.cacheReadTokens * rate.inputPerM * rate.cacheReadMult +
      t.outputTokens * rate.outputPerM) /
    1_000_000;
  return regularCost + writeCost;
}

export function computeCacheWriteSurchargeUsd(t, rate) {
  const accounted = t.eph5m + t.eph1h;
  const fallback5m = Math.max(0, t.cacheCreationTokens - accounted);
  const tokens5m = t.eph5m + fallback5m;
  const surcharge5m =
    (tokens5m * rate.inputPerM * (CACHE_WRITE_5M_MULT - rate.cacheReadMult)) /
    1_000_000;
  const surcharge1h =
    (t.eph1h * rate.inputPerM * (CACHE_WRITE_1H_MULT - rate.cacheReadMult)) /
    1_000_000;
  return surcharge5m + surcharge1h;
}

/**
 * Layer 1 metric ("Missed Savings"):
 * Repeatable input tokens processed without a cache hit that missed the cached-read discount.
 * Returns null if the model's pricing rate is unverified so we never emit fabricated dollars.
 */
export function computeMissedSavingsUsd(missedTokens, rate) {
  if (!rate || !rate.verified) return null;
  const tokens = Math.max(0, Number(missedTokens) || 0);
  if (tokens === 0) return 0;
  const discountPerToken = Math.max(0, 1 - rate.cacheReadMult);
  return (tokens * rate.inputPerM * discountPerToken) / 1_000_000;
}

/**
 * Layer 2 metric ("Write Surcharge"):
 * Incremental fee ABOVE regular 1.0x uncached input ONLY when the provider/model charges >1.0x for cache writes.
 * Note: For Anthropic, Missed Savings (1 - readMult) + Write Surcharge (writeMult - 1) === (writeMult - readMult).
 */
export function computeLayerWriteSurchargeUsd(turn, rate, billing) {
  if (!billing || billing.writeSurchargeMode === "unknown") {
    return { status: "unknown", usd: null };
  }
  if (billing.writeSurchargeMode === "none") {
    return { status: "na", usd: 0 };
  }
  if (!rate || !rate.verified) {
    return { status: "unknown", usd: null };
  }

  const totalWrite = Math.max(
    0,
    Number(turn.cacheWrite ?? turn.cacheCreationTokens ?? 0) || 0,
  );
  if (totalWrite === 0) {
    return { status: "surcharge", usd: 0 };
  }

  if (billing.provider === "anthropic") {
    const eph5m = Math.max(0, Number(turn.eph5m ?? 0) || 0);
    const eph1h = Math.max(0, Number(turn.eph1h ?? 0) || 0);
    const accounted = eph5m + eph1h;
    const fallback5m = Math.max(0, totalWrite - accounted);
    const t5m = eph5m + fallback5m;
    const s5m = (t5m * rate.inputPerM * (CACHE_WRITE_5M_MULT - 1.0)) / 1_000_000;
    const s1h = (eph1h * rate.inputPerM * (CACHE_WRITE_1H_MULT - 1.0)) / 1_000_000;
    return { status: "surcharge", usd: s5m + s1h };
  }

  const mult =
    turn.cacheWriteTtl === "12h" || turn.cacheWriteTtl === "1h"
      ? (billing.longWriteMult ?? billing.defaultWriteMult ?? 1.0)
      : (billing.defaultWriteMult ?? 1.0);
  const extra = Math.max(0, mult - 1.0);
  return {
    status: "surcharge",
    usd: (totalWrite * rate.inputPerM * extra) / 1_000_000,
  };
}
