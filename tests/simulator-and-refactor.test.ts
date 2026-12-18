import { describe, expect, it } from "vitest";
import { DEMO_PRESETS } from "@/lib/engine/presets";
import { generateRefactorOutputs } from "@/lib/engine/refactor";
import { analyzeConfigs } from "@/lib/engine/scorer";
import {
  createBaselineSimulation,
  createRecommendedSimulation,
  simulateDiet,
} from "@/lib/engine/simulator";

describe("diet simulator, protected core rules, and refactor output generator (v3.0)", () => {
  it("preserves exact baseline tokens when no diet toggles are active", () => {
    const report = analyzeConfigs(DEMO_PRESETS[0].files);
    const baseState = createBaselineSimulation(report);
    const baseSim = simulateDiet(report, baseState);

    expect(baseSim.beforeTokens).toBe(report.startupTokens);
    expect(baseSim.afterTokens).toBe(report.startupTokens);
    expect(baseSim.savedTokens).toBe(0);
    expect(baseSim.savedPct).toBe(0);
  });

  it("never auto-offloads protected Core/Security sections even when >500 tokens", () => {
    const bigCoreSection = [
      "## Core Architecture & Security Rules",
      "- CRITICAL_1: Never expose SUPABASE_SERVICE_ROLE_KEY to client.",
      "- CRITICAL_2: Always run npm run typecheck before commit.",
      "- CRITICAL_3: Never push directly to main branch.",
      ...Array.from(
        { length: 50 },
        (_, i) =>
          `- Detail note ${i}: keep API handler latency low and validate request schema strictly.`,
      ),
    ].join("\n");

    const report = analyzeConfigs([{ name: "CLAUDE.md", content: `# App\n${bigCoreSection}` }]);
    const recState = createRecommendedSimulation(report);
    const sim = simulateDiet(report, recState);
    const outputs = generateRefactorOutputs(report, sim, recState, "en");

    expect(outputs.slimClaudeMd).toContain("CRITICAL_1");
    expect(outputs.slimClaudeMd).toContain("CRITICAL_2");
    expect(outputs.slimClaudeMd).toContain("CRITICAL_3");
  });

  it("cuts bloated preset startup context dramatically while redacting secrets and preserving core commands", () => {
    const report = analyzeConfigs(DEMO_PRESETS[0].files, {
      targetAgent: "claude-code-legacy",
    });
    const recState = createRecommendedSimulation(report);
    const sim = simulateDiet(report, recState);

    expect(sim.savedPct).toBeGreaterThan(75);
    expect(sim.afterTokens).toBeLessThan(sim.beforeTokens);

    const outputs = generateRefactorOutputs(report, sim, recState, "en");
    expect(outputs.slimClaudeMd).toContain("npm run typecheck");
    expect(outputs.slimClaudeMd).toContain("@docs/");
    expect(outputs.docsIndexMd).toContain("docs/");
    expect(outputs.mcpProfiles["coding-mcp.json"]).toBeDefined();
    expect(outputs.mcpProfiles["browser-mcp.json"]).toContain("playwright");
    expect(outputs.mcpProfiles["ops-mcp.json"]).not.toContain(
      "ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ",
    );
    expect(outputs.slimPrompt).toContain("CLAUDE.md");

    const koOutputs = generateRefactorOutputs(report, sim, recState, "ko");
    expect(koOutputs.slimPrompt).toContain("다이어트");
    expect(outputs.slimClaudeMd).not.toContain("updated: 2026-12-18");
  });
});
