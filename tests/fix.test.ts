import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import {
  applyFixToProject,
  buildFixReport,
  DOC_URLS,
  formatFixReport,
} from "../packages/cli/src/fix.mjs";
import {
  observationLogPath,
  readLimitObservations,
  recordLimitObservation,
  summarizeLimitObservations,
} from "../packages/cli/src/limitLog.mjs";

describe("rate-limit observation log & leakmeter fix", () => {
  it("computes post-miss observed deltas strictly within the same session and resets_at window", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-obs-"));
    const baseMs = Date.UTC(2026, 11, 19, 0, 0, 0);
    const win1Reset = Math.floor((baseMs + 7200_000) / 1000);
    const win2Reset = win1Reset + 5 * 3600;

    try {
      // Session A, Window 1: miss increases 0 -> 1, 5h pct 10 -> 16 (+6%p)
      const r1 = recordLimitObservation({
        cacheDir: tmpDir,
        nowMs: baseMs,
        sessionId: "sess-a",
        rateLimits: { fiveHour: { usedPct: 10, resetsAt: win1Reset }, sevenDay: null },
        promptCache: { misses: 0, missRecacheTokens: 0, missCauses: null },
      });
      expect(r1.recorded).toBe(true);
      expect(r1.newMiss).toBe(false);

      const r2 = recordLimitObservation({
        cacheDir: tmpDir,
        nowMs: baseMs + 60_000,
        sessionId: "sess-a",
        rateLimits: { fiveHour: { usedPct: 16, resetsAt: win1Reset }, sevenDay: null },
        promptCache: {
          misses: 1,
          missRecacheTokens: 30_000,
          missCauses: { tools_changed: 1 },
        },
      });
      expect(r2.newMiss).toBe(true);

      // Duplicate entry (same sid, h5Pct, d7Pct, misses, missRecacheTokens, missCauses regardless of key order) must be skipped
      const dupRes = recordLimitObservation({
        cacheDir: tmpDir,
        nowMs: baseMs + 90_000,
        sessionId: "sess-a",
        rateLimits: { fiveHour: { usedPct: 16, resetsAt: win1Reset }, sevenDay: null },
        promptCache: {
          misses: 1,
          missRecacheTokens: 30_000,
          missCauses: { tools_changed: 1 },
        },
      });
      expect(dupRes.recorded).toBe(false);
      expect(dupRes.skippedDuplicate).toBe(true);
      expect(dupRes.newMiss).toBe(false);

      // Session A, Window 2 (resets_at changed!): miss increases 1 -> 2, must NOT diff!
      recordLimitObservation({
        cacheDir: tmpDir,
        nowMs: baseMs + 120_000,
        sessionId: "sess-a",
        rateLimits: { fiveHour: { usedPct: 40, resetsAt: win2Reset }, sevenDay: null },
        promptCache: {
          misses: 2,
          missRecacheTokens: 60_000,
          missCauses: { tools_changed: 2 },
        },
      });

      // Session B, Window 1: first obs at 50% (different session, must NOT diff against A!)
      recordLimitObservation({
        cacheDir: tmpDir,
        nowMs: baseMs + 180_000,
        sessionId: "sess-b",
        rateLimits: { fiveHour: { usedPct: 50, resetsAt: win1Reset }, sevenDay: null },
        promptCache: {
          misses: 3,
          missRecacheTokens: 80_000,
          missCauses: { system_prompt_changed: 1 },
        },
      });

      // Old entry > 7 days ago should be filtered out on read
      fs.appendFileSync(
        observationLogPath(tmpDir),
        `${JSON.stringify({ ts: baseMs - 9 * 86_400_000, sid: "deadbeef1234", h5Pct: 99, h5ResetsAt: win1Reset, d7Pct: null, d7ResetsAt: null, misses: 9, missRecacheTokens: 0, missCauses: { likely_server_side: 9 } })}\n`,
      );

      const entries = readLimitObservations({ cacheDir: tmpDir, days: 7, nowMs: baseMs + 200_000 });
      expect(entries.length).toBe(4);

      const summary = summarizeLimitObservations(entries, { nowMs: baseMs + 200_000, days: 7 });
      expect(summary.observed).toBe(true);
      expect(summary.causal).toBe(false);
      expect(summary.missWindowDeltaPct).toBe(6);
      expect(summary.missEvents).toBe(1);
      expect(summary.missIntervals).toBe(1);
      expect(summary.missRecacheTokens).toBe(30_000);
      expect(summary.missCauses).toEqual({
        tools_changed: 2, // max per session A, not double-counted
        system_prompt_changed: 1,
      });

      // Size cap pruning
      const smallDir = path.join(tmpDir, "small");
      for (let i = 0; i < 30; i++) {
        recordLimitObservation({
          cacheDir: smallDir,
          nowMs: baseMs + i * 1000,
          sessionId: "sess-cap",
          rateLimits: { fiveHour: { usedPct: i, resetsAt: win1Reset }, sevenDay: null },
          promptCache: { misses: i, missRecacheTokens: i * 100, missCauses: null },
          maxBytes: 1200,
        });
      }
      expect(fs.statSync(observationLogPath(smallDir)).size).toBeLessThanOrEqual(1400);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("maps every cache-miss cause accurately without leaking raw text or unverified subagent advice", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-fix-map-"));
    const nowMs = Date.UTC(2026, 11, 19, 0, 0, 0);
    const secretLine = "2026-12-19 14:30 SECRET_SHOULD_NOT_APPEAR";

    try {
      fs.writeFileSync(
        path.join(tmpDir, "CLAUDE.md"),
        `# Rules\nupdated: ${secretLine}\n- Keep tests green.\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, ".mcp.json"),
        JSON.stringify({ mcpServers: { alpha: { command: "echo" }, beta: { command: "echo" } } }),
      );

      const report = buildFixReport({
        targetDir: tmpDir,
        projectOnly: true,
        homeDir: tmpDir,
        cacheDir: path.join(tmpDir, "empty-cache"),
        claudeProjectsDir: path.join(tmpDir, "empty-logs"),
        nowMs,
        telemetry: {
          mainTurns: 20,
          mainCacheHitRatePct: 92,
          subagentTurns: 12,
          subagentCacheHitRatePct: 19,
          bustByReason: {
            ttlExpiry: { events: 2, tokens: 10000, extraUsd: 0.1 },
            prefixMutation: { events: 0, tokens: 0, extraUsd: 0 },
            modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
          },
        },
        observations: [
          {
            ts: nowMs - 10_000,
            sid: "0123456789ab",
            h5Pct: 40,
            h5ResetsAt: Math.floor((nowMs + 3600_000) / 1000),
            d7Pct: null,
            d7ResetsAt: null,
            misses: 5,
            missRecacheTokens: 50_000,
            missCauses: {
              system_prompt_changed: 1,
              tools_changed: 2,
              ttl_expired_5m: 1,
              likely_server_side: 1,
            },
          },
        ],
      });

      const byCause = new Map(report.prescriptions.map((p) => [p.cause, p]));
      expect(byCause.has("system_prompt_changed")).toBe(true);
      expect(byCause.has("tools_changed")).toBe(true);
      expect(byCause.has("ttl_expired_5m")).toBe(true);
      expect(byCause.has("subagent_low_hit")).toBe(true);
      expect(byCause.has("likely_server_side")).toBe(true);

      const sys = byCause.get("system_prompt_changed")!;
      expect(sys.autoFixable).toBe(true);
      expect(sys.evidence).toContain("CLAUDE.md:2");
      expect(sys.evidence).toContain("PROMPT_CACHE_BREAKER");
      expect(sys.evidence).not.toContain("SECRET_SHOULD_NOT_APPEAR");
      expect(sys.docUrl).toBe(DOC_URLS.promptCaching);

      const tools = byCause.get("tools_changed")!;
      expect(tools.evidence).toContain("alpha");
      expect(tools.evidence).toContain("beta");
      expect(tools.autoFixable).toBe(false);

      const ttl = byCause.get("ttl_expired_5m")!;
      expect(ttl.action).toContain("/compact");
      expect(ttl.action).toContain("5m");
      expect(ttl.docUrl).toBe(DOC_URLS.costs);

      const sub = byCause.get("subagent_low_hit")!;
      expect(sub.evidence).toContain("19%");
      expect(sub.evidence).toContain("첫 턴 제외");
      expect(sub.evidence).toContain("n=12턴");
      expect(sub.action).toContain("공식 문서 기준 사실");

      const srv = byCause.get("likely_server_side")!;
      expect(srv.action).toContain("사용자가 할 일 없음");

      const formatted = formatFixReport(report, { lang: "ko", color: false });
      expect(formatted).not.toContain("SECRET_SHOULD_NOT_APPEAR");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("only moves high-impact header lines by default and requires --include-low-impact for date-only lines", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-fix-apply-"));
    const claudePath = path.join(tmpDir, "CLAUDE.md");
    const archivePath = path.join(tmpDir, "docs", "volatile-metadata.md");
    const dateOnlyOriginal = "# Project\nupdated: 2026-12-19\ndate: 2026-12-19\n- Always run npm test.\n";
    const mixedOriginal = "# Project\nupdated: 2026-12-19\ntimestamp: 2026-12-19 14:30\n- Always run npm test.\n";

    try {
      // 1. Date-only lines skipped by default
      fs.writeFileSync(claudePath, dateOnlyOriginal, "utf8");
      const noopRes = applyFixToProject(tmpDir);
      expect(noopRes.status).toBe("noop");
      expect(noopRes.movedCount).toBe(0);
      expect(noopRes.skippedLowImpactCount).toBe(2);
      expect(fs.readFileSync(claudePath, "utf8")).toBe(dateOnlyOriginal);

      // 2. Opt-in moves date-only lines cleanly and undo restores
      const optInRes = applyFixToProject(tmpDir, { includeLowImpact: true });
      expect(optInRes.status).toBe("applied");
      expect(optInRes.movedLineNumbers).toEqual([2, 3]);
      expect(optInRes.backupDir).toContain(".leakmeter-backup");
      expect(fs.existsSync(archivePath)).toBe(true);
      expect(fs.readFileSync(claudePath, "utf8")).not.toContain("updated:");
      expect(fs.readFileSync(archivePath, "utf8")).toContain("updated: 2026-12-19");
      undoLastDiet(tmpDir);
      expect(fs.readFileSync(claudePath, "utf8")).toBe(dateOnlyOriginal);

      // 3. Mixed file: default moves ONLY high-impact line (line 3), leaving date-only line 2
      fs.writeFileSync(claudePath, mixedOriginal, "utf8");
      const applied = applyFixToProject(tmpDir);
      expect(applied.status).toBe("applied");
      expect(applied.movedLineNumbers).toEqual([3]);
      expect(applied.skippedLowImpactCount).toBe(1);
      const afterFix = fs.readFileSync(claudePath, "utf8");
      expect(afterFix).toContain("updated: 2026-12-19");
      expect(afterFix).not.toContain("timestamp:");
      expect(afterFix).toContain("Always run npm test.");
      const archived = fs.readFileSync(archivePath, "utf8");
      expect(archived).toContain("timestamp: 2026-12-19 14:30");
      expect(archived).not.toContain("updated:");

      const undone = undoLastDiet(tmpDir);
      expect(undone.restoredFiles).toContain("CLAUDE.md");
      expect(undone.removedFiles).toContain("docs/volatile-metadata.md");
      expect(fs.readFileSync(claudePath, "utf8")).toBe(mixedOriginal);
      expect(fs.existsSync(archivePath)).toBe(false);

      // End-to-end CLI smoke check on date-only file
      fs.writeFileSync(claudePath, dateOnlyOriginal, "utf8");
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const out = execFileSync(
        "node",
        [cliBin, "fix", tmpDir, "--project-only", "--no-color", "--lang", "ko", "--home-dir", path.join(tmpDir, "home"), "--cache-dir", path.join(tmpDir, "c"), "--claude-projects-dir", path.join(tmpDir, "l")],
        { encoding: "utf8" },
      );
      expect(out).toContain("system_prompt_changed");
      expect(out).toContain("[INFO]");
      expect(out).toContain("낮은 영향");
      expect(out).toContain("CLAUDE.md:2");
      expect(out).not.toContain("2026-12-19");

      // CLI --apply skips date-only lines unless --include-low-impact is supplied
      const cliSkip = execFileSync(
        "node",
        [cliBin, "fix", tmpDir, "--project-only", "--apply", "--no-color", "--lang", "ko", "--home-dir", path.join(tmpDir, "home"), "--cache-dir", path.join(tmpDir, "c"), "--claude-projects-dir", path.join(tmpDir, "l")],
        { encoding: "utf8" },
      );
      expect(cliSkip).toContain("--include-low-impact");
      expect(fs.readFileSync(claudePath, "utf8")).toBe(dateOnlyOriginal);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("recommends subagentPromptCacheTtl / experimental.cacheTtl with 2.0x vs 1.25x trade-off ONLY when >5m gap share is high", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-sub-ttl-"));
    const nowMs = Date.UTC(2026, 11, 19, 0, 0, 0);

    try {
      // Case A: High >5m TTL expiry ratio (4/5 = 80%)
      const highReport = buildFixReport({
        targetDir: tmpDir,
        projectOnly: true,
        homeDir: tmpDir,
        cacheDir: path.join(tmpDir, "empty-c"),
        claudeProjectsDir: path.join(tmpDir, "empty-l"),
        nowMs,
        observations: [],
        telemetry: {
          mainTurns: 30,
          mainCacheHitRatePct: 95,
          subagentTurns: 14,
          subagentCacheHitRatePct: 22,
          bustByReason: {
            ttlExpiry: { events: 4, tokens: 100000, extraUsd: 0.4 },
            prefixMutation: { events: 1, tokens: 20000, extraUsd: 0.1 },
            modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
          },
          subagentGapStats: {
            chainsCount: 3,
            gapPairs: 10,
            over5mPairs: 5,
            over5mBusts: 4,
            shortBusts: 1,
            modelSwitchBusts: 0,
            totalNonModelBusts: 5,
            over5mSharePct: 80,
            over5mRecacheTokens: 120000,
            write5mTokens: 200000,
          },
        },
      });
      const highSub = highReport.prescriptions.find((p) => p.cause === "subagent_low_hit")!;
      expect(highSub).toBeDefined();
      expect(highSub.evidence).toContain("80%");
      expect(highSub.action).toContain("subagentPromptCacheTtl");
      expect(highSub.action).toContain("experimental.cacheTtl");
      expect(highSub.action).toContain("2.0x");
      expect(highSub.action).toContain("1.25x");
      expect(highSub.action).toContain("v2.1.242");
      expect(highSub.action).toContain("v2.1.248");

      // Case B: Short gaps (0/6 >5m) -> must NOT recommend TTL setting; honestly mention prefix change
      const shortReport = buildFixReport({
        targetDir: tmpDir,
        projectOnly: true,
        homeDir: tmpDir,
        cacheDir: path.join(tmpDir, "empty-c"),
        claudeProjectsDir: path.join(tmpDir, "empty-l"),
        nowMs,
        observations: [],
        telemetry: {
          mainTurns: 30,
          mainCacheHitRatePct: 95,
          subagentTurns: 12,
          subagentCacheHitRatePct: 18,
          bustByReason: {
            ttlExpiry: { events: 0, tokens: 0, extraUsd: 0 },
            prefixMutation: { events: 3, tokens: 60000, extraUsd: 0.2 },
            modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
          },
          subagentGapStats: {
            chainsCount: 2,
            gapPairs: 6,
            over5mPairs: 0,
            over5mBusts: 0,
            shortBusts: 3,
            modelSwitchBusts: 0,
            totalNonModelBusts: 3,
            over5mSharePct: 0,
            over5mRecacheTokens: 0,
            write5mTokens: 150000,
          },
        },
      });
      const shortSub = shortReport.prescriptions.find((p) => p.cause === "subagent_low_hit")!;
      expect(shortSub).toBeDefined();
      expect(shortSub.title).toContain("프리픽스 변경 가능성");
      expect(shortSub.action).not.toContain("subagentPromptCacheTtl");
      expect(shortSub.action).not.toContain("experimental.cacheTtl");
      expect(shortSub.action).toContain("권하지 않습니다");
      expect(shortSub.action).toContain("2.0x");
      expect(shortSub.action).toContain("1.25x");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("classifies date-only headers as INFO low-impact and time/timestamp/dynamic lines as WARN", () => {
    const dateOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-date-only-"));
    const dynamicDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-dynamic-"));
    const nowMs = Date.UTC(2026, 11, 19, 0, 0, 0);

    try {
      // Case 1: date-only frontmatter (e.g. updated: 2026-12-18) -> INFO "낮은 영향"
      fs.mkdirSync(path.join(dateOnlyDir, ".claude"), { recursive: true });
      fs.writeFileSync(
        path.join(dateOnlyDir, ".claude", "note.md"),
        "---\npath: ~/proj\nupdated: 2026-12-18\n---\n# Note\n",
      );
      const lowReport = buildFixReport({
        targetDir: dateOnlyDir,
        projectOnly: true,
        homeDir: dateOnlyDir,
        cacheDir: path.join(dateOnlyDir, "c"),
        claudeProjectsDir: path.join(dateOnlyDir, "l"),
        nowMs,
        observations: [],
      });
      const lowSys = lowReport.prescriptions.find((p) => p.cause === "system_prompt_changed");
      expect(lowSys).toBeDefined();
      expect(lowSys!.severity).toBe("info");
      expect(lowSys!.title).toContain("낮은 영향");
      const lowFormatted = formatFixReport(lowReport, { lang: "ko", color: false });
      expect(lowFormatted).toContain("[INFO]");
      expect(lowFormatted).not.toContain("[WARN]");
      expect(lowFormatted).not.toContain("2026-12-18");

      // Case 2: HH:MM time -> WARN
      fs.writeFileSync(
        path.join(dynamicDir, "CLAUDE.md"),
        "# Rules\nupdated: 2026-12-18 14:30\n- Keep tests green.\n",
      );
      const timeReport = buildFixReport({
        targetDir: dynamicDir,
        projectOnly: true,
        homeDir: dynamicDir,
        cacheDir: path.join(dynamicDir, "c"),
        claudeProjectsDir: path.join(dynamicDir, "l"),
        nowMs,
        observations: [],
      });
      const timeSys = timeReport.prescriptions.find((p) => p.cause === "system_prompt_changed");
      expect(timeSys?.severity).toBe("warning");

      // Case 3: unix timestamp key -> WARN
      fs.writeFileSync(
        path.join(dynamicDir, "CLAUDE.md"),
        "# Rules\ntimestamp: 2026-12-18\n- Keep tests green.\n",
      );
      const tsReport = buildFixReport({
        targetDir: dynamicDir,
        projectOnly: true,
        homeDir: dynamicDir,
        cacheDir: path.join(dynamicDir, "c"),
        claudeProjectsDir: path.join(dynamicDir, "l"),
        nowMs,
        observations: [],
      });
      expect(tsReport.prescriptions.find((p) => p.cause === "system_prompt_changed")?.severity).toBe("warning");

      // Case 4: dynamic shell command -> WARN
      fs.writeFileSync(
        path.join(dynamicDir, "CLAUDE.md"),
        "# Rules\ndate: $(date +%F)\n- Keep tests green.\n",
      );
      const dynReport = buildFixReport({
        targetDir: dynamicDir,
        projectOnly: true,
        homeDir: dynamicDir,
        cacheDir: path.join(dynamicDir, "c"),
        claudeProjectsDir: path.join(dynamicDir, "l"),
        nowMs,
        observations: [],
      });
      expect(dynReport.prescriptions.find((p) => p.cause === "system_prompt_changed")?.severity).toBe("warning");
    } finally {
      fs.rmSync(dateOnlyDir, { recursive: true, force: true });
      fs.rmSync(dynamicDir, { recursive: true, force: true });
    }
  });
});
