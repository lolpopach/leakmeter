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
      expect(stats.mainWarmTurns).toBe(0);
      expect(stats.subagentWarmTurns).toBe(0);
      expect(stats.singleTurnMainChains).toBe(1);
      expect(stats.singleTurnSubagentChains).toBe(1);
      expect(stats.cacheReadTokens).toBe(25000);
      expect(stats.cacheCreationTokens).toBe(25000);
      expect(stats.ephemeral5mTokens).toBe(25000);
      // 1-turn chains are excluded from primary Turn-1-excluded hit-rate denominators
      expect(stats.mainCacheHitRatePct).toBeNull();
      expect(stats.subagentCacheHitRatePct).toBeNull();
      // Secondary incl-cold hit rates & cold-start write tokens preserve raw reference
      expect(stats.mainCacheHitRateInclColdPct).toBeGreaterThan(95);
      expect(stats.subagentCacheHitRateInclColdPct).toBeLessThan(20);
      expect(stats.subagentColdStartWriteTokens).toBe(25000);
      // Turn-1 cold start alone must NOT count as avoidable leak
      expect(stats.avoidableBustExtraUsd).toBe(0);
      expect(stats.estimatedCacheMissExtraUsd).toBe(0);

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
      expect(stats.subagentCacheHitRatePct).toBe(browserStats.subagentCacheHitRatePct);
      expect(stats.subagentCacheHitRateInclColdPct).toBe(
        browserStats.subagentCacheHitRateInclColdPct,
      );
      expect(stats.subagentWarmTurns).toBe(browserStats.subagentWarmTurns);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps parallel subagent files/chains separate so they do not trigger false cache busts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-par-sub-"));
    const subDir = path.join(tmpDir, "proj-a", "sess-par", "subagents");
    fs.mkdirSync(subDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    try {
      // Agent A: Turn 1 cold write (30K), Turn 2 cache hit (30K read)
      const a1 = JSON.stringify({
        sessionId: "sess-par",
        isSidechain: true,
        timestamp: new Date(nowMs - 60_000).toISOString(),
        message: {
          id: "a-1",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 30_000 },
        },
      });
      const a2 = JSON.stringify({
        sessionId: "sess-par",
        isSidechain: true,
        timestamp: new Date(nowMs - 30_000).toISOString(),
        message: {
          id: "a-2",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 50, output_tokens: 50, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 500 },
        },
      });
      // Agent B (runs concurrently between A's turns!): Turn 1 cold write (28K), Turn 2 cache hit (28K read)
      const b1 = JSON.stringify({
        sessionId: "sess-par",
        isSidechain: true,
        timestamp: new Date(nowMs - 50_000).toISOString(),
        message: {
          id: "b-1",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 28_000 },
        },
      });
      const b2 = JSON.stringify({
        sessionId: "sess-par",
        isSidechain: true,
        timestamp: new Date(nowMs - 20_000).toISOString(),
        message: {
          id: "b-2",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 50, output_tokens: 50, cache_read_input_tokens: 28_000, cache_creation_input_tokens: 500 },
        },
      });

      fs.writeFileSync(path.join(subDir, "agent-a.jsonl"), `${a1}\n${a2}\n`);
      fs.writeFileSync(path.join(subDir, "agent-b.jsonl"), `${b1}\n${b2}\n`);

      const stats = auditClaudeSessions({
        days: 7,
        nowMs,
        claudeProjectsDir: tmpDir,
      });

      // Previously merging into `${sessionId}:sub` interleaved [a1, b1, a2, b2] and falsely reported a bust on b1!
      expect(stats.cacheBustEvents).toBe(0);
      expect(stats.subagentTurns).toBe(4);
      expect(stats.subagentGapStats?.chainsCount).toBe(2);
      expect(stats.subagentGapStats?.gapPairs).toBe(2);
      expect(stats.subagentGapStats?.over5mPairs).toBe(0);

      // Browser engine with agentId inside same text must also keep chains separate
      const combinedWithAgentIds = [
        JSON.stringify({ ...JSON.parse(a1), agentId: "agent-a" }),
        JSON.stringify({ ...JSON.parse(b1), agentId: "agent-b" }),
        JSON.stringify({ ...JSON.parse(a2), agentId: "agent-a" }),
        JSON.stringify({ ...JSON.parse(b2), agentId: "agent-b" }),
      ].join("\n");
      const browserStats = auditJsonlText(combinedWithAgentIds, { days: 7, nowMs });
      expect(browserStats.cacheBustEvents).toBe(0);
      expect(browserStats.subagentGapStats?.chainsCount).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("treats 2-turn subagent Turn-1 write only as 0 leak, and flags Turn-2 write bust as leak", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-2turn-"));
    const subCleanDir = path.join(tmpDir, "clean", "sess-c", "subagents");
    const subBustDir = path.join(tmpDir, "bust", "sess-b", "subagents");
    fs.mkdirSync(subCleanDir, { recursive: true });
    fs.mkdirSync(subBustDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    try {
      const turn1 = JSON.stringify({
        sessionId: "sess-c",
        isSidechain: true,
        timestamp: new Date(nowMs - 60_000).toISOString(),
        message: {
          id: "t1",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 0,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 20_000,
          },
        },
      });
      const turn2Hit = JSON.stringify({
        sessionId: "sess-c",
        isSidechain: true,
        timestamp: new Date(nowMs - 30_000).toISOString(),
        message: {
          id: "t2",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 0,
            output_tokens: 50,
            cache_read_input_tokens: 20_000,
            cache_creation_input_tokens: 0,
          },
        },
      });
      const turn2Bust = JSON.stringify({
        sessionId: "sess-b",
        isSidechain: true,
        timestamp: new Date(nowMs - 30_000).toISOString(),
        message: {
          id: "tb2",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 0,
            output_tokens: 50,
            cache_read_input_tokens: 2_000,
            cache_creation_input_tokens: 18_000,
          },
        },
      });
      const turn1Bust = JSON.stringify({
        ...JSON.parse(turn1),
        sessionId: "sess-b",
        message: { ...JSON.parse(turn1).message, id: "tb1" },
      });

      // Case 1: Only Turn-1 writes, Turn-2 hits cache 100% -> leak MUST be 0!
      fs.writeFileSync(path.join(subCleanDir, "agent-1.jsonl"), `${turn1}\n${turn2Hit}\n`);
      const cleanCli = auditClaudeSessions({
        days: 7,
        nowMs,
        claudeProjectsDir: path.join(tmpDir, "clean"),
      });
      const cleanWeb = auditJsonlText(`${turn1}\n${turn2Hit}\n`, { days: 7, nowMs });
      for (const res of [cleanCli, cleanWeb]) {
        expect(res.subagentTurns).toBe(2);
        expect(res.subagentWarmTurns).toBe(1);
        expect(res.subagentChainsCount).toBe(1);
        expect(res.subagentCacheHitRatePct).toBe(100);
        expect(res.subagentCacheHitRateInclColdPct).toBe(50);
        expect(res.subagentColdStartWriteTokens).toBe(20_000);
        expect(res.cacheBustEvents).toBe(0);
        expect(res.avoidableBustExtraUsd).toBe(0);
        expect(res.estimatedCacheMissExtraUsd).toBe(0);
        expect(res.worstSessions.length).toBe(0);
      }

      // Case 2: Turn-2 rewrites cache (bust) -> leak MUST be caught!
      fs.writeFileSync(path.join(subBustDir, "agent-1.jsonl"), `${turn1Bust}\n${turn2Bust}\n`);
      const bustCli = auditClaudeSessions({
        days: 7,
        nowMs,
        claudeProjectsDir: path.join(tmpDir, "bust"),
      });
      const bustWeb = auditJsonlText(`${turn1Bust}\n${turn2Bust}\n`, { days: 7, nowMs });
      for (const res of [bustCli, bustWeb]) {
        expect(res.subagentWarmTurns).toBe(1);
        expect(res.subagentCacheHitRatePct).toBe(10);
        expect(res.cacheBustEvents).toBe(1);
        expect(res.avoidableBustExtraUsd).toBeGreaterThan(0);
        expect(res.estimatedCacheMissExtraUsd).toBeGreaterThan(0);
        expect(res.worstSessions.length).toBe(1);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
