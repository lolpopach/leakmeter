import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildFixReport, formatFixReport } from "../packages/cli/src/fix.mjs";
import { buildLeakmeterReport } from "../packages/cli/src/report.mjs";
import { encodeClaudeProjectDir } from "../packages/cli/src/sessionAudit.mjs";
import {
  collectWatchSnapshot,
  renderWatchFrame,
  stripAnsi,
} from "../packages/cli/src/watch.mjs";

function makeTempFixtures() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-report-"));
  const homeDir = path.join(tmpDir, "home");
  const projA = path.join(homeDir, "work", "repo-alpha");
  const projB = path.join(homeDir, "work", "repo-beta");
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });

  const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);
  const t0 = new Date(nowMs - 3600_000).toISOString();
  const t1 = new Date(nowMs - 3000_000).toISOString();
  const t2 = new Date(nowMs - 2400_000).toISOString();
  const t3 = new Date(nowMs - 1800_000).toISOString();

  // Claude projA (main + 2-turn subagent -> small sample n=1) and projB
  const claudeRoot = path.join(homeDir, ".claude", "projects");
  const claudeDirA = path.join(claudeRoot, encodeClaudeProjectDir(projA));
  const claudeDirB = path.join(claudeRoot, encodeClaudeProjectDir(projB));
  fs.mkdirSync(claudeDirA, { recursive: true });
  fs.mkdirSync(claudeDirB, { recursive: true });

  fs.writeFileSync(
    path.join(claudeDirA, "s1.jsonl"),
    [
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_A",
        cwd: projA,
        isSidechain: false,
        timestamp: t0,
        message: {
          id: "ca1",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "RAW_PROMPT_MUST_NOT_APPEAR" }],
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 20_000,
            cache_creation: { ephemeral_5m_input_tokens: 20_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_A",
        cwd: projA,
        isSidechain: false,
        timestamp: t1,
        message: {
          id: "ca2",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 19_000,
            cache_creation_input_tokens: 1_000,
            cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_A",
        agentId: "sub1",
        cwd: projA,
        isSidechain: true,
        timestamp: t2,
        message: {
          id: "cs1",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 10_000,
            cache_creation: { ephemeral_5m_input_tokens: 10_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_A",
        agentId: "sub1",
        cwd: projA,
        isSidechain: true,
        timestamp: t3,
        message: {
          id: "cs2",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 2_000,
            cache_creation_input_tokens: 8_000,
            cache_creation: { ephemeral_5m_input_tokens: 8_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
    ].join("\n") + "\n",
  );

  fs.writeFileSync(
    path.join(claudeDirB, "s2.jsonl"),
    [
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_B",
        cwd: projB,
        isSidechain: false,
        timestamp: t0,
        message: {
          id: "cb1",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 50,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 15_000,
            cache_creation: { ephemeral_5m_input_tokens: 15_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
      JSON.stringify({
        sessionId: "RAW_SECRET_SESSION_B",
        cwd: projB,
        isSidechain: false,
        timestamp: t1,
        message: {
          id: "cb2",
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 50,
            output_tokens: 50,
            cache_read_input_tokens: 14_000,
            cache_creation_input_tokens: 1_000,
            cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 },
          },
        },
      }),
    ].join("\n") + "\n",
  );

  // Codex session in projA with session_meta.payload.cwd
  const codexDir = path.join(homeDir, ".codex", "sessions", "2026", "12", "19");
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(
    path.join(codexDir, "rollout-a.jsonl"),
    [
      JSON.stringify({
        timestamp: t0,
        type: "session_meta",
        payload: { id: "cx-1", cwd: projA, cli_version: "0.45.0", model_provider: "openai" },
      }),
      JSON.stringify({
        timestamp: t0,
        type: "turn_context",
        payload: { cwd: projA, model: "gpt-5.3-codex" },
      }),
      JSON.stringify({
        timestamp: t0,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 10100 },
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 10100 },
          },
        },
      }),
      JSON.stringify({
        timestamp: t2,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 12000, cached_input_tokens: 1000, output_tokens: 100, total_tokens: 12100 },
            total_token_usage: { input_tokens: 22000, cached_input_tokens: 1000, output_tokens: 200, total_tokens: 22200 },
          },
        },
      }),
    ].join("\n") + "\n",
  );

  // OpenCode legacy JSON in projA (directory field)
  const ocSesDir = path.join(homeDir, ".local", "share", "opencode", "storage", "session", "proj-a");
  const ocMsgDir = path.join(homeDir, ".local", "share", "opencode", "storage", "message", "ses-oc-1");
  fs.mkdirSync(ocSesDir, { recursive: true });
  fs.mkdirSync(ocMsgDir, { recursive: true });
  fs.writeFileSync(
    path.join(ocSesDir, "ses-oc-1.json"),
    JSON.stringify({ id: "ses-oc-1", projectID: "proj-a", directory: projA }),
  );
  fs.writeFileSync(
    path.join(ocMsgDir, "msg-1.json"),
    JSON.stringify({
      id: "msg-1",
      sessionID: "ses-oc-1",
      role: "assistant",
      modelID: "claude-sonnet-5-5",
      providerID: "anthropic",
      time: { created: nowMs - 2000_000, completed: nowMs - 1990_000 },
      tokens: { input: 2000, output: 100, reasoning: 0, cache: { read: 8000, write: 1000 } },
    }),
  );

  return {
    tmpDir,
    homeDir,
    projA,
    projB,
    claudeRoot,
    codexRoot: path.join(homeDir, ".codex", "sessions"),
    ocRoot: path.join(homeDir, ".local", "share", "opencode"),
    cacheDir: path.join(tmpDir, "obs-cache"),
    nowMs,
  };
}

describe("leakmeter report --json & cwd filtering", () => {
  it("filters Claude/Codex/OpenCode by cwd, redacts home paths to ~, hides $ in subscriber mode, and never leaks raw text", () => {
    const f = makeTempFixtures();
    try {
      const observations = [
        {
          ts: f.nowMs - 600_000,
          sid: "sub123",
          h5Pct: 40,
          h5ResetsAt: Math.floor((f.nowMs + 7200_000) / 1000),
          d7Pct: 25,
          d7ResetsAt: Math.floor((f.nowMs + 86400_000 * 3) / 1000),
          misses: 1,
          missRecacheTokens: 12_000,
          missCauses: { tools_changed: 1 },
        },
      ];

      // Unfiltered report (all worktrees)
      const allReport = buildLeakmeterReport({
        agent: "all",
        days: 7,
        nowMs: f.nowMs,
        homeDir: f.homeDir,
        claudeProjectsDir: f.claudeRoot,
        codexSessionsDir: f.codexRoot,
        opencodeDir: f.ocRoot,
        cacheDir: f.cacheDir,
        observations,
      });

      const rawJson = JSON.stringify(allReport);
      expect(rawJson).not.toContain(f.homeDir);
      expect(rawJson).not.toContain("RAW_PROMPT_MUST_NOT_APPEAR");
      expect(rawJson).not.toContain("RAW_SECRET_SESSION_A");
      expect(rawJson).not.toContain("$"); // subscriber mode hides $ everywhere in report
      expect(allReport.mode).toBe("subscriber");
      expect(allReport.worktrees.length).toBe(2);
      expect(allReport.agents.map((a) => a.id).sort()).toEqual(["claude", "codex", "opencode"]);

      // Filtered to projA only
      const filtered = buildLeakmeterReport({
        agent: "all",
        cwd: f.projA,
        days: 7,
        nowMs: f.nowMs,
        homeDir: f.homeDir,
        claudeProjectsDir: f.claudeRoot,
        codexSessionsDir: f.codexRoot,
        opencodeDir: f.ocRoot,
        cacheDir: f.cacheDir,
        observations: [], // API mode
      });

      expect(filtered.mode).toBe("api");
      expect(filtered.filter.cwd).toBe("~/work/repo-alpha");
      expect(filtered.worktrees.length).toBe(1);
      expect(filtered.worktrees[0].path).toBe("~/work/repo-alpha");
      expect(filtered.worktrees[0].isCurrent).toBe(true);
      const claude = filtered.agents.find((a) => a.id === "claude")!;
      expect(claude.mainWarmTurns).toBe(1); // projB excluded!
      expect(claude.subagentWarmTurns).toBe(1);
      expect(claude.smallSubSample).toBe(true);
      expect(claude.missedSavingsUsd).not.toBeNull();
      expect(filtered.agents.find((a) => a.id === "codex")?.turnsCount).toBe(2);
      expect(filtered.agents.find((a) => a.id === "opencode")?.turnsCount).toBe(1);

      // CLI end-to-end execution
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const out = execFileSync(
        "node",
        [
          cliBin,
          "report",
          "--json",
          "--agent",
          "all",
          "--cwd",
          f.projA,
          "--days",
          "7",
          "--home-dir",
          f.homeDir,
          "--claude-projects-dir",
          f.claudeRoot,
          "--codex-sessions-dir",
          f.codexRoot,
          "--opencode-dir",
          f.ocRoot,
          "--cache-dir",
          f.cacheDir,
        ],
        { encoding: "utf8" },
      );
      const parsed = JSON.parse(out);
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.filter.cwd).toBe("~/work/repo-alpha");
      expect(out).not.toContain(f.homeDir);
    } finally {
      fs.rmSync(f.tmpDir, { recursive: true, force: true });
    }
  });
});

describe("subscriber mode hides $ in watch per-agent lines & fix summary", () => {
  it("report --hide-paths prints no project path or folder name", () => {
    const f = makeTempFixtures();
    try {
      // The CLI uses the real clock, so move the fixture's fixed dates to now.
      const log = path.join(f.claudeRoot, encodeClaudeProjectDir(f.projA), "s1.jsonl");
      const recent = `"timestamp":"${new Date(Date.now() - 60_000).toISOString()}"`;
      fs.writeFileSync(log, fs.readFileSync(log, "utf8").replace(/"timestamp":"[^"]+"/g, recent));
      const run = (...args: string[]) =>
        execFileSync(
          process.execPath,
          ["packages/cli/bin/leakmeter.mjs", "report", "--home-dir", f.homeDir, "--cache-dir", f.cacheDir, ...args],
          { encoding: "utf8", env: { ...process.env, HOME: f.homeDir } },
        );
      expect(run()).toContain("repo-alpha");
      for (const args of [[], ["--json"], ["--cwd", f.projA], ["--json", "--cwd", f.projA]]) {
        const out = run("--hide-paths", ...args);
        expect(out).toContain("project 1");
        expect(out).not.toMatch(/repo-|\/work|~\//);
      }
    } finally {
      fs.rmSync(f.tmpDir, { recursive: true, force: true });
    }
  });

  it("replaces missed/write $ with tokens in both watch and fix when rate_limits are observed", () => {
    const f = makeTempFixtures();
    try {
      const subObs = [
        {
          ts: f.nowMs - 300_000,
          sid: "sub123",
          h5Pct: 52,
          h5ResetsAt: Math.floor((f.nowMs + 7200_000) / 1000),
          d7Pct: 30,
          d7ResetsAt: Math.floor((f.nowMs + 86400_000 * 3) / 1000),
          misses: 1,
          missRecacheTokens: 11_000,
          missCauses: { ttl_expired_5m: 1 },
        },
      ];

      const watchSnap = collectWatchSnapshot({
        agent: "all",
        days: 7,
        targetDir: f.projA,
        homeDir: f.homeDir,
        claudeProjectsDir: f.claudeRoot,
        codexSessionsDir: f.codexRoot,
        opencodeDir: f.ocRoot,
        cacheDir: f.cacheDir,
        projectOnly: true,
        nowMs: f.nowMs,
        observations: subObs,
      });
      const watchText = stripAnsi(renderWatchFrame(watchSnap, { width: 120, color: false }));
      expect(watchText).toContain("에이전트별 캐시");
      expect(watchText).toContain("Codex");
      expect(watchText).not.toContain("$");

      const fixSub = buildFixReport({
        agent: "all",
        days: 7,
        targetDir: f.projA,
        homeDir: f.homeDir,
        claudeProjectsDir: f.claudeRoot,
        codexSessionsDir: f.codexRoot,
        opencodeDir: f.ocRoot,
        cacheDir: f.cacheDir,
        projectOnly: true,
        nowMs: f.nowMs,
        observations: subObs,
      });
      expect(fixSub.isSubscriber).toBe(true);
      const fixSubText = formatFixReport(fixSub, { lang: "ko", color: false });
      expect(fixSubText).toContain("[Claude Code]");
      expect(fixSubText).toContain("[Codex CLI]");
      expect(fixSubText).not.toContain("$");
      expect(fixSubText).toContain("쓰기");

      const fixApi = buildFixReport({
        agent: "all",
        days: 7,
        targetDir: f.projA,
        homeDir: f.homeDir,
        claudeProjectsDir: f.claudeRoot,
        codexSessionsDir: f.codexRoot,
        opencodeDir: f.ocRoot,
        cacheDir: f.cacheDir,
        projectOnly: true,
        nowMs: f.nowMs,
        observations: [],
      });
      expect(fixApi.isSubscriber).toBe(false);
      const fixApiText = formatFixReport(fixApi, { lang: "ko", color: false });
      expect(fixApiText).toContain("$");
    } finally {
      fs.rmSync(f.tmpDir, { recursive: true, force: true });
    }
  });
});

describe("packages/orca-plugin manifest & worker contract", () => {
  it("satisfies Orca manifest v2 rules and all referenced files exist", async () => {
    const pluginRoot = path.resolve(process.cwd(), "packages/orca-plugin");
    const manifestPath = path.join(pluginRoot, "orca-plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    expect(manifest.manifestVersion).toBe(2);
    expect(manifest.execution).toBe("trusted-worker");
    expect(manifest.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(manifest.id.startsWith("orca-")).toBe(false);
    expect(manifest.publisher).toBeUndefined(); // deprecated since Orca 1.4.246
    expect(manifest.pluginApi).toBe(1);
    expect(manifest.engines?.orca).toMatch(/^>=\d+\.\d+\.\d+$/);
    expect(fs.existsSync(path.join(pluginRoot, "LICENSE"))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot, manifest.main))).toBe(true);
    for (const p of manifest.contributes.panels) {
      expect(fs.existsSync(path.join(pluginRoot, p.entry))).toBe(true);
    }

    const capKinds = manifest.capabilities.map((c: { kind: string }) => c.kind);
    expect(capKinds).toEqual(["workspace:read", "agent:read"]);

    // Verify worker default export registers handlers cleanly
    const workerUrl = pathToFileURL(path.join(pluginRoot, manifest.main)).href;
    const mod = (await import(/* @vite-ignore */ workerUrl)) as {
      default: (orca: unknown) => void;
    };
    expect(typeof mod.default).toBe("function");

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const commands = new Map<string, (...args: unknown[]) => unknown>();
    const logs: string[] = [];

    mod.default({
      host: {
        has: (name: string) =>
          ["workspace.readContext", "workspace.list", "agents.list"].includes(name),
        call: async (name: string) => {
          if (name === "workspace.readContext") return null;
          if (name === "workspace.list") return { workspaces: [], truncated: false };
          if (name === "agents.list") return { agents: [] };
          return null;
        },
      },
      panels: {
        handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
        post: () => {},
      },
      commands: {
        register: (name: string, fn: (...args: unknown[]) => unknown) => commands.set(name, fn),
      },
      log: (msg: string) => logs.push(msg),
    });

    expect(handlers.has("leakmeter.report")).toBe(true);
    expect(commands.has("refresh")).toBe(true);
  });
});
