#!/usr/bin/env node

import module from "node:module";
import process from "node:process";

// Reuse V8 bytecode across runs (statusline runs every turn); no-op on Node < 22.1.
module.enableCompileCache?.();

const VERSION = "0.1.2";

function printHelp() {
  console.log(`Leakmeter CLI v${VERSION} (by ERA · Dec 2026 Edition)
100% local AI coding config context-tax, JSONL cache-leak X-Ray & live statusline (0 bytes sent).

Usage:
  leakmeter statusline [--install] [--lang ko|en] [--transcript <path>]
  leakmeter watch [path] [--days 7] [--interval 3000] [--once]
  leakmeter fix [path] [--days 7] [--apply] [--include-low-impact] [--undo] [--json]
  leakmeter report [--json] [--agent all|claude|codex|opencode] [--cwd <path>] [--days 7]
  leakmeter [path] [options]

Statusline, Watch, Fix & Report Commands:
  statusline             Read Claude Code stdin JSON & print 1-line subagent/cache/limits/TTL status
  statusline --install   Add direct node statusLine hook to ~/.claude/settings.json (backs up; never overwrites)
  watch [path]           Live full-screen terminal dashboard (limits, 7d trend, Main vs Sub, fix summary)
  fix [path]             Show cause-by-cause cache-miss prescriptions (--apply moves high-impact volatile lines)
  report                 Machine-readable per-agent & per-worktree cache report (use --json for Orca/scripts)

Scan Options:
  --project-only         Scan only the target project (skip ~/.claude & desktop MCPs)
  --agent <id>           Config profile (claude-code-tool-search, cursor, codex, ...)
                         or session filter (claude, codex, opencode, all — default: all for watch/fix/--sessions)
  --sessions [days]      Audit local session logs (Claude/Codex/OpenCode) cache anatomy & busts
                         (default when flag used: 7d; zero prompt text read or printed)
  --opencode-dir <dir>   Override OpenCode data directory (also scans Orca managed path if present)
  --apply                Safely apply slim CLAUDE.md, docs/INDEX.md & MCP profiles after backup
  --undo                 Restore the latest .leakmeter-backup (or legacy .contextdiet-backup) snapshot byte-for-byte
  --no-baseline          Exclude ~3,500 est. agent system prompt baseline
  --json                 Output sanitized JSON summary (secrets & home paths redacted)
  --url                  Print only the local web report URL (#report=...)
  --base-url <url>       Prepend a web viewer base URL (default: omitted = local #report=... hash only)
  --strict-mcp-out <dir> Write scoped --strict-mcp-config profile JSONs to <dir>
  -h, --help             Show help
  -v, --version          Show version
`);
}

function parseDaysArg(val) {
  if (!val || val.startsWith("-")) return 7;
  const n = Number.parseInt(String(val).replace(/d$/i, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : 7;
}

async function readStdinSafe() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function runStatuslineSubcommand(argv) {
  const opts = {
    install: false,
    lang: "ko",
    transcriptPath: null,
    sessionId: null,
    command: undefined,
    homeDir: undefined,
    cacheDir: undefined,
    color: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--install") opts.install = true;
    else if (a === "--color") opts.color = true;
    else if (a === "--no-color") opts.color = false;
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--transcript" && argv[i + 1]) opts.transcriptPath = argv[++i];
    else if (a.startsWith("--transcript=")) opts.transcriptPath = a.split("=")[1];
    else if (a === "--session-id" && argv[i + 1]) opts.sessionId = argv[++i];
    else if (a === "--command" && argv[i + 1]) opts.command = argv[++i];
    else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (a === "--cache-dir" && argv[i + 1]) opts.cacheDir = argv[++i];
  }

  if (opts.help) {
    console.log(`Usage: leakmeter statusline [options]

Options:
  --install              Safely configure statusLine in ~/.claude/settings.json
  --transcript <path>    Read a specific session .jsonl instead of stdin transcript_path
  --lang <ko|en>         Output language (default: ko)
  --color / --no-color   Force or disable ANSI color codes
  -h, --help             Show help
`);
    process.exit(0);
  }

  const {
    analyzeTranscriptForStatusline,
    formatStatusline,
    installStatusline,
    parseStatuslineInput,
  } = await import("../src/statusline.mjs");

  if (opts.install) {
    const res = installStatusline({
      homeDir: opts.homeDir,
      command: opts.command,
    });
    if (res.status === "installed") {
      console.log(`Configured Claude Code statusLine in ${res.settingsPath}`);
      if (res.backupPath) {
        console.log(`Backup saved to ${res.backupPath}`);
      }
      console.log(`Command: ${res.statusLine?.command}`);
      if (res.ephemeralPath) {
        console.log(
          "Warning: Current binary appears to be in a temporary npx cache path that may be purged.",
        );
        console.log(
          "Run `npm i -g leakmeter && leakmeter statusline --install` to register a permanent global path.",
        );
      }
      console.log(
        "Tip: Run `leakmeter watch` anytime for 7-day cache trends & worst-session diagnostics.",
      );
      process.exit(0);
    }
    if (res.status === "already_installed") {
      console.log("Already installed");
      console.log(`Settings: ${res.settingsPath}`);
      if (res.statusLine?.command) {
        console.log(`Command: ${res.statusLine.command}`);
      }
      process.exit(0);
    }
    if (res.status === "existing_preserved") {
      if (res.isExistingOurs && res.isLegacy) {
        console.log(
          `Existing legacy ContextDiet (now Leakmeter) statusLine found in ${res.settingsPath} — preserved without overwriting.`,
        );
      } else {
        console.log(
          `Existing statusLine found in ${res.settingsPath} — preserved without overwriting.`,
        );
      }
      if (res.backupPath) {
        console.log(`Backup saved to ${res.backupPath}`);
      }
      console.log("Existing statusLine:");
      console.log(JSON.stringify(res.existingStatusLine, null, 2));
      console.log(
        res.isExistingOurs && res.isLegacy
          ? "\nTo migrate to the new package name, set statusLine to:"
          : "\nTo switch manually, set statusLine to:",
      );
      console.log(JSON.stringify({ statusLine: res.suggestedStatusLine }, null, 2));
      process.exit(0);
    }
    console.error(
      `Could not parse ${res.settingsPath} (${res.error}). Backup saved to ${res.backupPath}.`,
    );
    process.exit(1);
  }

  const rawStdin = opts.transcriptPath ? "" : await readStdinSafe();
  const stdinData = parseStatuslineInput(rawStdin);

  const metrics = analyzeTranscriptForStatusline({
    transcriptPath: opts.transcriptPath ?? stdinData.transcriptPath,
    sessionId: opts.sessionId ?? stdinData.sessionId,
    modelId: stdinData.modelId,
    promptCache: stdinData.promptCache,
    rateLimits: stdinData.rateLimits,
    currentUsage: stdinData.currentUsage,
    cacheDir: opts.cacheDir,
    lang: opts.lang === "en" ? "en" : "ko",
  });

  const envCols = Number.parseInt(process.env.COLUMNS ?? "", 10);
  const line = formatStatusline(metrics, {
    lang: opts.lang === "en" ? "en" : "ko",
    color: opts.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
    columns: Number.isFinite(envCols) ? envCols : undefined,
  });

  process.stdout.write(`${line}\n`);
  process.exit(0);
}

async function runWatchSubcommand(argv) {
  const opts = {
    targetDir: ".",
    days: 7,
    intervalMs: 3000,
    once: false,
    projectOnly: false,
    agent: "all",
    color: undefined,
    claudeProjectsDir: undefined,
    codexSessionsDir: undefined,
    opencodeDir: undefined,
    homeDir: undefined,
    cacheDir: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--once") opts.once = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--color") opts.color = true;
    else if (a === "--no-color") opts.color = false;
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--interval" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 500) opts.intervalMs = n;
    } else if (a.startsWith("--interval=")) {
      const n = Number.parseInt(a.split("=")[1], 10);
      if (Number.isFinite(n) && n >= 500) opts.intervalMs = n;
    } else if (a === "--agent" && argv[i + 1]) opts.agent = argv[++i];
    else if (a.startsWith("--agent=")) opts.agent = a.split("=")[1];
    else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (a === "--codex-sessions-dir" && argv[i + 1]) {
      opts.codexSessionsDir = argv[++i];
    } else if (a === "--opencode-dir" && argv[i + 1]) {
      opts.opencodeDir = argv[++i];
    } else if (a === "--home-dir" && argv[i + 1]) {
      opts.homeDir = argv[++i];
    } else if (a === "--cache-dir" && argv[i + 1]) {
      opts.cacheDir = argv[++i];
    } else if (!a.startsWith("-")) opts.targetDir = a;
  }

  if (opts.help) {
    console.log(`Usage: leakmeter watch [path] [options]

Options:
  --days <N>              Rolling JSONL window in days (default: 7)
  --interval <ms>         Polling fallback interval in ms (default: 3000)
  --once                  Print one dashboard frame and exit
  --project-only          Scan only target project configs
  --agent <id>            claude | codex | opencode | all (default: all)
  --opencode-dir <dir>    Override OpenCode data directory
  --no-color              Disable ANSI colors
  -h, --help              Show help
`);
    process.exit(0);
  }

  const { runWatchDashboard } = await import("../src/watch.mjs");
  await runWatchDashboard(opts);
  process.exit(0);
}

function parseScanArgs(argv) {
  const opts = {
    targetDir: ".",
    projectOnly: false,
    agent: "claude-code-tool-search",
    sessionAgent: "all",
    sessionsDays: 0,
    claudeProjectsDir: undefined,
    codexSessionsDir: undefined,
    opencodeDir: undefined,
    homeDir: undefined,
    apply: false,
    includeLowImpact: false,
    undo: false,
    includeSystemBaseline: true,
    json: false,
    urlOnly: false,
    baseUrl: undefined,
    strictMcpOut: undefined,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-v" || a === "--version") opts.version = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--include-low-impact") opts.includeLowImpact = true;
    else if (a === "--undo") opts.undo = true;
    else if (a === "--no-baseline") opts.includeSystemBaseline = false;
    else if (a === "--json") opts.json = true;
    else if (a === "--url") opts.urlOnly = true;
    else if (a === "--agent" && argv[i + 1]) {
      const val = argv[++i];
      if (["claude", "codex", "opencode", "all"].includes(val.toLowerCase())) {
        opts.sessionAgent = val.toLowerCase();
        if (val.toLowerCase() === "codex") opts.agent = "codex";
      } else {
        opts.agent = val;
      }
    } else if (a.startsWith("--agent=")) {
      const val = a.split("=")[1];
      if (["claude", "codex", "opencode", "all"].includes(val.toLowerCase())) {
        opts.sessionAgent = val.toLowerCase();
        if (val.toLowerCase() === "codex") opts.agent = "codex";
      } else {
        opts.agent = val;
      }
    } else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (a === "--codex-sessions-dir" && argv[i + 1]) {
      opts.codexSessionsDir = argv[++i];
    } else if (a === "--opencode-dir" && argv[i + 1]) {
      opts.opencodeDir = argv[++i];
    } else if (a === "--home-dir" && argv[i + 1]) {
      opts.homeDir = argv[++i];
    } else if (a === "--sessions") {
      const next = argv[i + 1];
      if (next && /^\d+d?$/i.test(next)) {
        opts.sessionsDays = parseDaysArg(argv[++i]);
      } else {
        opts.sessionsDays = 7;
      }
    } else if (a.startsWith("--sessions=")) {
      opts.sessionsDays = parseDaysArg(a.split("=")[1]);
    } else if (a === "--base-url" && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (a === "--strict-mcp-out" && argv[i + 1]) opts.strictMcpOut = argv[++i];
    else if (!a.startsWith("-")) opts.targetDir = a;
  }

  return opts;
}

async function runFixSubcommand(argv) {
  const opts = {
    targetDir: ".",
    days: 7,
    lang: "ko",
    apply: false,
    includeLowImpact: false,
    undo: false,
    json: false,
    projectOnly: false,
    agent: "all",
    color: undefined,
    cacheDir: undefined,
    claudeProjectsDir: undefined,
    codexSessionsDir: undefined,
    opencodeDir: undefined,
    homeDir: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--include-low-impact") opts.includeLowImpact = true;
    else if (a === "--undo") opts.undo = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--color") opts.color = true;
    else if (a === "--no-color") opts.color = false;
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--agent" && argv[i + 1]) opts.agent = argv[++i];
    else if (a.startsWith("--agent=")) opts.agent = a.split("=")[1];
    else if (a === "--cache-dir" && argv[i + 1]) opts.cacheDir = argv[++i];
    else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (a === "--codex-sessions-dir" && argv[i + 1]) {
      opts.codexSessionsDir = argv[++i];
    } else if (a === "--opencode-dir" && argv[i + 1]) {
      opts.opencodeDir = argv[++i];
    } else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (!a.startsWith("-")) opts.targetDir = a;
  }

  if (opts.help) {
    console.log(`Usage: leakmeter fix [path] [options]

Options:
  --agent <id>      claude | codex | opencode | all (default: all)
  --opencode-dir    Override OpenCode data directory
  --days <N>        Observation & JSONL window in days (default: 7)
  --apply                Safely move high-impact volatile CLAUDE.md header lines (creates .leakmeter-backup)
  --include-low-impact   Also move date-only (low-impact) header lines with --apply
  --undo                 Restore the latest .leakmeter-backup snapshot byte-for-byte
  --lang <ko|en>    Output language (default: ko)
  --json            Output sanitized JSON report
  --project-only    Scan only target project configs
  -h, --help        Show help
`);
    process.exit(0);
  }

  if (opts.undo) {
    const { undoLastDiet } = await import("../src/applyDiet.mjs");
    const undone = undoLastDiet(opts.targetDir);
    if (opts.json) {
      console.log(JSON.stringify(undone, null, 2));
    } else {
      console.log(`\nRestored snapshot ${undone.snapshot}`);
      console.log(`  Restored files: ${undone.restoredFiles.join(", ") || "none"}`);
      console.log(`  Removed created files: ${undone.removedFiles.join(", ") || "none"}\n`);
    }
    process.exit(0);
  }

  const { applyFixToProject, buildFixReport, formatFixReport } =
    await import("../src/fix.mjs");

  const report = buildFixReport({
    targetDir: opts.targetDir,
    days: opts.days,
    lang: opts.lang === "en" ? "en" : "ko",
    projectOnly: opts.projectOnly,
    agent: opts.agent,
    cacheDir: opts.cacheDir,
    claudeProjectsDir: opts.claudeProjectsDir,
    codexSessionsDir: opts.codexSessionsDir,
    opencodeDir: opts.opencodeDir,
    homeDir: opts.homeDir,
  });

  const applied = opts.apply
    ? applyFixToProject(opts.targetDir, { includeLowImpact: opts.includeLowImpact })
    : null;

  if (opts.json) {
    console.log(JSON.stringify({ ...report, applied }, null, 2));
    process.exit(0);
  }

  process.stdout.write(
    formatFixReport(report, {
      lang: opts.lang === "en" ? "en" : "ko",
      color: opts.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
    }),
  );

  if (applied) {
    if (applied.status === "applied") {
      console.log(
        `\nApplied safe header fix: ${applied.primaryFile} lines [${applied.movedLineNumbers.join(", ")}] -> ${applied.archiveFile}`,
      );
      console.log(
        `  Backup snapshot: ${applied.backupDir} (rollback anytime with \`leakmeter fix --undo\`)`,
      );
    } else if (applied.status === "noop") {
      if (applied.skippedLowImpactCount > 0) {
        console.log(
          `\nNo high-impact volatile header lines found in ${applied.primaryFile} (${applied.skippedLowImpactCount} date-only low-impact line(s) skipped; pass --include-low-impact to move them).`,
        );
      } else {
        console.log(
          `\nNo volatile header lines found in ${applied.primaryFile} top 35 lines (nothing modified).`,
        );
      }
    } else {
      console.log("\nNo CLAUDE.md found to modify (nothing modified).");
    }
  }
  process.exit(0);
}

async function runReportSubcommand(argv) {
  const opts = {
    agent: "all",
    cwd: undefined,
    days: 7,
    json: false,
    mode: undefined,
    claudeProjectsDir: undefined,
    codexSessionsDir: undefined,
    opencodeDir: undefined,
    homeDir: undefined,
    cacheDir: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--agent" && argv[i + 1]) opts.agent = argv[++i];
    else if (a.startsWith("--agent=")) opts.agent = a.split("=")[1];
    else if (a === "--cwd" && argv[i + 1]) opts.cwd = argv[++i];
    else if (a.startsWith("--cwd=")) opts.cwd = a.slice("--cwd=".length);
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a.startsWith("--mode=")) opts.mode = a.split("=")[1];
    else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (a === "--codex-sessions-dir" && argv[i + 1]) {
      opts.codexSessionsDir = argv[++i];
    } else if (a === "--opencode-dir" && argv[i + 1]) {
      opts.opencodeDir = argv[++i];
    } else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (a === "--cache-dir" && argv[i + 1]) opts.cacheDir = argv[++i];
  }

  if (opts.help) {
    console.log(`Usage: leakmeter report [options]

Options:
  --json                 Output sanitized machine-readable JSON (numbers & labels only, ~ home paths)
  --agent <id>           claude | codex | opencode | all (default: all)
  --cwd <path>           Filter sessions to project/worktree path
  --days <N>             Rolling window in days (default: 7)
  --mode <subscriber|api> Override display mode (default: auto from observed rate_limits)
  --opencode-dir <dir>   Override OpenCode data directory
  -h, --help             Show help
`);
    process.exit(0);
  }

  const { buildLeakmeterReport, formatLeakmeterReportText } =
    await import("../src/report.mjs");
  const report = buildLeakmeterReport({
    agent: opts.agent,
    cwd: opts.cwd,
    days: opts.days,
    mode: opts.mode === "api" || opts.mode === "subscriber" ? opts.mode : undefined,
    claudeProjectsDir: opts.claudeProjectsDir,
    codexSessionsDir: opts.codexSessionsDir,
    opencodeDir: opts.opencodeDir,
    homeDir: opts.homeDir,
    cacheDir: opts.cacheDir,
  });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatLeakmeterReportText(report));
  }
  process.exit(0);
}

const rawArgs = process.argv.slice(2);
const subcmd = rawArgs[0];

if (subcmd === "statusline") {
  await runStatuslineSubcommand(rawArgs.slice(1));
} else if (subcmd === "watch") {
  await runWatchSubcommand(rawArgs.slice(1));
} else if (subcmd === "fix") {
  await runFixSubcommand(rawArgs.slice(1));
} else if (subcmd === "report") {
  await runReportSubcommand(rawArgs.slice(1));
}

const opts = parseScanArgs(rawArgs);

if (opts.help) {
  printHelp();
  process.exit(0);
}
if (opts.version) {
  console.log(VERSION);
  process.exit(0);
}

const [{ applyDietToProject, undoLastDiet }, { scanProject, writeStrictMcpProfiles }] =
  await Promise.all([
    import("../src/applyDiet.mjs"),
    import("../src/scanner.mjs"),
  ]);

if (opts.undo) {
  const undone = undoLastDiet(opts.targetDir);
  if (opts.json) {
    console.log(JSON.stringify(undone, null, 2));
  } else {
    console.log(`\nRestored snapshot ${undone.snapshot}`);
    console.log(`  Restored files: ${undone.restoredFiles.join(", ") || "none"}`);
    console.log(`  Removed created files: ${undone.removedFiles.join(", ") || "none"}\n`);
  }
  process.exit(0);
}

const result = scanProject(opts.targetDir, {
  projectOnly: opts.projectOnly,
  agent: opts.agent,
  sessionAgent: opts.sessionAgent,
  sessionsDays: opts.sessionsDays,
  claudeProjectsDir: opts.claudeProjectsDir,
  codexSessionsDir: opts.codexSessionsDir,
  opencodeDir: opts.opencodeDir,
  homeDir: opts.homeDir,
  includeSystemBaseline: opts.includeSystemBaseline,
  baseUrl: opts.baseUrl,
});

const writtenProfiles = opts.strictMcpOut
  ? writeStrictMcpProfiles(result, opts.strictMcpOut)
  : [];

const appliedResult = opts.apply ? applyDietToProject(opts.targetDir, result) : null;

if (opts.json) {
  console.log(
    JSON.stringify(
      {
        ...result,
        writtenProfiles,
        applied: appliedResult,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (opts.urlOnly) {
  console.log(result.webUrl);
  process.exit(0);
}

const tty = process.stdout.isTTY;
const c = {
  bold: (s) => (tty ? `\x1b[1m${s}\x1b[0m` : s),
  cyan: (s) => (tty ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s) => (tty ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (tty ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (tty ? `\x1b[31m${s}\x1b[0m` : s),
  dim: (s) => (tty ? `\x1b[2m${s}\x1b[0m` : s),
};

const winLabel = result.contextWindowTokens >= 1_000_000 ? "1M" : "200K";

console.log("");
console.log(
  `${c.bold(c.cyan("Leakmeter by ERA"))} ${c.dim(`(v${VERSION} · ${result.targetAgent} · 100% local scan of ${result.targetDir})`)}`,
);
console.log(c.dim("────────────────────────────────────────────────────────────────────────"));
console.log(
  `Grade: ${c.bold(result.grade)} (${result.healthScore}/100)  |  Startup Context Tax: ${c.bold(result.startupTokens.toLocaleString())} tokens (${result.contextWindowPct}% of ${winLabel})`,
);
console.log(
  `  ├─ Always-loaded instructions + L1 frontmatter (${result.files.filter((f) => f.kind !== "mcp_config").length}): ${result.instructionTokens.toLocaleString()}t`,
);
if (result.onDemandTokens > 0) {
  console.log(
    `  ├─ On-Demand (SKILL L2 bodies + scoped rules): ${result.onDemandTokens.toLocaleString()}t ${c.dim("(0t at startup)")}`,
  );
}
console.log(
  `  ├─ MCP startup schemas (${result.mcpServers.length}): ~${result.mcpTokens.toLocaleString()}t ${c.dim(`(full ~${result.mcpFullSchemaTokens.toLocaleString()}t)`)}`,
);
console.log(
  `  └─ System baseline: ~${result.systemBaselineTokens.toLocaleString()}t ${c.dim("(est.)")}`,
);

if (result.savedTokens > 0) {
  console.log(
    `\n${c.green(`Potential Diet:`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.green(`[-${result.savedPct}%]`)}`,
  );
}

if (appliedResult) {
  console.log(
    `\n${c.green("Applied Diet Safely:")} ${appliedResult.primaryFile} (${appliedResult.beforeTokens}t -> ${appliedResult.afterTokens}t, saved ${appliedResult.savedTokens}t)`,
  );
  console.log(`  Backup snapshot: ${appliedResult.backupDir} (rollback anytime with --undo)`);
}

if (result.secrets.length > 0) {
  console.log(`\n${c.red(`SECURITY WARNING: ${result.secrets.length} potential secret(s) detected:`)}`);
  for (const s of result.secrets) {
    console.log(`  ! ${s.fileName}:${s.line} (${s.kind}: ${s.maskedPreview})`);
  }
}

if (result.topCulprits.length > 0) {
  console.log(`\n${c.bold("Top Startup Culprits:")}`);
  for (const item of result.topCulprits.slice(0, 6)) {
    const est = item.isEstimate ? "~" : " ";
    console.log(
      `  • ${item.label.padEnd(44)} ${est}${item.tokens.toLocaleString().padStart(7)}t (${item.sharePct}%)`,
    );
  }
}

if (result.findings.length > 0) {
  console.log(`\n${c.bold("Triggered Diagnostics (12-Rule Engine):")}`);
  for (const f of result.findings) {
    const tag =
      f.severity === "critical"
        ? c.red("[CRITICAL]")
        : f.severity === "warning"
          ? c.yellow("[WARNING]")
          : c.dim("[INFO]");
    const save = f.saveableTokens > 0 ? c.green(` (-${f.saveableTokens.toLocaleString()}t est.)`) : "";
    console.log(`  ${tag} ${f.ruleId}${save}`);
  }
}

if (result.sessionTelemetry) {
  const st = result.sessionTelemetry;
  const mb = (st.totalBytesScanned / 1e6).toFixed(1);
  console.log(
    `\n${c.bold(c.cyan(`Real ${st.days}-Day Claude Session Cache X-Ray (${st.filesScanned} JSONL files, ${mb} MB in ${st.parseDurationMs}ms):`))}`,
  );
  console.log(
    `  Sessions: ${st.sessionsCount}  |  Turns: ${st.turnsCount.toLocaleString()} (Main: ${st.mainTurns}, Subagent: ${st.subagentTurns})`,
  );
  const subWarmN = st.subagentWarmTurns ?? 0;
  const subChainsN = st.subagentChainsCount ?? st.subagentGapStats?.chainsCount ?? 0;
  const mainWarmN = st.mainWarmTurns ?? 0;
  const subSingleN = st.singleTurnSubagentChains ?? 0;
  console.log(
    `  Cache Hit Rate: ${c.bold(`${st.cacheHitRatePct}%`)} overall | Excl. Turn 1 -> Main: ${st.mainCacheHitRatePct ?? "--"}% (n=${mainWarmN}) | Subagent: ${st.subagentCacheHitRatePct ?? "--"}% (n=${subWarmN}/${subChainsN}ch${subSingleN > 0 ? `, ${subSingleN} 1-turn excl.` : ""})`,
  );
  if (st.subagentCacheHitRateInclColdPct != null || (st.subagentColdStartWriteTokens ?? 0) > 0) {
    console.log(
      `  Subagent Reference: Incl. Turn 1 ${st.subagentCacheHitRateInclColdPct ?? "--"}% · Cold start ${(st.subagentColdStartWriteTokens ?? 0).toLocaleString()}t`,
    );
  }
  console.log(
    `  Writes (5m 1.25x | 1h 2.0x): ${st.cacheCreationTokens.toLocaleString()}t (5m: ${st.ephemeral5mTokens.toLocaleString()}t | 1h: ${st.ephemeral1hTokens.toLocaleString()}t)`,
  );
  console.log(
    `  3-Bucket Write Surcharge ($${st.totalCacheWriteSurchargeUsd.toFixed(2)}):`,
  );
  console.log(
    `    ├─ Turn-1 Cold Start (unavoidable): ${st.coldStartWriteTokens.toLocaleString()}t ($${st.coldStartExtraUsd.toFixed(2)})`,
  );
  console.log(
    `    ├─ Normal Incremental Growth:       ${st.incrementalWriteTokens.toLocaleString()}t ($${st.incrementalExtraUsd.toFixed(2)})`,
  );
  console.log(
    `    └─ Mid-Session Cache Busts (${st.cacheBustEvents}x):   ${st.cacheBustWriteTokens.toLocaleString()}t ${c.yellow(`($${st.avoidableBustExtraUsd.toFixed(2)} avoidable)`)}`,
  );
  console.log(
    `       • Causes: TTL Expiry ${st.bustByReason.ttlExpiry.events} ($${st.bustByReason.ttlExpiry.extraUsd.toFixed(2)}) · Prefix Drift ${st.bustByReason.prefixMutation.events} ($${st.bustByReason.prefixMutation.extraUsd.toFixed(2)}) · Model Switch ${st.bustByReason.modelSwitch.events} ($${st.bustByReason.modelSwitch.extraUsd.toFixed(2)})`,
  );
  console.log(
    `  Est. Total Spend: $${st.estimatedActualCostUsd.toFixed(2)}`,
  );
}

if (result.sessionAuditByAgent) {
  const names = { claude: "Claude Code", codex: "Codex CLI", opencode: "OpenCode" };
  const active = result.sessionAuditByAgent.activeAgents ?? [];
  if (active.length > 0) {
    console.log(`\n${c.bold(c.cyan(`Multi-Agent Cache Summary (${result.sessionAuditByAgent.days}d, Turn-1 excluded):`))}`);
    for (const id of active) {
      const a = result.sessionAuditByAgent.byAgent[id];
      if (!a) continue;
      if (a.turnsCount === 0 && a.statusMessageKo) {
        console.log(`  • ${names[id] ?? id}: ${a.statusMessageKo}`);
        continue;
      }
      if (a.turnsCount === 0) continue;
      const mStr = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
      const sStr = a.subagentCacheHitRatePct !== null ? `${a.subagentCacheHitRatePct}%` : "--";
      const missedStr =
        a.missedSavingsUsd !== null
          ? `$${a.missedSavingsUsd.toFixed(2)}${a.unverifiedMissedTokens > 0 ? ` (+${a.unverifiedMissedTokens.toLocaleString()}t 미확인)` : ""}`
          : `${(a.missedSavingsTokens ?? 0).toLocaleString()}t (미확인)`;
      console.log(
        `  • ${names[id] ?? id}: Main ${mStr} (n=${a.mainWarmTurns ?? 0}) | Sub ${sStr} (n=${a.subagentWarmTurns ?? 0}) | Missed Savings ${missedStr} | Write Surcharge ${a.writeSurchargeLabelKo}`,
      );
    }
  }
}

if (writtenProfiles.length > 0) {
  console.log(`\n${c.cyan("Wrote scoped --strict-mcp-config profiles:")}`);
  for (const wp of writtenProfiles) {
    console.log(`  • ${wp}`);
  }
}

console.log(`\n${c.bold("Local #report= Hash (0 bytes uploaded — pass --base-url <url> for a web viewer link):")}`);
console.log(c.cyan(result.webUrl));
console.log("");
