import { describe, expect, it } from "vitest";
import { DEMO_PRESETS, FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import { analyzeConfigs } from "@/lib/engine/scorer";
import { createRecommendedSimulation, simulateDiet } from "@/lib/engine/simulator";
import { generateSocialCaption } from "@/lib/shareCard";

describe("Viral share captions (zero-hype dev tone & zero secret leakage)", () => {
  it("generates subscriber-mode captions by default when rate_limits is present without dollar leaks", () => {
    const base = analyzeConfigs(FEATURED_XRAY_PRESET.files);
    const report = {
      ...base,
      sessionTelemetry: FEATURED_XRAY_PRESET.sessionTelemetry,
    };
    const sim = simulateDiet(report, createRecommendedSimulation(report));

    const ko = generateSocialCaption(report, sim, "ko");
    const en = generateSocialCaption(report, sim, "en");

    expect(ko).toContain("데모 샘플");
    expect(ko).toContain("94.2%");
    expect(ko).toContain("38.4%");
    expect(ko).toContain("n=42/12체인");
    expect(ko).toContain("첫 턴 제외");
    expect(ko).toContain("관찰값, 인과 아님");
    expect(ko).toContain("처방 1줄:");
    expect(ko).not.toContain("$42.80");
    expect(ko).not.toContain("ghp_");

    expect(en).toContain("Demo sample");
    expect(en).toContain("observed, not causal");
    expect(en).toContain("excl. Turn-1 cold start");
    expect(en).not.toContain("$42.80");
    expect(en).not.toContain("ghp_");
  });

  it("generates honest 3-bucket Cache X-Ray captions in EN and KO", () => {
    const base = analyzeConfigs(FEATURED_XRAY_PRESET.files);
    const report = {
      ...base,
      sessionTelemetry: FEATURED_XRAY_PRESET.sessionTelemetry,
    };
    const sim = simulateDiet(report, createRecommendedSimulation(report));

    const en = generateSocialCaption(report, sim, "en", "cache");
    const ko = generateSocialCaption(report, sim, "ko", "cache");

    expect(en).toContain("94.2%");
    expect(en).toContain("38.4%");
    expect(en).toContain("$42.80");
    expect(en).toContain("Turn-1 cold starts");
    expect(en).not.toContain("ghp_");

    expect(ko).toContain("94.2%");
    expect(ko).toContain("38.4%");
    expect(ko).toContain("$42.80");
    expect(ko).not.toContain("ghp_");
  });

  it("generates Before/After Config Diet captions in EN and KO without secrets", () => {
    const report = analyzeConfigs(DEMO_PRESETS[0].files);
    const sim = simulateDiet(report, createRecommendedSimulation(report));

    const en = generateSocialCaption(report, sim, "en", "diet");
    const ko = generateSocialCaption(report, sim, "ko", "diet");

    expect(en).toContain("startup tokens");
    expect(en).not.toContain("ghp_9xK2");
    expect(ko).toContain("시작 토큰");
    expect(ko).not.toContain("ghp_9xK2");
  });
});
