import { describe, expect, it } from "vitest";
import { decodeHashReport, encodeHashReport } from "@/lib/engine/hashCodec";
import { DEMO_PRESETS, FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import { analyzeConfigs } from "@/lib/engine/scorer";
import { createRecommendedSimulation, simulateDiet } from "@/lib/engine/simulator";

describe("URL hash report codec", () => {
  it("round-trips anonymized report payload cleanly without raw contents", () => {
    const report = analyzeConfigs(DEMO_PRESETS[0].files);
    const sim = simulateDiet(report, createRecommendedSimulation(report));
    const encoded = encodeHashReport(report, sim, "web");

    expect(encoded.startsWith("report=")).toBe(true);
    expect(encoded).not.toContain("Engineering Operating Manual");
    expect(encoded).not.toContain("ghp_ExampleFakeToken");

    const decoded = decodeHashReport(`#${encoded}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(1);
    expect(decoded?.startupTokens).toBe(report.startupTokens);
    expect(decoded?.afterTokens).toBe(sim.afterTokens);
    expect(decoded?.grade).toBe(report.grade);
  });

  it("round-trips rich 3-bucket sessionTelemetry cleanly inside the 16KB hash budget", () => {
    const base = analyzeConfigs(FEATURED_XRAY_PRESET.files);
    const withTel = { ...base, sessionTelemetry: FEATURED_XRAY_PRESET.sessionTelemetry };
    const sim = simulateDiet(withTel, createRecommendedSimulation(withTel));
    const encoded = encodeHashReport(withTel, sim, "cli");

    expect(Buffer.byteLength(encoded, "utf8")).toBeLessThan(16_384);
    const decoded = decodeHashReport(`#${encoded}`);
    expect(decoded?.sessionTelemetry?.avoidableBustExtraUsd).toBe(42.8);
    expect(decoded?.sessionTelemetry?.bustByReason.ttlExpiry.events).toBe(29);
    expect(decoded?.sessionTelemetry?.worstSessions.length).toBeGreaterThan(0);
    expect(decoded?.sessionTelemetry?.worstSessions[0]?.label).toBe("Session #1");
  });

  it("rejects malformed or invalid hash payloads", () => {
    expect(decodeHashReport("")).toBeNull();
    expect(decodeHashReport("#report=not_valid_base64!!!")).toBeNull();
    const badVersion = Buffer.from(JSON.stringify({ v: 99, grade: "A" })).toString("base64url");
    expect(decodeHashReport(`#report=${badVersion}`)).toBeNull();
  });
});
