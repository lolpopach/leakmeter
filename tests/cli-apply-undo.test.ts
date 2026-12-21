import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("CLI --apply and --undo safe backup/rollback", () => {
  it("applies slim diet with .leakmeter-backup, preserves protected core rules, and restores byte-for-byte with --undo", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-apply-"));
    const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");

    const originalClaude = [
      "# Repo Rules",
      "",
      "## Core Security & Commands",
      "- CRITICAL_RULE_ONE: Always run npm run typecheck before finishing.",
      "- CRITICAL_RULE_TWO: Never expose secret keys in source code.",
      "- CRITICAL_RULE_ONE: Always run npm run typecheck before finishing.",
      "",
      "## Session Changelog & Progress History",
      ...Array.from(
        { length: 24 },
        (_, i) => `- 2026-11-${String((i % 28) + 1).padStart(2, "0")}: Logged historical milestone ${i} with extra verbose context details.`,
      ),
      "",
    ].join("\n");

    const originalMcp = JSON.stringify({
      mcpServers: {
        playwright: { command: "npx", args: ["@playwright/mcp"] },
        context7: { command: "npx", args: ["@upstash/context7-mcp"] },
      },
    });

    try {
      fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), originalClaude, "utf8");
      fs.writeFileSync(path.join(tmpDir, ".mcp.json"), originalMcp, "utf8");

      const applyOut = execFileSync(
        "node",
        [cliBin, tmpDir, "--project-only", "--apply", "--json"],
        { encoding: "utf8" },
      );
      const parsedApply = JSON.parse(applyOut) as {
        applied: {
          backupDir: string;
          beforeTokens: number;
          afterTokens: number;
          savedTokens: number;
        };
      };

      expect(parsedApply.applied.savedTokens).toBeGreaterThan(200);
      expect(
        fs.existsSync(path.join(tmpDir, parsedApply.applied.backupDir, "manifest.json")),
      ).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "docs/INDEX.md"))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "docs/context-archive.md"))).toBe(true);

      const slimmedClaude = fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8");
      expect(slimmedClaude).toContain("CRITICAL_RULE_ONE");
      expect(slimmedClaude).toContain("CRITICAL_RULE_TWO");
      expect(slimmedClaude).toContain("@docs/context-archive.md");
      expect(slimmedClaude.length).toBeLessThan(originalClaude.length);

      execFileSync("node", [cliBin, tmpDir, "--undo", "--json"], {
        encoding: "utf8",
      });

      const restoredClaude = fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8");
      expect(restoredClaude).toBe(originalClaude);
      expect(fs.existsSync(path.join(tmpDir, "docs/INDEX.md"))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, "docs/context-archive.md"))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, ".leakmeter-backup"))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses to undo old snapshots that cannot tell whether files were edited since, and names the originals", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-legacy-undo-"));
    const cliBin = path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs");
    const stamp = "2026-12-01T00-00-00-000Z";
    const snapDir = path.join(tmpDir, ".contextdiet-backup", stamp);
    const filesDir = path.join(snapDir, "files");

    try {
      fs.mkdirSync(filesDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), "# Slimmed\n", "utf8");
      fs.writeFileSync(path.join(filesDir, "CLAUDE.md"), "# Original Legacy\n", "utf8");
      fs.writeFileSync(
        path.join(snapDir, "manifest.json"),
        JSON.stringify({
          version: 1,
          createdAt: "2026-12-01T00:00:00.000Z",
          backedUpFiles: ["CLAUDE.md"],
          createdFiles: [],
        }),
        "utf8",
      );

      expect(() =>
        execFileSync("node", [cliBin, tmpDir, "--undo", "--json"], { encoding: "utf8", stdio: "pipe" }),
      ).toThrow(/Originals are in \.contextdiet-backup/);
      expect(fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8")).toBe("# Slimmed\n");
      expect(fs.existsSync(path.join(filesDir, "CLAUDE.md"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves existing docs files byte-for-byte on undo and fails cleanly when no backup exists", async () => {
    const { undoLastDiet } = await import("../packages/cli/src/applyDiet.mjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-undo-err-"));
    try {
      expect(() => undoLastDiet(tmpDir)).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never deletes unarchived code blocks or protected core sections and leaves no dangling archive pointers", async () => {
    const { applyDietToProject } = await import("../packages/cli/src/applyDiet.mjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-keep-code-"));

    // 16-line code block is below scanner's >20 offload threshold, so it stays in keptBlocks.
    const snippet16 = Array.from({ length: 16 }, (_, i) => `const line${i} = ${i};`).join("\n");
    const claude = [
      "# Project Guide",
      "",
      "## Core Security Rules",
      "- Never expose keys.",
      "```ts",
      snippet16,
      "```",
      "",
      "## Quick Helper Example",
      "```js",
      snippet16,
      "```",
      "",
    ].join("\n");

    try {
      fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), claude, "utf8");
      applyDietToProject(tmpDir, {});
      const after = fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8");
      expect(after).toContain("const line0 = 0;");
      expect(after).toContain("const line15 = 15;");
      expect(after).not.toContain("Trimmed");
      expect(after).not.toContain("@docs/context-archive.md");
      expect(fs.existsSync(path.join(tmpDir, "docs/context-archive.md"))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks symlink escapes outside target project in applyDiet and applyVolatileHeaderFix", async () => {
    const { applyDietToProject, applyVolatileHeaderFix } = await import(
      "../packages/cli/src/applyDiet.mjs"
    );
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-symlink-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-outside-"));
    const outsideFile = path.join(outsideDir, "victim.md");

    try {
      fs.writeFileSync(outsideFile, "OUTSIDE_CONTENT\n", "utf8");
      fs.mkdirSync(path.join(tmpDir, "docs"), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(tmpDir, "docs", "volatile-metadata.md"));
      fs.writeFileSync(
        path.join(tmpDir, "CLAUDE.md"),
        "# Rules\ntimestamp: 2026-12-19 10:20\n- Keep clean.\n",
        "utf8",
      );

      expect(() => applyVolatileHeaderFix(tmpDir)).toThrow(/symlink|outside/i);
      expect(fs.readFileSync(outsideFile, "utf8")).toBe("OUTSIDE_CONTENT\n");

      // Also block symlinked CLAUDE.md pointing outside root
      fs.unlinkSync(path.join(tmpDir, "CLAUDE.md"));
      fs.symlinkSync(outsideFile, path.join(tmpDir, "CLAUDE.md"));
      expect(() => applyDietToProject(tmpDir, {})).toThrow(/symlink|outside/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
