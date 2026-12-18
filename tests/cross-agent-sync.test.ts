import { describe, expect, it } from "vitest";
import { analyzeCrossAgentSync } from "@/lib/engine/crossAgentSync";
import { analyzeConfigs } from "@/lib/engine/scorer";

describe("Cross-Agent Config Sync & Drift Auditor", () => {
  it("detects package manager/theme contradictions, missing invariant drift, and generates synced 3-target configs", () => {
    const report = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: [
          "# Claude Rules",
          "- Always run npm test before finishing.",
          "- Always enforce light mode default across all views.",
          "- Never commit API secrets or database keys into git.",
        ].join("\n"),
      },
      {
        name: "AGENTS.md",
        content: [
          "# Agents Rules",
          "- Always run pnpm test before commits.",
          "- Always enforce light mode default across all views.",
        ].join("\n"),
      },
      {
        name: ".cursor/rules/ui.mdc",
        content: [
          "---",
          "description: UI defaults",
          "alwaysApply: true",
          "---",
          "- Prefer dark mode default across dashboards.",
        ].join("\n"),
      },
    ]);

    const sync = analyzeCrossAgentSync(report);
    expect(sync.familiesPresent).toEqual(["claude", "agents", "cursor"]);
    expect(sync.parityScore).toBeLessThan(80);
    expect(sync.findings.some((f) => f.kind === "contradiction")).toBe(true);
    expect(sync.findings.some((f) => f.kind === "drift")).toBe(true);
    expect(sync.canonicalClaudeMd).toContain("@docs/INDEX.md");
    expect(sync.canonicalAgentsMd).toContain("AGENTS.md");
    expect(sync.canonicalCursorMdc).toContain("alwaysApply: true");
  });

  it("scores 100 parity when aligned and ignores wrapper lines ending with colons", () => {
    const sharedRules = [
      "- Always run npm run typecheck before commits.",
      "- Never store plaintext API keys inside repository files.",
      "Use this exact template:",
    ].join("\n");
    const report = analyzeConfigs([
      { name: "CLAUDE.md", content: `# Claude\n${sharedRules}` },
      { name: "AGENTS.md", content: `# Agents\n${sharedRules}` },
    ]);

    const sync = analyzeCrossAgentSync(report);
    expect(sync.parityScore).toBe(100);
    expect(sync.findings).toHaveLength(0);
    expect(sync.canonicalClaudeMd).not.toContain("Use this exact template:");
  });

  it("detects always vs never opposite-polarity rule conflicts", () => {
    const report = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: "- Always mock Redis cache connections during integration tests.",
      },
      {
        name: "AGENTS.md",
        content: "- Never mock Redis cache connections during integration tests.",
      },
    ]);

    const sync = analyzeCrossAgentSync(report);
    expect(sync.findings.some((f) => f.kind === "contradiction")).toBe(true);
    expect(sync.parityScore).toBeLessThanOrEqual(82);
  });
});
