import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanProject } from "../packages/cli/src/scanner.mjs";

describe("scanProject run from the home directory", () => {
  it("does not sweep other agents' skill dirs or nested repos into startup cost", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "lm-home-"));
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude/CLAUDE.md"), "# global\n- keep it short\n");
    for (let i = 0; i < 20; i++) {
      const d = path.join(home, ".agent/skills", `s${i}`);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: s${i}\ndescription: ${"x ".repeat(200)}\n---\nbody`);
    }
    fs.mkdirSync(path.join(home, "repo"), { recursive: true });
    fs.writeFileSync(path.join(home, "repo/CLAUDE.md"), "# nested repo\n".repeat(50));

    const r = scanProject(home, { homeDir: home });
    const names = (r.files as { name: string }[]).map((f) => f.name);
    expect(names.some((n: string) => n.includes(".agent/skills"))).toBe(false);
    expect(names.some((n: string) => n.includes("repo/CLAUDE.md"))).toBe(false);
    expect(names.some((n: string) => n.endsWith(".claude/CLAUDE.md"))).toBe(true);
  });
});
