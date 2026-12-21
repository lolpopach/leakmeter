import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import {
  normalizePromptAnswer,
  runInitWizard,
  runInteractiveFix,
} from "../packages/cli/src/init.mjs";
import {
  applyRemediationPlan,
  buildRemediationPlan,
  DOCTOR_SKILL_CONTENT,
  previewRemediationAction,
} from "../packages/cli/src/remediate.mjs";

const GH_LOGIN = { ghPath: "/usr/bin/gh", token: "gho_TestSecretTokenValue1234567890AB" };

const CLI_BIN = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");

function makeCaptureStream(isTTY = true) {
  const chunks: string[] = [];
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean };
  stream.isTTY = isTTY;
  stream.on("data", (chunk: Buffer | string) => {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  });
  return {
    stream,
    text: () => chunks.join(""),
  };
}

function makeInputStream(lines: string[], isTTY = true) {
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean };
  stream.isTTY = isTTY;
  stream.end(`${lines.join("\n")}\n`);
  return stream;
}

function buildRichFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-init-test-"));
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".claude", "skills", "stale-proj"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(home, ".claude", "skills", "stale-glob"), {
    recursive: true,
  });

  const rawAnthropicToken = "sk-ant-api03-SuperSecretTestKey9876543210";
  const rawGhToken = "gho_TestSecretTokenValue1234567890AB";

  const workflowBody = Array.from(
    { length: 40 },
    (_, i) =>
      `- Step ${i + 1}: Execute release verification stage ${i + 1} with deterministic checks.`,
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
      (_, i) =>
        `- 2026-11-${String(i + 1).padStart(2, "0")}: Logged verbose historical update entry ${i + 1}.`,
    ),
    "",
    "## Notes",
    "- Keep local configuration clean and easy to review by hand.",
    "- Keep local configuration clean and easy to review by hand.",
    "",
  ].join("\n");

  const originalMemory = [
    "# Project Memory",
    "",
    "## Core Invariants",
    "- MEM_CORE_KEEP: Always preserve backup manifests.",
    "",
    "## Old Notes",
    ...Array.from(
      { length: 210 },
      (_, i) => `- Old note line ${i + 1}: archived detail.`,
    ),
    "",
    "## Recent Active State",
    "- RECENT_STATE_KEEP: Currently validating interactive init.",
    "",
  ].join("\n");

  const originalMcp = JSON.stringify(
    {
      mcpServers: {
        playwright: { command: "npx", args: ["@playwright/mcp"] },
        context7: { command: "npx", args: ["@upstash/context7-mcp"] },
        custom: {
          command: "node",
          env: { ANTHROPIC_API_KEY: rawAnthropicToken },
        },
      },
    },
    null,
    2,
  );

  const originalClaudeJson = JSON.stringify(
    {
      mcpServers: {
        github: {
          type: "http",
          url: "https://api.githubcopilot.com/mcp/",
          headers: { Authorization: `Bearer ${rawGhToken}` },
        },
      },
    },
    null,
    2,
  );

  fs.writeFileSync(path.join(repo, "CLAUDE.md"), originalClaude, "utf8");
  fs.writeFileSync(path.join(repo, "MEMORY.md"), originalMemory, "utf8");
  fs.writeFileSync(path.join(repo, ".mcp.json"), originalMcp, "utf8");
  fs.writeFileSync(
    path.join(home, ".claude.json"),
    originalClaudeJson,
    "utf8",
  );
  fs.writeFileSync(
    path.join(repo, ".claude", "skills", "stale-proj", "SKILL.md"),
    "---\nname: stale-proj\ndescription: unused project skill\n---\nbody\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(home, ".claude", "skills", "stale-glob", "SKILL.md"),
    "---\nname: stale-glob\ndescription: unused global skill\n---\nbody\n",
    "utf8",
  );

  const telemetry = {
    subagentWarmTurns: 8,
    subagentGapStats: { over5mSharePct: 75 },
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

  return {
    tmp,
    home,
    repo,
    rawAnthropicToken,
    rawGhToken,
    originalClaude,
    originalMemory,
    originalMcp,
    originalClaudeJson,
    telemetry,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

describe("previewRemediationAction", () => {
  it("generates read-only, secret-redacted previews for all 9 action kinds and blocks symlink escapes", () => {
    const fx = buildRichFixture();
    const savedKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = fx.rawAnthropicToken;
    try {
      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: GH_LOGIN,
        nowMs: Date.now() + 40 * 86_400_000,
      });

      const kinds = plan.allActions.map((a) => a.kind);
      expect(kinds).toEqual(
        expect.arrayContaining([
          "volatile_header",
          "promote_workflow_to_skill",
          "slim_instructions",
          "memory_truncation_guard",
          "redact_project_mcp_secrets",
          "strict_mcp_profiles",
          "prune_unused_skills",
          "global_github_headers_helper",
          "global_subagent_ttl",
        ]),
      );

      for (const action of plan.allActions) {
        const preview = previewRemediationAction(fx.repo, action, {
          homeDir: fx.home,
        });
        expect(preview.actionId).toBe(action.id);
        expect(preview.kind).toBe(action.kind);
        expect(preview.diffLines.length).toBeGreaterThan(0);
        const serialized = JSON.stringify(preview);
        expect(serialized).not.toContain(fx.rawAnthropicToken);
        expect(serialized).not.toContain(fx.rawGhToken);
      }

      // 0 files mutated
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
      expect(fs.readFileSync(path.join(fx.repo, "MEMORY.md"), "utf8")).toBe(
        fx.originalMemory,
      );
      expect(fs.readFileSync(path.join(fx.repo, ".mcp.json"), "utf8")).toBe(
        fx.originalMcp,
      );
      expect(fs.existsSync(path.join(fx.repo, ".leakmeter-backup"))).toBe(
        false,
      );

      // Volatile header secret redaction
      const secretLineClaude = [
        "# Repo",
        `timestamp: 2026-12-19 15:42 token=${fx.rawAnthropicToken}`,
      ].join("\n");
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), secretLineClaude);
      const volatilePreview = previewRemediationAction(fx.repo, {
        id: "volatile_header",
        kind: "volatile_header",
        scope: "project",
        risk: "safe",
        files: ["CLAUDE.md", "docs/volatile-metadata.md"],
        lineNumbers: [2],
        estimatedSavedTokens: 8,
        titleKo: "",
        titleEn: "Move volatile",
        detailKo: "",
        detailEn: "",
      });
      expect(JSON.stringify(volatilePreview)).not.toContain(
        fx.rawAnthropicToken,
      );
      expect(volatilePreview.diffLines.join("\n")).toContain("[redacted:");

      // Symlink escape blocked during preview
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lm-prev-out-"));
      try {
        const victim = path.join(outside, "victim.md");
        fs.writeFileSync(victim, "SECRET\n");
        fs.mkdirSync(path.join(fx.repo, "docs"), { recursive: true });
        fs.symlinkSync(victim, path.join(fx.repo, "docs", "memory-archive.md"));
        const memAction = plan.projectActions.find(
          (a) => a.kind === "memory_truncation_guard",
        );
        expect(memAction).toBeTruthy();
        expect(() =>
          previewRemediationAction(fx.repo, memAction!, { homeDir: fx.home }),
        ).toThrow(/symlink|outside/i);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    } finally {
      if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedKey;
      fx.cleanup();
    }
  });
});

describe("selective applyRemediationPlan({ selectedActionIds })", () => {
  it("applies only volatile_header when selected alone and restores byte-for-byte with --undo", () => {
    const fx = buildRichFixture();
    try {
      const res = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: null,
        selectedActionIds: ["volatile_header"],
      });
      expect(res.status).toBe("applied");
      expect(res.actionsApplied).toEqual(["volatile_header"]);

      const claudeAfter = fs.readFileSync(
        path.join(fx.repo, "CLAUDE.md"),
        "utf8",
      );
      expect(claudeAfter).not.toContain("timestamp: 2026-12-19 15:42");
      expect(claudeAfter).toContain("## Deployment & Release Workflow");
      expect(claudeAfter).toContain("## Changelog & Progress History");
      expect(fs.readFileSync(path.join(fx.repo, "MEMORY.md"), "utf8")).toBe(
        fx.originalMemory,
      );
      expect(fs.readFileSync(path.join(fx.repo, ".mcp.json"), "utf8")).toBe(
        fx.originalMcp,
      );

      undoLastDiet(fx.repo);
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("applies only promote_workflow_to_skill without touching volatile header or changelog", () => {
    const fx = buildRichFixture();
    try {
      const res = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: null,
        selectedActionIds: ["promote_workflow_to_skill"],
      });
      expect(res.actionsApplied).toEqual(["promote_workflow_to_skill"]);
      const claudeAfter = fs.readFileSync(
        path.join(fx.repo, "CLAUDE.md"),
        "utf8",
      );
      expect(claudeAfter).toContain("timestamp: 2026-12-19 15:42");
      expect(claudeAfter).toContain("## Changelog & Progress History");
      expect(claudeAfter).toContain(".claude/skills/");
      expect(fs.existsSync(path.join(fx.repo, "docs/volatile-metadata.md"))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(fx.repo, "docs/context-archive.md"))).toBe(
        false,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("applies only slim_instructions without promoting or archiving the declined workflow section", () => {
    const fx = buildRichFixture();
    try {
      const res = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: null,
        selectedActionIds: ["slim_instructions"],
      });
      expect(res.actionsApplied).toEqual(["slim_instructions"]);
      const claudeAfter = fs.readFileSync(
        path.join(fx.repo, "CLAUDE.md"),
        "utf8",
      );
      expect(claudeAfter).toContain("timestamp: 2026-12-19 15:42");
      expect(claudeAfter).toContain("## Deployment & Release Workflow");
      expect(claudeAfter).toContain("Execute release verification stage 1");
      expect(claudeAfter).not.toContain("## Changelog & Progress History");
      expect(claudeAfter).toContain("@docs/context-archive.md");
      expect(res.promotedSkills).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  it("returns noop with zero backups when selectedActionIds is empty", () => {
    const fx = buildRichFixture();
    try {
      const res = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        selectedActionIds: [],
      });
      expect(res.status).toBe("noop");
      expect(res.backupDir).toBeNull();
      expect(fs.existsSync(path.join(fx.repo, ".leakmeter-backup"))).toBe(
        false,
      );
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("prunes only project unused skills when selectedActionIds excludes global skill prune even with global: true", () => {
    const fx = buildRichFixture();
    try {
      const res = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        global: true,
        nowMs: Date.now() + 40 * 86_400_000,
        selectedActionIds: ["prune_unused_skills:project"],
      });
      expect(res.prunedSkills).toContain(".claude/skills/stale-proj");
      expect(
        fs.existsSync(path.join(fx.repo, ".claude/skills/stale-proj")),
      ).toBe(false);
      expect(
        fs.existsSync(path.join(fx.repo, ".claude/skills.disabled/stale-proj")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(fx.home, ".claude/skills/stale-glob")),
      ).toBe(true);
      expect(res.globalResult).toBeNull();
    } finally {
      fx.cleanup();
    }
  });
});

describe("runInteractiveFix", () => {
  it("supports d (diff preview) -> y/n selective approval, default N on global actions, English output without Hangul, and undo", async () => {
    const fx = buildRichFixture();
    const out = makeCaptureStream(true);
    try {
      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: GH_LOGIN,
      });
      // Project actionable order:
      // 1 volatile_header -> d, y
      // 2 promote_workflow_to_skill -> n
      // 3 slim_instructions -> n
      // 4 memory_truncation_guard -> n
      // 5 strict_mcp_profiles -> n
      // 6 prune_unused_skills:project (opt-in) -> n
      // Global (default N on empty Enter):
      // 7 prune_unused_skills:global -> ""
      // 8 global_github_headers_helper -> ""
      // 9 global_subagent_ttl -> ""
      const stdin = makeInputStream(["d", "y", "n", "n", "n", "n", "n", "", "", ""]);

      const res = await runInteractiveFix({
        targetDir: fx.repo,
        homeDir: fx.home,
        plan,
        ghLogin: GH_LOGIN,
        stdin,
        stdout: out.stream,
        isInteractive: true,
        color: false,
      });

      expect(res.status).toBe("applied");
      expect(res.selectedProjectIds).toEqual(["volatile_header"]);
      expect(res.selectedGlobalIds).toEqual([]);
      expect(out.text()).toContain("--- CLAUDE.md");
      expect(out.text()).toContain("Startup context:");
      expect(out.text()).toContain("leakmeter fix --undo");
      expect(out.text()).not.toMatch(/[가-힣]/);
      expect(fs.readFileSync(path.join(fx.home, ".claude.json"), "utf8")).toBe(
        fx.originalClaudeJson,
      );

      undoLastDiet(fx.repo);
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("aborts cleanly on q with zero files modified and supports Hangul 2-set keys", async () => {
    expect(normalizePromptAnswer("ㅛ")).toBe("y");
    expect(normalizePromptAnswer("ㅜ")).toBe("n");
    expect(normalizePromptAnswer("ㅇ")).toBe("d");
    expect(normalizePromptAnswer("ㅁ")).toBe("a");
    expect(normalizePromptAnswer("ㅂ")).toBe("q");

    const fx = buildRichFixture();
    const out = makeCaptureStream(true);
    try {
      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: GH_LOGIN,
      });
      // Preview via ㅇ, approve via ㅛ, skip via ㅜ, then quit via ㅂ.
      const stdin = makeInputStream(["ㅇ", "ㅛ", "ㅜ", "ㅂ"]);
      const res = await runInteractiveFix({
        targetDir: fx.repo,
        homeDir: fx.home,
        plan,
        lang: "ko",
        ghLogin: GH_LOGIN,
        stdin,
        stdout: out.stream,
        isInteractive: true,
        color: false,
      });

      expect(res.status).toBe("cancelled");
      expect(res.applied).toBeNull();
      expect(out.text()).toContain("취소됨");
      expect(fs.existsSync(path.join(fx.repo, ".leakmeter-backup"))).toBe(
        false,
      );
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("approves remaining safe project actions on a while still prompting separately for opt-in and global actions", async () => {
    const fx = buildRichFixture();
    const out = makeCaptureStream(true);
    try {
      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry: fx.telemetry,
        ghLogin: GH_LOGIN,
      });
      // First safe item -> "a" (auto-approves all safe project items)
      // Opt-in prune_unused_skills:project -> "" (default N)
      // Global items (3) -> "", "", "" (default N)
      const stdin = makeInputStream(["a", "", "", "", ""]);
      const res = await runInteractiveFix({
        targetDir: fx.repo,
        homeDir: fx.home,
        plan,
        ghLogin: GH_LOGIN,
        stdin,
        stdout: out.stream,
        isInteractive: true,
        color: false,
      });

      expect(res.status).toBe("applied");
      expect(res.selectedProjectIds).toContain("volatile_header");
      expect(res.selectedProjectIds).toContain("promote_workflow_to_skill");
      expect(res.selectedProjectIds).toContain("slim_instructions");
      expect(res.selectedProjectIds).toContain(
        "memory_truncation_guard:MEMORY.md",
      );
      expect(res.selectedProjectIds).not.toContain(
        "prune_unused_skills:project",
      );
      expect(res.selectedGlobalIds).toEqual([]);
      expect(
        fs.existsSync(path.join(fx.repo, ".claude/skills/stale-proj")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(fx.home, ".claude/skills/stale-glob")),
      ).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  it("modifies zero files in non-TTY mode without --yes", async () => {
    const fx = buildRichFixture();
    const out = makeCaptureStream(false);
    try {
      const res = await runInteractiveFix({
        targetDir: fx.repo,
        homeDir: fx.home,
        stdin: makeInputStream([], false),
        stdout: out.stream,
        isInteractive: false,
        color: false,
      });
      expect(res.status).toBe("non_interactive");
      expect(res.applied).toBeNull();
      expect(out.text()).toContain("Non-interactive terminal");
      expect(fs.existsSync(path.join(fx.repo, ".leakmeter-backup"))).toBe(
        false,
      );
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });
});

describe("runInitWizard and CLI subprocesses", () => {
  it("connects statusLine + /leakmeter-doctor, runs interactive diet, and skips already-installed integrations on second run", async () => {
    const fx = buildRichFixture();
    const out1 = makeCaptureStream(true);
    try {
      // Step 1: Enter (yes statusLine), Enter (yes /leakmeter-doctor)
      // Step 2: volatile_header -> d, y; rest project items -> n
      // Step 3: global -> "" (default N)
      const stdin1 = makeInputStream([
        "",
        "",
        "d",
        "y",
        "n",
        "n",
        "n",
        "n",
        "n",
        "",
        "",
        "",
      ]);
      const res1 = await runInitWizard({
        targetDir: fx.repo,
        homeDir: fx.home,
        stdin: stdin1,
        stdout: out1.stream,
        isInteractive: true,
        color: false,
        ghLogin: null,
      });

      expect(res1.status).toBe("applied");
      expect(res1.integrations.statusline.status).toBe("installed");
      expect(res1.integrations.doctorSkill.status).toBe("installed");
      expect(out1.text()).not.toMatch(/[가-힣]/);
      expect(out1.text()).toContain("Startup context:");

      const skillPath = path.join(
        fx.home,
        ".claude/skills/leakmeter-doctor/SKILL.md",
      );
      const skillContent = fs.readFileSync(skillPath, "utf8");
      expect(skillContent).toBe(DOCTOR_SKILL_CONTENT);
      expect(skillContent).toContain("Never modify files without explicit user approval");
      expect(skillContent).toContain("leakmeter fix -i");

      // Second run: statusLine & /leakmeter-doctor should already be detected without re-prompting.
      const out2 = makeCaptureStream(true);
      const stdin2 = makeInputStream(["n", "n", "n", "n", "n", ""]);
      const res2 = await runInitWizard({
        targetDir: fx.repo,
        homeDir: fx.home,
        stdin: stdin2,
        stdout: out2.stream,
        isInteractive: true,
        color: false,
        ghLogin: null,
      });
      expect(res2.integrations.statusline.status).toBe("already_installed");
      expect(res2.integrations.doctorSkill.status).toBe("already_up_to_date");
      expect(out2.text()).toContain("already configured");
      expect(out2.text()).toContain("already up to date");
    } finally {
      fx.cleanup();
    }
  });

  it("handles non-TTY CLI subprocesses safely across init, init --yes, init --yes --apply, and fix -i", () => {
    const fx = buildRichFixture();
    try {
      // 1. init (non-TTY, no --yes) modifies 0 files in home or repo
      const initDry = execFileSync(
        "node",
        [CLI_BIN, "init", fx.repo, "--home-dir", fx.home],
        { encoding: "utf8", input: "" },
      );
      expect(initDry).toContain("Non-interactive terminal");
      expect(
        fs.existsSync(path.join(fx.home, ".claude", "settings.json")),
      ).toBe(false);
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );

      // 2. fix -i (non-TTY) modifies 0 files
      const fixDry = execFileSync(
        "node",
        [CLI_BIN, "fix", fx.repo, "-i", "--home-dir", fx.home],
        { encoding: "utf8", input: "" },
      );
      expect(fixDry).toContain("Non-interactive terminal");
      expect(fs.existsSync(path.join(fx.repo, ".leakmeter-backup"))).toBe(
        false,
      );

      // 3. init --yes --json connects integrations without touching CLAUDE.md
      const initYesRaw = execFileSync(
        "node",
        [CLI_BIN, "init", fx.repo, "--home-dir", fx.home, "--yes", "--json"],
        { encoding: "utf8", input: "" },
      );
      const initYes = JSON.parse(initYesRaw);
      expect(initYes.status).toBe("connected");
      expect(initYes.integrations.statusline.status).toBe("installed");
      expect(initYes.integrations.doctorSkill.status).toBe("installed");
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
      expect(
        fs.existsSync(path.join(fx.home, ".claude", "settings.json")),
      ).toBe(true);

      // 4. init --yes --apply --json applies safe project fixes & supports --undo
      const initApplyRaw = execFileSync(
        "node",
        [
          CLI_BIN,
          "init",
          fx.repo,
          "--home-dir",
          fx.home,
          "--yes",
          "--apply",
          "--json",
        ],
        { encoding: "utf8", input: "" },
      );
      const initApply = JSON.parse(initApplyRaw);
      expect(initApply.status).toBe("applied");
      expect(initApply.applied?.status).toBe("applied");
      expect(initApply.applied?.backupDir).toContain(".leakmeter-backup");
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).not.toBe(
        fx.originalClaude,
      );

      execFileSync("node", [CLI_BIN, "fix", fx.repo, "--undo"], {
        encoding: "utf8",
      });
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        fx.originalClaude,
      );
    } finally {
      fx.cleanup();
    }
  });
});
