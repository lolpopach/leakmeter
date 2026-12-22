import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withGlobalJournal } from "../packages/cli/src/globalJournal.mjs";
import {
  adviseFromLogs,
  autoCompactState,
  formatAdvice,
  prepareHistory,
  rankLevers,
  replay,
} from "../packages/cli/src/levers.mjs";
import { applyRemediationPlan, buildRemediationPlan, undoGlobalFixes } from "../packages/cli/src/remediate.mjs";
import { auditClaudeSessions, readClaudeHistory } from "../packages/cli/src/sessionAudit.mjs";

const NOW = Date.now();
const MIN = 60_000;
const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});

type Turn = { minute: number; read: number; write: number; model?: string; id?: string; extra?: object; iterations?: object[] };

/** A home folder whose Claude Code log holds one conversation. */
function home(turns: Turn[], settings?: object, compactAt: number[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-levers-"));
  homes.push(dir);
  fs.mkdirSync(path.join(dir, ".claude/projects/-work-app"), { recursive: true });
  fs.mkdirSync(path.join(dir, "repo"));
  if (settings) fs.writeFileSync(path.join(dir, ".claude/settings.json"), JSON.stringify(settings));
  const start = NOW - 20 * 86_400_000;
  const at = (m: number) => new Date(start + m * MIN).toISOString();
  const lines = turns.map((t, i) => ({
    type: "assistant",
    sessionId: "s1",
    cwd: "/work/app",
    timestamp: at(t.minute),
    ...t.extra,
    message: {
      id: t.id ?? `m${i}`,
      model: t.model ?? "claude-opus-5-6",
      usage: {
        input_tokens: 2,
        output_tokens: 300,
        cache_read_input_tokens: t.read,
        cache_creation_input_tokens: t.write,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: t.write },
        iterations: t.iterations,
      },
    },
  }));
  const cuts = compactAt.map((m, i) => ({ type: "system", subtype: "compact_boundary", uuid: `c${i}`, sessionId: "s1", timestamp: at(m) }));
  fs.writeFileSync(path.join(dir, ".claude/projects/-work-app/s1.jsonl"), [...lines, ...cuts].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

/** Grows by 5k per request to 750k, with one two-hour break that rebuilds the whole cache. */
function longConversation(): Turn[] {
  return Array.from({ length: 150 }, (_, i) => {
    const before = i * 5_000;
    return i === 100
      ? { minute: i + 120, read: 0, write: before + 5_000 }
      : { minute: i > 100 ? i + 120 : i, read: before, write: 5_000 };
  });
}

const history = (dir: string) => readClaudeHistory({ homeDir: dir, nowMs: NOW });

describe("savings ranking", () => {
  it("reproduces the audited cost exactly when no habit changes", () => {
    const dir = home(longConversation());
    const audited = auditClaudeSessions({ homeDir: dir, days: 30, nowMs: NOW }).estimatedActualCostUsd;
    expect(replay(prepareHistory(history(dir)))).toBeCloseTo(audited, 2);
  });

  it("ranks by savings and suggests the window only for conversations that outgrow it", () => {
    const long = adviseFromLogs({ homeDir: home(longConversation()), nowMs: NOW });
    expect(long.status).toBe("ok");
    const pcts = long.levers.map((l) => l.savedPct);
    expect(pcts).toEqual([...pcts].sort((a, b) => b - a));
    expect(long.levers.map((l) => l.id)).toEqual(expect.arrayContaining(["model", "window", "breaks"]));
    // Sonnet costs half of Opus for the same tokens, and half of the work moves.
    expect(long.levers.find((l) => l.id === "model")?.savedPct).toBe(25);

    const short = adviseFromLogs({
      homeDir: home(Array.from({ length: 120 }, (_, i) => ({ minute: i, read: i ? 50_000 : 0, write: i ? 100 : 50_000, model: "claude-sonnet-5-6" }))),
      nowMs: NOW,
    });
    expect(short.levers).toEqual([]);
    expect(formatAdvice(short)).toContain("Nothing big to save");
  });

  it("starts over at a real compaction instead of removing the same tokens twice", () => {
    const turns = longConversation().map((t, i) => (i >= 80 && i < 100 ? { ...t, read: (i - 80) * 5_000, write: 5_000 } : t));
    const chains = (prepareHistory(history(home(turns, undefined, [79.5]))) as unknown as { chains: Array<Array<{ compactedBefore: boolean }>> }).chains;
    expect(chains[0].findIndex((t) => t.compactedBefore)).toBe(80);
    expect(chains[0].filter((t) => t.compactedBefore)).toHaveLength(1);
  });

  it("counts an advisor call once even when its message is logged on two lines", () => {
    const advisor = [{ type: "message" }, { type: "advisor_message", model: "claude-opus-5-6", input_tokens: 100_000, output_tokens: 1_000 }];
    const line = { minute: 1, read: 5_000, write: 10, id: "same", iterations: advisor };
    const h = history(home([line, line]));
    expect(h.advisorCalls).toHaveLength(1);
    expect(prepareHistory(h).advisorUsd).toBeCloseTo(0.42, 5);
  });

  it("says so when there is too little history, or none", () => {
    expect(rankLevers({ turns: [] }).status).toBe("not_enough_data");
    const few = adviseFromLogs({ homeDir: home([{ minute: 1, read: 0, write: 9_000 }]), nowMs: NOW });
    expect(formatAdvice(few)).toContain("Not enough Claude Code history");
  });
});

describe("auto-compact setting", () => {
  const planFor = (dir: string) => {
    const advice = adviseFromLogs({ homeDir: dir, nowMs: NOW });
    const telemetry = { subagentWarmTurns: 9, subagentGapStats: { over5mSharePct: 90 } };
    return buildRemediationPlan(path.join(dir, "repo"), { homeDir: dir, advice, telemetry });
  };
  const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"));
  const WINDOW = "global_auto_compact_window";

  it("is written only when chosen by name, together with the TTL, and undo keeps later edits", () => {
    const dir = home(longConversation(), { theme: "dark" });
    const plan = planFor(dir);
    const repo = path.join(dir, "repo");
    applyRemediationPlan(repo, { homeDir: dir, plan, global: true });
    expect(read(dir)).toEqual({ theme: "dark", subagentPromptCacheTtl: "1h" });
    undoGlobalFixes(dir);
    expect(read(dir)).toEqual({ theme: "dark" });

    applyRemediationPlan(repo, { homeDir: dir, plan, global: true, selectedActionIds: [WINDOW, "global_subagent_ttl"] });
    const value = plan.globalActions.find((a) => a.id === WINDOW)?.value;
    expect(read(dir)).toEqual({ theme: "dark", subagentPromptCacheTtl: "1h", autoCompactWindow: value });

    fs.writeFileSync(path.join(dir, ".claude/settings.json"), JSON.stringify({ ...read(dir), theme: "light", subagentPromptCacheTtl: "5m" }));
    undoGlobalFixes(dir);
    expect(read(dir)).toEqual({ theme: "light", subagentPromptCacheTtl: "5m" });
  });

  it("is not offered when another setting would override it or it is already on", () => {
    const offered = (settings: object) => planFor(home(longConversation(), settings)).globalActions.some((a) => a.id === WINDOW);
    expect(offered({})).toBe(true);
    expect(offered({ autoCompactWindow: 150_000 })).toBe(false);
    expect(offered({ autoCompactEnabled: false })).toBe(false);
    expect(offered({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500k" } })).toBe(false);
    expect(offered({ modelSettings: { "claude-opus-5-6": { autoCompactWindow: 500_000 } } })).toBe(false);
    expect(autoCompactState(home([], {}), { DISABLE_AUTO_COMPACT: "1" }).blocker).toBe("off");
  });

  // This conversation is long enough for the smaller window to be suggested.
  it("names the step that really works for each setup, and stops once the window is small enough", () => {
    const text = (settings: object) => formatAdvice(adviseFromLogs({ homeDir: home(longConversation(), settings), nowMs: NOW }), { max: 9 });
    const perModel = (v: unknown) => ({ modelSettings: { "claude-opus-5-6": { autoCompactWindow: v } } });
    const env = (v: string) => ({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: v } });
    expect(text(perModel(600_000))).toContain("/autocompact 200k");
    expect(text(perModel("auto"))).toContain("/autocompact 200k");
    expect(text(env("0.6M"))).toContain("CLAUDE_CODE_AUTO_COMPACT_WINDOW to 200000");
    expect(text({ autoCompactEnabled: false })).toContain("turn it on in /config first");
    for (const done of [perModel(200_000), env("200k"), { autoCompactWindow: 200_000 }]) {
      expect(text(done)).not.toContain("Compact automatically");
    }
  });

  it("compares cost before and after, and admits when it did not help", () => {
    const flat = (n: number, minute: number, read: number): Turn[] =>
      Array.from({ length: n }, (_, i) => ({ minute: minute + i, read, write: 100 }));
    const report = (after: number, n = 120) => {
      const dir = home([...flat(120, 0, 400_000), ...flat(n, 20_000, after)]);
      withGlobalJournal(dir, ({ record, editJson }) => {
        record.createdAt = new Date(NOW - 20 * 86_400_000 + 15_000 * MIN).toISOString();
        record.actionsApplied.push(WINDOW);
        editJson(path.join(dir, ".claude/settings.json"), "settings", (o) => Object.assign(o, { autoCompactWindow: 300_000 }));
      });
      return formatAdvice(adviseFromLogs({ homeDir: dir, nowMs: NOW }));
    };
    expect(report(200_000)).toMatch(/Cost per request: down \d+%/);
    expect(report(600_000)).toMatch(/up \d+%\. If it does not help: leakmeter fix --undo --global/);
    expect(report(400_000)).toContain("about the same");
    expect(report(200_000, 5)).toContain("Too early to compare");
  });
});

describe("advice that fits the user", () => {
  it("keeps model and advisor changes apart, and never brings back hidden advice", () => {
    const dir = home(longConversation());
    const run = (...args: string[]) =>
      execFileSync("node", ["packages/cli/bin/leakmeter.mjs", ...args], { encoding: "utf8", stdio: "pipe" });
    const scan = (...args: string[]) => run(path.join(dir, "repo"), "--home-dir", dir, ...args);
    const first = scan();
    expect(first.indexOf("Sonnet")).toBeGreaterThan(first.indexOf("Only if you want to"));

    scan("--hide", "model");
    scan("--hide", "window");
    const later = scan();
    expect(later).not.toMatch(/Sonnet|Compact automatically/);
    expect(later).toContain("Hidden: model, window");
    const fix = run("fix", path.join(dir, "repo"), "--home-dir", dir);
    expect(fix).not.toMatch(/Sonnet|Compact conversations automatically/);

    expect(scan("--hide", "none")).toContain("Sonnet");
    expect(() => scan("--hide", "modle")).toThrow();
  });
});

describe("scan output", () => {
  it("shows the advice first, never prints token characters, and keeps a secret's place out of shared links", () => {
    const dir = home(longConversation());
    const token = `ghp_${"Ab12".repeat(9)}`;
    fs.writeFileSync(path.join(dir, "repo/.mcp.json"), JSON.stringify({ mcpServers: { gh: { command: "x", env: { GITHUB_TOKEN: token } } } }));
    const cli = (...args: string[]) =>
      execFileSync("node", ["packages/cli/bin/leakmeter.mjs", path.join(dir, "repo"), "--home-dir", dir, ...args], { encoding: "utf8" });
    const out = cli();
    expect(out.indexOf("What would save you the most")).toBeGreaterThan(-1);
    expect(out.indexOf("What would save you the most")).toBeLessThan(out.indexOf("Grade:"));
    expect(out).not.toContain("#report=");
    expect(out).toContain(".mcp.json");
    expect(out).not.toMatch(/ghp_|Ab12/);
    expect(cli("--lang", "ko")).toContain("가장 많이 줄이는 방법");
    const payload = Buffer.from(cli("--url").trim().replace("#report=", ""), "base64url").toString("utf8");
    expect(payload).toContain("SECRET_EXPOSURE_RISK");
    expect(payload).not.toMatch(/ghp_|\.mcp\.json:\d/);
  });
});
