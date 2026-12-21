import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildFixReport, formatFixReport } from "../packages/cli/src/fix.mjs";
import {
  auditCodexSessions,
  auditOpenCodeSessions,
  auditSessionsByAgent,
} from "../packages/cli/src/sessionAudit.mjs";
import {
  collectWatchSnapshot,
  displayWidth,
  renderWatchFrame,
  stripAnsi,
} from "../packages/cli/src/watch.mjs";

const require = createRequire(import.meta.url);

function loadSqliteOrNull() {
  try {
    return require("node:sqlite");
  } catch {
    return null;
  }
}

describe("multi-agent session audit (Codex CLI & OpenCode)", () => {
  it("normalizes Codex input_tokens (inclusive of cached), dedupes repeated totals, splits forks, excludes Turn 1, and labels best-effort eviction", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-codex-"));
    const codexDir = path.join(tmpDir, ".codex", "sessions", "2026", "12", "18");
    fs.mkdirSync(codexDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);
    const t0 = new Date(nowMs - 3600_000).toISOString();
    const t1 = new Date(nowMs - 3500_000).toISOString();
    const t2 = new Date(nowMs - 1000_000).toISOString(); // >5m gap after t1 -> best-effort eviction possible
    const tSub0 = new Date(nowMs - 900_000).toISOString();
    const tSub1 = new Date(nowMs - 850_000).toISOString();

    const mainLines = [
      JSON.stringify({
        timestamp: t0,
        type: "session_meta",
        payload: { id: "ses-codex-main", cli_version: "0.45.0", model_provider: "openai" },
      }),
      JSON.stringify({
        timestamp: t0,
        type: "turn_context",
        payload: { model: "gpt-5.3-codex" },
      }),
      // Turn 1 (cold start -> excluded from warm hit rate)
      JSON.stringify({
        timestamp: t0,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 0, output_tokens: 200, total_tokens: 10200 },
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 0, output_tokens: 200, total_tokens: 10200 },
          },
        },
      }),
      // Turn 2 (high cache hit: 8000 / 10000 = 80%)
      JSON.stringify({
        timestamp: t1,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
            total_token_usage: { input_tokens: 20000, cached_input_tokens: 8000, output_tokens: 300, total_tokens: 20300 },
          },
        },
      }),
      // Duplicate emission of Turn 2 total_token_usage -> MUST be deduped
      JSON.stringify({
        timestamp: t1,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
            total_token_usage: { input_tokens: 20000, cached_input_tokens: 8000, output_tokens: 300, total_tokens: 20300 },
          },
        },
      }),
      // Turn 3 (>5m gap, cache drops 8000 -> 0 out of 10000: mid-session bust, missedTokens = 10000)
      JSON.stringify({
        timestamp: t2,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 10100 },
            total_token_usage: { input_tokens: 30000, cached_input_tokens: 8000, output_tokens: 400, total_tokens: 30400 },
          },
        },
      }),
    ];

    const forkLines = [
      JSON.stringify({
        timestamp: tSub0,
        type: "session_meta",
        payload: {
          id: "ses-codex-fork",
          forked_from_id: "ses-codex-main",
          cli_version: "0.45.0",
          model_provider: "openai",
        },
      }),
      JSON.stringify({ timestamp: tSub0, type: "turn_context", payload: { model: "gpt-5.3-codex" } }),
      JSON.stringify({
        timestamp: tSub0,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 6000, cached_input_tokens: 0, output_tokens: 50, total_tokens: 6050 },
            total_token_usage: { input_tokens: 6000, cached_input_tokens: 0, output_tokens: 50, total_tokens: 6050 },
          },
        },
      }),
      JSON.stringify({
        timestamp: tSub1,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 6000, cached_input_tokens: 3000, output_tokens: 50, total_tokens: 6050 },
            total_token_usage: { input_tokens: 12000, cached_input_tokens: 3000, output_tokens: 100, total_tokens: 12100 },
          },
        },
      }),
    ];

    try {
      fs.writeFileSync(path.join(codexDir, "rollout-main.jsonl"), `${mainLines.join("\n")}\n`);
      fs.writeFileSync(path.join(codexDir, "rollout-fork.jsonl"), `${forkLines.join("\n")}\n`);

      const stats = auditCodexSessions({ days: 7, nowMs, codexSessionsDir: path.join(tmpDir, ".codex", "sessions") });
      expect(stats.dataStatus).toBe("ok");
      // 3 main turns (dup dropped) + 2 fork turns = 5
      expect(stats.turnsCount).toBe(5);
      expect(stats.mainTurns).toBe(3);
      expect(stats.subagentTurns).toBe(2);
      // Warm hit rates (Turn 1 excluded): main (8000+0)/(10000+10000) = 40%, sub 3000/6000 = 50%
      expect(stats.mainWarmTurns).toBe(2);
      expect(stats.mainCacheHitRatePct).toBe(40);
      expect(stats.subagentWarmTurns).toBe(1);
      expect(stats.subagentCacheHitRatePct).toBe(50);
      // input_tokens includes cached -> total uncached+cached === 42,000 (NO double counting)
      expect(stats.inputTokens + stats.cacheReadTokens).toBe(42000);
      // Layer 1 Missed Savings on gpt-5.3-codex ($1.75/1M, 0.1x read -> 0.9 * 1.75 * 10000 / 1e6 = 0.01575 -> $0.02)
      expect(stats.missedSavingsTokens).toBe(10000);
      expect(stats.missedSavingsUsd).toBe(0.02);
      expect(stats.missedSavingsVerified).toBe(true);
      // Layer 2 Write Surcharge: GPT-5.5 and earlier explicitly have NO cache-write surcharge
      expect(stats.writeSurchargeStatus).toBe("na");
      expect(stats.writeSurchargeUsd).toBeNull();
      expect(stats.writeSurchargeLabelKo).toBe("N/A (할증 없음)");
      // Best-effort TTL -> evictionPossibleEvents > 0
      expect(stats.ttlMode).toBe("best-effort");
      expect(stats.evictionPossibleEvents).toBe(1);

      const report = buildFixReport({
        targetDir: tmpDir,
        days: 7,
        nowMs,
        homeDir: tmpDir,
        codexSessionsDir: path.join(tmpDir, ".codex", "sessions"),
        claudeProjectsDir: path.join(tmpDir, "no-claude"),
        opencodeDir: path.join(tmpDir, "no-opencode"),
        agent: "codex",
        projectOnly: true,
        observations: [],
      });
      const text = formatFixReport(report, { lang: "ko", color: false });
      expect(text).toContain("캐시 축출 가능(제공사 best-effort)");
      expect(text).toContain("N/A (할증 없음)");
      expect(text).not.toContain("TTL 만료 1회");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports honest message when Codex legacy rollout JSONL has no token_count events", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-codex-legacy-"));
    const codexDir = path.join(tmpDir, ".codex", "sessions", "2026", "12", "18");
    fs.mkdirSync(codexDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    try {
      fs.writeFileSync(
        path.join(codexDir, "rollout-legacy.jsonl"),
        [
          JSON.stringify({ timestamp: new Date(nowMs - 3600_000).toISOString(), type: "message", role: "user" }),
          JSON.stringify({ timestamp: new Date(nowMs - 3500_000).toISOString(), type: "message", role: "assistant" }),
        ].join("\n") + "\n",
      );

      const stats = auditCodexSessions({ days: 7, nowMs, codexSessionsDir: path.join(tmpDir, ".codex", "sessions") });
      expect(stats.dataStatus).toBe("no_cache_telemetry");
      expect(stats.turnsCount).toBe(0);
      expect(stats.statusMessageKo).toContain("이 버전은 캐시 정보 없음");
      expect(stats.recentFilesWithoutTokenCount).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reads OpenCode legacy JSON storage (tokens.input EXCLUDES cache.read/write) and splits child sessions by session.parentID only", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-opencode-"));
    const ocDir = path.join(tmpDir, "opencode");
    const sesProjDir = path.join(ocDir, "storage", "session", "proj-1");
    const mainMsgDir = path.join(ocDir, "storage", "message", "ses_main");
    const subMsgDir = path.join(ocDir, "storage", "message", "ses_child");
    fs.mkdirSync(sesProjDir, { recursive: true });
    fs.mkdirSync(mainMsgDir, { recursive: true });
    fs.mkdirSync(subMsgDir, { recursive: true });

    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);
    const writeJson = (p: string, obj: unknown) => fs.writeFileSync(p, JSON.stringify(obj));

    try {
      // Sessions: ses_child has parentID = ses_main
      writeJson(path.join(sesProjDir, "ses_main.json"), { id: "ses_main", time: { created: nowMs - 7200_000 } });
      writeJson(path.join(sesProjDir, "ses_child.json"), { id: "ses_child", parentID: "ses_main", time: { created: nowMs - 3600_000 } });

      // Main turn 1 (msg_ parentID is normal previous-message link — MUST stay main!)
      writeJson(path.join(mainMsgDir, "msg_1.json"), {
        id: "msg_1",
        sessionID: "ses_main",
        role: "assistant",
        parentID: "msg_user_0",
        providerID: "xai",
        modelID: "grok-4.7",
        time: { created: nowMs - 3000_000 },
        tokens: { input: 10000, output: 100, reasoning: 50, cache: { read: 0, write: 0 } },
      });
      // Main turn 2 (hit 8000 / (2000+8000) = 80%)
      writeJson(path.join(mainMsgDir, "msg_2.json"), {
        id: "msg_2",
        sessionID: "ses_main",
        role: "assistant",
        parentID: "msg_user_1",
        providerID: "xai",
        modelID: "grok-4.7",
        time: { created: nowMs - 2900_000 },
        tokens: { input: 2000, output: 100, reasoning: 0, cache: { read: 8000, write: 0 } },
      });
      // Main turn 3 (bust: cache drops to 0, 10000 uncached)
      writeJson(path.join(mainMsgDir, "msg_3.json"), {
        id: "msg_3",
        sessionID: "ses_main",
        role: "assistant",
        parentID: "msg_user_2",
        providerID: "xai",
        modelID: "grok-4.7",
        time: { created: nowMs - 1000_000 },
        tokens: { input: 10000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      });

      // Child session (2 turns -> subagent hit rate excludes Turn 1 -> 1000/5000 = 20%)
      writeJson(path.join(subMsgDir, "msg_s1.json"), {
        id: "msg_s1",
        sessionID: "ses_child",
        role: "assistant",
        parentID: "msg_u1",
        providerID: "xai",
        modelID: "grok-4.7",
        time: { created: nowMs - 900_000 },
        tokens: { input: 5000, output: 80, reasoning: 0, cache: { read: 0, write: 0 } },
      });
      writeJson(path.join(subMsgDir, "msg_s2.json"), {
        id: "msg_s2",
        sessionID: "ses_child",
        role: "assistant",
        parentID: "msg_u2",
        providerID: "xai",
        modelID: "grok-4.7",
        time: { created: nowMs - 850_000 },
        tokens: { input: 4000, output: 80, reasoning: 0, cache: { read: 1000, write: 0 } },
      });

      const stats = auditOpenCodeSessions({ days: 7, nowMs, opencodeDir: ocDir });
      expect(stats.dataStatus).toBe("ok");
      expect(stats.mainTurns).toBe(3);
      expect(stats.subagentTurns).toBe(2);
      expect(stats.mainWarmTurns).toBe(2);
      expect(stats.mainCacheHitRatePct).toBe(40); // (8000+0)/(10000+10000)
      expect(stats.subagentWarmTurns).toBe(1);
      expect(stats.subagentCacheHitRatePct).toBe(20); // 1000/(4000+1000)
      // xAI grok-4.7: input $2.00/1M, cached $0.50 (0.25x) -> missed 10000 * 2.00 * 0.75 / 1e6 = 0.015 (IEEE-754 toFixed(2) -> 0.01)
      expect(stats.missedSavingsTokens).toBe(10000);
      expect(stats.missedSavingsUsd).toBe(0.01);
      // xAI write surcharge is NOT documented -> "unknown" ("미확인")
      expect(stats.writeSurchargeStatus).toBe("unknown");
      expect(stats.writeSurchargeUsd).toBeNull();
      expect(stats.writeSurchargeLabelKo).toBe("미확인");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reads OpenCode 1.2+ opencode.db via node:sqlite when available", () => {
    const sqlite = loadSqliteOrNull();
    if (!sqlite) return;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-opencode-db-"));
    const ocDir = path.join(tmpDir, "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    const dbPath = path.join(ocDir, "opencode.db");
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    try {
      const db = new sqlite.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      `);
      db.prepare("INSERT INTO session VALUES (?, ?)").run("ses_root", null);
      db.prepare("INSERT INTO session VALUES (?, ?)").run("ses_sub", "ses_root");
      const ins = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)");
      ins.run(
        "m1",
        "ses_root",
        nowMs - 2000_000,
        JSON.stringify({
          role: "assistant",
          sessionID: "ses_root",
          providerID: "google",
          modelID: "gemini-4-neon",
          tokens: { input: 10000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
      );
      ins.run(
        "m2",
        "ses_root",
        nowMs - 1900_000,
        JSON.stringify({
          role: "assistant",
          sessionID: "ses_root",
          providerID: "google",
          modelID: "gemini-4-neon",
          tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 9000, write: 0 } },
        }),
      );
      db.close();

      const stats = auditOpenCodeSessions({ days: 7, nowMs, opencodeDir: ocDir });
      expect(stats.dataStatus).toBe("ok");
      expect(stats.mainTurns).toBe(2);
      expect(stats.mainCacheHitRatePct).toBe(90);
      // Before 2027-01-12, Gemini 4 has NO write surcharge
      expect(stats.writeSurchargeStatus).toBe("na");
      expect(stats.writeSurchargeLabelKo).toBe("N/A (할증 없음)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders multi-agent rows in watch --once --agent all and respects column width", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-watch-all-"));
    const codexDir = path.join(tmpDir, ".codex", "sessions", "2026", "12", "18");
    fs.mkdirSync(codexDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    try {
      fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), "# Demo\n- Static rule.\n");
      fs.writeFileSync(
        path.join(codexDir, "rollout-old.jsonl"),
        `${JSON.stringify({ timestamp: new Date(nowMs - 3600_000).toISOString(), type: "message" })}\n`,
      );

      const snapshot = collectWatchSnapshot({
        days: 7,
        targetDir: tmpDir,
        homeDir: tmpDir,
        claudeProjectsDir: path.join(tmpDir, "no-claude"),
        codexSessionsDir: path.join(tmpDir, ".codex", "sessions"),
        opencodeDir: path.join(tmpDir, "no-opencode"),
        cacheDir: path.join(tmpDir, "no-cache"),
        agent: "all",
        projectOnly: true,
        nowMs,
        observations: [],
      });

      const frame = renderWatchFrame(snapshot, { width: 80, color: false });
      for (const line of frame.trimEnd().split("\n")) {
        expect(displayWidth(line)).toBeLessThanOrEqual(80);
      }
      const plain = stripAnsi(frame);
      expect(plain).toContain("에이전트별 캐시");
      expect(plain).toContain("Codex");
      expect(plain).toContain("이 버전은 캐시 정보 없음");

      // CLI --agent all end-to-end
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const out = execFileSync(
        "node",
        [
          cliBin,
          "watch",
          tmpDir,
          "--once",
          "--lang",
          "ko",
          "--no-color",
          "--agent",
          "all",
          "--project-only",
          "--home-dir",
          tmpDir,
          "--codex-sessions-dir",
          path.join(tmpDir, ".codex", "sessions"),
          "--claude-projects-dir",
          path.join(tmpDir, "no-claude"),
          "--opencode-dir",
          path.join(tmpDir, "no-opencode"),
        ],
        { encoding: "utf8" },
      );
      expect(out).toContain("Codex");
      expect(out).toContain("이 버전은 캐시 정보 없음");

      // auditSessionsByAgent omits empty agents from activeAgents
      const multi = auditSessionsByAgent({
        agent: "all",
        days: 7,
        nowMs,
        homeDir: tmpDir,
        codexSessionsDir: path.join(tmpDir, ".codex", "sessions"),
        claudeProjectsDir: path.join(tmpDir, "no-claude"),
        opencodeDir: path.join(tmpDir, "no-opencode"),
      });
      expect(multi.activeAgents).toEqual(["codex"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
