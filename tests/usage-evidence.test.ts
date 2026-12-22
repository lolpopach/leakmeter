import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adviseFromLogs, formatAdvice } from "../packages/cli/src/levers.mjs";
import { evidenceLines, findPrunableSkills } from "../packages/cli/src/remediate.mjs";
import { scanProject } from "../packages/cli/src/scanner.mjs";
import { analyzeSkills } from "../packages/cli/src/skills.mjs";
import { isLongUnused, mcpEvidence, readSkillRecord, skillEvidence, updateMcpRecord } from "../packages/cli/src/usageEvidence.mjs";

const DAY = 86_400_000;
const NOW = Date.now();
let home: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lm-usage-")));
  fs.mkdirSync(path.join(home, ".claude"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const record = (skillUsage: unknown) => {
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ skillUsage }));
  return readSkillRecord(home, NOW);
};
const used = (days: number, usageCount = 1) => ({ usageCount, lastUsedAt: NOW - days * DAY });

describe("when a skill was last used", () => {
  it("says it in plain words, and offers only skills unused for months", () => {
    const r = record({ old: used(310, 5), recent: used(40), "plug:shared": used(3) });
    const say = (name: string, addedDays: number) => skillEvidence({ name, dirName: name, addedMs: NOW - addedDays * DAY }, r, { nowMs: NOW });
    expect(say("old", 400)).toMatchObject({ idleDays: 310, en: "last used 10 months ago (5 uses in total)", ko: "마지막 사용 10개월 전 (모두 5번)" });
    expect(say("never", 200).en).toBe("never used since it was installed 6 months ago");
    expect(say("ancient", 900).en).toBe("not used in at least 10 months"); // the record proves no more than that
    expect(["old", "never", "ancient"].map((n) => isLongUnused(say(n, 200)))).toEqual([true, true, true]);
    // Outside the 30 days of logs, but clearly in use, or too new to judge.
    expect([say("recent", 400), say("shared", 400), say("new", 20)].map(isLongUnused)).toEqual([false, false, false]);
  });

  it("claims no more than the logs when the record is missing or damaged", () => {
    for (const bad of [undefined, 7, [null], { a: null, b: { lastUsedAt: "x" }, c: { lastUsedAt: NOW + 900 * DAY } }]) {
      expect(skillEvidence({ name: "a", dirName: "a", addedMs: 1 }, record(bad), { nowMs: NOW }).en).toBe("0 uses in 30 days of logs");
    }
  });

  it("keeps a skill used 40 days ago out of the move list, and shows the date for the others", () => {
    for (const name of ["recent", "old"]) {
      const dir = path.join(home, ".claude/skills", name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\nbody\n`);
    }
    const later = NOW + 200 * DAY;
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({ skillUsage: { recent: { usageCount: 2, lastUsedAt: later - 40 * DAY }, old: { usageCount: 5, lastUsedAt: later - 310 * DAY } } }),
    );
    const repo = path.join(home, "repo");
    fs.mkdirSync(repo);
    const telemetry = { days: 30, behaviorTelemetry: { toolCallCount: 9, toolResultCount: 9, skillCounts: {}, mcpServerCounts: {}, toolCounts: {}, bashVerbs: {}, editedExtensions: {} } };
    const skills = findPrunableSkills({ absRoot: repo, homeDir: home, telemetry, nowMs: later });
    expect(evidenceLines({ skills }, "en")).toEqual(["old: last used 10 months ago (5 uses in total)"]);
  });
});

describe("when an MCP server was last called", () => {
  const file = () => path.join(home, "cache/mcp.json");
  const run = (day: number, lastCalls: Record<string, number>, names = ["gh", "db"]) => {
    const nowMs = NOW + day * DAY;
    const mcpServerLastMs = Object.fromEntries(Object.entries(lastCalls).map(([k, d]) => [k, NOW + d * DAY]));
    const r = updateMcpRecord({ file: file(), serverNames: names, homeDir: home, nowMs, history: { mcpServerLastMs, earliestLogMs: nowMs - 80 * DAY } });
    return Object.fromEntries(names.map((n) => [n, mcpEvidence(n, r, nowMs).en]));
  };

  it("remembers longer than the logs do", () => {
    expect(run(0, { gh: -2 })).toEqual({ gh: "last called 2 days ago", db: "0 calls in 30 days" });
    for (let day = 20; day < 280; day += 20) run(day, {});
    expect(run(280, {})).toEqual({ gh: "last called 9 months ago", db: "0 calls in 10 months" });
  });

  it("starts again after a pause that left a hole, and gives a new server time", () => {
    run(0, {});
    expect(run(100, {}).db).toBe("0 calls in 30 days");
    expect(run(101, {}, ["gh", "added"]).added).toBe("0 calls in 0 days");
  });

  it("does not call a server unused when the logs are too short, or when it belongs to one project and was used", () => {
    const logs = path.join(home, ".claude/projects/-r");
    fs.mkdirSync(logs, { recursive: true });
    const repo = path.join(home, "repo");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ projects: { [repo]: { mcpServers: { usedhere: { command: "x" }, idle: { command: "y" } } } } }));
    const write = (startDays: number) => {
      const lines = Array.from({ length: 150 }, (_, i) => ({
        type: "assistant", sessionId: "s", cwd: repo, timestamp: new Date(NOW - startDays * DAY + i * (startDays / 151) * DAY).toISOString(),
        message: { id: `m${i}`, model: "claude-opus-5-6", content: [{ type: "tool_use", id: `t${i}`, name: "mcp__usedhere__q", input: {} }], usage: { input_tokens: 2, output_tokens: 9, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 50 } },
      }));
      fs.writeFileSync(path.join(logs, "s.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    };
    const servers = () => {
      const advice = adviseFromLogs({ homeDir: home, nowMs: NOW, scan: scanProject(repo, { homeDir: home }) });
      return { ids: advice.levers.find((l) => l.id === "mcp")?.servers, text: formatAdvice(advice, { max: 9 }) };
    };
    write(5);
    expect(servers().ids).toBeUndefined();
    write(29.9);
    expect(String(servers().ids)).toMatch(/^idle/);
    expect(servers().text).toContain("0 calls in 29 days");
    // `skills` reads fewer days of logs, but knows what earlier runs saw.
    const cache = path.join(home, "cache");
    adviseFromLogs({ homeDir: home, parseCacheDir: cache, nowMs: NOW, scan: scanProject(repo, { homeDir: home }) });
    const { ghostAudit } = analyzeSkills({ targetDir: repo, homeDir: home, parseCacheDir: cache, nowMs: NOW + 20 * DAY, days: 60 });
    expect(ghostAudit.ghostMcps.map((m) => [m.cleanKey, m.evidence?.en])).toEqual([["idle", "0 calls in 49 days"]]);
  });
});

it("lets no repository rewrite the screen, and keeps the space before a hidden value", () => {
  const repo = path.join(home, "repo");
  const evil = "\u001b[2J\u001b]0;pwn\u0007\u202e";
  fs.mkdirSync(path.join(repo, ".claude/skills", `s${evil}`), { recursive: true });
  fs.writeFileSync(path.join(repo, ".claude/skills", `s${evil}`, "SKILL.md"), `---\nname: s${evil}\ndescription: d\n---\n`);
  fs.writeFileSync(path.join(repo, ".mcp.json"), JSON.stringify({ mcpServers: { [`m${evil}`]: { command: "x" } } }));
  const rule = "- use DB_PASSWORD=Tr0ub4dor&3xy to log in";
  const dated = Array.from({ length: 40 }, (_, i) => `- 2025-01-${10 + (i % 18)}: changed ${i} ${evil} in the module`).join("\n");
  fs.writeFileSync(path.join(repo, "CLAUDE.md"), `# T\n\n${rule}\n${rule}\n\n## Changelog ${evil}\n\n${dated}\n`);
  const all = [".", "fix", "skills", "watch --once --no-color", "init"]
    .map((c) => execFileSync("node", [path.resolve("packages/cli/bin/leakmeter.mjs"), ...c.split(" "), "--home-dir", home], { cwd: repo, encoding: "utf8", env: { ...process.env, HOME: home } }))
    .join("");
  // eslint-disable-next-line no-control-regex
  expect(all.replace(/\u001b\[[0-9;]*m/g, "")).not.toMatch(/[\u0007\u001b\u202e]/);
  expect(all).toContain("- use DB_PASSWORD=[REDACTED");
}, 60_000);
