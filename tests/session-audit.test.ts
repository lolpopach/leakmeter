import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditJsonlText } from "@/lib/engine/sessionAudit";
import { auditClaudeSessions } from "../packages/cli/src/sessionAudit.mjs";

describe("CLI JSONL session cache telemetry auditor", () => {
  it("aggregates cache reads, 5m/1h writes, deduplicates streaming IDs, and excludes stale turns", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-jsonl-"));
    const projDir = path.join(tmpDir, "demo-project");
    fs.mkdirSync(projDir, { recursive: true });

    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const recentIso = new Date(nowMs - 2 * 3600_000).toISOString();
    const staleIso = new Date(nowMs - 15 * 86_400_000).toISOString();

    const lines = [
      // Streaming partial + final message (same message.id -> keep largest)
      JSON.stringify({
        sessionId: "sess-1",
        isSidechain: false,
        timestamp: recentIso,
        message: {
          id: "msg-1",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 10,
            cache_read_input_tokens: 20000,
            cache_creation_input_tokens: 0,
          },
        },
      }),
      JSON.stringify({
        sessionId: "sess-1",
        isSidechain: false,
        timestamp: recentIso,
        message: {
          id: "msg-1",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 250,
            cache_read_input_tokens: 20000,
            cache_creation_input_tokens: 0,
          },
        },
      }),
      // Subagent sidechain 5-min TTL cache write miss
      JSON.stringify({
        sessionId: "sess-1",
        isSidechain: true,
        timestamp: recentIso,
        message: {
          id: "msg-2",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 500,
            output_tokens: 400,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 25000,
            cache_creation: {
              ephemeral_5m_input_tokens: 25000,
              ephemeral_1h_input_tokens: 0,
            },
          },
        },
      }),
      // Old entry > 7d ago (must be excluded)
      JSON.stringify({
        sessionId: "sess-old",
        isSidechain: false,
        timestamp: staleIso,
        message: {
          id: "msg-old",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 999999,
            output_tokens: 100,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      }),
    ];

    try {
      fs.writeFileSync(path.join(projDir, "session.jsonl"), `${lines.join("\n")}\n`);
      const stats = auditClaudeSessions({
        days: 7,
        nowMs,
        claudeProjectsDir: tmpDir,
      });

      expect(stats.sessionsCount).toBe(1);
      expect(stats.turnsCount).toBe(2);
      expect(stats.mainTurns).toBe(1);
      expect(stats.subagentTurns).toBe(1);
      expect(stats.cacheReadTokens).toBe(25000);
      expect(stats.cacheCreationTokens).toBe(25000);
      expect(stats.ephemeral5mTokens).toBe(25000);
      expect(stats.mainCacheHitRatePct).toBeGreaterThan(95);
      expect(stats.subagentCacheHitRatePct).toBeLessThan(20);
      expect(stats.estimatedCacheMissExtraUsd).toBeGreaterThan(0);

      // CLI streaming aggregator and browser auditJsonlText agree 100% on token buckets and USD spend
      const browserStats = auditJsonlText(`${lines.join("\n")}\n`, {
        days: 7,
        nowMs,
      });
      expect(stats.coldStartWriteTokens).toBe(browserStats.coldStartWriteTokens);
      expect(stats.incrementalWriteTokens).toBe(browserStats.incrementalWriteTokens);
      expect(stats.cacheBustWriteTokens).toBe(browserStats.cacheBustWriteTokens);
      expect(stats.estimatedActualCostUsd).toBe(browserStats.estimatedActualCostUsd);
      expect(stats.avoidableBustExtraUsd).toBe(browserStats.avoidableBustExtraUsd);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
