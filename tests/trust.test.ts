import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const CLI = path.resolve("packages/cli/bin/leakmeter.mjs");
let root: string;
let home: string;
let repo: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lm-trust-")));
  home = path.join(root, "home");
  repo = path.join(root, "repo");
  const history = Array.from({ length: 60 }, (_, i) => `- 2025-01-${String((i % 28) + 1).padStart(2, "0")}: changed module ${i} to use the new helper`);
  const files = {
    "home/.claude/settings.json": '{ "model": "opus" }',
    "home/.claude/CLAUDE.md": "# Me\n\n- Be brief.\n",
    "home/.claude/skills/old/SKILL.md": "---\nname: old\ndescription: unused\n---\nbody\n",
    "home/.claude.json": '{ "mcpServers": {} }',
    "repo/src/index.ts": "export const a = 1;\n",
    "repo/.mcp.json": '{ "mcpServers": { "x": { "command": "npx", "args": ["x"] } } }',
    "repo/CLAUDE.md": `# App\n\nUse pnpm.\n\n## Changelog\n\n${history.join("\n")}\n\n## Rules\n\n- Never push to main.\n`,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Every file with its bytes and permissions, except Leakmeter's own cache. */
function everything(): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((rel) => !rel.startsWith(path.join("home", ".cache")) && fs.statSync(path.join(root, rel)).isFile())
      .sort()
      .map((rel) => [rel, `${fs.statSync(path.join(root, rel)).mode} ${fs.readFileSync(path.join(root, rel), "base64")}`]),
  );
}
const run = (...args: string[]) =>
  execFileSync("node", [CLI, ...args, "--home-dir", home], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, ".cache") },
  });

it("changes no file when you only look", () => {
  const before = everything();
  for (const command of [".", "fix", "fix --plan", "fix -i", "skills", "skills --prune-dry-run", "report", "doctor", "watch --once", "init"]) {
    const out = run(...command.split(" "));
    expect(everything(), command).toEqual(before);
    if ([".", "fix"].includes(command)) expect(out).toContain("were not changed");
  }
}, 60_000);

it("proves that no line was deleted, touches nothing else, and undoes exactly", () => {
  const before = everything();
  const out = run("fix", "--apply");
  expect(out).toMatch(/Checked: all 6\d lines of text from the changed files are still in your project \(0 deleted\)/);
  expect(out).not.toContain("only a check");

  const after = everything();
  expect(Object.keys(before).filter((f) => after[f] !== before[f])).toEqual([path.join("repo", "CLAUDE.md")]);

  expect(run("fix", "--undo")).toContain("exactly as they were");
  expect(everything()).toEqual(before);
}, 60_000);
