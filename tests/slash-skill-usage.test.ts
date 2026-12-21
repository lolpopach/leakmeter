import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeSkills } from "../packages/cli/src/skills.mjs";

describe("skill usage from typed slash commands", () => {
  it("does not flag a skill as unused when the user starts it with /name", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-slash-skill-"));
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    try {
      for (const name of ["typed-skill", "ghost-skill"]) {
        const dir = path.join(home, ".claude/skills", name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: test ${name}\n---\nBody\n`);
      }
      fs.mkdirSync(repo, { recursive: true });
      const projDir = path.join(home, ".claude/projects/-tmp-repo");
      fs.mkdirSync(projDir, { recursive: true });
      const ts = new Date().toISOString();
      const lines = [
        // Typed slash command: logged as a user line, not a Skill tool call.
        {
          type: "user",
          uuid: "u1",
          timestamp: ts,
          cwd: repo,
          sessionId: "s1",
          message: {
            role: "user",
            content: "<command-name>/typed-skill</command-name>\n<command-message>typed-skill</command-message>\n<command-args>secret args</command-args>",
          },
        },
        {
          type: "assistant",
          uuid: "a1",
          timestamp: ts,
          cwd: repo,
          sessionId: "s1",
          message: {
            id: "m1",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "git status" } }],
            usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          },
        },
      ];
      fs.writeFileSync(path.join(projDir, "s1.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);

      const report = analyzeSkills({
        targetDir: repo,
        homeDir: home,
        claudeProjectsDir: path.join(home, ".claude/projects"),
        days: 14,
      }) as { ghostAudit: { unusedSkills: { dirName: string }[] } };
      const unused = report.ghostAudit.unusedSkills.map((s) => s.dirName);
      expect(unused).toContain("ghost-skill");
      expect(unused).not.toContain("typed-skill");
      expect(JSON.stringify(report)).not.toContain("secret args");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
