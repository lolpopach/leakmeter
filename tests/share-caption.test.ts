import { describe, expect, it } from "vitest";
import { DEMO_PRESETS, FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import { analyzeConfigs } from "@/lib/engine/scorer";
import { createRecommendedSimulation, simulateDiet } from "@/lib/engine/simulator";
import { generateSocialCaption } from "@/lib/shareCard";

describe("Viral share captions (zero-hype dev tone & zero secret leakage)", () => {
  it("generates honest 3-bucket Cache X-Ray captions in EN and KO", () => {
    const base = analyzeConfigs(FEATURED_XRAY_PRESET.files);
    const report = {
      ...base,
      sessionTelemetry: FEATURED_XRAY_PRESET.sessionTelemetry,
    };
    const sim = simulateDiet(report, createRecommendedSimulation(report));

    const en = generateSocialCaption(report, sim, "en", "cache");
    const ko = generateSocialCaption(report, sim, "ko", "cache");

    expect(en).toContain("96.4%");
    expect(en).toContain("21.8%");
    expect(en).toContain("$42.80");
    expect(en).toContain("Turn-1 cold starts");
    expect(en).not.toContain("ghp_");

    expect(ko).toContain("96.4%");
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
