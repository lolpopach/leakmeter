// Official Anthropic pricing & prompt caching documentation:
// - https://platform.claude.com/docs/en/about-claude/pricing
// - https://platform.claude.com/docs/en/build-with-claude/prompt-caching

export const ANTHROPIC_PRICING_SOURCE_URL =
  "https://platform.claude.com/docs/en/about-claude/pricing";
export const PROMPT_CACHING_SOURCE_URL =
  "https://platform.claude.com/docs/en/build-with-claude/prompt-caching";

export const CACHE_WRITE_5M_MULT = 1.25;
export const CACHE_WRITE_1H_MULT = 2.0;

/**
 * Resolve per-1M-token USD rates and prompt-cache multipliers for a model ID.
 * Verified against Anthropic official pricing docs; non-Anthropic entries are marked verified: false ("미확인").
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
    if (/opus[-_.\s]?5[._-]5/.test(lower)) {
      return {
        label: "Claude Opus 5.5",
        inputPerM: 4.0,
        outputPerM: 20.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?5(?![._-]5)/.test(lower)) {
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
    // 미확인: Anthropic 공식 문서 범위 외 (추정치, 미확인)
    return {
      label: "Codex / GPT-5 (미확인)",
      inputPerM: 2.5,
      outputPerM: 12.5,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }

  if (lower.includes("gemini")) {
    // 미확인: Anthropic 공식 문서 범위 외 (추정치, 미확인)
    return {
      label: "Gemini (미확인)",
      inputPerM: 1.25,
      outputPerM: 10.0,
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

  if (/sonnet[-_.\s]?5[._-]5/.test(lower)) {
    return {
      label: "Claude Sonnet 5.5",
      inputPerM: 2.0,
      outputPerM: 10.0,
      cacheReadMult: 0.05,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (/sonnet[-_.\s]?5(?![._-]5)/.test(lower)) {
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
