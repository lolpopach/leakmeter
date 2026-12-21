import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyDietToProject, undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import { applyRemediationPlan, buildRemediationPlan, previewRemediationAction, undoGlobalFixes } from "../packages/cli/src/remediate.mjs";
import { estimateTokens, scanProject } from "../packages/cli/src/scanner.mjs";
import { auditSessionsByAgent } from "../packages/cli/src/sessionAudit.mjs";

const CLI = path.resolve("packages/cli/bin/leakmeter.mjs");
const TOKEN = `gho_${"A".repeat(30)}`;
const GH_LOGIN = { ghPath: "/usr/bin/gh", token: TOKEN };
const filler = (n: number, text = "background detail about the old importer") =>
  Array.from({ length: n }, (_, i) => `- ${text} ${i}`).join("\n");

let root: string, repo: string, home: string;
const put = (rel: string, text: string, base = repo) => {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (rel: string, base = repo) => fs.readFileSync(path.join(base, rel), "utf8");
const exists = (rel: string, base = repo) => fs.existsSync(path.join(base, rel));
const apply = (options = {}) => applyRemediationPlan(repo, { homeDir: home, ghLogin: null, ...options });
/** As if every move offered by `fix -i` was approved. */
const applyMoves = (options = {}) =>
  apply({
    ...options,
    selectedActionIds: buildRemediationPlan(repo, { homeDir: home, ghLogin: null, ...options })
      .projectActions.filter((a) => a.risk !== "manual")
      .map((a) => a.id),
  });

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lm-rules-")));
  repo = path.join(root, "repo");
  home = path.join(root, "home");
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("what may leave an instruction file", () => {
  it.each([
    ["one rule line", `## Background\n${filler(60)}\n- Never drop the users table.`],
    ["a Korean rule line", `## 배경\n${filler(60)}\n- 운영 DB는 절대 지우지 않는다.`],
    ["a Chinese rule line", `## 背景\n${filler(60)}\n- 禁止反向依赖。`],
    ["a Japanese rule line", `## 背景\n${filler(60)}\n- テストを必ず実行する。`],
    ["a dated rule list", `## Security Rules\n- 2026-10-01: a\n- 2026-11-01: b\n- 2026-12-01: c\n${filler(60)}`],
    ["a sub-heading with a rule", `## Background\n${filler(60)}\n### Limits\n- Only run this on staging.`],
    ["an import", `## Background\n${filler(60)}\n@docs/extra.md`],
  ])("keeps a section with %s", (_name, section) => {
    const text = `# App\n\n${section}\n`;
    put("CLAUDE.md", text);
    applyMoves();
    expect(read("CLAUDE.md")).toBe(text);
  });

  it("does not read headings or dates inside nested code fences, comments or frontmatter", () => {
    const text = `---\nupdated: 2026-12-20T10:00:00Z\n---\n# Docs\n\`\`\`\`md\n\`\`\`md\nupdated: 2026-12-20T10:00:00Z\n## Changelog\n${filler(60)}\n\`\`\`\n\`\`\`\`\n<!--\n## Changelog\n${filler(60)}\n-->\n`;
    put("CLAUDE.md", text);
    applyMoves({ includeLowImpact: true });
    expect(read("CLAUDE.md")).toBe(text);
  });

  it("keeps repeated table rows, both of two same-named sections, and their sub-headings", () => {
    const table = "| Method | Path | Description |\n|--------|------|-------------|";
    const steps = (t: string) => `## Deploy Guide\n${filler(70, `${t} step`)}\n### After ${t}\n- done ${t}`;
    put("CLAUDE.md", `# App\n\n## Endpoints\n${table}\n| GET | /a | A |\n\n${table}\n| POST | /b | B |\n\n${steps("ALPHA")}\n\n${steps("BRAVO")}\n`);
    applyMoves();
    expect(read("CLAUDE.md").split("|--------|").length).toBe(3);
    expect(read(".claude/skills/deploy-guide/SKILL.md")).toContain("### After ALPHA");
    expect(read(".claude/skills/deploy-guide-2/SKILL.md")).toContain("### After BRAVO");
  });

  it("leaves README imports, scoped rules and the home folder alone", () => {
    const long = `# Doc\n\n## Background\n${filler(80)}\n`;
    put("CLAUDE.md", "# App\n@README.md\n@.claude/rules/scoped.md\n");
    put("README.md", long);
    put(".claude/rules/scoped.md", `---\npaths: "src/**"\n---\n${long}`);
    expect(buildRemediationPlan(repo, { homeDir: home, ghLogin: null }).projectActions).toEqual([]);
    put("CLAUDE.md", long);
    expect(applyRemediationPlan(repo, { homeDir: repo, ghLogin: null }).status).toBe("noop");
    expect(read("CLAUDE.md")).toBe(long);
  });

  it("does not move text between files git shares and files git ignores", () => {
    execFileSync("git", ["init", "-q", repo]);
    const long = `# App\n\n## Background\n${filler(80)}\n\n## Release workflow\n${filler(60, "step")}\n`;
    put("CLAUDE.md", long);
    put(".gitignore", "docs/\n.claude/\n");
    applyMoves();
    expect(read("CLAUDE.md")).toBe(long);
    put(".gitignore", "CLAUDE.md\n");
    applyMoves();
    expect(read("CLAUDE.md")).toBe(long);
  });

  it("reports exactly the startup tokens that disappear", () => {
    put("CLAUDE.md", `# App\n\n## Background\n${filler(80)}\n\n## Release workflow\n${filler(60, "step")}\n`);
    const scan = () => scanProject(repo, { homeDir: home, projectOnly: true }) as { instructionTokens: number };
    const before = scan().instructionTokens;
    const res = applyMoves({ projectOnly: true });
    expect(res.totalSavedTokens).toBeGreaterThan(300);
    expect(Math.abs(before - scan().instructionTokens - res.totalSavedTokens)).toBeLessThanOrEqual(5);
  });
});

describe("what moves without asking", () => {
  it.each([
    "- Run the linter first",
    "- Tests live next to the source file",
    "- 들여쓰기는 탭으로 한다",
    "- 배포 전에 담당자에게 물어본다",
  ])("leaves plain guidance to a person: %s", (line) => {
    const text = `# App\n\n## Web client\n${line}\n${filler(80)}\n\n## Release workflow\n${line}\n${filler(60, "open the release console page")}\n`;
    put("CLAUDE.md", text);
    const plan = buildRemediationPlan(repo, { homeDir: home, ghLogin: null });
    expect(plan.projectActions.map((a) => [a.kind, a.risk])).toEqual([
      ["promote_workflow_to_skill", "opt-in"],
      ["move_sections", "opt-in"],
    ]);
    expect(plan.estimatedSavedTokens).toBe(0);
    const preview = previewRemediationAction(repo, plan.projectActions[1], { homeDir: home });
    expect(preview.diffLines.join("\n")).toContain("importer 79"); // the whole section, not an excerpt
    expect(apply().status).toBe("noop");
    applyDietToProject(repo);
    expect(read("CLAUDE.md")).toBe(text);
  });

  it("moves a dated history, but not undated lines under such a heading or dated lines elsewhere", () => {
    const dated = Array.from({ length: 40 }, (_, i) => `- 2026-10-${10 + (i % 20)}: finished step ${i}`).join("\n");
    put("CLAUDE.md", `# App\n\n## Changelog\n${dated}\n\n## History\n${filler(20)}\n\n## Lessons\n${dated}\n`);
    expect(apply().actionsApplied).toEqual(["slim_instructions"]);
    const left = read("CLAUDE.md");
    expect(left).not.toContain("## Changelog");
    expect(left).toContain("## History");
    expect(left).toContain("## Lessons");
  });

  it("leaves a long imported MEMORY.md, a fixed branch name and rules in code alone", () => {
    const memory = `# Memory\n\n## 2026-01-01\n${filler(150)}\n\n## 2026-02-01\n${filler(150)}\n`;
    const text = `# App\nGit branch: develop\n@MEMORY.md\n\n## Data\n${filler(80)}\n\`\`\`ts\n// NEVER call fetch directly\n\`\`\`\n`;
    put("CLAUDE.md", text);
    put("MEMORY.md", memory);
    expect(applyMoves().status).toBe("noop");
    expect(read("CLAUDE.md")).toBe(text);
    expect(read("MEMORY.md")).toBe(memory);
    const scan = scanProject(repo, { homeDir: home, projectOnly: true }) as { files: { name: string; tokens: number }[] };
    expect(scan.files.find((f) => f.name === "MEMORY.md")!.tokens).toBe(estimateTokens(memory)); // imports load in full
  });
});

describe("MCP and global settings", () => {
  it("writes only the project's own servers, without secrets, and never overwrites a profile", () => {
    const own = Object.fromEntries(["a", "b", "c"].map((n) => [n, { command: "node", env: { API_KEY: "plain-but-private-value" } }]));
    put(".mcp.json", JSON.stringify({ mcpServers: own }));
    put(".claude.json", JSON.stringify({ mcpServers: { "corp-db": { command: "node", args: ["--host", "prod-db.internal"] } } }), home);
    apply();
    const dir = path.join(repo, ".claude/mcp-profiles");
    const text = () => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join();
    expect(text()).not.toMatch(/corp-db|prod-db|plain-but-private/);
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    fs.writeFileSync(file, "mine");
    apply();
    expect(fs.readFileSync(file, "utf8")).toBe("mine");
  });

  const claudeJson = (auth: string, url = "https://api.githubcopilot.com/mcp/") =>
    JSON.stringify({ mcpServers: { gh: { type: "http", url, headers: { authorization: auth, "X-Team": "t" } } } });

  it("converts a GitHub server only when gh returns the very same token", () => {
    for (const [text, login] of [
      [claudeJson(`Bearer ${TOKEN}`), { ghPath: "/usr/bin/gh", token: `gho_${"B".repeat(30)}` }],
      [claudeJson(`Bearer ${TOKEN}`), null],
      [claudeJson(`Bearer ${TOKEN}`, "https://proxy.example.net/mcp"), GH_LOGIN],
    ] as const) {
      put(".claude.json", text, home);
      apply({ global: true, ghLogin: login });
      expect(read(".claude.json", home)).toBe(text);
    }
    put(".claude.json", claudeJson(`Bearer ${TOKEN}`), home);
    apply({ global: true, ghLogin: GH_LOGIN });
    const gh = JSON.parse(read(".claude.json", home)).mcpServers.gh;
    expect(gh.headers).toEqual({ "X-Team": "t" });
    // The token must not stay behind once it is undone.
    undoGlobalFixes(home);
    expect(read(".claude.json", home)).toBe(claudeJson(`Bearer ${TOKEN}`));
    expect(exists(".claude/.leakmeter-global-backups", home)).toBe(false);
  });

  it("keeps a skill that is new, referenced, or linked from another tool", () => {
    const skill = (n: string) => put(`.claude/skills/${n}/SKILL.md`, `---\nname: ${n}\ndescription: x\n---\nbody\n`, home);
    ["unused-one", "hooked-one", "linked-one"].forEach(skill);
    put(".claude/settings.json", JSON.stringify({ hooks: { Stop: [{ command: "run hooked-one" }] } }), home);
    fs.mkdirSync(path.join(home, ".codex/skills"), { recursive: true });
    fs.symlinkSync(path.join(home, ".claude/skills/linked-one"), path.join(home, ".codex/skills/linked-one"));
    const telemetry = { behaviorTelemetry: { toolCallCount: 5, toolResultCount: 5, skillCounts: {}, mcpServerCounts: {} } };
    const names = (nowMs: number) =>
      buildRemediationPlan(repo, { homeDir: home, ghLogin: null, telemetry, nowMs }).globalActions.flatMap((a) =>
        ((a.skills ?? []) as { dirName: string }[]).map((s) => s.dirName),
      );
    expect(names(Date.now())).toEqual([]);
    expect(names(Date.now() + 40 * 86_400_000)).toEqual(["unused-one"]);
  });

  it("counts typed slash commands in every logged form", () => {
    const line = (text: string, i: number) =>
      JSON.stringify({ type: "user", uuid: `u${i}`, sessionId: "s", timestamp: new Date().toISOString(), message: { role: "user", content: text } });
    const forms = [
      "<command-name>/my-skill</command-name>",
      "<command-message>my-skill is running</command-message>\n<command-name>/my-skill</command-name>",
      "<command-message>x</command-message>\n<command-name>my-skill</command-name>\n<command-args>secret words</command-args>",
      `<command-name>/${TOKEN}</command-name>`,
    ];
    put(".claude/projects/p/s.jsonl", `${forms.map(line).join("\n")}\n`, home);
    const { claude } = auditSessionsByAgent({
      agent: "claude",
      days: 7,
      homeDir: home,
      claudeProjectsDir: path.join(home, ".claude/projects"),
      parseCacheDir: path.join(root, "cache"),
    }).byAgent as { claude: { behaviorTelemetry: { skillCounts: Record<string, number> } } };
    expect(claude.behaviorTelemetry.skillCounts).toEqual({ "my-skill": 3 });
  });
});

describe("undo", () => {
  const manifest = (m: object) => {
    put(".leakmeter-backup/2026-12-21T00-00-00-000Z/manifest.json", JSON.stringify({ version: 2, backedUpFiles: [], createdFiles: [], createdDirs: [], movedDirs: [], afterHashes: {}, ...m }));
  };
  it.each([
    ["a git hook", { createdFiles: [".git/hooks/pre-commit"] }],
    ["a source file", { createdFiles: ["src/index.ts"] }],
    ["a path outside", { createdFiles: ["../other.md"] }],
    ["a folder move", { movedDirs: [{ from: "src", to: ".git" }] }],
  ])("refuses a planted snapshot that names %s", (_n, m) => {
    put("src/index.ts", "code\n");
    manifest(m);
    expect(() => undoLastDiet(repo)).toThrow(/not written by leakmeter/);
    expect(read("src/index.ts")).toBe("code\n");
  });

  it("refuses when a backup copy was damaged, and keeps edits made since", () => {
    put("CLAUDE.md", `# App\n\n## Background\n${filler(80)}\n`);
    const { backupDir } = applyMoves();
    const after = read("CLAUDE.md");
    fs.appendFileSync(path.join(repo, backupDir!, "files/CLAUDE.md"), "x");
    expect(() => undoLastDiet(repo)).toThrow(/damaged/);
    expect(read("CLAUDE.md")).toBe(after);
  });
});

it.each([
  [["fix", ".", "--aply"], /Unknown option --aply/],
  [["fix", ".", "--undo", "--apply"], /cannot be used together/],
  [["fix", ".", "--plan", "--apply"], /cannot be used together/],
  [["fix", ".", "missing-folder", "--apply"], /Unexpected argument/],
  [["fix", "missing-folder", "--apply"], /is not a folder/],
  [["skills", ".", "--init", "--json"], /--init needs a value/],
  [["fxi", "--apply"], /is not a folder/],
])("stops before doing anything on %j", (args, message) => {
  const res = spawnSync(process.execPath, [CLI, ...(args as string[])], { cwd: repo, encoding: "utf8", env: { ...process.env, HOME: home } });
  expect(res.status).toBe(2);
  expect(res.stderr).toMatch(message as RegExp);
  expect(fs.readdirSync(repo)).toEqual([]);
});
