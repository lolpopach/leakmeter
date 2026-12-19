import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectWatchSnapshot,
  displayWidth,
  fitLine,
  renderWatchFrame,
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
});
