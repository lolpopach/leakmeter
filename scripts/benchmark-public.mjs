// Measures what Leakmeter would move in the CLAUDE.md / AGENTS.md of the most-starred GitHub repositories.
// Reads public files into a temp folder and only builds plans; nothing is run or changed.
// Usage: node scripts/benchmark-public.mjs   (needs the gh CLI, logged in)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRemediationPlan } from "../packages/cli/src/remediate.mjs";
import { estimateTokens } from "../packages/cli/src/scanner.mjs";

const repos = [];
for (let page = 1; page <= 10; page++) {
  const out = execFileSync(
    "gh",
    ["api", `search/repositories?q=stars:>1000&sort=stars&order=desc&per_page=100&page=${page}`, "-q", ".items[].full_name"],
    { encoding: "utf8" },
  );
  repos.push(...out.trim().split("\n"));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-bench-"));
const home = path.join(tmp, "home");
fs.mkdirSync(home);
let failed = 0;
const get = async (repo, file) => {
  const res = await fetch(`https://raw.githubusercontent.com/${repo}/HEAD/${file}`).catch(() => null);
  if (!res || (!res.ok && res.status !== 404)) failed++;
  return res?.ok ? res.text() : null;
};

const rows = [];
const queue = [...new Set(repos)];
const total = queue.length;
await Promise.all(
  Array.from({ length: 16 }, async () => {
    for (let repo = queue.shift(); repo; repo = queue.shift()) {
      const [claude, agents] = await Promise.all([get(repo, "CLAUDE.md"), get(repo, "AGENTS.md")]);
      // A symlink is served as its target path, and "@AGENTS.md" only points there.
      const isPointer = claude !== null && estimateTokens(claude) < 60 && /AGENTS\.md/.test(claude);
      const text = claude !== null && !isPointer ? claude : agents;
      if (!text?.trim()) continue;
      const dir = path.join(tmp, String(rows.length) + repo.replace("/", "__"));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "CLAUDE.md"), text);
      const plan = buildRemediationPlan(dir, { homeDir: home, projectOnly: true, ghLogin: null });
      const sum = (risk) =>
        plan.projectActions.filter((a) => a.risk === risk).reduce((n, a) => n + a.estimatedSavedTokens, 0);
      rows.push({
        repo,
        tokens: estimateTokens(text),
        auto: sum("safe"),
        review: sum("opt-in"),
        volatile: plan.projectActions.some((a) => a.kind === "volatile_header"),
      });
    }
  }),
);
fs.rmSync(tmp, { recursive: true, force: true });

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const share = (n, of = rows.length) => `${n} (${((n / of) * 100).toFixed(1)}%)`;
const any = rows.filter((r) => r.auto + r.review > 0);
console.log({
  date: new Date().toISOString().slice(0, 10),
  reposChecked: total,
  failedRequests: failed,
  withInstructionFile: rows.length,
  medianTokens: median(rows.map((r) => r.tokens)),
  over2500Tokens: share(rows.filter((r) => r.tokens > 2500).length),
  somethingToMove: share(any.length),
  movesWithoutAsking: share(rows.filter((r) => r.auto > 0).length),
  timestampInHeader: share(rows.filter((r) => r.volatile).length),
  medianSavedWhereAny: median(any.map((r) => r.auto + r.review)),
  medianSavedShareWhereAny: `${(median(any.map((r) => (r.auto + r.review) / r.tokens)) * 100).toFixed(0)}%`,
});
if (process.argv.includes("--list")) for (const r of any.sort((a, b) => b.auto + b.review - a.auto - a.review)) console.log(JSON.stringify(r));
