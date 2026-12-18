import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeTranscriptForStatusline,
  classifyExistingStatusline,
  computeTtlState,
  formatStatusline,
  installStatusline,
  isEphemeralBinPath,
  parseStatuslineInput,
} from "../packages/cli/src/statusline.mjs";

describe("leakmeter statusline engine, TTL, incremental offset cache & --install", () => {
  it("parses official Claude Code statusLine stdin schema safely", () => {
    const parsed = parseStatuslineInput(
      JSON.stringify({
        session_id: "sess-abc",
        transcript_path: "/tmp/demo.jsonl",
        model: { id: "claude-opus-5-5", display_name: "Opus" },
        context_window: {
          current_usage: {
            input_tokens: 10,
            cache_read_input_tokens: 12000,
            cache_creation_input_tokens: 200,
          },
        },
        prompt_cache: {
          warm: true,
          ttl: "1h",
          expires_at: 1800003600,
          hit_ratio: 0.96,
        },
      }),
    );

    expect(parsed.sessionId).toBe("sess-abc");
    expect(parsed.transcriptPath).toBe("/tmp/demo.jsonl");
    expect(parsed.modelId).toBe("claude-opus-5-5");
    expect(parsed.promptCache?.ttl).toBe("1h");
    expect(parseStatuslineInput("")).toEqual({});
    expect(parseStatuslineInput("{not valid json")).toEqual({});
  });

  it("computes 5m/1h TTL countdown, active vs expired, and prompt_cache fallback", () => {
    const baseMs = Date.UTC(2026, 11, 18, 12, 0, 0);

    const active5m = computeTtlState({
      lastCacheTsMs: baseMs,
      activeTtlSec: 300,
      nowMs: baseMs + 108_000, // 3:12 left
      lang: "ko",
    });
    expect(active5m.state).toBe("active");
    expect(active5m.remainingSec).toBe(192);
    expect(active5m.label).toBe("3:12");

    const expired = computeTtlState({
      lastCacheTsMs: baseMs,
      activeTtlSec: 300,
      nowMs: baseMs + 305_000,
      lang: "ko",
    });
    expect(expired.state).toBe("expired");
    expect(expired.label).toBe("만료");

    const active1h = computeTtlState({
      lastCacheTsMs: baseMs,
      activeTtlSec: 3600,
      nowMs: baseMs + 600_000,
      lang: "ko",
    });
    expect(active1h.state).toBe("active");
    expect(active1h.label).toBe("50:00");

    const fromStdin = computeTtlState({
      lastCacheTsMs: 0,
      activeTtlSec: 300,
      promptCache: { ttl: "1h", expires_at: Math.floor((baseMs + 120_000) / 1000) },
      nowMs: baseMs,
      lang: "en",
    });
    expect(fromStdin.state).toBe("active");
    expect(fromStdin.label).toBe("2:00");

    // TTL > 60 minutes formats as `1h12m`
    const overHour = computeTtlState({
      lastCacheTsMs: 0,
      activeTtlSec: 3600,
      promptCache: { ttl: "1h", expires_at: Math.floor((baseMs + 72 * 60_000) / 1000) },
      nowMs: baseMs,
      lang: "ko",
    });
    expect(overHour.state).toBe("active");
    expect(overHour.label).toBe("1h12m");
  });

  it("reads incrementally via os.tmpdir offset cache, handles streaming dedup & subagents, and leaks zero prompt text", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cd-statusline-"));
    const cacheDir = path.join(tmpDir, "cache");
    const sessDir = path.join(tmpDir, "sess-live", "subagents");
    fs.mkdirSync(sessDir, { recursive: true });
    const transcriptPath = path.join(tmpDir, "sess-live.jsonl");
    const subPath = path.join(sessDir, "agent-1.jsonl");
    const secretPrompt = "PRIVATE_USER_PROMPT_MUST_NOT_LEAK";
    const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);

    try {
      const turn1Partial = JSON.stringify({
        sessionId: "sess-live",
        isSidechain: false,
        timestamp: new Date(t0).toISOString(),
        message: {
          id: "m-1",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: secretPrompt }],
          usage: {
            input_tokens: 100,
            output_tokens: 10,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 50_000,
            cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
      fs.writeFileSync(transcriptPath, `${turn1Partial}\n`, "utf8");

      const m1 = analyzeTranscriptForStatusline({
        transcriptPath,
        sessionId: "sess-live",
        nowMs: t0 + 30_000,
        cacheDir,
      });
      expect(m1.usedCache).toBe(false);
      expect(m1.mainTurns).toBe(1);
      expect(m1.mainWarmTurns).toBe(0);
      expect(m1.mainHitPct).toBeNull();
      expect(m1.mainHitInclColdPct).toBe(0);
      expect(m1.sessionLeakUsd).toBe(0); // Turn-1 cold start excluded from main leak!
      expect(m1.ttl.label).toBe("4:30");

      // Append final streaming update for m-1 + Turn 2 cache read + Turn 3 mid-session cache bust + sibling subagent cold miss
      const turn1Final = JSON.stringify({
        sessionId: "sess-live",
        isSidechain: false,
        timestamp: new Date(t0).toISOString(),
        message: {
          id: "m-1",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 300,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 50_000,
            cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
      const turn2Hit = JSON.stringify({
        sessionId: "sess-live",
        isSidechain: false,
        timestamp: new Date(t0 + 40_000).toISOString(),
        message: {
          id: "m-2",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 50,
            output_tokens: 200,
            cache_read_input_tokens: 50_000,
            cache_creation_input_tokens: 1_000,
            cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
      const turn3Bust = JSON.stringify({
        sessionId: "sess-live",
        isSidechain: false,
        timestamp: new Date(t0 + 108_000).toISOString(),
        message: {
          id: "m-3",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 50,
            output_tokens: 150,
            cache_read_input_tokens: 2_000,
            cache_creation_input_tokens: 48_000,
            cache_creation: { ephemeral_5m_input_tokens: 48_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
      fs.appendFileSync(
        transcriptPath,
        `${turn1Final}\n${turn2Hit}\n${turn3Bust}\n`,
        "utf8",
      );

      const subMiss = JSON.stringify({
        sessionId: "sess-live",
        isSidechain: true,
        timestamp: new Date(t0 + 90_000).toISOString(),
        message: {
          id: "sub-1",
          model: "claude-haiku-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 200,
            cache_read_input_tokens: 5_000,
            cache_creation_input_tokens: 25_000,
            cache_creation: { ephemeral_5m_input_tokens: 25_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      });
      fs.writeFileSync(subPath, `${subMiss}\n`, "utf8");

      const m2 = analyzeTranscriptForStatusline({
        transcriptPath,
        sessionId: "sess-live",
        nowMs: t0 + 216_000,
        cacheDir,
      });
      expect(m2.usedCache).toBe(true);
      expect(m2.mainTurns).toBe(3); // m-1 deduped!
      expect(m2.subTurns).toBe(1);
      expect(m2.subWarmTurns).toBe(0);
      expect(m2.subHitPct).toBeNull(); // 1-turn chain excluded from primary hit rate
      expect(m2.subHitInclColdPct).toBe(17);
      expect(m2.ttl.label).toBe("3:12");
      expect(m2.sessionLeakUsd).toBeGreaterThan(0.2);

      // 3rd call with no new bytes reads 0 bytes from transcript!
      const m3 = analyzeTranscriptForStatusline({
        transcriptPath,
        sessionId: "sess-live",
        nowMs: t0 + 220_000,
        cacheDir,
      });
      expect(m3.usedCache).toBe(true);
      expect(m3.bytesReadThisCall).toBe(0);

      const lineKo = formatStatusline(m2, { lang: "ko", color: false });
      expect(lineKo).toContain("캐시");
      expect(lineKo).toContain("서브 -- (n=0)");
      expect(lineKo).not.toContain("⚠");
      expect(lineKo).toContain("TTL 3:12");
      expect(lineKo).toContain("세션 누수 $");
      expect(lineKo).not.toContain(secretPrompt);

      // Privacy check on tmpdir cache contents
      const cacheFiles = fs.readdirSync(cacheDir);
      expect(cacheFiles.length).toBe(1);
      const cacheRaw = fs.readFileSync(path.join(cacheDir, cacheFiles[0]), "utf8");
      expect(cacheRaw).not.toContain(secretPrompt);
      expect(cacheRaw).not.toContain(tmpDir);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles >2.5MB large transcript via tail-slice quickly and safely", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cd-big-sl-"));
    const cacheDir = path.join(tmpDir, "cache");
    const bigPath = path.join(tmpDir, "big.jsonl");
    const pad = "Z".repeat(2000);
    const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);

    try {
      const rows = Array.from({ length: 1600 }, (_, i) =>
        JSON.stringify({
          sessionId: "big-sess",
          isSidechain: false,
          timestamp: new Date(t0 + i * 1000).toISOString(),
          message: {
            id: `m-${i}`,
            model: "claude-sonnet-5-5",
            content: [{ type: "text", text: pad }],
            usage: {
              input_tokens: 10,
              output_tokens: 50,
              cache_read_input_tokens: 45_000,
              cache_creation_input_tokens: 500,
              cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 0 },
            },
          },
        }),
      );
      fs.writeFileSync(bigPath, `${rows.join("\n")}\n`, "utf8");
      expect(fs.statSync(bigPath).size).toBeGreaterThan(2.5 * 1024 * 1024);

      const tStart = performance.now();
      const metrics = analyzeTranscriptForStatusline({
        transcriptPath: bigPath,
        nowMs: t0 + 1610 * 1000,
        cacheDir,
      });
      const elapsedMs = performance.now() - tStart;

      expect(metrics.mainHitPct).toBe(99);
      expect(metrics.bytesReadThisCall).toBeLessThanOrEqual(2 * 1024 * 1024 + 4096);
      expect(elapsedMs).toBeLessThan(150);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("installs direct node bin path into isolated temp HOME, skips backup when already installed, and preserves foreign/legacy entries", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "lm-home-"));
    const settingsPath = path.join(tmpHome, ".claude", "settings.json");
    const expectedCliBin = fs.realpathSync(
      path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs"),
    );
    const expectedCommand = `node ${JSON.stringify(expectedCliBin)} statusline`;

    try {
      // 0. Ownership classification recognizes both leakmeter and legacy contextdiet
      expect(classifyExistingStatusline({ command: expectedCommand })).toEqual({
        isOwn: true,
        isLegacy: false,
      });
      expect(classifyExistingStatusline({ command: "npx -y leakmeter statusline" })).toEqual({
        isOwn: true,
        isLegacy: false,
      });
      expect(
        classifyExistingStatusline({ command: "node /mock/contextdiet.mjs statusline" }),
      ).toEqual({
        isOwn: true,
        isLegacy: true,
      });
      expect(classifyExistingStatusline({ command: "npx -y ccusage statusline" })).toEqual({
        isOwn: false,
        isLegacy: false,
      });

      // Ephemeral npx cache path detection
      expect(isEphemeralBinPath("/Users/dev/.npm/_npx/abc123/node_modules/leakmeter/bin/leakmeter.mjs")).toBe(true);
      expect(isEphemeralBinPath("/opt/homebrew/lib/node_modules/leakmeter/bin/leakmeter.mjs")).toBe(false);

      // 1. Fresh install creates settings.json with direct `node "<abs>/bin/leakmeter.mjs" statusline`
      const r1 = installStatusline({
        homeDir: tmpHome,
        nowMs: 1_700_000_000_000,
      });
      expect(r1.status).toBe("installed");
      expect(r1.backupPath).toBeNull();
      expect(r1.ephemeralPath).toBe(false);
      const s1 = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      expect(s1.statusLine).toEqual({
        type: "command",
        command: expectedCommand,
        padding: 0,
      });

      // 2. Re-install when foreign statusLine already exists must NOT overwrite; must create backup and notify
      const customConfig = {
        theme: "dark",
        statusLine: { type: "command", command: "~/.claude/my-existing.sh", padding: 1 },
      };
      fs.writeFileSync(settingsPath, `${JSON.stringify(customConfig, null, 2)}\n`, "utf8");

      const r2 = installStatusline({
        homeDir: tmpHome,
        nowMs: 1_700_000_010_000,
      });
      expect(r2.status).toBe("existing_preserved");
      expect(r2.isExistingOurs).toBe(false);
      expect(r2.isLegacy).toBe(false);
      expect(r2.backupPath).toBeTruthy();
      expect(r2.backupPath).toContain("leakmeter-backup-");
      expect(fs.existsSync(r2.backupPath!)).toBe(true);
      const s2After = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      expect(s2After.statusLine.command).toBe("~/.claude/my-existing.sh");
      expect(s2After.theme).toBe("dark");

      // 3. Merge into existing settings.json that had NO statusLine
      fs.writeFileSync(settingsPath, `${JSON.stringify({ model: "opus", permissions: {} }, null, 2)}\n`, "utf8");
      const r3 = installStatusline({
        homeDir: tmpHome,
        nowMs: 1_700_000_020_000,
      });
      expect(r3.status).toBe("installed");
      expect(r3.backupPath).toBeTruthy();
      expect(fs.existsSync(r3.backupPath!)).toBe(true);
      const s3After = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      expect(s3After.model).toBe("opus");
      expect(s3After.statusLine.command).toBe(expectedCommand);

      // 4. Re-install when Leakmeter is ALREADY installed: no new backup, prints "Already installed", no manual guide
      const backupsBefore = fs
        .readdirSync(path.join(tmpHome, ".claude"))
        .filter((f) => f.includes("leakmeter-backup-"));
      const r4 = installStatusline({
        homeDir: tmpHome,
        nowMs: 1_700_000_030_000,
      });
      expect(r4.status).toBe("already_installed");
      expect(r4.backupPath).toBeNull();
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const out = execFileSync(
        "node",
        [cliBin, "statusline", "--install", "--home-dir", tmpHome],
        { encoding: "utf8" },
      );
      expect(out).toContain("Already installed");
      expect(out).not.toContain("To switch manually");
      const backupsAfter = fs
        .readdirSync(path.join(tmpHome, ".claude"))
        .filter((f) => f.includes("leakmeter-backup-"));
      expect(backupsAfter.length).toBe(backupsBefore.length);

      // 5. Legacy contextdiet statusLine is recognized as ours (legacy) and preserved safely
      fs.writeFileSync(
        settingsPath,
        `${JSON.stringify({ statusLine: { type: "command", command: "node /mock/contextdiet.mjs statusline", padding: 0 } }, null, 2)}\n`,
        "utf8",
      );
      const legacyOut = execFileSync(
        "node",
        [cliBin, "statusline", "--install", "--home-dir", tmpHome],
        { encoding: "utf8" },
      );
      expect(legacyOut).toContain("legacy ContextDiet (now Leakmeter) statusLine found");
      expect(legacyOut).toContain("preserved without overwriting");
      expect(legacyOut).toContain(expectedCliBin);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("prioritizes official stdin prompt_cache & rate_limits, keeps subagent from transcript, hides $ in subscriber mode, and enforces 80 cols", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-official-"));
    const cacheDir = path.join(tmpDir, "cache");
    const sessDir = path.join(tmpDir, "sess-sub", "subagents");
    fs.mkdirSync(sessDir, { recursive: true });
    const transcriptPath = path.join(tmpDir, "sess-sub.jsonl");
    const subPath = path.join(sessDir, "agent-1.jsonl");
    const baseMs = Date.UTC(2026, 11, 19, 0, 0, 0);
    const resetEpoch = Math.floor((baseMs + 2 * 3600_000 + 10 * 60_000) / 1000);
    const ttlExpiresEpoch = Math.floor((baseMs + 47 * 60_000 + 12_000) / 1000);

    try {
      // Transcript has 10% main hit (should be overridden by stdin prompt_cache.hit_ratio = 0.91)
      fs.writeFileSync(
        transcriptPath,
        `${JSON.stringify({
          sessionId: "sess-sub",
          isSidechain: false,
          timestamp: new Date(baseMs - 60_000).toISOString(),
          message: {
            id: "main-1",
            model: "claude-opus-5-5",
            usage: {
              input_tokens: 100,
              output_tokens: 100,
              cache_read_input_tokens: 1_000,
              cache_creation_input_tokens: 9_000,
              cache_creation: { ephemeral_5m_input_tokens: 9_000, ephemeral_1h_input_tokens: 0 },
            },
          },
        })}\n`,
      );
      // Subagent transcript: 1 cold turn + 5 warm turns (n=5) -> 18% hit after Turn 1
      const subLines = [
        {
          sessionId: "sess-sub",
          isSidechain: true,
          timestamp: new Date(baseMs - 60_000).toISOString(),
          message: {
            id: "sub-0",
            model: "claude-haiku-5-5",
            usage: {
              input_tokens: 0,
              output_tokens: 50,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 10_000,
              cache_creation: { ephemeral_5m_input_tokens: 10_000, ephemeral_1h_input_tokens: 0 },
            },
          },
        },
        ...Array.from({ length: 5 }, (_, i) => ({
          sessionId: "sess-sub",
          isSidechain: true,
          timestamp: new Date(baseMs - (50 - i * 5) * 1000).toISOString(),
          message: {
            id: `sub-${i + 1}`,
            model: "claude-haiku-5-5",
            usage: {
              input_tokens: 0,
              output_tokens: 50,
              cache_read_input_tokens: 1_800,
              cache_creation_input_tokens: 8_200,
              cache_creation: { ephemeral_5m_input_tokens: 8_200, ephemeral_1h_input_tokens: 0 },
            },
          },
        })),
      ];
      fs.writeFileSync(subPath, `${subLines.map((l) => JSON.stringify(l)).join("\n")}\n`);

      const stdinData = parseStatuslineInput(
        JSON.stringify({
          session_id: "sess-sub",
          transcript_path: transcriptPath,
          model: { id: "claude-opus-5-5", display_name: "Opus" },
          rate_limits: {
            five_hour: { used_percentage: 42, resets_at: resetEpoch },
            seven_day: { used_percentage: 27, resets_at: resetEpoch + 86_400 * 4 },
          },
          prompt_cache: {
            warm: true,
            caching_observed: true,
            ttl: "1h",
            expires_at: ttlExpiresEpoch,
            requests: 18,
            misses: 2,
            expected_rebuilds: 0,
            hit_ratio: 0.91,
            cache_write_tokens: 55_000,
            miss_recache_tokens: 42_000,
            last_miss_at: Math.floor((baseMs - 10_000) / 1000),
            last_miss_cause: {
              causes: ["tools_changed"],
              tools_added: ["mcp__demo__ping"],
              tools_removed: [],
              system_char_delta: 0,
            },
            miss_causes: { tools_changed: 2 },
            recache_tokens_if_cold: 110_000,
          },
        }),
      );

      expect(stdinData.rateLimits?.fiveHour?.usedPct).toBe(42);
      expect(stdinData.rateLimits?.sevenDay?.usedPct).toBe(27);
      expect(stdinData.promptCache?.hit_ratio).toBe(0.91);
      expect(stdinData.promptCache?.last_miss_cause?.causes).toEqual(["tools_changed"]);

      const metrics = analyzeTranscriptForStatusline({
        transcriptPath: stdinData.transcriptPath,
        sessionId: stdinData.sessionId,
        modelId: stdinData.modelId,
        promptCache: stdinData.promptCache,
        rateLimits: stdinData.rateLimits,
        nowMs: baseMs,
        cacheDir,
        lang: "ko",
      });

      expect(metrics.mode).toBe("subscriber");
      expect(metrics.mainHitSource).toBe("stdin_prompt_cache");
      expect(metrics.mainHitPct).toBe(91);
      expect(metrics.subTurns).toBe(6);
      expect(metrics.subWarmTurns).toBe(5);
      expect(metrics.subHitPct).toBe(18);
      expect(metrics.subHitInclColdPct).toBe(15);
      expect(metrics.ttl.source).toBe("stdin_prompt_cache");
      expect(metrics.ttl.label).toBe("47:12");
      expect(metrics.misses).toBe(2);
      expect(metrics.newMiss).toBe(true);

      const koLine = formatStatusline(metrics, { lang: "ko", color: false, nowMs: baseMs });
      expect(koLine).toContain("5h 42% ↺2:10");
      expect(koLine).toContain("캐시 91%");
      expect(koLine).toContain("서브 18% (n=5)");
      expect(koLine).toContain("미스 2 도구변경");
      expect(koLine).toContain("TTL 47:12");
      expect(koLine).not.toContain("$");

      // Display column width must stay <= 80
      const visCols = (s: string) => {
        let w = 0;
        for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
          const cp = ch.codePointAt(0)!;
          w +=
            (cp >= 0xac00 && cp <= 0xd7a3) ||
            (cp >= 0x1100 && cp <= 0x115f) ||
            cp === 0x26a0
              ? 2
              : 1;
        }
        return w;
      };
      expect(visCols(koLine)).toBeLessThanOrEqual(80);

      // Next call with same miss count should NOT flag newMiss
      const metrics2 = analyzeTranscriptForStatusline({
        transcriptPath: stdinData.transcriptPath,
        sessionId: stdinData.sessionId,
        modelId: stdinData.modelId,
        promptCache: stdinData.promptCache,
        rateLimits: stdinData.rateLimits,
        nowMs: baseMs + 5_000,
        cacheDir,
        lang: "ko",
      });
      expect(metrics2.newMiss).toBe(false);

      // Very narrow terminal still clamps cleanly
      const narrow = formatStatusline(metrics, { lang: "ko", color: true, columns: 40, nowMs: baseMs });
      expect(visCols(narrow)).toBeLessThanOrEqual(40);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("excludes Turn-1 write from statusline leak and hides sub % when warm sample n < 5", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-sl-2turn-"));
    const cacheDir = path.join(tmpDir, "cache");
    const sessDir = path.join(tmpDir, "sess-2t", "subagents");
    fs.mkdirSync(sessDir, { recursive: true });
    const mainPath = path.join(tmpDir, "sess-2t.jsonl");
    const subPath = path.join(sessDir, "agent-1.jsonl");
    const t0 = Date.UTC(2026, 11, 19, 0, 0, 0);

    try {
      fs.writeFileSync(mainPath, "");
      const subClean = [
        JSON.stringify({
          sessionId: "sess-2t",
          isSidechain: true,
          timestamp: new Date(t0).toISOString(),
          message: {
            id: "c1",
            model: "claude-sonnet-5-5",
            usage: { input_tokens: 0, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 20_000 },
          },
        }),
        JSON.stringify({
          sessionId: "sess-2t",
          isSidechain: true,
          timestamp: new Date(t0 + 20_000).toISOString(),
          message: {
            id: "c2",
            model: "claude-sonnet-5-5",
            usage: { input_tokens: 0, output_tokens: 50, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 0 },
          },
        }),
      ];
      fs.writeFileSync(subPath, `${subClean.join("\n")}\n`);

      const cleanM = analyzeTranscriptForStatusline({
        transcriptPath: mainPath,
        sessionId: "sess-2t",
        nowMs: t0 + 30_000,
        cacheDir,
      });
      expect(cleanM.subTurns).toBe(2);
      expect(cleanM.subWarmTurns).toBe(1);
      expect(cleanM.subHitPct).toBe(100);
      expect(cleanM.subHitInclColdPct).toBe(50);
      expect(cleanM.sessionLeakUsd).toBe(0);
      expect(formatStatusline(cleanM, { lang: "ko", color: false })).toContain("서브 -- (n=1)");

      // Now append a Turn-3 cache bust inside the same chain
      fs.appendFileSync(
        subPath,
        `${JSON.stringify({
          sessionId: "sess-2t",
          isSidechain: true,
          timestamp: new Date(t0 + 40_000).toISOString(),
          message: {
            id: "c3",
            model: "claude-sonnet-5-5",
            usage: { input_tokens: 0, output_tokens: 50, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 19_000 },
          },
        })}\n`,
      );
      const bustM = analyzeTranscriptForStatusline({
        transcriptPath: mainPath,
        sessionId: "sess-2t",
        nowMs: t0 + 50_000,
        cacheDir,
      });
      expect(bustM.subWarmTurns).toBe(2);
      expect(bustM.sessionLeakUsd).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
