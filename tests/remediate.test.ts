import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import {
  applyRemediationPlan,
  buildRemediationPlan,
  installDoctorSkill,
  undoGlobalFixes,
} from "../packages/cli/src/remediate.mjs";

const GH_LOGIN = { ghPath: "/usr/bin/gh", token: "gho_TestSecretTokenValue1234567890AB" };

describe("leakmeter 3-tier safe auto-remediation", () => {
  it("plans dry-run cleanly without touching files, applies all safe project fixes atomically, and rolls back byte-for-byte with one --undo", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-remediate-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });

    const rawToken = "sk-ant-api03-SuperSecretTestKey9876543210";
    const workflowBody = Array.from(
      { length: 42 },
      (_, i) => `- Step ${i + 1}: Execute release verification stage ${i + 1} with deterministic checks.`,
    ).join("\n");

    const originalClaude = [
      "# Project Rules",
      "timestamp: 2026-12-19 15:42",
      "",
      "## Core Security & Commands",
      "- INVARIANT_KEEP: Never expose secret keys in source code.",
      "- INVARIANT_TEST: Always run npm test before tagging.",
      "",
      "## Deployment & Release Workflow",
      workflowBody,
      "",
      "## Changelog & Progress History",
      ...Array.from(
        { length: 18 },
        (_, i) => `- 2026-11-${String(i + 1).padStart(2, "0")}: Logged verbose historical update entry ${i + 1}.`,
      ),
      "",
    ].join("\n");

    const originalMemory = [
      "# Project Memory",
      "",
      "## Core Invariants",
      "- MEM_CORE_KEEP: Always preserve backup manifests.",
      "",
      "## Old Notes",
      ...Array.from({ length: 210 }, (_, i) => `- Old note line ${i + 1}: archived detail.`),
      "",
      "## Recent Active State",
      "- RECENT_STATE_KEEP: Currently testing v5.1 remediation.",
      "",
    ].join("\n");

    const originalMcp = JSON.stringify(
      {
        mcpServers: {
          playwright: { command: "npx", args: ["@playwright/mcp"] },
          context7: { command: "npx", args: ["@upstash/context7-mcp"] },
          custom: {
            command: "node",
            env: { ANTHROPIC_API_KEY: rawToken },
          },
        },
      },
      null,
      2,
    );

    const savedKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = rawToken; // only an env var with this same value makes the swap possible
    try {
      fs.writeFileSync(path.join(repo, "CLAUDE.md"), originalClaude, "utf8");
      fs.writeFileSync(path.join(repo, "MEMORY.md"), originalMemory, "utf8");
      fs.writeFileSync(path.join(repo, ".mcp.json"), originalMcp, "utf8");

      // 1. Dry-run plan mutates 0 files
      const plan = buildRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
      const kinds = plan.projectActions.map((a) => a.kind);
      expect(kinds).toContain("volatile_header");
      expect(kinds).toContain("promote_workflow_to_skill");
      expect(kinds).toContain("slim_instructions");
      expect(kinds).toContain("memory_truncation_guard");
      expect(kinds).toContain("redact_project_mcp_secrets");
      expect(kinds).toContain("strict_mcp_profiles");
      expect(fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8")).toBe(originalClaude);
      expect(fs.existsSync(path.join(repo, ".leakmeter-backup"))).toBe(false);
      expect(JSON.stringify(plan)).not.toContain(rawToken);

      // 2. Apply atomically under ONE .leakmeter-backup snapshot
      const applied = applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
      expect(applied.status).toBe("applied");
      expect(applied.backupDir).toContain(".leakmeter-backup");
      expect(applied.movedLineNumbers).toEqual([2]);
      expect(applied.promotedSkills.length).toBeGreaterThanOrEqual(1);

      const claudeAfter = fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8");
      expect(claudeAfter).toContain("INVARIANT_KEEP");
      expect(claudeAfter).toContain("INVARIANT_TEST");
      expect(claudeAfter).not.toContain("timestamp: 2026-12-19 15:42");
      expect(claudeAfter).toContain(".claude/skills/");
      expect(claudeAfter).toContain("@docs/context-archive.md");

      const memAfter = fs.readFileSync(path.join(repo, "MEMORY.md"), "utf8");
      expect(memAfter.split(/\r?\n/).length).toBeLessThanOrEqual(190);
      expect(memAfter).toContain("MEM_CORE_KEEP");
      expect(memAfter).toContain("RECENT_STATE_KEEP");
      expect(fs.existsSync(path.join(repo, "docs/memory-archive.md"))).toBe(true);

      const mcpAfter = fs.readFileSync(path.join(repo, ".mcp.json"), "utf8");
      expect(mcpAfter).toBe(originalMcp); // opt-in: only when picked in `fix -i`

      const skillPath = path.join(repo, applied.promotedSkills[0]);
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf8")).toContain("Execute release verification stage 1");

      // 3. ONE undoLastDiet restores EVERY modified file byte-for-byte & removes created files/dirs
      undoLastDiet(repo);
      expect(fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8")).toBe(originalClaude);
      expect(fs.readFileSync(path.join(repo, "MEMORY.md"), "utf8")).toBe(originalMemory);
      expect(fs.readFileSync(path.join(repo, ".mcp.json"), "utf8")).toBe(originalMcp);
      expect(fs.existsSync(path.join(repo, "docs/volatile-metadata.md"))).toBe(false);
      expect(fs.existsSync(path.join(repo, "docs/context-archive.md"))).toBe(false);
      expect(fs.existsSync(path.join(repo, "docs/memory-archive.md"))).toBe(false);
      expect(fs.existsSync(skillPath)).toBe(false);
      expect(fs.existsSync(path.join(repo, ".leakmeter-backup"))).toBe(false);
    } finally {
      if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedKey;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("moves opt-in unused project skills to .disabled/ and restores cleanly on --undo", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-prune-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    const skillDir = path.join(repo, ".claude/skills/stale-skill");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: stale-skill\ndescription: unused\n---\nbody\n",
    );

    try {
      const telemetry = {
        behaviorTelemetry: {
          toolCounts: { Bash: 5 },
          skillCounts: {},
          mcpServerCounts: {},
          editedExtensions: {},
          bashVerbs: {},
          toolCallCount: 5,
          toolResultCount: 5,
          toolErrorCount: 0,
          toolErrorRatePct: 0,
        },
      };

      // Without --prune-unused-skills: skill stays untouched
      applyRemediationPlan(repo, { homeDir: home, projectOnly: true, telemetry, pruneUnusedSkills: false, nowMs: Date.now() + 40 * 86_400_000 });
      expect(fs.existsSync(skillDir)).toBe(true);

      // With --prune-unused-skills: moved into .disabled/
      const applied = applyRemediationPlan(repo, {
        homeDir: home,
        projectOnly: true,
        telemetry,
        pruneUnusedSkills: true,
        nowMs: Date.now() + 40 * 86_400_000,
      });
      expect(applied.prunedSkills).toContain(".claude/skills/stale-skill");
      expect(fs.existsSync(skillDir)).toBe(false);
      expect(fs.existsSync(path.join(repo, ".claude/skills.disabled/stale-skill/SKILL.md"))).toBe(true);

      // Undo restores it back to .claude/skills/stale-skill
      undoLastDiet(repo);
      expect(fs.existsSync(path.join(skillDir, "SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(repo, ".claude/skills.disabled"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("migrates global ~/.claude.json GitHub token to headersHelper only with --global and rolls back cleanly", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-global-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });

    const ghToken = "gho_TestSecretTokenValue1234567890AB";
    const origClaudeJson = JSON.stringify(
      {
        mcpServers: {
          github: {
            type: "http",
            url: "https://api.githubcopilot.com/mcp/",
            headers: {
              Authorization: `Bearer ${ghToken}`,
            },
          },
        },
      },
      null,
      2,
    );
    fs.writeFileSync(path.join(home, ".claude.json"), origClaudeJson, "utf8");

    try {
      const applied = applyRemediationPlan(repo, {
        homeDir: home,
        global: true,
        ghLogin: GH_LOGIN,
      });
      expect(applied.globalResult?.actionsApplied).toContain("global_github_headers_helper");

      const updated = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
      expect(updated.mcpServers.github.headers).toBeUndefined();
      expect(updated.mcpServers.github.headersHelper).toContain("leakmeter-gh-headers.sh");
      expect(fs.readFileSync(path.join(home, ".claude.json"), "utf8")).not.toContain(ghToken);

      const helperPath = updated.mcpServers.github.headersHelper;
      expect(fs.existsSync(helperPath)).toBe(true);
      const mode = fs.statSync(helperPath).mode & 0o777;
      expect(mode).toBe(0o700);
      expect(fs.readFileSync(helperPath, "utf8")).toContain("auth token");

      undoGlobalFixes(home);
      expect(fs.readFileSync(path.join(home, ".claude.json"), "utf8")).toBe(origClaudeJson);
      expect(fs.existsSync(helperPath)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("global --undo reverts only leakmeter's keys when Claude Code rewrote ~/.claude.json after apply", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-global-rw-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    const auth = "Bearer gho_TestSecretTokenValue1234567890AB";
    const claudeJson = path.join(home, ".claude.json");
    fs.writeFileSync(
      claudeJson,
      JSON.stringify({ mcpServers: { github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: auth } } } }),
    );
    try {
      applyRemediationPlan(repo, { homeDir: home, global: true, ghLogin: GH_LOGIN });
      // Claude Code writes its own state into the file after apply.
      const rewritten = JSON.parse(fs.readFileSync(claudeJson, "utf8"));
      rewritten.numStartups = 42;
      fs.writeFileSync(claudeJson, JSON.stringify(rewritten));

      undoGlobalFixes(home);
      const after = JSON.parse(fs.readFileSync(claudeJson, "utf8"));
      expect(after.numStartups).toBe(42);
      expect(after.mcpServers.github.headers.Authorization).toBe(auth);
      expect(after.mcpServers.github.headersHelper).toBeUndefined();
      expect(fs.readdirSync(home).filter((f) => f.includes("leakmeter-backup"))).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("installs /leakmeter-doctor skill idempotently and outputs read-only prompt via CLI", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-doctor-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# Repo\n- Always run npm test.\n");

    try {
      const first = installDoctorSkill({ homeDir: home, targetDir: repo });
      expect(first.status).toBe("installed");
      const skillPath = path.join(home, ".claude/skills/leakmeter-doctor/SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);

      const second = installDoctorSkill({ homeDir: home, targetDir: repo });
      expect(second.status).toBe("already_up_to_date");
      expect(second.backupPath).toBeNull();

      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const promptOut = execFileSync(
        "node",
        [cliBin, "doctor", repo, "--project-only", "--home-dir", home],
        { encoding: "utf8" },
      );
      expect(promptOut).toContain("leakmeter fix --apply");
      expect(promptOut).toContain("Never/Always/Must");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks symlink escapes for memory-archive.md and promoted skills", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lm-remed-sym-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lm-remed-out-"));
    const victim = path.join(outside, "victim.md");
    fs.writeFileSync(victim, "KEEP_SAFE\n", "utf8");

    try {
      fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
      fs.symlinkSync(victim, path.join(repo, "docs/memory-archive.md"));
      fs.writeFileSync(
        path.join(repo, "MEMORY.md"),
        `# Memory\n\n## Old notes\n${Array.from({ length: 220 }, (_, i) => `- Entry ${i}`).join("\n")}\n`,
      );
      expect(() => applyRemediationPlan(repo, { projectOnly: true })).toThrow(/symlink|outside/i);
      expect(fs.readFileSync(victim, "utf8")).toBe("KEEP_SAFE\n");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
