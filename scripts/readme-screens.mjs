// Renders docs/assets/*.svg for the README by running the real CLI on synthetic demo logs (never your own).
// Usage: node scripts/readme-screens.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runInteractiveFix } from "../packages/cli/src/init.mjs";
import { displayWidth } from "../packages/cli/src/watch.mjs";

const root = path.resolve(import.meta.dirname, "..");
const bin = path.join(root, "packages/cli/bin/leakmeter.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lm-readme-"));
const home = path.join(tmp, "home");
const repo = path.join(home, "my-app");
const logs = path.join(home, ".claude", "projects", "my-app");
const cache = path.join(tmp, "cache");
const now = Date.now();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
fs.mkdirSync(path.join(logs, "s0", "subagents"), { recursive: true });
fs.mkdirSync(repo, { recursive: true });
fs.mkdirSync(cache, { recursive: true });

let id = 0;
const turn = (session, ts, read, write, { sub = false, ttl = "1h" } = {}) =>
  JSON.stringify({
    sessionId: session,
    isSidechain: sub,
    cwd: repo,
    timestamp: new Date(ts).toISOString(),
    message: {
      id: `m${id++}`,
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 60,
        output_tokens: 400,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: write,
        cache_creation: {
          ephemeral_5m_input_tokens: ttl === "5m" ? write : 0,
          ephemeral_1h_input_tokens: ttl === "1h" ? write : 0,
        },
      },
    },
  });

// One main session a day: warm turns, plus a long break (cache expiry) on some days.
const breaks = [1, 0, 2, 1, 0, 1, 1];
for (let d = 6; d >= 0; d--) {
  const session = `s${d}`;
  const lines = [];
  let ts = now - d * DAY - 6 * 60 * MIN;
  let ctx = 26_000;
  lines.push(turn(session, ts, 0, ctx));
  for (let i = 1; i <= 60; i++) {
    const cold = breaks[d] > 0 && i % 25 === 0 && i / 25 <= breaks[d];
    ts += cold ? 75 * MIN : 2 * MIN;
    lines.push(cold ? turn(session, ts, 0, ctx) : turn(session, ts, ctx, 900));
    ctx += 900;
  }
  fs.writeFileSync(path.join(logs, `${session}.jsonl`), `${lines.join("\n")}\n`);
}
// Three subagents today that wait longer than their 5-minute cache.
for (let a = 1; a <= 3; a++) {
  let ts = now - 5 * 60 * MIN;
  const lines = [turn("s0", ts, 0, 18_000, { sub: true, ttl: "5m" })];
  for (let i = 1; i <= 6; i++) {
    const cold = i % 2 === 0;
    ts += cold ? 7 * MIN : MIN;
    lines.push(turn("s0", ts, cold ? 0 : 18_000 + i * 700, cold ? 18_000 + i * 700 : 700, { sub: true, ttl: "5m" }));
  }
  fs.writeFileSync(path.join(logs, "s0", "subagents", `agent-${a}.jsonl`), `${lines.join("\n")}\n`);
}
fs.writeFileSync(
  path.join(cache, "rate-limit-observations.jsonl"),
  `${[[120, 34, 1], [40, 42, 2]]
    .map(([m, h5Pct, misses]) =>
      JSON.stringify({
        ts: now - m * MIN, sid: "demo", h5Pct, h5ResetsAt: Math.floor((now + 130 * MIN) / 1000),
        d7Pct: 27, d7ResetsAt: Math.floor((now + 4 * DAY) / 1000), misses, missRecacheTokens: misses * 21_000,
        missCauses: { tools_changed: misses },
      }))
    .join("\n")}\n`,
);
fs.writeFileSync(
  path.join(repo, "CLAUDE.md"),
  [
    "# my-app", "Last updated: 2026-12-19 15:42", "", "## Commands", "- Run npm test before every commit.", "",
    "## Changelog",
    ...Array.from({ length: 60 }, (_, i) => `- 2026-${String(1 + (i % 12)).padStart(2, "0")}-14: Finished task ${i + 1} and wrote down what changed, for the record.`),
    "",
  ].join("\n"),
);

const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(tmp, "xdg") };
const cli = (args, input = "") => execFileSync("node", [bin, ...args], { env, input, encoding: "utf8", cwd: repo });

const statusline = cli(["statusline", "--color"], JSON.stringify({
  session_id: "s0",
  transcript_path: path.join(logs, "s0.jsonl"),
  model: { id: "claude-opus-5-5" },
  rate_limits: { five_hour: { used_percentage: 42, resets_at: Math.floor((now + 130.5 * MIN) / 1000) } },
  prompt_cache: {
    warm: true, caching_observed: true, ttl: "1h", expires_at: Math.floor((now + 47.2 * MIN) / 1000),
    requests: 60, misses: 2, hit_ratio: 0.94, miss_recache_tokens: 42_000, miss_causes: { tools_changed: 2 },
    last_miss_cause: { causes: ["tools_changed"] },
  },
}));
const watch = cli(["watch", ".", "--once", "--color", "--project-only", "--home-dir", home, "--cache-dir", cache, "--claude-projects-dir", path.join(home, ".claude", "projects")]);

// Interactive fix: answer each prompt and echo the answer like a terminal would.
const answers = ["d", "y"];
const stdin = Object.assign(new PassThrough(), { isTTY: true });
const stdout = Object.assign(new PassThrough(), { isTTY: true });
let fix = "";
stdout.on("data", (b) => {
  const s = b.toString();
  fix += s;
  if (/[:?>\]] ?(\x1b\[0m)? ?$/.test(s) && !s.endsWith("\n")) {
    const a = answers.shift() ?? "y";
    fix += `${a}\n`;
    stdin.write(`${a}\n`);
  }
});
await runInteractiveFix({ targetDir: repo, homeDir: home, cacheDir: cache, projectOnly: true, stdin, stdout, isInteractive: true, color: true, lang: "en" });

const FG = "#E9E3D6";
const COLORS = { 31: "#FF7A66", 32: "#8CCB7E", 33: "#F0C25A", 36: "#7CC7D6" };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const CW = 8.4;
const LH = 20;

function toSvg(command, ansi, label) {
  const rows = [`\x1b[2m$\x1b[0m \x1b[1m${command}\x1b[0m`, ...ansi.replaceAll(home, "~").trimEnd().split("\n")];
  const cols = Math.max(82, ...rows.map((r) => displayWidth(r)));
  const W = Math.ceil(cols * CW + 40);
  const H = rows.length * LH + 62;
  let body = "";
  rows.forEach((row, y) => {
    let col = 0;
    let st = {};
    for (const part of row.split(/(\x1b\[[0-9;]*m)/)) {
      const m = /^\x1b\[([0-9;]*)m$/.exec(part);
      if (m) {
        for (const c of (m[1] || "0").split(";").map(Number)) {
          if (c === 0) st = {};
          else if (c === 1) st.bold = true;
          else if (c === 2) st.dim = true;
          else if (COLORS[c]) st.color = COLORS[c];
        }
        continue;
      }
      // One <text> per word, pinned by textLength: SVG collapses runs of spaces, and viewers' fonts differ.
      for (const word of part.split(/( +)/)) {
        const w = displayWidth(word);
        if (word.trim()) {
          body += `<text x="${(20 + col * CW).toFixed(1)}" y="${56 + y * LH}" textLength="${(w * CW).toFixed(1)}" fill="${st.color ?? FG}"${st.bold ? ' font-weight="700"' : ""}${st.dim ? ' opacity=".65"' : ""}>${esc(word)}</text>\n`;
        }
        col += w;
      }
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="8" fill="#16140F" stroke="#4A463C"/>
<circle cx="20" cy="18" r="5" fill="#D9412B"/><circle cx="37" cy="18" r="5" fill="#6B6659"/><circle cx="54" cy="18" r="5" fill="#6B6659"/>
<g font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace" font-size="14">
${body}</g>
</svg>
`;
}

const shots = {
  statusline: ["claude", statusline, "Leakmeter status line in Claude Code (demo data)"],
  watch: ["leakmeter watch", watch, "Leakmeter watch dashboard (demo data)"],
  fix: ["leakmeter fix -i", fix, "Leakmeter fix showing a diff and asking before each change (demo data)"],
};
for (const [name, [cmd, out, label]] of Object.entries(shots)) {
  fs.writeFileSync(path.join(root, "docs/assets", `${name}.svg`), toSvg(cmd, out, label));
  console.log(`\n== ${name}\n${out}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
