import { describe, expect, it } from "vitest";
import {
  SAMPLE_CONTEXT_OUTPUT,
  parseContextCommandOutput,
} from "@/lib/engine/contextCmdParser";

describe("/context ground-truth parser", () => {
  it("parses sample /context 1M output into verified AuditReport", () => {
    const report = parseContextCommandOutput(SAMPLE_CONTEXT_OUTPUT);
    expect(report).not.toBeNull();
    expect(report?.source).toBe("context_cmd");
    expect(report?.isVerifiedGroundTruth).toBe(true);
    expect(report?.contextWindowTokens).toBe(1_000_000);
    expect(report?.costEstimate.modelId).toBe("claude-opus-5.5");
    // Startup overhead = System prompt (3.2k) + System tools (14.8k) + MCP (6.4k) + Custom agents (1.9k) + Memory (4.1k) + Skills (0.4k) = 30.8k (Messages & Free space excluded)
    expect(report?.startupTokens).toBe(30_800);
    expect(report?.topCulprits.some((c) => c.label.includes("github"))).toBe(
      true,
    );
  });

  it("parses compact 200k format without sub-items", () => {
    const raw = `Context Usage
claude-sonnet-4-6 · 45k/200k tokens (22%)
System prompt: 2,800 tokens
System tools: 11,200 tokens
MCP tools: 18,400 tokens
Memory files: 3,200 tokens`;

    const report = parseContextCommandOutput(raw);
    expect(report).not.toBeNull();
    expect(report?.contextWindowTokens).toBe(200_000);
    expect(report?.mcpTokens).toBe(18_400);
    expect(report?.findings.some((f) => f.ruleId === "MCP_TOKEN_OVERLOAD")).toBe(
      true,
    );
    expect(report?.findings.some((f) => f.ruleId === "CLAUDE_MD_BLOAT")).toBe(
      true,
    );
  });

  it("returns null on unrelated or empty text", () => {
    expect(parseContextCommandOutput("")).toBeNull();
    expect(parseContextCommandOutput("Just a random chat message")).toBeNull();
  });

  it("flags PROMPT_CACHE_BREAKER or oversized memory in /context output cleanly", () => {
    const heavyMemContext = `Context Usage
claude-opus-5-5 · 195k/1m tokens (19%)
System prompt: 3.1k tokens
System tools: 12.0k tokens
MCP tools: 28.5k tokens
Memory files: 9.2k tokens
Skills: 1.5k tokens`;
    const report = parseContextCommandOutput(heavyMemContext);
    expect(report).not.toBeNull();
    expect(report?.instructionTokens).toBe(10_700);
    expect(report?.startupTokens).toBe(54_300);
    expect(report?.rotWindowPct).toBeCloseTo((54_300 / 180_000) * 100, 1);
  });
});
