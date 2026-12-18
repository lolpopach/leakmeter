import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_PRICING_SOURCE_URL,
  CACHE_WRITE_1H_MULT,
  CACHE_WRITE_5M_MULT,
  resolveModelRate,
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
      ["claude-opus-5", 0, 5.0, 25.0, 0.1],
      ["claude-opus-4-6", 0, 5.0, 25.0, 0.1],
      ["claude-opus-4-1-20250805", 0, 15.0, 75.0, 0.1],
      ["claude-sonnet-5-5", 0, 2.0, 10.0, 0.05],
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
});
