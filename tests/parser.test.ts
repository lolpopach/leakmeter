import { describe, expect, it } from "vitest";
import { MCP_SERVERS, matchMcpServer } from "@/lib/engine/mcpCatalog";
import {
  classifyFile,
  parseConfigFiles,
  parseFrontmatter,
  parseMarkdownSections,
  parseMcpConfig,
  stripJsonCommentsAndTrailingCommas,
} from "@/lib/engine/parser";

describe("parser, progressive disclosure & MCP catalog (v3.0)", () => {
  it("ships at least 25 cataloged MCP servers", () => {
    expect(MCP_SERVERS.length).toBeGreaterThanOrEqual(25);
  });

  it("classifies config file kinds including .claude/rules", () => {
    expect(classifyFile("CLAUDE.md", "# Hi")).toBe("claude_md");
    expect(classifyFile(".claude/rules/api.md", "---\npaths: src/api/**\n---")).toBe(
      "claude_rule",
    );
    expect(classifyFile("AGENTS.md", "# Agents")).toBe("agents_md");
    expect(classifyFile("MEMORY.md", "# Memory")).toBe("memory_md");
    expect(classifyFile(".claude/skills/lint/SKILL.md", "# Skill")).toBe(
      "skill_md",
    );
    expect(classifyFile(".cursor/rules/ui.mdc", "---\nalwaysApply: false\n---")).toBe(
      "cursor_rules",
    );
    expect(classifyFile(".mcp.json", '{"mcpServers":{}}')).toBe("mcp_config");
  });

  it("strips JSONC comments and trailing commas without breaking https:// URLs", () => {
    const raw = `{
      // Top comment
      "mcpServers": {
        "linear": {
          "url": "https://mcp.linear.app/sse", /* inline comment */
        },
      },
    }`;
    const cleaned = stripJsonCommentsAndTrailingCommas(raw);
    const parsed = JSON.parse(cleaned) as {
      mcpServers: { linear: { url: string } };
    };
    expect(parsed.mcpServers.linear.url).toBe("https://mcp.linear.app/sse");
  });

  it("does not split markdown headings inside fenced code blocks and avoids fiscal MM/DD false changelogs", () => {
    const md = [
      "# Main Title",
      "Fiscal quarters end on 03/31, 06/30, 09/30, 12/31.",
      "```bash",
      "# This is a bash comment, not a heading",
      "echo ok",
      "```",
      "## Second Heading",
      "- Always run typecheck.",
    ].join("\n");

    const sections = parseMarkdownSections(md, "f1", "CLAUDE.md");
    expect(sections).toHaveLength(2);
    expect(sections[0].looksLikeChangelog).toBe(false);
    expect(sections[1].heading).toBe("Second Heading");
  });

  it("applies progressive disclosure to SKILL.md, alwaysApply:false .mdc, and paths: .claude/rules", () => {
    const skillBody = Array.from(
      { length: 60 },
      (_, i) => `- Step ${i}: validate output safely.`,
    ).join("\n");
    const parsed = parseConfigFiles([
      {
        name: ".claude/skills/deploy/SKILL.md",
        content: `---\nname: deploy\ndescription: Deploy worker.\n---\n${skillBody}`,
      },
      {
        name: ".cursor/rules/python.mdc",
        content: `---\ndescription: Python\nglobs: **/*.py\nalwaysApply: false\n---\n- Use ruff.\n`,
      },
      {
        name: ".claude/rules/worker.md",
        content: `---\npaths: worker/**/*.ts\n---\n- Validate JSON.\n`,
      },
      {
        name: "MEMORY.md",
        content: Array.from({ length: 220 }, (_, i) => `- Line ${i + 1}`).join("\n"),
      },
    ]);

    const skill = parsed.files.find((f) => f.kind === "skill_md")!;
    expect(skill.loadMode).toBe("frontmatter_only");
    expect(skill.startupTokens).toBeLessThan(60);
    expect(skill.onDemandTokens).toBeGreaterThan(200);

    const mdc = parsed.files.find((f) => f.kind === "cursor_rules")!;
    expect(mdc.loadMode).toBe("on_demand");
    expect(mdc.startupTokens).toBe(0);
    expect(mdc.onDemandTokens).toBeGreaterThan(10);

    const rule = parsed.files.find((f) => f.kind === "claude_rule")!;
    expect(rule.loadMode).toBe("on_demand");
    expect(rule.startupTokens).toBe(0);

    const mem = parsed.files.find((f) => f.kind === "memory_md")!;
    expect(mem.truncatedLines).toBe(20);
  });

  it("tracks unresolved @imports in CLAUDE.md", () => {
    const parsed = parseConfigFiles([
      {
        name: "CLAUDE.md",
        content: "# Rules\n@.claude/note.md\n@docs/missing.md\n",
      },
      {
        name: ".claude/note.md",
        content: "# Note\n- Ready\n",
      },
    ]);
    expect(parsed.files[0].unresolvedImports).toEqual(["docs/missing.md"]);
  });

  it("parses frontmatter paths/globs and matches MCP aliases safely", () => {
    const fm = parseFrontmatter(
      "---\nname: test\ndescription: helper\nalwaysApply: true\nglobs: *.ts\npaths: src/**\n---\n# Body",
    );
    expect(fm?.alwaysApply).toBe(true);
    expect(fm?.paths).toBe("src/**");

    const pw = matchMcpServer("browser", {
      command: "npx",
      args: ["@playwright/mcp@latest"],
    });
    expect(pw.catalogId).toBe("playwright");

    const mcp = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          context7: { command: "npx", args: ["@upstash/context7-mcp"] },
        },
      }),
      "f1",
      ".mcp.json",
    );
    expect(mcp.servers).toHaveLength(1);
  });

  it("enforces MEMORY.md 25KB byte ceiling even when line count is below 200", () => {
    const longLine = `- ${"A".repeat(400)}`;
    const parsed = parseConfigFiles([
      {
        name: "MEMORY.md",
        content: Array.from({ length: 100 }, () => longLine).join("\n"),
      },
    ]);
    const mem = parsed.files[0];
    expect(mem.lines).toBe(100);
    expect(mem.truncatedLines).toBeGreaterThan(20);
  });

  it("extracts project-scoped MCP servers from ~/.claude.json projects map and ignores disabled ones", () => {
    const raw = JSON.stringify({
      projects: {
        "/Users/alice/dev/my-app": {
          mcpServers: {
            supabase: { command: "npx", args: ["@supabase/mcp-server-supabase"] },
            off: { command: "npx", args: ["disabled"], disabled: true },
          },
        },
      },
    });
    const parsed = parseMcpConfig(raw, "f2", ".claude.json");
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0].name).toContain("~/dev/my-app");
  });
});
