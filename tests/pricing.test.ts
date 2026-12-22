import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_PRICING_SOURCE_URL,
  CACHE_WRITE_1H_MULT,
  CACHE_WRITE_5M_MULT,
  GEMINI_4_WRITE_SURCHARGE_START_MS,
  GEMINI_PRICING_SOURCE_URL,
  OPENAI_PRICING_SOURCE_URL,
  XAI_PRICING_SOURCE_URL,
  resolveModelRate,
  resolveProviderBillingProfile,
} from "../packages/cli/src/pricing.mjs";
import {
  CACHE_WRITE_1H_MULTIPLIER,
  CACHE_WRITE_5M_MULTIPLIER,
  getModelPricing,
} from "@/lib/engine/pricing";
import { resolveJsonlModelRate } from "@/lib/engine/sessionAudit";

describe("Anthropic official pricing & cache multiplier verification", () => {
  it("matches official Anthropic cache write multipliers (5m = 1.25x, 1h = 2.0x)", () => {
    expect(CACHE_WRITE_5M_MULT).toBe(1.25);
    expect(CACHE_WRITE_1H_MULT).toBe(2.0);
    expect(CACHE_WRITE_5M_MULTIPLIER).toBe(1.25);
    expect(CACHE_WRITE_1H_MULTIPLIER).toBe(2.0);
  });

  it("aligns CLI and web engine model rates with official Anthropic docs (including Haiku 5.5 0.1x fix)", () => {
    const cases: Array<[string, number, number, number, number]> = [
      ["claude-opus-5-5", 0, 4.0, 20.0, 0.05],
      ["claude-opus-5-6", 0, 4.0, 20.0, 0.05],
      ["claude-opus-5", 0, 5.0, 25.0, 0.1],
      ["claude-opus-4-6", 0, 5.0, 25.0, 0.1],
      ["claude-opus-4-1-20250805", 0, 15.0, 75.0, 0.1],
      ["claude-sonnet-5-5", 0, 2.0, 10.0, 0.05],
      ["claude-sonnet-5-6", 0, 2.0, 10.0, 0.05],
      ["claude-sonnet-5", 0, 2.0, 10.0, 0.1],
      ["claude-sonnet-4-6", 0, 3.0, 15.0, 0.1],
      ["claude-haiku-5-5", 50_000, 0.1, 0.5, 0.1],
      ["claude-haiku-5-5", 150_000, 0.5, 2.5, 0.1],
      ["claude-haiku-4-5", 0, 1.0, 5.0, 0.1],
      ["claude-fable-5-2", 0, 8.0, 40.0, 0.025],
      ["claude-mythos-5-1", 0, 10.0, 50.0, 0.025],
    ];

    for (const [model, tok, inRate, outRate, hitMult] of cases) {
      const cli = resolveModelRate(model, tok);
      const web = resolveJsonlModelRate(model, tok);
      expect(cli.inputPerM).toBe(inRate);
      expect(cli.outputPerM).toBe(outRate);
      expect(cli.cacheReadMult).toBe(hitMult);
      expect(cli.verified).toBe(true);
      expect(cli.sourceUrl).toBe(ANTHROPIC_PRICING_SOURCE_URL);

      expect(web.inputPerM).toBe(inRate);
      expect(web.outputPerM).toBe(outRate);
      expect(web.cacheReadMult).toBe(hitMult);
    }
  });

  it("marks non-Anthropic, legacy, and unrecognized fallback rates as unverified (미확인)", () => {
    expect(getModelPricing("claude-haiku-5.5").cachedReadMultiplier).toBe(0.1);
    expect(getModelPricing("claude-sonnet-5.5").cachedReadMultiplier).toBe(0.05);
    expect(getModelPricing("claude-opus-5.5").cachedReadMultiplier).toBe(0.05);
    expect(getModelPricing("gpt-5-codex").verified).toBe(false);
    expect(getModelPricing("gemini-pro").verified).toBe(false);

    for (const unverifiedModel of [
      "gpt-5-codex",
      "gemini-2.5-pro",
      "claude-3-5-sonnet-20241022",
      "unknown-model-x",
      "opus",
      "haiku",
    ]) {
      const cli = resolveModelRate(unverifiedModel, 1000);
      const web = resolveJsonlModelRate(unverifiedModel, 1000);
      expect(cli.verified).toBe(false);
      expect(cli.sourceUrl).toBeNull();
      expect(cli.label).toContain("미확인");
      expect(web.verified).toBe(false);
      expect(web.sourceUrl).toBeNull();
      expect(web.label).toContain("미확인");
    }
  });

  it("verifies OpenAI, Gemini, and xAI rates and write-surcharge profiles from official docs (2026-12-19)", () => {
    const gpt62Sol = resolveModelRate("gpt-6.2-sol", 10_000);
    expect(gpt62Sol.verified).toBe(true);
    expect(gpt62Sol.sourceUrl).toBe(OPENAI_PRICING_SOURCE_URL);
    expect(gpt62Sol.inputPerM).toBe(2.0);
    expect(gpt62Sol.cacheReadMult).toBe(0.05);

    const gpt53Codex = resolveModelRate("gpt-5.3-codex", 10_000);
    expect(gpt53Codex.verified).toBe(true);
    expect(gpt53Codex.inputPerM).toBe(1.75);
    expect(gpt53Codex.cacheReadMult).toBe(0.1);

    const gem4Neon = resolveModelRate("gemini-4-neon", 10_000);
    expect(gem4Neon.verified).toBe(true);
    expect(gem4Neon.sourceUrl).toBe(GEMINI_PRICING_SOURCE_URL);
    expect(gem4Neon.inputPerM).toBe(3.0);
    expect(gem4Neon.cacheReadMult).toBe(0.05);

    const grok47 = resolveModelRate("grok-4.7", 10_000);
    expect(grok47.verified).toBe(true);
    expect(grok47.sourceUrl).toBe(XAI_PRICING_SOURCE_URL);
    expect(grok47.inputPerM).toBe(2.0);
    expect(grok47.cacheReadMult).toBe(0.25);

    // Billing profiles: write surcharge vs N/A vs unknown + TTL mode
    expect(resolveProviderBillingProfile("anthropic", "claude-opus-5-5").writeSurchargeMode).toBe("surcharge");
    expect(resolveProviderBillingProfile("openai", "gpt-5.6-sol").writeSurchargeMode).toBe("surcharge");
    expect(resolveProviderBillingProfile("openai", "gpt-5.6-sol").defaultWriteMult).toBe(1.25);
    expect(resolveProviderBillingProfile("openai", "gpt-5.6-sol").longWriteMult).toBe(2.5);
    expect(resolveProviderBillingProfile("openai", "gpt-5.3-codex").writeSurchargeMode).toBe("none");
    expect(resolveProviderBillingProfile("openai", "gpt-5.3-codex").cacheTtlMode).toBe("best-effort");
    expect(
      resolveProviderBillingProfile("google", "gemini-4-neon", { nowMs: GEMINI_4_WRITE_SURCHARGE_START_MS - 1000 })
        .writeSurchargeMode,
    ).toBe("none");
    expect(
      resolveProviderBillingProfile("google", "gemini-4-neon", { nowMs: GEMINI_4_WRITE_SURCHARGE_START_MS })
        .writeSurchargeMode,
    ).toBe("surcharge");
    expect(resolveProviderBillingProfile("xai", "grok-4.7").writeSurchargeMode).toBe("unknown");
  });
});
