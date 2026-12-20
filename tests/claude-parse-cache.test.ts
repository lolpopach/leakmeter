import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditSessionsByAgent } from "../packages/cli/src/sessionAudit.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");

function line(id: string, minute: number, usage: Record<string, number>, extra: Record<string, unknown> = {}) {
  return (
    JSON.stringify({
      sessionId: "s1",
      cwd: "/work/app",
      timestamp: new Date(NOW - 3_600_000 + minute * 60_000).toISOString(),
      message: { id, model: "claude-sonnet-5-5", usage },
      ...extra,
    }) + "\n"
  );
}

describe("Claude parse cache", () => {
  it("matches an uncached audit after appends, duplicate message lines, and a rewrite", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lm-cache-"));
    const projects = path.join(root, "projects");
    const cacheDir = path.join(root, "cache");
    const file = path.join(projects, "-work-app", "s1.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });

    const u = (read: number, write: number) => ({ input_tokens: 10, output_tokens: 50, cache_read_input_tokens: read, cache_creation_input_tokens: write });
    const toolLine = (id: string, minute: number, content: unknown[]) =>
      JSON.stringify({
        sessionId: "s1",
        cwd: "/work/app",
        timestamp: new Date(NOW - 3_600_000 + minute * 60_000).toISOString(),
        message: { id, model: "claude-sonnet-5-5", content },
      }) + "\n";
    const compare = () => {
      const base = { agent: "claude", days: 7, nowMs: NOW, claudeProjectsDir: projects };
      const cached = auditSessionsByAgent({ ...base, parseCacheDir: cacheDir }).byAgent.claude;
      const fresh = auditSessionsByAgent({ ...base, parseCache: false }).byAgent.claude;
      const strip = (o: Record<string, unknown>) => JSON.stringify({ ...o, parseDurationMs: 0 });
      expect(strip(cached as never)).toBe(strip(fresh as never));
      return cached!;
    };

    fs.writeFileSync(
      file,
      line("m1", 0, u(0, 20_000)) +
        toolLine("t1", 0, [
          { type: "tool_use", id: "tu1", name: "Skill", input: { skill: "superpowers:brainstorming" } },
          { type: "tool_use", id: "tu2", name: "Bash", input: { command: "cd /tmp && git status --short SECRET_TOKEN=xyz" } },
          { type: "tool_use", id: "tu3", name: "Edit", input: { file_path: "/work/app/src/index.ts" } },
          { type: "tool_use", id: "tu4", name: "mcp__cloudflare__list", input: {} },
          { type: "tool_result", tool_use_id: "tu2", is_error: true, content: "RAW_ERROR_OUTPUT" },
          { type: "tool_result", tool_use_id: "tu3", is_error: false, content: "ok" },
        ]) +
        line("m2", 1, u(20_000, 500)),
    );
    const first = compare();
    expect(first.turnsCount).toBe(2);
    expect(first.behaviorTelemetry!.skillCounts).toEqual({ "superpowers:brainstorming": 1 });
    expect(first.behaviorTelemetry!.mcpServerCounts).toEqual({ cloudflare: 1 });
    expect(first.behaviorTelemetry!.editedExtensions).toEqual({ ".ts": 1 });
    expect(first.behaviorTelemetry!.bashVerbs).toEqual({ git: 1 });
    expect(first.behaviorTelemetry!.toolErrorCount).toBe(1);
    expect(first.behaviorTelemetry!.toolResultCount).toBe(2);
    expect(JSON.stringify(first.behaviorTelemetry)).not.toContain("SECRET_TOKEN");
    expect(JSON.stringify(first.behaviorTelemetry)).not.toContain("RAW_ERROR_OUTPUT");
    expect(JSON.stringify(first.behaviorTelemetry)).not.toContain("/work/app/src/index.ts");

    // Same message id written twice (one line per content block); heavier line must win.
    fs.appendFileSync(file, line("m3", 2, u(20_500, 0)) + line("m3", 2, u(20_500, 300)));
    expect(compare().turnsCount).toBe(3);

    // Partial line at EOF, then completed on the next append.
    const partial = line("m4", 3, u(20_800, 0));
    fs.appendFileSync(file, partial.slice(0, 40));
    compare();
    fs.appendFileSync(file, partial.slice(40));
    expect(compare().turnsCount).toBe(4);

    // File rewritten (not appended) to a LONGER size: an earlier line removed and new ones added.
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    fs.writeFileSync(file, lines.slice(1).join("\n") + "\n" + line("m5", 4, u(21_000, 0)) + line("m6", 5, u(21_500, 0)));
    expect(compare().turnsCount).toBe(5);

    // File replaced with shorter content: cache must restart, not keep stale rows.
    fs.writeFileSync(file, line("x1", 0, u(0, 9_000)));
    const reset = compare();
    expect(reset.turnsCount).toBe(1);
    expect(reset.behaviorTelemetry!.toolCallCount).toBe(0);
  });
});
