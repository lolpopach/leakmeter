import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditSessionsByAgent, sessionLogSignature } from "../packages/cli/src/sessionAudit.mjs";

const DAY = 86_400_000;
let dir: string;
let homeDir: string;
let project: string;

const line = (id: string, ts: number, input: number) =>
  `${JSON.stringify({
    sessionId: id,
    cwd: "/p/demo",
    timestamp: new Date(ts).toISOString(),
    message: { id, model: "claude-opus-5-5", usage: { input_tokens: input, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  })}\n`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-eff-"));
  homeDir = path.join(dir, "home");
  project = path.join(homeDir, ".claude", "projects", "-p-demo");
  fs.mkdirSync(project, { recursive: true });
  const old = path.join(project, "old.jsonl");
  fs.writeFileSync(old, line("old", Date.now() - 20 * DAY, 10));
  fs.utimesSync(old, new Date(Date.now() - 20 * DAY), new Date(Date.now() - 20 * DAY));
  fs.writeFileSync(path.join(project, "new.jsonl"), line("new", Date.now() - 1000, 20));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("parse cache and watch refresh", () => {
  it("a 7-day read keeps the entries a 30-day read needs, and clears caches of older versions", () => {
    const cacheDir = path.join(dir, "cache");
    fs.mkdirSync(cacheDir);
    fs.writeFileSync(path.join(cacheDir, "claude-parse-v7-abc.json"), "{}");
    fs.writeFileSync(path.join(cacheDir, "other.json"), "{}");
    const turns = (days: number) => auditSessionsByAgent({ agent: "claude", days, homeDir, parseCacheDir: cacheDir }).byAgent.claude!.turnsCount;
    expect([turns(30), turns(7), turns(30)]).toEqual([2, 1, 2]);
    const names = fs.readdirSync(cacheDir);
    expect(names).toContain("other.json");
    expect(names).not.toContain("claude-parse-v7-abc.json");
    const cache = JSON.parse(fs.readFileSync(path.join(cacheDir, names.find((n) => n.startsWith("claude-parse-"))!), "utf8"));
    expect(Object.keys(cache.files).map((f) => path.basename(f)).sort()).toEqual(["new.jsonl", "old.jsonl"]);
  });

  it("the log signature changes only when a log changes", () => {
    const a = sessionLogSignature({ homeDir });
    expect(sessionLogSignature({ homeDir })).toBe(a);
    fs.appendFileSync(path.join(project, "new.jsonl"), line("more", Date.now(), 5));
    expect(sessionLogSignature({ homeDir })).not.toBe(a);
  });

  it("an open watch still picks up new turns", async () => {
    const child = spawn(
      process.execPath,
      ["packages/cli/bin/leakmeter.mjs", "watch", ".", "--interval", "500", "--home-dir", homeDir, "--cache-dir", path.join(dir, "c")],
      { env: { ...process.env, HOME: homeDir }, stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const until = async (re: RegExp) => {
      for (let i = 0; i < 80 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 100));
      return out;
    };
    try {
      expect(await until(/n=0|--/)).toMatch(/n=0|--/);
      out = "";
      for (let i = 0; i < 12; i++) fs.appendFileSync(path.join(project, "new.jsonl"), line("new", Date.now(), 20).replace('"id":"new"', `"id":"t${i}"`));
      expect(await until(/n=12/)).toMatch(/n=12/);
    } finally {
      child.kill("SIGINT");
    }
  }, 20_000);
});
