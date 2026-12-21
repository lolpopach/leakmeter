import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { undoLastDiet } from "../packages/cli/src/applyDiet.mjs";
import {
  analyzeSkills,
  formatSkillsReport,
  scaffoldLocalSkill,
} from "../packages/cli/src/skills.mjs";

describe("leakmeter skills — Ghost audit, verified recommendations & scaffolding", () => {
  it("reports insufficient_logs when no tool_use telemetry exists (never falsely flags everything unused)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-skills-empty-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(home, ".claude/skills/my-skill"), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(
      path.join(home, ".claude/skills/my-skill/SKILL.md"),
      "---\nname: my-skill\ndescription: helper\n---\nBody\n",
    );

    try {
      const report = analyzeSkills({
        targetDir: repo,
        homeDir: home,
        claudeProjectsDir: path.join(home, ".claude/projects"),
        days: 14,
      });
      expect(report.ghostAudit.status).toBe("insufficient_logs");
      expect(report.ghostAudit.unusedSkills).toHaveLength(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("identifies ghost skills & MCPs, treats passive plugins honestly, excludes installed items, and enriches from local reviewed catalog", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-skills-full-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");

    try {
      // Installed global skills: one used, one unused, one heavy L2
      for (const [name, bodyLines] of [
        ["used-skill", 5],
        ["ghost-skill", 5],
        ["heavy-skill", 320],
      ] as const) {
        const dir = path.join(home, ".claude/skills", name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, "SKILL.md"),
          [
            "---",
            `name: ${name}`,
            `description: Skill ${name} description for tests`,
            "---",
            ...Array.from({ length: bodyLines }, (_, i) => `Step ${i}: run detailed check across repo modules.`),
          ].join("\n"),
        );
      }

      // Installed plugins (already installed commit-commands must be excluded from recommendations; passive plugins must NOT be flagged unused)
      fs.mkdirSync(path.join(home, ".claude/plugins"), { recursive: true });
      fs.writeFileSync(
        path.join(home, ".claude/plugins/installed_plugins.json"),
        JSON.stringify({
          version: 2,
          plugins: {
            "commit-commands@claude-plugins-official": [{ version: "1.0.0" }],
            "ponytail@ponytail": [{ version: "0.9.0" }],
            "eli5@claude-community": [{ version: "1.0.0" }],
            "figma@claude-plugins-official": [{ version: "1.0.0" }],
          },
        }),
      );
      fs.writeFileSync(
        path.join(home, ".claude/settings.json"),
        JSON.stringify({
          enabledPlugins: {
            "commit-commands@claude-plugins-official": true,
            "ponytail@ponytail": true,
            "eli5@claude-community": true,
            "figma@claude-plugins-official": true,
          },
        }),
      );

      // Local official marketplace & directory cache (reviewed only)
      const mktDir = path.join(
        home,
        ".claude/plugins/marketplaces/claude-plugins-official/.claude-plugin",
      );
      fs.mkdirSync(mktDir, { recursive: true });
      fs.writeFileSync(
        path.join(mktDir, "marketplace.json"),
        JSON.stringify({
          plugins: [
            {
              name: "typescript-lsp",
              category: "development",
              description: "LIVE_MARKET_TS_LSP_DESC",
            },
          ],
        }),
      );
      fs.writeFileSync(
        path.join(home, ".claude/plugins/plugin-directory-cache-v2.json"),
        JSON.stringify({
          listings: [
            {
              id: "p1",
              name: "Security Guidance",
              summary: "REVIEWED_SECURITY_SUMMARY",
              surfaces: ["claude_code"],
              checks: { review: { state: "done", by: { type: "anthropic" } } },
              source: { repository: { url: "https://github.com/anthropics/security-guidance" } },
            },
            {
              id: "p2",
              name: "Unreviewed Spam",
              summary: "SHOULD_BE_IGNORED",
              surfaces: ["claude_code"],
              checks: { review: { state: "none" } },
            },
          ],
          entryNames: { p1: "security-guidance", p2: "unreviewed-spam" },
        }),
      );

      // Repo stack + secret + bloat + MCPs
      fs.mkdirSync(repo, { recursive: true });
      fs.writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({
          dependencies: { next: "16.0.0", react: "19.0.0", tailwindcss: "4.0.0" },
          devDependencies: { typescript: "5.8.0", "@playwright/test": "1.50.0" },
        }),
      );
      fs.writeFileSync(path.join(repo, "playwright.config.ts"), "export default {};\n");
      fs.writeFileSync(
        path.join(repo, "CLAUDE.md"),
        [
          "# App",
          ...Array.from(
            { length: 120 },
            (_, i) => `- Rule ${i}: keep module boundaries clear and clean.`,
          ),
        ].join("\n"),
      );
      const fakeSecret = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz012345";
      fs.writeFileSync(
        path.join(repo, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            playwright: { command: "npx", args: ["@playwright/mcp"] },
            context7: { command: "npx", args: ["@upstash/context7-mcp"] },
            leaky: { command: "node", env: { TOKEN: fakeSecret } },
          },
        }),
      );

      // Behavior telemetry matching TS edits, tool errors, context7 usage (NOT playwright!)
      const report = analyzeSkills({
        targetDir: repo,
        homeDir: home,
        days: 14,
        includeDirectoryCache: true,
        projectOnly: true,
        maxRecommendations: 10,
        telemetry: {
          behaviorTelemetry: {
            toolCounts: { Edit: 10, Bash: 20, WebFetch: 12 },
            skillCounts: { "used-skill": 4 },
            mcpServerCounts: { context7: 7 },
            editedExtensions: { ".ts": 6, ".tsx": 4 },
            bashVerbs: { git: 10, npm: 5 },
            toolCallCount: 40,
            toolResultCount: 30,
            toolErrorCount: 6,
            toolErrorRatePct: 20,
          },
        },
      });

      expect(report.catalogSource).toBe("local-directory+marketplace");
      expect(report.reviewedDirectoryCount).toBe(1);
      expect(report.ghostAudit.status).toBe("ok");
      expect(report.ghostAudit.activeSkills.map((s) => s.dirName)).toEqual(["used-skill"]);
      expect(report.ghostAudit.unusedSkills.map((s) => s.dirName)).toEqual(
        expect.arrayContaining(["ghost-skill", "heavy-skill"]),
      );
      expect(report.ghostAudit.heavyInstalledSkills.map((s) => s.dirName)).toContain("heavy-skill");

      // Passive plugins excluded from unusedPlugins
      expect(report.ghostAudit.passivePlugins.map((p) => p.slug)).toEqual(
        expect.arrayContaining(["ponytail", "eli5"]),
      );
      expect(report.ghostAudit.unusedPlugins.map((p) => p.slug)).toContain("figma");
      expect(report.ghostAudit.unusedPlugins.map((p) => p.slug)).not.toContain("ponytail");

      // Ghost MCPs
      expect(report.ghostAudit.ghostMcps.map((m) => m.cleanKey)).toContain("playwright");
      expect(report.ghostAudit.ghostMcps.map((m) => m.cleanKey)).not.toContain("context7");

      // Recommendations: exclude installed commit-commands; include ts-lsp, claude-md-management, security-guidance, playwright (with addsMcp!)
      const recSlugs = report.allRecommendations.map((r) => r.slug);
      expect(recSlugs).not.toContain("commit-commands");
      expect(recSlugs).not.toContain("unreviewed-spam");
      expect(recSlugs).toContain("typescript-lsp");
      expect(recSlugs).toContain("claude-md-management");
      expect(recSlugs).toContain("security-guidance");
      expect(recSlugs).toContain("playwright");

      const tsRec = report.allRecommendations.find((r) => r.slug === "typescript-lsp")!;
      expect(tsRec.summaryEn).toBe("LIVE_MARKET_TS_LSP_DESC");
      const secRec = report.allRecommendations.find((r) => r.slug === "security-guidance")!;
      expect(secRec.summaryEn).toBe("REVIEWED_SECURITY_SUMMARY");
      const pwRec = report.allRecommendations.find((r) => r.slug === "playwright")!;
      expect(pwRec.addsMcp).toBe(true);
      expect(pwRec.tokenImpactLabelKo).toContain("MCP 포함");

      // CLI --json must never leak raw secret
      const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
      const jsonOut = execFileSync(
        "node",
        [
          cliBin,
          "skills",
          repo,
          "--project-only",
          "--home-dir",
          home,
          "--claude-projects-dir",
          path.join(home, ".claude/projects"),
          "--json",
        ],
        { encoding: "utf8" },
      );
      expect(jsonOut).not.toContain(fakeSecret);
      expect(formatSkillsReport(report, { lang: "ko", color: false })).toContain("Ghost 점검");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("scaffolds a lean local skill with --init backup and restores cleanly via undoLastDiet", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lm-skill-init-"));
    try {
      const res = scaffoldLocalSkill(repo, "context-hygiene");
      expect(res.status).toBe("created");
      expect(fs.existsSync(path.join(repo, ".claude/skills/context-hygiene/SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(repo, res.backupDir, "manifest.json"))).toBe(true);

      undoLastDiet(repo);
      expect(fs.existsSync(path.join(repo, ".claude/skills/context-hygiene/SKILL.md"))).toBe(false);
      expect(fs.existsSync(path.join(repo, ".claude/skills/context-hygiene"))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
