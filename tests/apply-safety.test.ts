import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyDietToProject, undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import { applyRemediationPlan, undoGlobalFixes } from "../packages/cli/src/remediate.mjs";

const GH_LOGIN = { ghPath: "/usr/bin/gh", token: `gho_${"A".repeat(30)}` };

const steps = (tag: string) =>
  ["## Release Workflow", ...Array.from({ length: 50 }, (_, i) => `${i + 1}. ${tag} release step ${i} with some words`)].join("\n");

let root: string, repo: string, home: string;

function snapshot(dir: string) {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const abs = path.join(e.parentPath, e.name);
    out[path.relative(dir, abs)] = e.isDirectory()
      ? "dir"
      : `${fs.statSync(abs).mode & 0o777}:${crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")}`;
  }
  return out;
}

function reset() {
  fs.rmSync(root, { recursive: true, force: true });
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const changelog = Array.from({ length: 18 }, (_, i) => `- 2026-01-${String(i + 1).padStart(2, "0")} archived release milestone entry ${i}`).join("\n");
  put(path.join(repo, "CLAUDE.md"), `# App\n\n${steps("one")}\n\n${steps("two")}\n\n## Changelog\n${changelog}\n\n## Extra history\n@notes/extra.md\n`);
  put(path.join(repo, "docs/INDEX.md"), "# Mine\n- hand written\n");
  put(path.join(repo, "docs/context-archive.md"), "# Old\n- keep me\n");
  put(path.join(repo, ".claude/skills/release-workflow/SKILL.md"), "my own skill\n");
  put(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: `Bearer gho_${"A".repeat(30)}` } } } }));
  put(path.join(home, ".claude/settings.json"), '{"theme":"dark"}');
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-safety-")));
  repo = path.join(root, "repo");
  home = path.join(root, "home");
  reset();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const allText = () =>
  fs.readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.parentPath.includes(".leakmeter-backup"))
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8"))
    .join("\n");

describe("apply never loses text and undo is exact", () => {
  for (const [name, apply] of [
    ["fix --apply", () => applyRemediationPlan(repo, { homeDir: home, projectOnly: true })],
    ["legacy --apply", () => applyDietToProject(repo)],
  ] as const) {
    it(name, () => {
      const before = snapshot(repo);
      const lines = allText().split("\n");
      apply();
      const after = allText();
      expect(lines.filter((l) => !after.includes(l))).toEqual([]);
      expect(fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8")).toContain("\n@notes/extra.md");
      expect(fs.readFileSync(path.join(repo, ".claude/skills/release-workflow/SKILL.md"), "utf8")).toBe("my own skill\n");
      undoLastDiet(repo);
      expect(snapshot(repo)).toEqual(before);
    });
  }

  it("removes a docs/ folder it created and keeps an empty folder the user had", () => {
    fs.rmSync(path.join(repo, "docs"), { recursive: true });
    fs.rmSync(path.join(repo, ".claude/skills/release-workflow"), { recursive: true });
    const before = snapshot(repo);
    applyRemediationPlan(repo, { homeDir: home, projectOnly: true });
    undoLastDiet(repo);
    expect(snapshot(repo)).toEqual(before);
  });

  it("rolls everything back when a write fails half way", () => {
    fs.chmodSync(path.join(repo, "CLAUDE.md"), 0o444);
    const before = snapshot(root);
    expect(() => applyRemediationPlan(repo, { homeDir: home, global: true, ghLogin: GH_LOGIN })).toThrow(/rolled back/);
    expect(snapshot(root)).toEqual(before);
  });
});

it("recovers from being killed at any write, during apply or undo", { timeout: 60_000 }, () => {
  const child = path.join(__dirname, "fixtures/kill-at-write.mjs");
  const before = snapshot(root);
  for (const op of ["apply", "undo"]) {
    let n = 1;
    for (; n < 200; n += 3) {
      reset();
      if (op === "undo") applyRemediationPlan(repo, { homeDir: home, global: true, ghLogin: GH_LOGIN });
      const res = spawnSync(process.execPath, ["--no-warnings", child, op, repo, home, String(n)]);
      if (res.status === 42) break;
      expect(res.signal).toBe("SIGKILL");
      if (fs.existsSync(path.join(repo, ".leakmeter-backup"))) {
        try { undoLastDiet(repo); } catch (err) { expect(String(err)).toMatch(/snapshots found/); }
      }
      if (fs.existsSync(path.join(home, ".claude/.leakmeter-global-backups"))) {
        try { undoGlobalFixes(home); } catch (err) { expect(String(err)).toMatch(/snapshots found/); }
      }
      expect(snapshot(root), `${op} killed at write ${n}`).toEqual(before);
    }
    expect(n).toBeGreaterThan(5);
    expect(n).toBeLessThan(200);
  }
});
