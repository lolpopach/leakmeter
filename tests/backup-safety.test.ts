import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyVolatileHeaderFix, undoLastDiet, writeFileAtomic } from "../packages/cli/src/applyDiet.mjs";
import { applyRemediationPlan, buildRemediationPlan } from "../packages/cli/src/remediate.mjs";

const tmpDirs: string[] = [];
function makeRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-backup-safety-"));
  tmpDirs.push(tmp);
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  return { home, repo };
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("backup snapshots", () => {
  it("are git-ignored, and undo refuses to erase edits made after apply", () => {
    const { repo } = makeRepo();
    const claude = path.join(repo, "CLAUDE.md");
    fs.writeFileSync(claude, "# Rules\ntimestamp: 2026-12-19 15:42\n\n- keep me\n", "utf8");

    const applied = applyVolatileHeaderFix(repo) as { status: string; backupDir: string };
    expect(applied.status).toBe("applied");
    expect(fs.readFileSync(path.join(repo, ".leakmeter-backup", ".gitignore"), "utf8")).toBe("*\n");

    fs.appendFileSync(claude, "- edited after apply\n");
    const edited = fs.readFileSync(claude, "utf8");
    expect(() => undoLastDiet(repo)).toThrow(/changed after apply: CLAUDE\.md/);
    expect(fs.readFileSync(claude, "utf8")).toBe(edited);
    expect(fs.existsSync(path.join(repo, applied.backupDir, "manifest.json"))).toBe(true);
  });

  it("undo still restores byte-for-byte when nothing changed after apply", () => {
    const { repo } = makeRepo();
    const claude = path.join(repo, "CLAUDE.md");
    const original = "# Rules\ntimestamp: 2026-12-19 15:42\n\n- keep me\n";
    fs.writeFileSync(claude, original, "utf8");
    applyVolatileHeaderFix(repo);
    undoLastDiet(repo);
    expect(fs.readFileSync(claude, "utf8")).toBe(original);
    expect(fs.existsSync(path.join(repo, ".leakmeter-backup"))).toBe(false);
  });
});

describe("project .mcp.json secret swap", () => {
  const token = "sk-ant-api03-SuperSecretTestKey9876543210";
  const mcp = JSON.stringify({ mcpServers: { custom: { command: "node", env: { ANTHROPIC_API_KEY: token } } } }, null, 2);
  const saved = process.env.ANTHROPIC_API_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  });

  it("is manual while no env var holds the same value (would break the server)", () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { home, repo } = makeRepo();
    fs.writeFileSync(path.join(repo, ".mcp.json"), mcp, "utf8");
    const plan = buildRemediationPlan(repo, { homeDir: home }) as {
      projectActions: { kind: string; risk: string }[];
    };
    const act = plan.projectActions.find((a) => a.kind === "redact_project_mcp_secrets");
    expect(act?.risk).toBe("manual");
    applyRemediationPlan(repo, { homeDir: home });
    expect(fs.readFileSync(path.join(repo, ".mcp.json"), "utf8")).toBe(mcp);
  });

  it("is manual when the env var holds another value", () => {
    process.env.ANTHROPIC_API_KEY = "another-value-entirely";
    const { home, repo } = makeRepo();
    fs.writeFileSync(path.join(repo, ".mcp.json"), mcp, "utf8");
    applyRemediationPlan(repo, { homeDir: home, selectedActionIds: ["redact_project_mcp_secrets:.mcp.json", "redact_project_mcp_secrets:.mcp.json:manual"] });
    expect(fs.readFileSync(path.join(repo, ".mcp.json"), "utf8")).toBe(mcp);
  });

  it("swaps only the token, only when picked, once an env var holds the same value", () => {
    process.env.ANTHROPIC_API_KEY = token;
    const { home, repo } = makeRepo();
    fs.writeFileSync(path.join(repo, ".mcp.json"), mcp, "utf8");
    applyRemediationPlan(repo, { homeDir: home });
    expect(fs.readFileSync(path.join(repo, ".mcp.json"), "utf8")).toBe(mcp);
    applyRemediationPlan(repo, { homeDir: home, selectedActionIds: ["redact_project_mcp_secrets:.mcp.json"] });
    const after = fs.readFileSync(path.join(repo, ".mcp.json"), "utf8");
    expect(after).toBe(mcp.replace(token, "${ANTHROPIC_API_KEY}"));
  });
});

describe("writeFileAtomic", () => {
  it("writes through a symlinked dotfile and keeps its mode", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-atomic-"));
    tmpDirs.push(tmp);
    const real = path.join(tmp, "dotfiles-settings.json");
    const link = path.join(tmp, "settings.json");
    fs.writeFileSync(real, "{}\n", { mode: 0o640 });
    fs.chmodSync(real, 0o640);
    fs.symlinkSync(real, link);
    writeFileAtomic(link, '{"a":1}\n');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf8")).toBe('{"a":1}\n');
    expect(fs.statSync(real).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(tmp).filter((f) => f.includes("leakmeter-tmp"))).toEqual([]);
  });
});
