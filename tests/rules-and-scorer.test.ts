import { describe, expect, it } from "vitest";
import { DEMO_PRESETS, FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import { calculateMonthlyCost } from "@/lib/engine/pricing";
import { analyzeConfigs } from "@/lib/engine/scorer";

describe("12 audit rules, 2026.12 pricing, and agent modes", () => {
  it("triggers all 12 bloat, cache-breaker, memory-truncation & security rules", () => {
    const longCode = Array.from({ length: 24 }, (_, i) => `const x${i} = ${i};`).join("\n");
    const fillerRules = Array.from(
      { length: 125 },
      (_, i) => `- Rule ${i}: always keep component names descriptive and clean across modules.`,
    ).join("\n");

    const hugeClaudeMd = [
      "# Project Manual",
      "updated: 2026-12-18",
      fillerRules,
      "- Duplicate constraint that must be written identically across files for testing.",
      "- Duplicate constraint that must be written identically across files for testing.",
      "## Inline Example",
      "```ts",
      longCode,
      "```",
      "## Changelog & Progress History",
      "- 2026-10-01: Initialized API",
      "- 2026-10-10: Refactored routes",
      "- 2026-10-20: Fixed hydration",
    ].join("\n");

    const bloatedSkill = `---\nname: mega\ndescription: Large skill\n---\n# Mega Skill\n${Array.from({ length: 280 }, (_, i) => `Step ${i}: check invariant carefully in codebase.`).join("\n")}`;

    const bloatedMemory = Array.from(
      { length: 230 },
      (_, i) => `- Memory line ${i + 1}`,
    ).join("\n");

    const bloatedMcp = JSON.stringify({
      mcpServers: {
        github: {
          command: "npx",
          args: ["@modelcontextprotocol/server-github"],
          env: { TOKEN: "ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ" },
        },
        playwright: { command: "npx", args: ["@playwright/mcp"] },
        supabase: { command: "npx", args: ["@supabase/mcp-server-supabase"] },
        notion: { command: "npx", args: ["@notionhq/notion-mcp-server"] },
        stripe: { command: "npx", args: ["@stripe/mcp"] },
        linear: { command: "npx", args: ["linear-mcp-server"] },
      },
    });

    // Test under Tool Search OFF / Cursor to confirm full MCP overload rules also trigger
    const report = analyzeConfigs(
      [
        { name: "CLAUDE.md", content: hugeClaudeMd },
        { name: "MEMORY.md", content: bloatedMemory },
        { name: ".claude/skills/mega/SKILL.md", content: bloatedSkill },
        { name: ".mcp.json", content: bloatedMcp },
      ],
      { targetAgent: "claude-code-legacy" },
    );

    const ruleIds = new Set(report.findings.map((f) => f.ruleId));
    expect(ruleIds.has("MCP_TOKEN_OVERLOAD")).toBe(true);
    expect(ruleIds.has("MCP_SERVER_COUNT")).toBe(true);
    expect(ruleIds.has("MCP_HEAVY_OUTLIER")).toBe(true);
    expect(ruleIds.has("CLAUDE_MD_BLOAT")).toBe(true);
    expect(ruleIds.has("APPEND_ONLY_LOG_DRIFT")).toBe(true);
    expect(ruleIds.has("DUPLICATE_RULES")).toBe(true);
    expect(ruleIds.has("VERBOSE_EXAMPLES_INLINE")).toBe(true);
    expect(ruleIds.has("SKILL_ALWAYS_LOADED")).toBe(true);
    expect(ruleIds.has("SECRET_EXPOSURE_RISK")).toBe(true);
    expect(ruleIds.has("MISSING_MODULAR_POINTERS")).toBe(true);
    expect(ruleIds.has("PROMPT_CACHE_BREAKER")).toBe(true);
    expect(ruleIds.has("MEMORY_TRUNCATION_RISK")).toBe(true);
    expect(report.grade).toBe("F");
    expect(report.gradeCapReasonEn).toBeDefined();
  });

  it("models Tool Search ON (~15% MCP startup) vs OFF (100% MCP startup) and Haiku 5.5 100K cliff", () => {
    const mcpFiles = [DEMO_PRESETS[0].files[0]];
    const withToolSearch = analyzeConfigs(mcpFiles, {
      targetAgent: "claude-code-tool-search",
    });
    const withoutToolSearch = analyzeConfigs(mcpFiles, {
      targetAgent: "claude-code-legacy",
    });

    expect(withToolSearch.mcpTokens).toBeLessThan(
      withoutToolSearch.mcpTokens * 0.25,
    );

    const belowCliff = calculateMonthlyCost(80_000, 50, "claude-haiku-5.5");
    const aboveCliff = calculateMonthlyCost(120_000, 50, "claude-haiku-5.5");
    expect(belowCliff.haikuCliffTriggered).toBe(false);
    expect(aboveCliff.haikuCliffTriggered).toBe(true);
    expect(aboveCliff.uncachedMonthlyUsd).toBeGreaterThan(
      belowCliff.uncachedMonthlyUsd * 5,
    );
  });

  it("scores the 3 demo presets in strictly ascending order of health", () => {
    const bloated = analyzeConfigs(DEMO_PRESETS[0].files, {
      targetAgent: "claude-code-legacy",
    });
    const vibe = analyzeConfigs(DEMO_PRESETS[1].files);
    const slim = analyzeConfigs(DEMO_PRESETS[2].files);

    expect(bloated.startupTokens).toBeGreaterThan(vibe.startupTokens);
    expect(vibe.startupTokens).toBeGreaterThan(slim.startupTokens);
    expect(slim.grade === "S" || slim.grade === "A").toBe(true);
    expect(bloated.grade === "D" || bloated.grade === "F").toBe(true);
  });

  it("keeps FEATURED_XRAY_PRESET 3-bucket math internally consistent and honestly flagged as sample demo", () => {
    const st = FEATURED_XRAY_PRESET.sessionTelemetry!;
    expect(st.isDemoSample).toBe(true);
    expect(st.mainTurns + st.subagentTurns).toBe(st.turnsCount);
    expect(
      st.coldStartWriteTokens + st.incrementalWriteTokens + st.cacheBustWriteTokens,
    ).toBe(st.cacheCreationTokens);
    expect(
      st.bustByReason.ttlExpiry.events +
        st.bustByReason.prefixMutation.events +
        st.bustByReason.modelSwitch.events,
    ).toBe(st.cacheBustEvents);
    expect(
      Number(
        (
          st.coldStartExtraUsd +
          st.incrementalExtraUsd +
          st.avoidableBustExtraUsd
        ).toFixed(2),
      ),
    ).toBe(st.totalCacheWriteSurchargeUsd);
  });

  it("aligns PROMPT_CACHE_BREAKER severity with CLI: date-only is info, HH:MM/timestamp/dynamic is warning", () => {
    const dateOnly = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: "---\nupdated: 2026-12-18\n---\n# Static Contract\n- Run npm test.\n",
      },
    ]);
    const fDateOnly = dateOnly.findings.find((f) => f.ruleId === "PROMPT_CACHE_BREAKER");
    expect(fDateOnly).toBeDefined();
    expect(fDateOnly!.severity).toBe("info");
    expect(fDateOnly!.titleKo).toContain("낮은 영향");

    const withTime = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: "# Static Contract\nupdated: 2026-12-18 09:42\n- Run npm test.\n",
      },
    ]);
    expect(
      withTime.findings.find((f) => f.ruleId === "PROMPT_CACHE_BREAKER")?.severity,
    ).toBe("warning");

    const withTimestamp = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: "# Static Contract\ntimestamp: 1734520000\n- Run npm test.\n",
      },
    ]);
    expect(
      withTimestamp.findings.find((f) => f.ruleId === "PROMPT_CACHE_BREAKER")?.severity,
    ).toBe("warning");

    const withDynamic = analyzeConfigs([
      {
        name: "CLAUDE.md",
        content: "# Static Contract\ndate: $(date +%F)\n- Run npm test.\n",
      },
    ]);
    expect(
      withDynamic.findings.find((f) => f.ruleId === "PROMPT_CACHE_BREAKER")?.severity,
    ).toBe("warning");
  });
});
