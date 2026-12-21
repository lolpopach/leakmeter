import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyDietToProject,
  applyVolatileHeaderFix,
  canMoveText,
  removeStaleTmp,
  undoLastDiet,
  withLock,
} from "../packages/cli/src/applyDiet.mjs";
import { checkArgs } from "../packages/cli/src/cliArgs.mjs";
import {
  parseSettings,
  undoGlobalFixes,
  withGlobalJournal,
} from "../packages/cli/src/globalJournal.mjs";
import {
  applyRemediationPlan,
  buildRemediationPlan,
  findPrunableSkills,
  installDoctorSkill,
  previewRemediationAction,
} from "../packages/cli/src/remediate.mjs";
import {
  scanProject,
  writeStrictMcpProfiles,
} from "../packages/cli/src/scanner.mjs";
import { scaffoldLocalSkill } from "../packages/cli/src/skills.mjs";
import { installStatusline } from "../packages/cli/src/statusline.mjs";

const CLI = path.resolve("packages/cli/bin/leakmeter.mjs");
const filler = (n: number, text = "historical note detail") =>
  Array.from({ length: n }, (_, i) => `- ${text} ${i}`).join("\n");

let root: string, repo: string, home: string, cacheDir: string;
const put = (rel: string, text: string, base = repo) => {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (rel: string, base = repo) =>
  fs.readFileSync(path.join(base, rel), "utf8");
const runCli = (args: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts.cwd ?? repo,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      XDG_CACHE_HOME: cacheDir,
      ...opts.env,
    },
  });

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lm-r2-")));
  repo = path.join(root, "repo");
  home = path.join(root, "home");
  cacheDir = path.join(root, "cache");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Round 2 audit regressions — project files, masking, rules, and undo", () => {
  it("refuses a planted manifest with empty afterHashes targeting README.md, .mcp.json, CLAUDE.md, and arbitrary dirs", () => {
    put("README.md", "# Precious README\n");
    put("CLAUDE.md", "# Real CLAUDE\nKeep this.\n");
    put(".mcp.json", '{"mcpServers":{"a":{"command":"echo"}}}\n');
    fs.mkdirSync(path.join(repo, "important-empty-mount"));
    put(
      ".leakmeter-backup/2099-01-01T00-00-00-000Z/files/CLAUDE.md",
      "# POISONED\n",
    );
    put(
      ".leakmeter-backup/2099-01-01T00-00-00-000Z/manifest.json",
      JSON.stringify({
        version: 2,
        backedUpFiles: ["CLAUDE.md"],
        createdFiles: ["README.md", ".mcp.json"],
        createdDirs: ["important-empty-mount"],
        movedDirs: [],
        afterHashes: {},
      }),
    );

    expect(() => undoLastDiet(repo)).toThrow(/not written by leakmeter/);
    expect(read("README.md")).toBe("# Precious README\n");
    expect(read("CLAUDE.md")).toBe("# Real CLAUDE\nKeep this.\n");
    expect(fs.existsSync(path.join(repo, ".mcp.json"))).toBe(true);
    expect(fs.existsSync(path.join(repo, "important-empty-mount"))).toBe(true);
  });

  it("handles 4-space indented code blocks and multi-backtick inline code spans without evicting rules", () => {
    const caseA = [
      "# Project",
      "",
      "## Changelog",
      "",
      "Example indented markdown:",
      "",
      "    ```bash",
      "    echo hi",
      "",
      filler(45),
      "",
      "## Core Security Rules",
      "Never deploy untrusted code to production.",
      "",
    ].join("\n");
    put("CLAUDE.md", caseA);
    applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(read("CLAUDE.md")).toContain("## Core Security Rules");
    expect(read("CLAUDE.md")).toContain("Never deploy untrusted code");

    const caseB = [
      "# Project",
      "",
      "## Changelog",
      "- 2026-12-01: Added ``<!--`` template escaping.",
      filler(45),
      "",
      "## Core Security Rules",
      "- Avoid storing raw secrets in client bundles.",
      "- Only allow authenticated sessions on admin endpoints.",
      "",
    ].join("\n");
    put("CLAUDE.md", caseB);
    applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(read("CLAUDE.md")).toContain("## Core Security Rules");
    expect(read("CLAUDE.md")).toContain("Avoid storing raw secrets");
  });

  it("keeps subsections under body-protected H2, H2 under core H1, second H1, Korean/English rules, paired markers, and ref links", () => {
    const doc = [
      "# Project",
      "",
      "## Database Layer",
      "Always use parameterized queries for every table listed below.",
      "",
      "### Table Catalog",
      filler(50, "table row detail"),
      "",
      "## 로그인 처리",
      "- 세션 토큰은 httpOnly 쿠키에만 저장해야 한다.",
      "- 비밀번호 비교는 주의: timingSafeEqual만 사용한다",
      filler(35, "로그인 설명"),
      "",
      "## 블로그 글쓰기",
      "- 제목은 60자 안으로 하고 이미지는 webp만 사용한다",
      "- 초안은 중요: 게시 전에 맞춤법 검사를 해야 한다",
      filler(35, "블로그 설명"),
      "",
      "## Dependency updates",
      "- Only bump patch versions automatically; avoid major jumps.",
      filler(40, "dependency note"),
      "",
      "## Lessons learned",
      "- 2026-10-01: Avoid raw SQL string interpolation.",
      "- 2026-10-02: Should verify auth middleware on every route.",
      "- 2026-10-03: Ensure migrations are reversible.",
      filler(30, "lesson item"),
      "",
      "## 작업 방식",
      "- 결제 모듈(src/billing)은 건드리지 마세요",
      "- 운영 DB에는 직접 쓰지 않는다",
      "- 마이그레이션 파일은 지우지 마라",
      filler(60, "작업 설명"),
      "",
      "## Working agreements",
      "- Use pnpm for everything in this monorepo.",
      "- No force-push to main.",
      "- Ask the owner before touching migrations.",
      filler(60, "agreement detail"),
      "",
      "<!-- tool:start -->",
      "## Tool block",
      filler(50, "tool detail"),
      "<!-- tool:end -->",
      "",
      "See [guide][g] first.",
      "",
      "## Reference section",
      filler(50, "ref detail"),
      "",
      "[g]: https://guide.example",
      "",
      "# Security & Auth",
      "",
      "## Allowed Origins & Token Lifetimes",
      filler(55, "origin detail"),
      "",
      "# Second Top Heading",
      filler(55, "second h1 detail"),
      "",
    ].join("\n");
    put("CLAUDE.md", doc);
    applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(read("CLAUDE.md")).toBe(doc);
  });

  it("never leaks global/other-project servers, gitignored .mcp.json, short secrets, Basic auth, or URL path tokens", () => {
    put(
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          "corp-internal": {
            url: "https://mcp.secret-internal.corp.example/v1",
            headers: { "X-Custom-Tenant": "acme-prod-99" },
          },
        },
        projects: {
          "/Users/fake/other-secret-repo": {
            mcpServers: {
              "other-proj-db": {
                command: "node",
                args: ["/opt/private/other.js"],
                env: { DB_PW: "S3cr3tShortPw!" },
              },
            },
          },
        },
      }),
      home,
    );
    put("CLAUDE.md", "# App\n");
    const outDir = path.join(repo, "strict-out");
    const scan = scanProject(repo, { homeDir: home });
    writeStrictMcpProfiles(scan, outDir);
    expect(fs.readdirSync(outDir)).toEqual([]);

    // Now test project .mcp.json with secrets + harmless long env vars + auth headers
    put(
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          zapier: {
            type: "http",
            url: "https://mcp.zapier.com/api/mcp/s/ZmFrZXRva2VuZmFrZXRva2VuMTIzNDU2/mcp",
          },
          jira: {
            command: "npx",
            args: ["jira-mcp", "-p", "hunter2-fakepw"],
            env: { JIRA_PAT: "NzY1fakepat998877" },
          },
          slack: {
            command: "npx",
            args: [
              "slack-mcp",
              "-H",
              "X-API-Key: MySuperSecretKey9876543210",
              "-H",
              "Authorization: Basic dXNlcjpzdXBlcnNlY3JldHBhc3M=",
            ],
          },
          github: {
            url: "https://api.githubcopilot.com/mcp/",
            headers: { Authorization: "Bearer ghp_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d" },
          },
          custom: {
            command: "node",
            args: ["server.js"],
            env: {
              DATA_DIR: "/opt/company/my-service/data/v2",
              FEATURE_FLAGS: "alpha,beta,gamma,delta,epsilon",
              DB_PW: "ShortPass123!",
            },
          },
          playwright: { command: "npx", args: ["-y", "@playwright/mcp"] },
        },
      }),
    );

    const scan2 = scanProject(repo, { homeDir: home, projectOnly: true });
    const serialized = JSON.stringify(scan2);
    for (const secret of [
      "ZmFrZXRva2VuZmFrZXRva2VuMTIzNDU2",
      "hunter2-fakepw",
      "NzY1fakepat998877",
      "MySuperSecretKey9876543210",
      "dXNlcjpzdXBlcnNlY3JldHBhc3M=",
      "ghp_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d",
      "ShortPass123!",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    // Plaintext Authorization header server excluded rather than broken ${AUTHORIZATION}; harmless long env vars preserved
    const opsProfile = (scan2.projectMcpProfiles as Record<string, { mcpServers: Record<string, { env?: Record<string, string> }> }>)["ops-mcp.json"];
    expect(opsProfile?.mcpServers?.github).toBeUndefined();
    expect(opsProfile?.mcpServers?.custom?.env?.DATA_DIR).toBe("/opt/company/my-service/data/v2");
    expect(opsProfile?.mcpServers?.custom?.env?.FEATURE_FLAGS).toBe("alpha,beta,gamma,delta,epsilon");
    expect(opsProfile?.mcpServers?.custom?.env?.DB_PW).toBe("${DB_PW}");

    // writeStrictMcpProfiles writes 0600 files
    const outDir2 = path.join(repo, "strict-out-2");
    const written = writeStrictMcpProfiles(scan2, outDir2);
    expect(written.length).toBeGreaterThan(0);
    for (const file of written) {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    // Gitignored .mcp.json must NOT be copied to tracked .claude/mcp-profiles/
    execFileSync("git", ["init", "-q", repo]);
    put(".gitignore", ".mcp.json\n");
    fs.chmodSync(path.join(repo, ".mcp.json"), 0o600);
    const planIgnored = buildRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(planIgnored.projectActions.some((a) => a.kind === "strict_mcp_profiles")).toBe(false);
  });

  it("replaces longer substring secrets before shorter ones and previews duplicate occurrences in .mcp.json", () => {
    const tokA = "ghp_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d";
    const tokB = `${tokA}EXTRA`;
    const tokDup = "sk-ant-9z8y7x6w5v4u3t2s1r0q9p8o7n6m5l";
    put(
      ".mcp.json",
      JSON.stringify(
        {
          mcpServers: {
            svcA: { command: "npx", args: ["-y", "a"], env: { TOKEN_A: tokA } },
            svcB: { command: "npx", args: ["-y", "b"], env: { TOKEN_B: tokB } },
            svcC1: { command: "npx", args: ["-y", "c1"], env: { KEY_1: tokDup } },
            svcC2: { command: "npx", args: ["-y", "c2"], env: { KEY_2: tokDup } },
          },
        },
        null,
        2,
      ),
    );
    const prev = {
      TEST_TOK_A: process.env.TEST_TOK_A,
      TEST_TOK_B: process.env.TEST_TOK_B,
      TEST_TOK_DUP: process.env.TEST_TOK_DUP,
    };
    process.env.TEST_TOK_A = tokA;
    process.env.TEST_TOK_B = tokB;
    process.env.TEST_TOK_DUP = tokDup;
    try {
      const plan = buildRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
      const act = plan.projectActions.find((a) => a.id === "redact_project_mcp_secrets:.mcp.json");
      expect(act).toBeDefined();
      const preview = previewRemediationAction(repo, act!, { homeDir: home });
      expect(preview.diffLines.filter((l) => l.includes("TEST_TOK_DUP")).length).toBe(2);

      applyRemediationPlan(repo, {
        homeDir: home,
        projectOnly: true,
        ghLogin: null,
        plan,
        selectedActionIds: ["redact_project_mcp_secrets:.mcp.json"],
      });
      const after = JSON.parse(read(".mcp.json"));
      expect(after.mcpServers.svcA.env.TOKEN_A).toBe("${TEST_TOK_A}");
      expect(after.mcpServers.svcB.env.TOKEN_B).toBe("${TEST_TOK_B}");
      expect(after.mcpServers.svcC1.env.KEY_1).toBe("${TEST_TOK_DUP}");
      expect(after.mcpServers.svcC2.env.KEY_2).toBe("${TEST_TOK_DUP}");
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("handles UTF-8 BOM with volatile header on line 1 cleanly and undoes byte-for-byte", () => {
    const bomDoc = "\uFEFFupdated: 2026-12-21T10:00:00Z\n# Project\n\nNever break prod.\n";
    put("CLAUDE.md", bomDoc);
    const res = applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(res.status).toBe("applied");
    expect(read("CLAUDE.md").startsWith("\uFEFF# Project")).toBe(true);
    expect(read("docs/volatile-metadata.md")).not.toContain("\uFEFF");
    undoLastDiet(repo);
    expect(read("CLAUDE.md")).toBe(bomDoc);

    // Also via applyVolatileHeaderFix
    const res2 = applyVolatileHeaderFix(repo, { homeDir: home });
    expect(res2.status).toBe("applied");
    expect(read("CLAUDE.md").startsWith("\uFEFF# Project")).toBe(true);
    undoLastDiet(repo);
    expect(read("CLAUDE.md")).toBe(bomDoc);
  });

  it("reports honest savings for >200-line .claude/note.md and skips already @-imported archives", () => {
    put("CLAUDE.md", "# Proj\n\n@.claude/note.md\n\nNever break prod.\n");
    put(
      ".claude/note.md",
      `# Notes\n\n## Changelog\n${filler(50, "2026-11-01: release step")}\n\n## Core Rules\n${filler(180, "Never violate rule")}\n`,
    );
    const beforeScan = scanProject(repo, { homeDir: home, projectOnly: true }) as { instructionTokens: number };
    const plan = buildRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    const res = applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null, plan });
    const afterScan = scanProject(repo, { homeDir: home, projectOnly: true }) as { instructionTokens: number };
    const actualDelta = Math.max(0, beforeScan.instructionTokens - afterScan.instructionTokens);
    expect(actualDelta).toBeGreaterThan(300);
    expect(Math.abs(plan.estimatedSavedTokens - actualDelta)).toBeLessThanOrEqual(40);
    expect(Math.abs(res.totalSavedTokens - actualDelta)).toBeLessThanOrEqual(40);

    // @-imported docs/context-archive.md must not be offloaded into
    const repo2 = path.join(root, "repo2");
    fs.mkdirSync(repo2);
    put("CLAUDE.md", `# Proj\n\n@docs/context-archive.md\n\n## Changelog\n${filler(50, "2026-11-01: finished step")}\n`, repo2);
    put("docs/context-archive.md", "# Archive\n", repo2);
    const plan2 = buildRemediationPlan(repo2, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(plan2.projectActions.some((a) => a.kind === "slim_instructions")).toBe(false);
    const leg = applyDietToProject(repo2);
    expect(leg.backupDir).toBeNull();
  });

  it("creates no snapshot on no-op legacy apply, escapes pipes in docs/INDEX.md, and restores tightened archive modes on undo", () => {
    put("CLAUDE.md", "# Clean\n\n## Rules\n- Always run tests.\n");
    const noop = applyDietToProject(repo);
    expect(noop.backupDir).toBeNull();
    expect(fs.existsSync(path.join(repo, ".leakmeter-backup"))).toBe(false);

    // Pipe escaping + modeFrom on docs/INDEX.md
    put("CLAUDE.md", `# Proj\n\n## Changelog | Prod | 2026\n${filler(40, "2026-11-01: finished step")}\n`);
    fs.chmodSync(path.join(repo, "CLAUDE.md"), 0o600);
    const applied = applyDietToProject(repo);
    expect(applied.backupDir).not.toBeNull();
    expect(read("docs/INDEX.md")).toContain("Changelog \\| Prod \\| 2026");
    expect(fs.statSync(path.join(repo, "docs/INDEX.md")).mode & 0o777).toBe(0o600);
    undoLastDiet(repo);

    // Mode tightening across two files appending to existing 0644 archive
    put("docs/context-archive.md", "# Existing\n");
    fs.chmodSync(path.join(repo, "docs/context-archive.md"), 0o644);
    put("CLAUDE.md", `# Proj\n\n@.claude/note.md\n\n## Changelog\n${filler(45, "2026-11-01: finished step")}\n`);
    fs.chmodSync(path.join(repo, "CLAUDE.md"), 0o644);
    put(".claude/note.md", `# Note\n\n## Changelog\n${filler(45, "2026-11-01: finished step")}\n`);
    fs.chmodSync(path.join(repo, ".claude/note.md"), 0o600);
    applyRemediationPlan(repo, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(fs.statSync(path.join(repo, "docs/context-archive.md")).mode & 0o777).toBe(0o600);
    undoLastDiet(repo);
    expect(fs.statSync(path.join(repo, "docs/context-archive.md")).mode & 0o777).toBe(0o644);
  });

  it("blocks git check-ignore bypass via symlinked docs dir, missing git, ~/.claude root, stale plans, AGENTS symlink/hardlink, and skill syntax/command collisions", () => {
    // 1. Symlinked docs dir with gitignored CLAUDE.md
    execFileSync("git", ["init", "-q", repo]);
    fs.mkdirSync(path.join(repo, "documentation"));
    fs.symlinkSync(path.join(repo, "documentation"), path.join(repo, "docs"));
    put(".gitignore", "CLAUDE.md\n");
    put("CLAUDE.md", `# App\n\n## Background\n${filler(60)}\n`);
    expect(canMoveText(repo, "CLAUDE.md", ["docs/context-archive.md"])).toBe(false);

    // Reverse: tracked CLAUDE.md -> symlinked docs -> ignored documentation/
    put(".gitignore", "documentation/\n");
    expect(canMoveText(repo, "CLAUDE.md", ["docs/context-archive.md"])).toBe(false);

    // 2. Running inside ~/.claude is refused as home dir
    const claudeHome = path.join(home, ".claude");
    put("CLAUDE.md", `# Global\n\n## Deploy\n${filler(60, "step")}\n`, claudeHome);
    const planHome = buildRemediationPlan(claudeHome, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(planHome.projectActions).toEqual([]);
    put("CLAUDE.md", `# Nested\n\n## Changelog\n${filler(60, "2026-11-01: finished step")}\n`, path.join(claudeHome, "sub"));
    expect(buildRemediationPlan(path.join(claudeHome, "sub"), { homeDir: home, projectOnly: true, ghLogin: null }).projectActions).toEqual([]);
    expect(() => scaffoldLocalSkill(home, "context-hygiene", { homeDir: home })).toThrow(/home folder/i);
    expect(() => installDoctorSkill({ targetDir: claudeHome, homeDir: home, project: true })).toThrow(/home folder/i);

    // 3. Stale plan rejected if CLAUDE.md changes after preview
    const repoStale = path.join(root, "repo-stale");
    fs.mkdirSync(repoStale);
    put("CLAUDE.md", `# App\n\n## Changelog\n${filler(95, "2026-11-01: finished step")}\n`, repoStale);
    const plan = buildRemediationPlan(repoStale, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(plan.projectActions.length).toBeGreaterThan(0);
    put("CLAUDE.md", `# App\n\n## Changelog\n${filler(95, "2026-11-01: finished step")}\n\n## Beta\n${filler(95)}\n`, repoStale);
    expect(() =>
      applyRemediationPlan(repoStale, { homeDir: home, projectOnly: true, ghLogin: null, plan }),
    ).toThrow(/changed since the plan/);

    // 4. AGENTS.md symlinked to CLAUDE.md skips skill promotion; hardlinked CLAUDE.md refuses rewrite
    const repoSym = path.join(root, "repo-sym");
    fs.mkdirSync(repoSym);
    put("CLAUDE.md", `# App\n\n## Deploy\n${filler(60, "step")}\n`, repoSym);
    fs.symlinkSync(path.join(repoSym, "CLAUDE.md"), path.join(repoSym, "AGENTS.md"));
    const planSym = buildRemediationPlan(repoSym, { homeDir: home, projectOnly: true, ghLogin: null });
    expect(planSym.projectActions.some((a) => a.kind === "promote_workflow_to_skill")).toBe(false);

    const repoHard = path.join(root, "repo-hard");
    fs.mkdirSync(repoHard);
    put("CLAUDE.md", `# App\n\n## Changelog\n${filler(95, "2026-11-01: finished step")}\n`, repoHard);
    fs.linkSync(path.join(repoHard, "CLAUDE.md"), path.join(repoHard, "AGENTS.md"));
    expect(() =>
      applyRemediationPlan(repoHard, { homeDir: home, projectOnly: true, ghLogin: null }),
    ).toThrow(/hard link/i);

    // 5. Skill command collision + $ARGUMENTS / relative link skip
    const repoSkill = path.join(root, "repo-skill");
    fs.mkdirSync(repoSkill);
    put(".claude/commands/deploy.md", "existing command\n", repoSkill);
    put(
      "CLAUDE.md",
      [
        "# App",
        "",
        "## Deploy",
        filler(70, "plain release step with verification details"),
        "",
        "## Release",
        "Run `bash scripts/release.sh $1 $ARGUMENTS` and see [map](docs/map.md).",
        filler(70, "release detail with verification steps"),
        "",
      ].join("\n"),
      repoSkill,
    );
    const planSkill = buildRemediationPlan(repoSkill, { homeDir: home, projectOnly: true, ghLogin: null });
    const promo = planSkill.projectActions.find((a) => a.kind === "promote_workflow_to_skill") as
      | { sections?: Array<{ heading: string; slug: string }> }
      | undefined;
    expect(promo?.sections?.map((s) => s.slug)).toEqual(["deploy-2"]);
  });
});

describe("Round 2 audit regressions — global journal, statusline, pruning, locks, and CLI", () => {
  it("orders same-millisecond global journal records LIFO and cleans exact orphan backup copies", () => {
    const origIso = Date.prototype.toISOString;
    Date.prototype.toISOString = () => "2026-12-21T02:00:00.000Z";
    const freshHome = path.join(root, "fresh-home");
    fs.mkdirSync(freshHome);
    try {
      installStatusline({ homeDir: freshHome, command: "node /fake/leakmeter.mjs statusline" });
      withGlobalJournal(freshHome, ({ record, editJson }) => {
        editJson(path.join(freshHome, ".claude/settings.json"), "settings", (o: Record<string, unknown>) => {
          o.subagentPromptCacheTtl = "1h";
        });
        record.actionsApplied.push("global_subagent_ttl");
      });
      // First undo removes subagentPromptCacheTtl (run 2), keeping statusLine (run 1)
      undoGlobalFixes(freshHome);
      const afterFirst = JSON.parse(read(".claude/settings.json", freshHome));
      expect(afterFirst.subagentPromptCacheTtl).toBeUndefined();
      expect(afterFirst.statusLine).toBeDefined();

      // Second undo removes settings.json and .claude cleanly
      undoGlobalFixes(freshHome);
      expect(fs.existsSync(path.join(freshHome, ".claude/settings.json"))).toBe(false);
    } finally {
      Date.prototype.toISOString = origIso;
    }

    // Exact orphan cleanup even when base record exists
    const bdir = path.join(home, ".claude", ".leakmeter-global-backups");
    fs.mkdirSync(bdir, { recursive: true });
    fs.writeFileSync(path.join(bdir, "2026-12-21T02-00-00-000Z.json"), "{}");
    fs.writeFileSync(path.join(bdir, "2026-12-21T02-00-00-000Z-2-settings.leakmeter-backup-copy"), "SECRET");
    installDoctorSkill({ homeDir: home });
    expect(fs.existsSync(path.join(bdir, "2026-12-21T02-00-00-000Z-2-settings.leakmeter-backup-copy"))).toBe(false);
  });

  it("refuses undoGlobalFixes when backup copy is damaged + target edited, and handles empty/invalid .claude.json cleanly", () => {
    put(".claude/settings.json", '{"theme":"light"}\n', home);
    installStatusline({ homeDir: home, command: "node /fake/leakmeter.mjs statusline" });
    const settingsPath = path.join(home, ".claude/settings.json");
    const cur = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    cur.fontSize = 14;
    fs.writeFileSync(settingsPath, `${JSON.stringify(cur, null, 2)}\n`);
    const bdir = path.join(home, ".claude/.leakmeter-global-backups");
    const copy = fs.readdirSync(bdir).find((f) => f.endsWith(".leakmeter-backup-copy"))!;
    fs.writeFileSync(path.join(bdir, copy), '{"theme":');
    expect(() => undoGlobalFixes(home)).toThrow(/missing or damaged/);
    expect(fs.existsSync(path.join(bdir, copy))).toBe(true);

    // Invalid/empty .claude.json after global_github_headers_helper reports friendly error instead of raw SyntaxError
    const h2 = path.join(root, "h2");
    fs.mkdirSync(path.join(h2, ".claude"), { recursive: true });
    const tok = `gho_${"A".repeat(30)}`;
    put(
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          gh: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: `Bearer ${tok}` } },
        },
      }),
      h2,
    );
    applyRemediationPlan(repo, {
      homeDir: h2,
      global: true,
      ghLogin: { ghPath: "/usr/bin/gh", token: tok },
    });
    fs.writeFileSync(path.join(h2, ".claude.json"), "{broken");
    expect(() => undoGlobalFixes(h2)).toThrow(/Not undone, nothing was changed/);
  });

  it("rejects unsafe integers and overflow floats in statusline --install and parseSettings, and preserves concurrent edits on rollback", () => {
    expect(() => parseSettings('{"huge": 1e309}', "settings.json")).toThrow(/number/);
    put(".claude/settings.json", '{"accountId": 9007199254740993}\n', home);
    const res1 = installStatusline({ homeDir: home, command: "node /fake/leakmeter.mjs statusline" });
    expect(res1.status).toBe("invalid_json");
    expect(read(".claude/settings.json", home)).toBe('{"accountId": 9007199254740993}\n');

    put(".claude/settings.json", '{"huge": 1e309}\n', home);
    const res2 = installStatusline({ homeDir: home, command: "node /fake/leakmeter.mjs statusline" });
    expect(res2.status).toBe("invalid_json");
    expect(read(".claude/settings.json", home)).toBe('{"huge": 1e309}\n');

    // Mid-write concurrent modification must NOT erase the other program's edit
    put(".claude/settings.json", '{"theme":"light"}\n', home);
    const settingsPath = path.join(home, ".claude/settings.json");
    const before = fs.readFileSync(settingsPath);
    expect(() =>
      withGlobalJournal(home, ({ writeFile }) => {
        fs.writeFileSync(settingsPath, '{"theme":"light","subagentPromptCacheTtl":"1h"}\n');
        writeFile(settingsPath, "settings", '{"theme":"light","subagentPromptCacheTtl":"1h","extra":1}\n', undefined, before);
      }),
    ).toThrow(/changed by another program/);
    expect(read(".claude/settings.json", home)).toBe('{"theme":"light","subagentPromptCacheTtl":"1h"}\n');
    expect(fs.existsSync(path.join(home, ".claude/.leakmeter-global-backups"))).toBe(false);
  });

  it("refuses GitHub headersHelper when homeDir has shell metacharacters, protects symlinked skills root / recently edited SKILL.md / 1h logs", () => {
    const apoHome = path.join(root, "o'reilly");
    fs.mkdirSync(path.join(apoHome, ".claude"), { recursive: true });
    const tok = `gho_${"A".repeat(30)}`;
    const cj = JSON.stringify({
      mcpServers: {
        gh: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: `Bearer ${tok}` } },
      },
    });
    put(".claude.json", cj, apoHome);
    applyRemediationPlan(repo, {
      homeDir: apoHome,
      global: true,
      ghLogin: { ghPath: "/usr/bin/gh", token: tok },
    });
    expect(read(".claude.json", apoHome)).toBe(cj);

    // Symlinked skills root + recently edited SKILL.md + 1-hour log span
    const dotfilesSkills = path.join(root, "dotfiles-skills");
    fs.mkdirSync(path.join(dotfilesSkills, "old-skill"), { recursive: true });
    const oldSkillMd = path.join(dotfilesSkills, "old-skill", "SKILL.md");
    fs.writeFileSync(oldSkillMd, "---\nname: old-skill\ndescription: x\n---\nbody\n");
    const oldDate = new Date(Date.now() - 45 * 86_400_000);
    fs.utimesSync(oldSkillMd, oldDate, oldDate);
    fs.utimesSync(path.join(dotfilesSkills, "old-skill"), oldDate, oldDate);
    fs.symlinkSync(dotfilesSkills, path.join(home, ".claude", "skills"));

    const prunableSym = findPrunableSkills({
      absRoot: repo,
      homeDir: home,
      telemetry: { behaviorTelemetry: { toolCallCount: 5, toolResultCount: 5, skillCounts: {}, mcpServerCounts: {} } },
      nowMs: Date.now() + 45 * 86_400_000,
    });
    expect(prunableSym).toEqual([]);

    // 1-hour logs cannot declare 30d inactivity
    const h3 = path.join(root, "h3");
    const skDir = path.join(h3, ".claude", "skills", "aged");
    fs.mkdirSync(skDir, { recursive: true });
    fs.writeFileSync(path.join(skDir, "SKILL.md"), "---\nname: aged\ndescription: x\n---\nbody\n");
    const futureNow = Date.now() + 45 * 86_400_000;
    const prunableShortLogs = findPrunableSkills({
      absRoot: repo,
      homeDir: h3,
      telemetry: {
        behaviorTelemetry: {
          toolCallCount: 5,
          toolResultCount: 5,
          skillCounts: {},
          mcpServerCounts: {},
          earliestLogMs: futureNow - 3600_000,
        },
      },
      nowMs: futureNow,
    });
    expect(prunableShortLogs).toEqual([]);
  });

  it("canonicalizes withLock aliases, cleans stale tmp on symlink targets, keeps fix --plan read-only, and fixes CLI options", () => {
    // Canonical lock via symlink alias
    const aliasHome = path.join(root, "home-alias");
    fs.symlinkSync(home, aliasHome);
    withLock(path.join(home, ".claude"), () => {
      expect(() => withLock(path.join(aliasHome, ".claude"), () => {})).toThrow(/Another leakmeter/);
    });

    // removeStaleTmp follows symlinks
    const dotDir = path.join(root, "dotfiles");
    fs.mkdirSync(dotDir);
    const realTarget = path.join(dotDir, "my-settings.json");
    fs.writeFileSync(realTarget, "{}\n");
    const staleTmp = `${realTarget}.leakmeter-tmp-99999`;
    fs.writeFileSync(staleTmp, "SECRET");
    const linkPath = path.join(home, ".claude", "settings.json");
    fs.symlinkSync(realTarget, linkPath);
    removeStaleTmp(linkPath);
    expect(fs.existsSync(staleTmp)).toBe(false);

    // fix --plan writes 0 files to cacheDir even when T3 claudeAgent.json exists
    put(
      ".t3/caches/claudeAgent.json",
      JSON.stringify({
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: new Date().toISOString(),
          windows: [{ id: "five_hour", usedPercent: 42, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
        },
      }),
      home,
    );
    put("CLAUDE.md", "# App\n");
    const planRes = runCli(["fix", repo, "--plan", "--home-dir", home, "--cache-dir", cacheDir]);
    expect(planRes.status).toBe(0);
    expect(fs.readdirSync(cacheDir)).toEqual([]);

    // statusline --install=false rejected with exit 2; --transcript=a=b/sess.jsonl preserves =
    const badInstall = runCli(["statusline", "--install=false", "--home-dir", home]);
    expect(badInstall.status).toBe(2);
    const eqDir = path.join(root, "a=b");
    fs.mkdirSync(eqDir);
    const sessFile = path.join(eqDir, "sess.jsonl");
    const t0 = new Date(Date.now() - 60_000).toISOString();
    const t1 = new Date(Date.now() - 30_000).toISOString();
    fs.writeFileSync(
      sessFile,
      [
        JSON.stringify({ type: "assistant", timestamp: t0, message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 10_000 } } }),
        JSON.stringify({ type: "assistant", timestamp: t1, message: { id: "m2", model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 1_000 } } }),
      ].join("\n") + "\n",
    );
    const customCache = path.join(root, "custom-sl-cache");
    const slRes = runCli([
      "statusline",
      `--transcript=${sessFile}`,
      `--cache-dir=${customCache}`,
      `--home-dir=${home}`,
      "--lang=en",
    ]);
    expect(slRes.status).toBe(0);
    expect(slRes.stdout).toContain("Cache 90%");

    // doctor --project-only --install-skill installs into project, not global home
    const docRes = runCli(["doctor", repo, "--project-only", "--install-skill", "--home-dir", home]);
    expect(docRes.status).toBe(0);
    expect(fs.existsSync(path.join(repo, ".claude/skills/leakmeter-doctor/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".claude/skills/leakmeter-doctor/SKILL.md"))).toBe(false);

    // POSIX -- end-of-options separator works (including dash-prefixed folder)
    const dashDir = path.join(root, "-dash-repo");
    fs.mkdirSync(dashDir);
    put("CLAUDE.md", "# Dash\n", dashDir);
    expect(checkArgs("fix", ["--plan", "--", dashDir])).toContain(dashDir);
    const dashRes = runCli(["fix", "--plan", "--home-dir", home, "--", dashDir]);
    expect(dashRes.status).toBe(0);
  });
});
