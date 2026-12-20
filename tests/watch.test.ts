import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  collectWatchSnapshot,
  displayWidth,
  fitLine,
  normalizeWatchKey,
  renderWatchFixOverlay,
  renderWatchFrame,
  renderWatchSkillsOverlay,
  runWatchDashboard,
  stripAnsi,
} from "../packages/cli/src/watch.mjs";

describe("leakmeter watch terminal dashboard", () => {
  it("computes CJK + ANSI displayWidth and clamps every rendered line to 80 columns", () => {
    expect(displayWidth("\x1b[32m캐시 96%\x1b[0m")).toBe(8);
    expect(displayWidth("⚠")).toBe(2);

    const truncated = fitLine("\x1b[33m아주긴한국어텍스트와영문LongText1234567890\x1b[0m", 18);
    expect(displayWidth(truncated)).toBeLessThanOrEqual(18);
    expect(truncated.endsWith("\x1b[0m")).toBe(true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cd-watch-"));
    const projLogs = path.join(tmpDir, "claude-logs", "proj-a");
    fs.mkdirSync(projLogs, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);

    try {
      fs.writeFileSync(
        path.join(tmpDir, "CLAUDE.md"),
        "# App\n- Always run npm test.\n",
      );
      fs.writeFileSync(
        path.join(projLogs, "sess.jsonl"),
        [
          JSON.stringify({
            sessionId: "raw-secret-uuid-999",
            isSidechain: false,
            timestamp: new Date(nowMs - 3600_000).toISOString(),
            message: {
              id: "w1",
              model: "claude-opus-5-5",
              content: [{ type: "text", text: "RAW_PROMPT_MUST_NEVER_RENDER" }],
              usage: {
                input_tokens: 100,
                output_tokens: 200,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 30_000,
                cache_creation: { ephemeral_5m_input_tokens: 30_000, ephemeral_1h_input_tokens: 0 },
              },
            },
          }),
          JSON.stringify({
            sessionId: "raw-secret-uuid-999",
            isSidechain: false,
            timestamp: new Date(nowMs - 2000_000).toISOString(),
            message: {
              id: "w2",
              model: "claude-opus-5-5",
              usage: {
                input_tokens: 50,
                output_tokens: 100,
                cache_read_input_tokens: 1000,
                cache_creation_input_tokens: 28_000,
                cache_creation: { ephemeral_5m_input_tokens: 28_000, ephemeral_1h_input_tokens: 0 },
              },
            },
          }),
          JSON.stringify({
            sessionId: "raw-secret-uuid-999",
            isSidechain: true,
            timestamp: new Date(nowMs - 1500_000).toISOString(),
            message: {
              id: "ws1",
              model: "claude-haiku-5-5",
              usage: {
                input_tokens: 50,
                output_tokens: 50,
                cache_read_input_tokens: 2_000,
                cache_creation_input_tokens: 12_000,
                cache_creation: { ephemeral_5m_input_tokens: 12_000, ephemeral_1h_input_tokens: 0 },
              },
            },
          }),
        ].join("\n") + "\n",
      );

      const snapshot = collectWatchSnapshot({
        days: 7,
        targetDir: tmpDir,
        homeDir: tmpDir,
        claudeProjectsDir: path.join(tmpDir, "claude-logs"),
        cacheDir: path.join(tmpDir, "obs-cache"),
        projectOnly: true,
        nowMs,
        observations: [
          {
            ts: nowMs - 600_000,
            sid: "aabbccddeeff",
            h5Pct: 30,
            h5ResetsAt: Math.floor((nowMs + 7200_000) / 1000),
            d7Pct: 22,
            d7ResetsAt: Math.floor((nowMs + 86400_000 * 3) / 1000),
            misses: 1,
            missRecacheTokens: 20_000,
            missCauses: { tools_changed: 1 },
          },
          {
            ts: nowMs - 120_000,
            sid: "aabbccddeeff",
            h5Pct: 38,
            h5ResetsAt: Math.floor((nowMs + 7200_000) / 1000),
            d7Pct: 24,
            d7ResetsAt: Math.floor((nowMs + 86400_000 * 3) / 1000),
            misses: 2,
            missRecacheTokens: 55_000,
            missCauses: { tools_changed: 2 },
          },
        ],
      });

      for (const width of [80, 100, 120]) {
        const frame = renderWatchFrame(snapshot, { width, color: true });
        const lines = frame.trimEnd().split("\n");
        for (const line of lines) {
          expect(displayWidth(line)).toBeLessThanOrEqual(width);
        }
        const plain = stripAnsi(frame);
        expect(plain).toContain("한도 5h 38%");
        expect(plain).toContain("7d 24%");
        expect(plain).toContain("미스 직후 한도 변화(관찰, 인과 아님): +8%p");
        expect(plain).toContain("미스 원인: 도구변경 2");
        expect(plain).toContain("처방:");
        expect(plain).toContain("7일 추세");
        expect(plain).toContain("최악 세션 Top 5");
        expect(plain).toContain("설정 진단 요약");
        expect(plain).toContain("Session #1");
        expect(plain).not.toContain("$"); // subscriber mode hides $
        expect(plain).not.toContain("raw-secret-uuid-999");
        expect(plain).not.toContain("RAW_PROMPT_MUST_NEVER_RENDER");
      }

      // API mode (no rate-limit observations) keeps $ figures
      const apiSnapshot = collectWatchSnapshot({
        days: 7,
        targetDir: tmpDir,
        homeDir: tmpDir,
        claudeProjectsDir: path.join(tmpDir, "claude-logs"),
        cacheDir: path.join(tmpDir, "empty-obs-cache"),
        projectOnly: true,
        nowMs,
        observations: [],
      });
      const apiPlain = stripAnsi(renderWatchFrame(apiSnapshot, { width: 100, color: false }));
      expect(apiPlain).toContain("$");

      // End-to-end --once run
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const out = execFileSync(
        "node",
        [
          cliBin,
          "watch",
          tmpDir,
          "--project-only",
          "--once",
          "--no-color",
          "--claude-projects-dir",
          path.join(tmpDir, "claude-logs"),
          "--home-dir",
          tmpDir,
        ],
        { encoding: "utf8" },
      );
      expect(out).toContain("Leakmeter Watch (7d)");
      expect(out).toContain("Session #1");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("applies relative 7d trend zoom, keeps the cache-write breakdown untruncated at 80 cols, softens global secret label, and clamps overlays", () => {
    const mockSnapshot = {
      days: 7,
      updatedAtMs: Date.UTC(2026, 11, 19, 12, 0, 0),
      telemetry: {
        cacheHitRatePct: 95.1,
        mainCacheHitRatePct: 96,
        subagentCacheHitRatePct: 42,
        mainWarmTurns: 40,
        subagentWarmTurns: 8,
        subagentChainsCount: 2,
        singleTurnSubagentChains: 0,
        cacheBustEvents: 48,
        bustByReason: {
          ttlExpiry: { events: 43, tokens: 0, extraUsd: 0 },
          prefixMutation: { events: 5, tokens: 0, extraUsd: 0 },
          modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
        },
        coldStartWriteTokens: 1_200_000,
        incrementalWriteTokens: 4_500_000,
        cacheBustWriteTokens: 6_100_000,
        sessionsCount: 18,
        turnsCount: 940,
        dailyTrend: [
          { date: "2026-12-17", turns: 120, cacheHitRatePct: 92.6, bustEvents: 5, bustExtraUsd: 0 },
          { date: "2026-12-18", turns: 140, cacheHitRatePct: 97.7, bustEvents: 2, bustExtraUsd: 0 },
        ],
        worstSessions: [],
      },
      limitSummary: {
        latestFiveHour: { usedPct: 30, resetsAt: null },
        latestSevenDay: null,
        totalEntries: 1,
        missIntervals: 0,
        missCauses: {},
      },
      scan: {
        grade: "B",
        healthScore: 80,
        startupTokens: 8700,
        contextWindowPct: 0.9,
        contextWindowTokens: 1_000_000,
        mcpServers: [],
        secrets: [{ fileName: "~/.claude.json", line: 4, kind: "GitHub Token", maskedPreview: "gho_ab••••••1234", scope: "global" }],
        findings: [
          {
            ruleId: "SECRET_EXPOSURE_RISK",
            severity: "warning",
            scope: "global",
            saveableTokens: 0,
            affected: ["~/.claude.json:4 (gho_ab••••••1234)"],
          },
        ],
      },
      fixReport: { prescriptions: [] },
      sessionAudit: null,
    };

    const frame = renderWatchFrame(mockSnapshot as unknown as Parameters<typeof renderWatchFrame>[0], { width: 80, color: true });
    const plain = stripAnsi(frame);
    expect(plain).toContain("확대");
    expect(plain).toContain("로컬 토큰 1건");
    expect(plain).toContain("[주의·로컬]");
    expect(plain).not.toContain("[긴급]");

    const bucketLine = plain.split("\n").find((l) => l.includes("쓰기 ")) ?? "";
    expect(bucketLine).toContain("쓰기 ");
    expect(bucketLine).not.toContain("…");
    expect(displayWidth(bucketLine)).toBeLessThanOrEqual(80);

    const en = stripAnsi(
      renderWatchFrame(mockSnapshot as unknown as Parameters<typeof renderWatchFrame>[0], { width: 80, color: false, lang: "en" }),
    );
    expect(en).toContain("[WARN·local]");
    expect(en).toContain("[q] quit");
    expect(en).not.toMatch(/[가-힣]/);
    expect(en.split("\n").find((l) => l.startsWith("Write extra")) ?? "").not.toContain("…");

    for (const width of [80, 100, 120]) {
      const fixOverlay = renderWatchFixOverlay(
        {
          estimatedSavedTokens: 1200,
          hasProjectFixes: true,
          projectActions: [
            { risk: "safe", titleKo: "상단 변동 메타데이터 2줄 분리", detailKo: "docs/volatile-metadata.md로 이동", estimatedSavedTokens: 16 },
          ],
          globalActions: [
            { titleKo: "~/.claude.json GitHub 토큰 전환", detailKo: "`--apply --global`" },
          ],
        },
        { width, color: true },
      );
      for (const line of fixOverlay.trimEnd().split("\n")) {
        expect(displayWidth(line)).toBeLessThanOrEqual(width);
      }

      const skillsOverlay = renderWatchSkillsOverlay(
        {
          days: 14,
          catalogSource: "local-marketplace",
          ghostAudit: {
            status: "ok",
            unusedSkills: [{ dirName: "old-skill-name", l1Tokens: 45 }],
            ghostMcps: [{ cleanKey: "figma" }],
            unusedPlugins: [],
            passivePlugins: [{ slug: "ponytail" }],
            unusedSkillL1Tokens: 45,
          },
          recommendations: [
            {
              slug: "typescript-lsp",
              reviewedBy: "anthropic",
              addsMcp: false,
              tokenImpact: "lsp",
              reasonsKo: ["최근 14일간 .ts 편집 20회"],
              installCommand: "/plugin install typescript-lsp@claude-plugins-official",
            },
          ],
        },
        { width, color: true },
      );
      for (const line of skillsOverlay.trimEnd().split("\n")) {
        expect(displayWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe("leakmeter watch keyboard + redraw", () => {
  it("maps Korean-layout keys and ignores escape sequences", () => {
    expect(normalizeWatchKey("ㄹ")).toBe("f");
    expect(normalizeWatchKey("ㄴ")).toBe("s");
    expect(normalizeWatchKey("ㅂ")).toBe("q");
    expect(normalizeWatchKey("F")).toBe("f");
    expect(normalizeWatchKey("\u001b[A")).toBe("");
    expect(normalizeWatchKey("\u001b")).toBe("\u001b");
  });

  it("opens the fix overlay on a Hangul key, quits on ㅂ, and never clears the whole screen", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-watch-tty-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# repo\n");
    const out: string[] = [];
    const stdout = Object.assign(new EventEmitter(), {
      isTTY: true,
      columns: 80,
      rows: 40,
      write: (chunk: string) => (out.push(chunk), true),
    });
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: () => stdin,
      resume: () => stdin,
      pause: () => stdin,
    });
    try {
      const done = runWatchDashboard({
        homeDir: home,
        targetDir: repo,
        cacheDir: path.join(tmp, "cache"),
        claudeProjectsDir: path.join(home, ".claude", "projects"),
        codexSessionsDir: path.join(tmp, "codex"),
        opencodeDir: path.join(tmp, "opencode"),
        projectOnly: true,
        intervalMs: 60_000,
        color: false,
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
      });
      stdin.emit("data", Buffer.from("ㄹ"));
      await new Promise((r) => setTimeout(r, 300));
      expect(out.join("")).toContain("자동 보완 미리보기 ·");
      stdin.emit("data", Buffer.from("ㅂ"));
      await done;
      const frames = out.join("");
      expect(frames).not.toContain("\x1b[H\x1b[J");
      expect(frames).toContain("\x1b[?2026h");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
