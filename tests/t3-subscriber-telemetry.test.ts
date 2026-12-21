import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildFixReport, formatFixReport } from "../packages/cli/src/fix.mjs";
import {
  defaultStatuslineCacheDir,
  mergeLimitSummaryWithT3Fallback,
  readLimitObservations,
  readT3ClaudeUsageLimits,
  summarizeLimitObservations,
} from "../packages/cli/src/limitLog.mjs";
import {
  buildLeakmeterReport,
  formatLeakmeterReportText,
} from "../packages/cli/src/report.mjs";
import { auditSessionsByAgent } from "../packages/cli/src/sessionAudit.mjs";
import {
  analyzeTranscriptForStatusline,
  formatStatusline,
} from "../packages/cli/src/statusline.mjs";
import {
  collectWatchSnapshot,
  renderWatchFrame,
  stripAnsi,
} from "../packages/cli/src/watch.mjs";

const CLI_BIN = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");

function makeSandbox(prefix = "lm-t3-sub-") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  const projects = path.join(home, ".claude", "projects", "demo");
  const t3Caches = path.join(home, ".t3", "caches");
  const obsCache = path.join(tmp, "obs-cache");
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(t3Caches, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# Repo\n- Keep clean.\n");
  return {
    tmp,
    home,
    repo,
    projectsRoot: path.join(home, ".claude", "projects"),
    projects,
    t3CacheFile: path.join(t3Caches, "claudeAgent.json"),
    obsCache,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

describe("T3 Code subscriber telemetry & server-side cache diagnostics", () => {
  it("reads only non-PII numeric usageLimits from claudeAgent.json and prefers newer statusLine entries", () => {
    const fx = makeSandbox("lm-t3-limits-");
    const nowMs = Date.UTC(2026, 11, 20, 18, 20, 0);
    try {
      expect(readT3ClaudeUsageLimits({ homeDir: fx.home })).toBeNull();

      fs.writeFileSync(
        fx.t3CacheFile,
        JSON.stringify({
          auth: {
            status: "authenticated",
            email: "SECRET_EMAIL_MUST_NOT_LEAK@example.com",
            workspaceId: "SECRET_WORKSPACE_UUID",
            type: "Claude Pro",
          },
          checkedAt: new Date(nowMs - 60_000).toISOString(),
          usageLimits: {
            checkedAt: new Date(nowMs - 60_000).toISOString(),
            windows: [
              {
                id: "five_hour",
                usedPercent: 27,
                resetsAt: new Date(nowMs + 3600_000).toISOString(),
              },
              {
                id: "seven_day",
                usedPercent: 7,
                resetsAt: new Date(nowMs + 5 * 86400_000).toISOString(),
              },
            ],
          },
        }),
      );

      const t3 = readT3ClaudeUsageLimits({ homeDir: fx.home });
      expect(t3).not.toBeNull();
      expect(t3?.source).toBe("t3-cache");
      expect(t3?.isAuthenticated).toBe(true);
      expect(t3?.fiveHour?.usedPct).toBe(27);
      expect(t3?.sevenDay?.usedPct).toBe(7);

      const raw = JSON.stringify(t3);
      expect(raw).not.toContain("SECRET_EMAIL_MUST_NOT_LEAK");
      expect(raw).not.toContain("SECRET_WORKSPACE_UUID");

      // Empty statusLine summary -> falls back to T3 cache and deduplicates recording
      const emptySummary = summarizeLimitObservations([], { nowMs, days: 7 });
      const merged1 = mergeLimitSummaryWithT3Fallback(emptySummary, t3, {
        nowMs,
        days: 7,
        cacheDir: fx.obsCache,
        recordObservation: true,
      });
      expect(merged1.limitSource).toBe("t3-cache");
      expect(merged1.latestFiveHour?.usedPct).toBe(27);
      expect(merged1.latestSevenDay?.usedPct).toBe(7);

      mergeLimitSummaryWithT3Fallback(emptySummary, t3, {
        nowMs,
        days: 7,
        cacheDir: fx.obsCache,
        recordObservation: true,
      });
      const logged = readLimitObservations({
        cacheDir: fx.obsCache,
        nowMs,
        days: 7,
      });
      expect(logged).toHaveLength(1);

      // Newer statusLine observation wins over older T3 cache
      const newerSummary = summarizeLimitObservations(
        [
          {
            ts: nowMs - 10_000,
            sid: "aabbccddeeff",
            h5Pct: 45,
            h5ResetsAt: Math.round((nowMs + 3600_000) / 1000),
            d7Pct: 12,
            d7ResetsAt: Math.round((nowMs + 5 * 86400_000) / 1000),
            misses: 1,
            missRecacheTokens: 1000,
            missCauses: null,
          },
        ],
        { nowMs, days: 7 },
      );
      const mergedNewer = mergeLimitSummaryWithT3Fallback(newerSummary, t3, {
        nowMs,
        days: 7,
      });
      expect(mergedNewer.limitSource).toBe("statusline");
      expect(mergedNewer.latestFiveHour?.usedPct).toBe(45);
      expect(mergedNewer.latestSevenDay?.usedPct).toBe(12);
    } finally {
      fx.cleanup();
    }
  });

  it("detects JSONL login auth, deduplicates message.diagnostics.cache_miss_reason by message.id, and matches cached vs uncached", () => {
    const fx = makeSandbox("lm-t3-audit-");
    const nowMs = Date.UTC(2026, 11, 20, 18, 20, 0);
    const t0 = new Date(nowMs - 300_000).toISOString();
    const t1 = new Date(nowMs - 240_000).toISOString();
    const t2 = new Date(nowMs - 180_000).toISOString();
    const jsonl = path.join(fx.projects, "s1.jsonl");
    const parseCacheDir = path.join(fx.tmp, "parse-cache");

    try {
      const lines = [
        JSON.stringify({
          type: "api-request-route",
          credential: "login",
          sessionId: "s1",
        }),
        JSON.stringify({
          type: "session-owner",
          via: "login",
          accountUuid: "SECRET_ACCOUNT_UUID",
          sessionId: "s1",
        }),
        JSON.stringify({
          sessionId: "s1",
          cwd: fx.repo,
          isSidechain: false,
          timestamp: t0,
          type: "assistant",
          message: {
            id: "m1",
            model: "claude-opus-5-5",
            diagnostics: {
              cache_miss_reason: { type: "previous_message_not_found" },
            },
            usage: {
              input_tokens: 10,
              output_tokens: 50,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 20_000,
              cache_creation: { ephemeral_1h_input_tokens: 20_000, ephemeral_5m_input_tokens: 0 },
            },
          },
        }),
        // 3 streaming block lines with the SAME message.id must deduplicate to 1 event
        ...[1, 2, 3].map(() =>
          JSON.stringify({
            sessionId: "s1",
            cwd: fx.repo,
            isSidechain: false,
            timestamp: t1,
            type: "assistant",
            message: {
              id: "m2",
              model: "claude-opus-5-5",
              diagnostics: {
                cache_miss_reason: {
                  type: "messages_changed",
                  cache_missed_input_tokens: 44_127,
                },
              },
              usage: {
                input_tokens: 10,
                output_tokens: 50,
                cache_read_input_tokens: 5_000,
                cache_creation_input_tokens: 15_000,
                cache_creation: { ephemeral_1h_input_tokens: 15_000, ephemeral_5m_input_tokens: 0 },
              },
            },
          }),
        ),
        JSON.stringify({
          sessionId: "s1",
          cwd: fx.repo,
          isSidechain: true,
          agentId: "sub1",
          timestamp: t2,
          type: "assistant",
          message: {
            id: "m3",
            model: "claude-haiku-5-5",
            diagnostics: {
              cache_miss_reason: {
                type: "tools_changed",
                cache_missed_input_tokens: 12_000,
              },
            },
            usage: {
              input_tokens: 10,
              output_tokens: 20,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 12_000,
              cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 12_000 },
            },
          },
        }),
      ];
      fs.writeFileSync(jsonl, `${lines.join("\n")}\n`, "utf8");

      const cached = auditSessionsByAgent({
        agent: "claude",
        days: 7,
        nowMs,
        claudeProjectsDir: fx.projectsRoot,
        parseCacheDir,
      }).byAgent.claude!;
      const uncached = auditSessionsByAgent({
        agent: "claude",
        days: 7,
        nowMs,
        claudeProjectsDir: fx.projectsRoot,
        parseCache: false,
      }).byAgent.claude!;

      const strip = (o: unknown) =>
        JSON.stringify({ ...(o as Record<string, unknown>), parseDurationMs: 0 });
      expect(strip(cached)).toBe(strip(uncached));

      expect(cached.authSummary).toEqual({
        hasLoginAuth: true,
        hasApiKeyAuth: false,
        loginFilesCount: 1,
        apiKeyFilesCount: 0,
      });
      expect(cached.serverCacheDiagnostics).toEqual({
        byReason: {
          messages_changed: {
            count: 1,
            sidechainCount: 0,
            missedTokens: 44_127,
          },
          tools_changed: {
            count: 1,
            sidechainCount: 1,
            missedTokens: 12_000,
          },
        },
        totalEvents: 2,
        totalMissedTokens: 56_127,
        coldOrNotFoundEvents: 1,
        unavailableEvents: 0,
      });
      expect(JSON.stringify(cached)).not.toContain("SECRET_ACCOUNT_UUID");
    } finally {
      fx.cleanup();
    }
  });

  it("auto-switches watch, fix, report, and statusline --transcript to subscriber mode from T3 cache or login auth, and supports --mode api override", () => {
    const fx = makeSandbox("lm-t3-e2e-");
    const nowMs = Date.UTC(2026, 11, 20, 18, 20, 0);
    const jsonl = path.join(fx.projects, "s1.jsonl");
    try {
      fs.writeFileSync(
        jsonl,
        [
          JSON.stringify({
            type: "api-request-route",
            credential: "login",
            sessionId: "s1",
          }),
          JSON.stringify({
            sessionId: "s1",
            cwd: fx.repo,
            timestamp: new Date(nowMs - 60_000).toISOString(),
            type: "assistant",
            message: {
              id: "m1",
              model: "claude-opus-5-5",
              usage: {
                input_tokens: 10,
                output_tokens: 50,
                cache_read_input_tokens: 10_000,
                cache_creation_input_tokens: 5_000,
                cache_creation: { ephemeral_1h_input_tokens: 5_000, ephemeral_5m_input_tokens: 0 },
              },
            },
          }),
          JSON.stringify({
            sessionId: "s1",
            cwd: fx.repo,
            timestamp: new Date(nowMs - 30_000).toISOString(),
            type: "assistant",
            message: {
              id: "m2",
              model: "claude-opus-5-5",
              diagnostics: {
                cache_miss_reason: {
                  type: "messages_changed",
                  cache_missed_input_tokens: 25_000,
                },
              },
              usage: {
                input_tokens: 10,
                output_tokens: 50,
                cache_read_input_tokens: 2_000,
                cache_creation_input_tokens: 15_000,
                cache_creation: { ephemeral_1h_input_tokens: 15_000, ephemeral_5m_input_tokens: 0 },
              },
            },
          }),
        ].join("\n") + "\n",
      );

      // 1. Login auth alone (no T3 cache yet) -> subscriber mode (hides $)
      const repLogin = buildLeakmeterReport({
        agent: "claude",
        days: 7,
        nowMs,
        homeDir: fx.home,
        claudeProjectsDir: fx.projectsRoot,
        cacheDir: fx.obsCache,
        recordObservation: false,
      });
      expect(repLogin.mode).toBe("subscriber");
      expect(JSON.stringify(repLogin)).not.toContain("$");
      expect(repLogin.agents[0].serverCacheDiagnostics?.totalEvents).toBe(1);

      // 2. Add T3 claudeAgent.json -> shows 5h/7d limits with (T3) tag
      fs.writeFileSync(
        fx.t3CacheFile,
        JSON.stringify({
          auth: { status: "authenticated", email: "HIDDEN@example.com" },
          usageLimits: {
            checkedAt: new Date(nowMs - 20_000).toISOString(),
            windows: [
              { id: "five_hour", usedPercent: 31, resetsAt: new Date(nowMs + 3600_000).toISOString() },
              { id: "seven_day", usedPercent: 9, resetsAt: new Date(nowMs + 4 * 86400_000).toISOString() },
            ],
          },
        }),
      );

      const snap = collectWatchSnapshot({
        targetDir: fx.repo,
        homeDir: fx.home,
        claudeProjectsDir: fx.projectsRoot,
        cacheDir: fx.obsCache,
        projectOnly: true,
        nowMs,
        recordObservation: false,
      });
      const watchEn = stripAnsi(
        renderWatchFrame(snap, { width: 80, color: false, lang: "en" }),
      );
      expect(watchEn).toContain("Limits 5h 31%");
      expect(watchEn).toContain("7d 9%");
      expect(watchEn).toContain("(T3)");
      expect(watchEn).toContain("Server miss causes: messages 1(25Kt)");
      expect(watchEn).not.toContain("$");
      expect(watchEn).not.toContain("HIDDEN@example.com");
      expect(watchEn).not.toMatch(/[가-힣]/);

      const fixRep = buildFixReport({
        targetDir: fx.repo,
        homeDir: fx.home,
        claudeProjectsDir: fx.projectsRoot,
        cacheDir: fx.obsCache,
        projectOnly: true,
        lang: "en",
        nowMs,
        recordObservation: false,
      });
      expect(fixRep.isSubscriber).toBe(true);
      expect(fixRep.prescriptions.map((p) => p.cause)).toContain(
        "messages_changed",
      );
      const fixText = formatFixReport(fixRep, { lang: "en", color: false });
      expect(fixText).toContain("Limits: 5h 31% · 7d 9% (T3 cache)");
      expect(fixText).not.toContain("$");

      const reportSubText = formatLeakmeterReportText(
        buildLeakmeterReport({
          agent: "claude",
          days: 7,
          nowMs,
          homeDir: fx.home,
          claudeProjectsDir: fx.projectsRoot,
          cacheDir: fx.obsCache,
          recordObservation: false,
        }),
      );
      expect(reportSubText).toContain("Limits: 5h 31% · 7d 9% (T3 cache)");
      expect(reportSubText).not.toContain("$");

      // --mode api override forces $ display back
      const apiReport = buildLeakmeterReport({
        agent: "claude",
        mode: "api",
        days: 7,
        nowMs,
        homeDir: fx.home,
        claudeProjectsDir: fx.projectsRoot,
        cacheDir: fx.obsCache,
        recordObservation: false,
      });
      expect(apiReport.mode).toBe("api");
      expect(formatLeakmeterReportText(apiReport)).toContain("$");

      // statusline with T3 fallback shows 5h limit & hides $
      const slMetrics = analyzeTranscriptForStatusline({
        transcriptPath: jsonl,
        sessionId: "s1",
        homeDir: fx.home,
        cacheDir: fx.obsCache,
        useT3Fallback: true,
        recordObservation: false,
        nowMs,
        lang: "en",
      });
      expect(slMetrics.mode).toBe("subscriber");
      const slText = formatStatusline(slMetrics, { lang: "en", nowMs });
      expect(slText).toContain("5h 31%");
      expect(slText).not.toContain("$");

      // CLI subprocess --mode api check
      const cliApi = execFileSync(
        "node",
        [
          CLI_BIN,
          "report",
          "--agent",
          "claude",
          "--mode",
          "api",
          "--home-dir",
          fx.home,
          "--claude-projects-dir",
          fx.projectsRoot,
          "--cache-dir",
          fx.obsCache,
        ],
        { encoding: "utf8" },
      );
      expect(cliApi).toContain("7d · api");
    } finally {
      fx.cleanup();
    }
  });

  it("does not write parse caches to ~/.cache/leakmeter when claudeProjectsDir is in os.tmpdir()", () => {
    const fx = makeSandbox("lm-t3-hygiene-");
    const defaultDir = defaultStatuslineCacheDir();
    const beforeFiles = fs.existsSync(defaultDir)
      ? fs.readdirSync(defaultDir).sort()
      : [];
    try {
      fs.writeFileSync(
        path.join(fx.projects, "s1.jsonl"),
        `${JSON.stringify({
          sessionId: "s1",
          timestamp: new Date().toISOString(),
          message: {
            id: "m1",
            model: "claude-haiku-5-5",
            usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 },
          },
        })}\n`,
      );
      auditSessionsByAgent({
        agent: "claude",
        days: 7,
        claudeProjectsDir: fx.projectsRoot,
      });
      const afterFiles = fs.existsSync(defaultDir)
        ? fs.readdirSync(defaultDir).sort()
        : [];
      expect(afterFiles).toEqual(beforeFiles);
    } finally {
      fx.cleanup();
    }
  });
});
