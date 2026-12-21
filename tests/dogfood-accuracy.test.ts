import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import { runInitWizard } from "../packages/cli/src/init.mjs";
import {
  applyRemediationPlan,
  buildRemediationPlan,
  previewRemediationAction,
  undoGlobalFixes,
} from "../packages/cli/src/remediate.mjs";
import { formatLeakmeterReportText } from "../packages/cli/src/report.mjs";
import { scanProject } from "../packages/cli/src/scanner.mjs";
import {
  analyzeSkills,
  formatSkillsReport,
} from "../packages/cli/src/skills.mjs";
import { renderWatchFrame, stripAnsi } from "../packages/cli/src/watch.mjs";

const GH_LOGIN = { ghPath: "/usr/bin/gh", token: "gho_TestSecretTokenValue1234567890AB" };

const CLI_BIN = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");

function makeTmpHomeAndRepo(prefix = "lm-dogfood-") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  return {
    tmp,
    home,
    repo,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

describe("dogfood accuracy & credibility regressions", () => {
  it("ignores backups & disabled dirs, counts global ~/.claude/skills L1 frontmatter, and drops startupTokens accurately on skill prune", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-skills-");
    try {
      const desc =
        "Detailed unused skill description that takes measurable frontmatter startup tokens.";
      const skillMd = (name: string) =>
        `---\nname: ${name}\ndescription: "${desc}"\n---\n\nFull body omitted at startup.\n`;

      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), "# Repo\n- Keep clean.\n");

      // Create 2 unused project skills + 2 unused global skills
      for (const name of ["proj-stale-a", "proj-stale-b"]) {
        const d = path.join(fx.repo, ".claude", "skills", name);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "SKILL.md"), skillMd(name));
      }
      for (const name of ["glob-stale-a", "glob-stale-b"]) {
        const d = path.join(fx.home, ".claude", "skills", name);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "SKILL.md"), skillMd(name));
      }
      // Also create decoy files inside ignored dirs — must never be counted
      for (const ignored of [
        ".leakmeter-backup/0000-decoy/files",
        ".contextdiet-backup/0000-decoy/files",
        ".claude/skills.disabled/old",
        ".claude/.disabled/old2",
      ]) {
        const d = path.join(fx.repo, ignored);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "CLAUDE.md"), "# Ignore me\n".repeat(100));
        fs.writeFileSync(path.join(d, "SKILL.md"), skillMd("ignored-skill"));
      }

      const before = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: false,
      }) as {
        startupTokens: number;
        files: Array<{ name: string; scope: string; tokens: number }>;
      };
      const fileNames = before.files.map((f) => f.name);
      expect(fileNames.some((n) => n.includes(".leakmeter-backup"))).toBe(false);
      expect(fileNames.some((n) => n.includes(".contextdiet-backup"))).toBe(
        false,
      );
      expect(fileNames.some((n) => n.includes("skills.disabled"))).toBe(false);
      expect(fileNames.some((n) => n.includes(".disabled"))).toBe(false);
      expect(fileNames.some((n) => n.includes("glob-stale-a"))).toBe(true);
      expect(fileNames.some((n) => n.includes("glob-stale-b"))).toBe(true);

      const projOnlyBefore = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
      }) as { files: Array<{ name: string }> };
      expect(
        projOnlyBefore.files.some((f) => f.name.includes("glob-stale-a")),
      ).toBe(false);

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

      const expectedDrop = before.files
        .filter(
          (f) =>
            f.name.includes("proj-stale-") || f.name.includes("glob-stale-"),
        )
        .reduce((sum, f) => sum + f.tokens, 0);
      expect(expectedDrop).toBeGreaterThan(0);

      applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        telemetry,
        global: true,
        pruneUnusedSkills: true,
        nowMs: Date.now() + 40 * 86_400_000,
      });

      const after = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: false,
      }) as { startupTokens: number };
      expect(before.startupTokens - after.startupTokens).toBe(expectedDrop);

      undoLastDiet(fx.repo);
      undoGlobalFixes(fx.home);
      const restored = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: false,
      }) as { startupTokens: number };
      expect(restored.startupTokens).toBe(before.startupTokens);
    } finally {
      fx.cleanup();
    }
  });

  it("separates autoFixableSavedTokens from manualMcpSavedTokens honestly", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-mcp-");
    try {
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), "# Clean\n- Short rule.\n");
      fs.writeFileSync(
        path.join(fx.home, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            github: { type: "http", url: "https://api.githubcopilot.com/mcp/" },
            cloudflare: { type: "http", url: "https://mcp.cloudflare.com/mcp" },
          },
        }),
      );
      const scan = scanProject(fx.repo, { homeDir: fx.home }) as {
        autoFixableSavedTokens: number;
        manualMcpSavedTokens: number;
        savedTokens: number;
      };
      expect(scan.autoFixableSavedTokens).toBe(0);
      expect(scan.manualMcpSavedTokens).toBeGreaterThan(0);
      expect(scan.savedTokens).toBeGreaterThan(0);

      const cliOut = execFileSync(
        "node",
        [CLI_BIN, fx.repo, "--home-dir", fx.home],
        { encoding: "utf8" },
      );
      expect(cliOut).toContain("Manual Diet (MCP):");
      expect(cliOut).toContain("0t auto project fix");
    } finally {
      fx.cleanup();
    }
  });

  it("remediates @-imported .claude/note.md and secondary AGENTS.md, merges docs/context-archive.md, drops startupTokens, and undoes byte-for-byte", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-import-");
    try {
      const originalClaude = [
        "## Project Note",
        "@.claude/note.md",
        "- Read the note first.",
        "",
      ].join("\n");

      const originalNote = [
        "# demo-repo",
        "Short project overview.",
        "",
        "## 결정과 이유",
        "- DECISION_KEEP: Use local-only zero-upload CLI execution.",
        "",
        "## Current Status",
        "- STATUS_KEEP: Currently testing v1.4 active-section preservation.",
        "",
        "## Progress History",
        ...Array.from(
          { length: 30 },
          (_, i) =>
            `- 2026-10-${10 + (i % 20)}: Reference background note ${i + 1}, recording long implementation appendix and historical verification metrics across multiple subsystems.`,
        ),
        "",
        "## 이어받기",
        "- 2026-12-19: Handover item alpha.",
        "- 2026-12-20: Handover item beta.",
        "- 2026-12-21: Handover item gamma.",
        "",
      ].join("\n");

      const originalAgents = [
        "# Agent Instructions",
        "",
        "## Core Commands",
        "- Always run npm test before pushing.",
        "",
        "## Progress History",
        ...Array.from(
          { length: 16 },
          (_, i) =>
            `- 2026-11-${String(i + 1).padStart(2, "0")}: Recorded agent changelog milestone ${i + 1} with verbose rationale.`,
        ),
        "",
      ].join("\n");

      fs.mkdirSync(path.join(fx.repo, ".claude"), { recursive: true });
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), originalClaude, "utf8");
      fs.writeFileSync(
        path.join(fx.repo, ".claude", "note.md"),
        originalNote,
        "utf8",
      );
      fs.writeFileSync(path.join(fx.repo, "AGENTS.md"), originalAgents, "utf8");

      const beforeScan = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
      }) as { startupTokens: number; autoFixableSavedTokens: number };
      expect(beforeScan.autoFixableSavedTokens).toBeGreaterThan(200);

      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
      });
      const noteAction = plan.projectActions.find(
        (a) => a.id === "slim_instructions:.claude/note.md",
      );
      const agentsAction = plan.projectActions.find(
        (a) => a.id === "slim_instructions:AGENTS.md",
      );
      expect(noteAction).toBeTruthy();
      expect(agentsAction).toBeTruthy();
      expect(plan.globalActions).toEqual([]);

      const notePreview = previewRemediationAction(fx.repo, noteAction!, {
        homeDir: fx.home,
      });
      expect(notePreview.diffLines.join("\n")).toContain("--- .claude/note.md");
      expect(notePreview.diffLines.join("\n")).toContain("Reference background note 1");

      const applied = applyRemediationPlan(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
        plan,
      });
      expect(applied.actionsApplied).toEqual(
        expect.arrayContaining([
          "slim_instructions:.claude/note.md",
          "slim_instructions:AGENTS.md",
        ]),
      );

      const slimmedNote = fs.readFileSync(
        path.join(fx.repo, ".claude", "note.md"),
        "utf8",
      );
      expect(slimmedNote).toContain("DECISION_KEEP");
      expect(slimmedNote).toContain("STATUS_KEEP");
      expect(slimmedNote).not.toContain("Reference background note 1");
      expect(slimmedNote).toContain("Handover item alpha"); // hand-over notes are state: they stay

      const archive = fs.readFileSync(
        path.join(fx.repo, "docs", "context-archive.md"),
        "utf8",
      );
      expect(archive).toContain("source: .claude/note.md");
      expect(archive).toContain("source: AGENTS.md");
      expect(archive).toContain("Reference background note 1");
      expect(archive).toContain("agent changelog milestone 1");
      expect(archive).not.toContain("DECISION_KEEP");
      expect(archive).not.toContain("STATUS_KEEP");

      const indexMd = fs.readFileSync(
        path.join(fx.repo, "docs", "INDEX.md"),
        "utf8",
      );
      expect(indexMd).toContain("`.claude/note.md`");
      expect(indexMd).toContain("`AGENTS.md`");

      const afterScan = scanProject(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
      }) as { startupTokens: number };
      expect(afterScan.startupTokens).toBeLessThan(beforeScan.startupTokens);
      expect(beforeScan.startupTokens - afterScan.startupTokens).toBeGreaterThan(
        200,
      );

      undoLastDiet(fx.repo);
      expect(fs.readFileSync(path.join(fx.repo, "CLAUDE.md"), "utf8")).toBe(
        originalClaude,
      );
      expect(
        fs.readFileSync(path.join(fx.repo, ".claude", "note.md"), "utf8"),
      ).toBe(originalNote);
      expect(fs.readFileSync(path.join(fx.repo, "AGENTS.md"), "utf8")).toBe(
        originalAgents,
      );
      expect(
        fs.existsSync(path.join(fx.repo, "docs", "context-archive.md")),
      ).toBe(false);
      expect(fs.existsSync(path.join(fx.repo, "docs", "INDEX.md"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  });

  it("excludes all globalActions when --project-only is passed to buildRemediationPlan or fix --plan CLI", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-projonly-");
    try {
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), "# Clean\n");
      fs.mkdirSync(path.join(fx.home, ".claude", "skills", "unused-global"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(fx.home, ".claude", "skills", "unused-global", "SKILL.md"),
        "---\nname: unused-global\ndescription: unused\n---\nbody\n",
      );
      fs.writeFileSync(
        path.join(fx.home, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            github: {
              type: "http",
              url: "https://api.githubcopilot.com/mcp/",
              headers: {
                Authorization: "Bearer gho_TestSecretTokenValue1234567890AB",
              },
            },
          },
        }),
      );

      const telemetry = {
        subagentWarmTurns: 10,
        subagentGapStats: { over5mSharePct: 80 },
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

      const plan = buildRemediationPlan(fx.repo, {
        homeDir: fx.home,
        projectOnly: true,
        telemetry,
        ghLogin: GH_LOGIN,
      });
      expect(plan.globalActions).toEqual([]);
      expect(plan.hasGlobalFixes).toBe(false);

      const cliOut = execFileSync(
        "node",
        [CLI_BIN, "fix", fx.repo, "--plan", "--project-only", "--home-dir", fx.home],
        { encoding: "utf8" },
      );
      expect(cliOut).not.toContain("[GLOBAL]");
      expect(cliOut).not.toContain("headersHelper");
    } finally {
      fx.cleanup();
    }
  });

  it("formats report in English by default without --%, and supports --lang ko", () => {
    const sampleReport = {
      schemaVersion: 1 as const,
      generatedAt: "2026-12-20T00:00:00.000Z",
      days: 7,
      requestedAgent: "all" as const,
      mode: "api" as const,
      hitRateBasis: "turn1_excluded" as const,
      minSubSampleTurns: 5,
      parseDurationMs: 10,
      filter: { cwd: null },
      observedDisclaimer: { ko: "관찰", en: "observed" },
      limitSummary: {
        observed: true as const,
        causal: false as const,
        totalEntries: 0,
        latestFiveHour: null,
        latestSevenDay: null,
        missWindowDeltaPct: 0,
        missEvents: 0,
        missCauses: {},
      },
      agents: [
        {
          id: "claude" as const,
          label: "Claude Code",
          dataStatus: "ok" as const,
          statusMessageKo: null,
          statusMessageEn: null,
          sessionsCount: 1,
          turnsCount: 2,
          mainWarmTurns: 10,
          subagentWarmTurns: 2,
          subagentChainsCount: 1,
          singleTurnSubagentChains: 0,
          mainCacheHitRatePct: 97.5,
          subagentCacheHitRatePct: 40,
          mainCacheHitRateInclColdPct: 90,
          subagentCacheHitRateInclColdPct: 35,
          smallSubSample: true,
          missedSavingsTokens: 1000,
          missedSavingsUsd: 1.5,
          missedSavingsVerified: true,
          unverifiedMissedTokens: 0,
          writeSurchargeStatus: "surcharge" as const,
          writeSurchargeUsd: 2.0,
          writeSurchargeTokens: 5000,
          writeSurchargeLabelKo: "$2.00",
          writeSurchargeLabelEn: "$2.00",
          ttlMode: "guaranteed" as const,
          evictionPossibleEvents: 0,
          cacheBustEvents: 1,
          cacheBustWriteTokens: 1000,
          missCauses: {
            ttlExpiry: 1,
            prefixMutation: 0,
            modelSwitch: 0,
            evictionPossible: 0,
          },
        },
        {
          id: "codex" as const,
          label: "Codex CLI",
          dataStatus: "no_cache_telemetry" as const,
          statusMessageKo: "이 버전은 캐시 정보 없음",
          statusMessageEn: "No cache telemetry in this Codex version",
          sessionsCount: 0,
          turnsCount: 0,
          mainWarmTurns: 0,
          subagentWarmTurns: 0,
          subagentChainsCount: 0,
          singleTurnSubagentChains: 0,
          mainCacheHitRatePct: null,
          subagentCacheHitRatePct: null,
          mainCacheHitRateInclColdPct: null,
          subagentCacheHitRateInclColdPct: null,
          smallSubSample: true,
          missedSavingsTokens: 0,
          missedSavingsUsd: null,
          missedSavingsVerified: false,
          unverifiedMissedTokens: 0,
          writeSurchargeStatus: "unknown" as const,
          writeSurchargeUsd: null,
          writeSurchargeTokens: 0,
          writeSurchargeLabelKo: "미확인",
          writeSurchargeLabelEn: "unverified",
          ttlMode: "unknown" as const,
          evictionPossibleEvents: 0,
          cacheBustEvents: 0,
          cacheBustWriteTokens: 0,
          missCauses: {
            ttlExpiry: 0,
            prefixMutation: 0,
            modelSwitch: 0,
            evictionPossible: 0,
          },
        },
      ],
      worktrees: [
        {
          label: "empty-wt",
          path: "~/empty-wt",
          isCurrent: false,
          latestTs: null,
          totalTurns: 0,
          agents: {
            claude: {
              id: "claude" as const,
              label: "Claude Code",
              dataStatus: "no_data" as const,
              statusMessageKo: null,
              statusMessageEn: null,
              sessionsCount: 0,
              turnsCount: 0,
              mainWarmTurns: 0,
              subagentWarmTurns: 0,
              subagentChainsCount: 0,
              singleTurnSubagentChains: 0,
              mainCacheHitRatePct: null,
              subagentCacheHitRatePct: null,
              mainCacheHitRateInclColdPct: null,
              subagentCacheHitRateInclColdPct: null,
              smallSubSample: true,
              missedSavingsTokens: 0,
              missedSavingsUsd: null,
              missedSavingsVerified: false,
              unverifiedMissedTokens: 0,
              writeSurchargeStatus: "unknown" as const,
              writeSurchargeUsd: null,
              writeSurchargeTokens: 0,
              writeSurchargeLabelKo: "미확인",
              writeSurchargeLabelEn: "unverified",
              ttlMode: "unknown" as const,
              evictionPossibleEvents: 0,
              cacheBustEvents: 0,
              cacheBustWriteTokens: 0,
              missCauses: {
                ttlExpiry: 0,
                prefixMutation: 0,
                modelSwitch: 0,
                evictionPossible: 0,
              },
            },
          },
        },
      ],
    };

    const en = formatLeakmeterReportText(sampleReport);
    expect(en).not.toMatch(/[가-힣]/);
    expect(en).not.toContain("--%");
    expect(en).toContain("main -- / sub --(n=0)");
    expect(en).toContain("No cache telemetry in this Codex version");

    const ko = formatLeakmeterReportText(sampleReport, { lang: "ko" });
    expect(ko).toContain("메인 97.5%");
    expect(ko).toContain("이 버전은 캐시 정보 없음");
    expect(ko).not.toContain("--%");
  });

  it("removes Hangul leak in English skills output, clarifies labels, and blocks cross-project Swift LSP recommendation on TS repos", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-skills-en-");
    try {
      fs.writeFileSync(
        path.join(fx.repo, "package.json"),
        JSON.stringify({
          dependencies: { next: "16.0.0", react: "19.0.0" },
          devDependencies: { typescript: "5.9.0" },
        }),
      );
      fs.writeFileSync(path.join(fx.repo, "tsconfig.json"), "{}");
      for (let i = 0; i < 12; i++) {
        const d = path.join(fx.home, ".claude", "skills", `unused-${i}`);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(
          path.join(d, "SKILL.md"),
          `---\nname: unused-${i}\ndescription: unused skill ${i}\n---\nbody\n`,
        );
      }
      const report = analyzeSkills({
        targetDir: fx.repo,
        homeDir: fx.home,
        days: 14,
        lang: "en",
        maxRecommendations: 10,
        telemetry: {
          behaviorTelemetry: {
            toolCounts: { Edit: 80 },
            skillCounts: { "commit": 3, "other-slash": 4 },
            mcpServerCounts: {},
            editedExtensions: { ".ts": 5, ".swift": 70 },
            bashVerbs: { swift: 8, xcodebuild: 4 },
            toolCallCount: 80,
            toolResultCount: 80,
            toolErrorCount: 0,
            toolErrorRatePct: 0,
          },
        },
      });
      const recSlugs = report.allRecommendations.map((r) => r.slug);
      expect(recSlugs).toContain("typescript-lsp");
      expect(recSlugs).not.toContain("swift-lsp");

      const enText = formatSkillsReport(report, { lang: "en", color: false });
      expect(enText).not.toMatch(/[가-힣]/);
      expect(enText).toContain("+4 more");
      expect(enText).toContain("skill/slash cmds invoked");
      expect(enText).toContain("Installed skills (12):");
    } finally {
      fx.cleanup();
    }
  });

  it("renders Notes (not Fixes) in watch frame when prescriptions are info-only and no safe project fixes exist", () => {
    const infoSnapshot = {
      days: 7,
      updatedAtMs: Date.now(),
      telemetry: null,
      sessionAudit: null,
      scan: null,
      limitSummary: null,
      fixReport: {
        prescriptions: [
          {
            cause: "ttl_expired_5m",
            severity: "info",
            autoFixable: false,
          },
        ],
        remediationPlan: {
          projectActions: [],
          globalActions: [],
        },
      },
    };
    const en = stripAnsi(
      renderWatchFrame(
        infoSnapshot as unknown as Parameters<typeof renderWatchFrame>[0],
        { width: 80, color: false, lang: "en" },
      ),
    );
    expect(en).toContain("Notes: 1 info (5m-exp) · 0 auto-fixes");
    expect(en).not.toContain("Fixes:");
    expect(en).not.toMatch(/[가-힣]/);

    const withGlobal = {
      ...infoSnapshot,
      fixReport: {
        ...infoSnapshot.fixReport,
        remediationPlan: {
          projectActions: [],
          globalActions: [{ id: "prune_unused_skills:global" }],
        },
      },
    };
    const enGlobal = stripAnsi(
      renderWatchFrame(
        withGlobal as unknown as Parameters<typeof renderWatchFrame>[0],
        { width: 80, color: false, lang: "en" },
      ),
    );
    expect(enGlobal).toContain(
      "Notes: 1 info · 1 global opt-in → leakmeter fix -i",
    );
    expect(enGlobal).not.toContain("Fixes:");
  });

  it("aligns leakmeter doctor with fix --plan by passing session telemetry (skills installed today are never called unused)", () => {
    const fx = makeTmpHomeAndRepo("lm-dg-doctor-");
    try {
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), "# Repo\n");
      fs.mkdirSync(path.join(fx.home, ".claude", "skills", "stale-doc-skill"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(fx.home, ".claude", "skills", "stale-doc-skill", "SKILL.md"),
        "---\nname: stale-doc-skill\ndescription: unused skill\n---\nbody\n",
      );
      const projLogDir = path.join(fx.home, ".claude", "projects", "demo");
      fs.mkdirSync(projLogDir, { recursive: true });
      fs.writeFileSync(
        path.join(projLogDir, "s1.jsonl"),
        `${JSON.stringify({
          sessionId: "s1",
          timestamp: new Date().toISOString(),
          message: {
            id: "m1",
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }],
            usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
          },
        })}\n`,
      );

      const doctorOut = JSON.parse(
        execFileSync(
          "node",
          [
            CLI_BIN,
            "doctor",
            fx.repo,
            "--home-dir",
            fx.home,
            "--claude-projects-dir",
            path.join(fx.home, ".claude", "projects"),
            "--json",
          ],
          { encoding: "utf8" },
        ),
      ) as { plan: { globalActions: Array<{ id: string }> } };
      // Installed today: too new to call unused, in both commands.
      const fixPlan = JSON.parse(
        execFileSync(
          "node",
          [CLI_BIN, "fix", fx.repo, "--plan", "--json", "--home-dir", fx.home, "--claude-projects-dir", path.join(fx.home, ".claude", "projects")],
          { encoding: "utf8" },
        ),
      ) as { globalActions: unknown[] };
      expect(doctorOut.plan.globalActions).toEqual([]);
      expect(fixPlan.globalActions).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  it("never flags the newly installed leakmeter-doctor skill as unused during runInitWizard", async () => {
    const fx = makeTmpHomeAndRepo("lm-dg-self-prune-");
    try {
      fs.writeFileSync(path.join(fx.repo, "CLAUDE.md"), "# Repo\n- Keep clean.\n");
      const staleDir = path.join(fx.home, ".claude", "skills", "other-stale");
      fs.mkdirSync(staleDir, { recursive: true });
      fs.writeFileSync(
        path.join(staleDir, "SKILL.md"),
        "---\nname: other-stale\ndescription: unused skill\n---\nbody\n",
      );
      const projLogDir = path.join(fx.home, ".claude", "projects", "demo");
      fs.mkdirSync(projLogDir, { recursive: true });
      fs.writeFileSync(
        path.join(projLogDir, "s1.jsonl"),
        `${JSON.stringify({
          sessionId: "s1",
          timestamp: new Date().toISOString(),
          message: {
            id: "m1",
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }],
            usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
          },
        })}\n`,
      );

      const stdin = new PassThrough() as PassThrough & { isTTY?: boolean };
      stdin.isTTY = true;
      // Step 1: Enter (statusLine), Enter (/leakmeter-doctor)
      // Step 3: Enter (skip global prune, default N)
      stdin.end("\n\n\n");
      const chunks: string[] = [];
      const stdout = new PassThrough() as PassThrough & { isTTY?: boolean };
      stdout.isTTY = true;
      stdout.on("data", (c: Buffer | string) => {
        chunks.push(typeof c === "string" ? c : c.toString("utf8"));
      });

      const res = await runInitWizard({
        targetDir: fx.repo,
        homeDir: fx.home,
        claudeProjectsDir: path.join(fx.home, ".claude", "projects"),
        stdin,
        stdout,
        isInteractive: true,
        color: false,
        ghLogin: null,
      });

      expect(res.integrations.doctorSkill.status).toBe("installed");
      const pruneAction = res.plan?.globalActions.find(
        (a) => a.id === "prune_unused_skills:global",
      );
      expect(pruneAction).toBeUndefined(); // both skills were installed today
    } finally {
      fx.cleanup();
    }
  });
});
