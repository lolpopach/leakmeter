import { describe, expect, it } from "vitest";
import {
  auditJsonlFilesStreaming,
  auditJsonlText,
} from "@/lib/engine/sessionAudit";

describe("Browser OOM-proof 4MB streaming JSONL Cache-Leak X-Ray", () => {
  it("streams chunks, classifies 3 honest buckets + root causes, and applies 1.25x 5m vs 2.0x 1h pricing", async () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const t0 = nowMs - 2 * 3600_000;
    const t1 = t0 + 30_000; // +30s (incremental growth)
    const t2 = t1 + 60_000; // +60s (<5m) with prefix collapse -> prefix_mutation!
    const t3 = t2 + 400_000; // +6.7m (>5m TTL) with 5m write -> ttl_expiry!
    const t4 = t3 + 30_000; // model switch from opus -> sonnet -> model_switch!

    const entries = [
      // Turn 1: Cold start (1h TTL write, 2.0x!) -> MUST NOT count as avoidable bust
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t0).toISOString(),
        message: {
          id: "m1",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "SENSITIVE_PROMPT_NEVER_EMIT" }],
          usage: {
            input_tokens: 50,
            output_tokens: 120,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 20_000,
            cache_creation: {
              ephemeral_5m_input_tokens: 0,
              ephemeral_1h_input_tokens: 20_000,
            },
          },
        },
      },
      // Turn 2: Streaming partial + final dedup (normal incremental growth)
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t1).toISOString(),
        message: {
          id: "m2",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 40,
            output_tokens: 5,
            cache_read_input_tokens: 20_000,
            cache_creation_input_tokens: 800,
            cache_creation: { ephemeral_5m_input_tokens: 800, ephemeral_1h_input_tokens: 0 },
          },
        },
      },
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t1).toISOString(),
        message: {
          id: "m2",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 40,
            output_tokens: 220,
            cache_read_input_tokens: 20_000,
            cache_creation_input_tokens: 800,
            cache_creation: { ephemeral_5m_input_tokens: 800, ephemeral_1h_input_tokens: 0 },
          },
        },
      },
      // Turn 3: Within 60s (<TTL), cache_read crashed <50% and 18k rewritten -> prefix_mutation!
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t2).toISOString(),
        message: {
          id: "m3",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 30,
            output_tokens: 150,
            cache_read_input_tokens: 2_000,
            cache_creation_input_tokens: 18_000,
            cache_creation: { ephemeral_5m_input_tokens: 18_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      },
      // Turn 4: 400s (>5m TTL of previous 5m write), cache_read dropped <50% -> ttl_expiry!
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t3).toISOString(),
        message: {
          id: "m4",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 20,
            output_tokens: 100,
            cache_read_input_tokens: 1_500,
            cache_creation_input_tokens: 19_000,
            cache_creation: { ephemeral_5m_input_tokens: 19_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      },
      // Turn 5: Switched model inside same session -> model_switch!
      {
        sessionId: "secret-repo-name",
        isSidechain: false,
        timestamp: new Date(t4).toISOString(),
        message: {
          id: "m5",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 20,
            output_tokens: 100,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 21_000,
            cache_creation: { ephemeral_5m_input_tokens: 21_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      },
    ];

    const rawText = `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
    const file = new File([rawText], "secret-project-name.jsonl", {
      lastModified: nowMs,
    });
    const staleFile = new File([rawText], "stale.jsonl", {
      lastModified: nowMs - 20 * 86_400_000,
    });

    const progressUpdates: number[] = [];
    const telemetry = await auditJsonlFilesStreaming([file, staleFile], {
      days: 7,
      nowMs,
      onProgress: (p) => progressUpdates.push(p.turnsParsed),
    });

    expect(telemetry.filesScanned).toBe(1);
    expect(telemetry.turnsCount).toBe(5);
    expect(telemetry.coldStartWriteTokens).toBe(20_000);
    expect(telemetry.incrementalWriteTokens).toBe(800);
    expect(telemetry.cacheBustEvents).toBe(3);
    expect(telemetry.cacheBustWriteTokens).toBe(18_000 + 19_000 + 21_000);
    expect(telemetry.bustByReason.prefixMutation.events).toBe(1);
    expect(telemetry.bustByReason.ttlExpiry.events).toBe(1);
    expect(telemetry.bustByReason.modelSwitch.events).toBe(1);

    // Cold start 20k @ Opus 5.5 1h (2.0x vs 0.05x read = 1.95x * $4/M = $0.156 -> $0.16)
    expect(telemetry.coldStartExtraUsd).toBeCloseTo(0.16, 2);
    expect(telemetry.ephemeral1hTokens).toBe(20_000);
    expect(telemetry.ephemeral5mTokens).toBe(800 + 18_000 + 19_000 + 21_000);

    // Privacy check: zero raw prompt text or raw sessionId leaks!
    const serialized = JSON.stringify(telemetry);
    expect(serialized).not.toContain("SENSITIVE_PROMPT_NEVER_EMIT");
    expect(serialized).not.toContain("secret-repo-name");
    expect(telemetry.worstSessions[0]?.label).toMatch(/^Session #1/);
    expect(progressUpdates.length).toBeGreaterThanOrEqual(1);

    // auditJsonlText matches counts on non-stale text
    const fromText = auditJsonlText(rawText, { days: 7, nowMs });
    expect(fromText.cacheBustEvents).toBe(3);
    expect(fromText.avoidableBustExtraUsd).toBe(telemetry.avoidableBustExtraUsd);
  });

  it("handles multi-chunk 4MB+ files with split JSON lines across chunk boundaries", async () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const padPrompt = "X".repeat(2500);
    const makeRow = (id: string, cr: number, cc: number) =>
      JSON.stringify({
        sessionId: "big-sess",
        isSidechain: false,
        timestamp: new Date(nowMs - 1000).toISOString(),
        message: {
          id,
          model: "claude-sonnet-5-5",
          content: [{ type: "text", text: padPrompt }],
          usage: {
            input_tokens: 10,
            output_tokens: 50,
            cache_read_input_tokens: cr,
            cache_creation_input_tokens: cc,
          },
        },
      });

    // ~5.5MB file guarantees at least two 4MB slices with lines split right on the 4MB byte seam
    const rows = Array.from({ length: 2100 }, (_, i) =>
      makeRow(`m-${i}`, i === 0 ? 0 : 12000, i === 0 ? 12000 : 200),
    ).join("\n");
    const bigFile = new File([`${rows}\n`], "large-stream.jsonl", {
      lastModified: nowMs,
    });
    expect(bigFile.size).toBeGreaterThan(4 * 1024 * 1024);

    const res = await auditJsonlFilesStreaming([bigFile], { days: 7, nowMs });
    expect(res.turnsCount).toBe(2100);
    expect(res.coldStartWriteTokens).toBe(12000);
    expect(res.cacheBustEvents).toBe(0);
    expect(res.avoidableBustExtraUsd).toBe(0);
  });

  it("computes Haiku 5.5 >100K 5x rate cliff and subagent 5m TTL misses accurately", () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const subRow = JSON.stringify({
      sessionId: "sub-cliff",
      isSidechain: true,
      timestamp: new Date(nowMs - 5000).toISOString(),
      message: {
        id: "sub-1",
        model: "claude-haiku-5-5",
        usage: {
          input_tokens: 500,
          output_tokens: 200,
          cache_read_input_tokens: 10_000,
          cache_creation_input_tokens: 110_000,
          cache_creation: {
            ephemeral_5m_input_tokens: 110_000,
            ephemeral_1h_input_tokens: 0,
          },
        },
      },
    });
    const res = auditJsonlText(`${subRow}\n`, { days: 7, nowMs });
    expect(res.subagentTurns).toBe(1);
    expect(res.subagentWarmTurns).toBe(0);
    expect(res.singleTurnSubagentChains).toBe(1);
    expect(res.subagentCacheHitRatePct).toBeNull();
    expect(res.subagentColdStartWriteTokens).toBe(110_000);
    expect(res.mainTurns).toBe(0);
    // >100K triggers $0.50/M on Haiku 5.5; Turn-1 cold start is actual spend, NOT avoidable bust leak
    expect(res.estimatedActualCostUsd).toBeGreaterThan(0.06);
    expect(res.coldStartExtraUsd).toBeGreaterThan(0.05);
    expect(res.avoidableBustExtraUsd).toBe(0);
    expect(res.estimatedCacheMissExtraUsd).toBe(0);
  });
});
