#!/usr/bin/env node

import module from "node:module";
import process from "node:process";
import { checkArgs } from "../src/cliArgs.mjs";

// Reuse V8 bytecode across runs (statusline runs every turn); no-op on Node < 22.1.
module.enableCompileCache?.();

const VERSION = "0.2.8";

function printHelp() {
  console.log(`Leakmeter CLI v${VERSION} (by ERA · Dec 2026 Edition)
100% local AI coding config context-tax, JSONL cache-leak X-Ray & live statusline (0 bytes sent).

Usage:
  leakmeter init [path] [--yes] [--apply] [--lang en|ko] [--no-statusline] [--no-skill]
  leakmeter statusline [--install] [--lang en|ko] [--transcript <path>]
  leakmeter watch [path] [--days 7] [--interval 3000] [--once]
  leakmeter fix [path] [-i|--interactive] [--plan] [--apply] [--global] [--prune-unused-skills] [--undo] [--json]
  leakmeter skills [path] [--days 14] [--json] [--all] [--prune-dry-run] [--init <tpl>]
  leakmeter doctor [path] [--install-skill] [--project] [--json]
  leakmeter open [path] [--lang en|ko] [--no-open]
  leakmeter report [--json] [--agent all|claude|codex|opencode] [--cwd <path>] [--days 7] [--hide-paths]
  leakmeter [path] [options]

Init, Statusline, Watch, Fix, Skills, Doctor, Open & Report Commands:
  init [path]            Connect statusLine + /leakmeter-doctor skill & run interactive context diet
  statusline             Read Claude Code stdin JSON & print 1-line subagent/cache/limits/TTL status
  statusline --install   Add direct node statusLine hook to ~/.claude/settings.json (backs up; never overwrites)
  watch [path]           Live full-screen terminal dashboard ([f] fix, [s] skills, [u] undo, [r] refresh)
  fix [path]             Show cache-miss prescriptions & remediation plan (-i / --apply / --global / --undo)
  skills [path]          Behavioral Ghost audit (0-call skills/MCPs) & verified official skill recommendations
  doctor [path]          Generate closed-loop prompt or install /leakmeter-doctor skill (--install-skill)
  open [path]            Show savings, unused skills/MCPs & config problems as a page in your browser (local file)
  report                 Machine-readable per-agent & per-worktree cache report (use --json for Orca/scripts)

Scan Options:
  --project-only         Scan only the target project (skip ~/.claude & desktop MCPs)
  --agent <id>           Config profile (claude-code-tool-search, cursor, codex, ...)
                         or session filter (claude, codex, opencode, all — default: all for watch/fix/--sessions)
  --sessions [days]      Audit local session logs (Claude/Codex/OpenCode) cache anatomy & busts
                         (default when flag used: 7d; zero prompt text read or printed)
  --opencode-dir <dir>   Override OpenCode data directory (also scans Orca managed path if present)
  --apply                Safely apply slim CLAUDE.md, docs/INDEX.md & MCP profiles after backup
  --hide <names>         Stop showing advice you don't want: model, breaks, window, clear, mcp, advisor,
                         effort (comma-separated, remembered; --hide none shows everything again)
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

/** JSON for scripts and bug reports: home paths are shortened to ~. */
async function printJson(value) {
  const { anonymizePath } = await import("../src/scanner.mjs");
  console.log(anonymizePath(JSON.stringify(value, null, 2)));
}

const readOnlyNote = (lang) =>
  lang === "ko"
    ? "검사만 했습니다. 프로젝트 파일과 에이전트 설정은 바뀌지 않았습니다.\n"
    : "This was only a check. Your project files and agent settings were not changed.\n";

async function printUndone(undone, { json, scope = "", again }) {
  if (json) return printJson(undone);
  console.log(`\nRestored ${scope}snapshot ${undone.snapshot}`);
  console.log(`  Restored files: ${undone.restoredFiles.join(", ") || "none"}`);
  console.log(`  Removed created files: ${undone.removedFiles.join(", ") || "none"}`);
  if (!scope && undone.restoredFiles.length > 0) console.log("  The restored files are exactly as they were before the change.");
  if (undone.remaining > 0) {
    console.log(`  ${undone.remaining} older snapshot(s) left. Run \`${again}\` again to undo the one before.`);
  }
  console.log("");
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
    lang: "en",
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
    else if (a.startsWith("--lang=")) opts.lang = a.slice("--lang=".length);
    else if (a === "--transcript" && argv[i + 1]) opts.transcriptPath = argv[++i];
    else if (a.startsWith("--transcript=")) opts.transcriptPath = a.slice("--transcript=".length);
    else if (a === "--session-id" && argv[i + 1]) opts.sessionId = argv[++i];
    else if (a.startsWith("--session-id=")) opts.sessionId = a.slice("--session-id=".length);
    else if (a === "--command" && argv[i + 1]) opts.command = argv[++i];
    else if (a.startsWith("--command=")) opts.command = a.slice("--command=".length);
    else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (a.startsWith("--home-dir=")) opts.homeDir = a.slice("--home-dir=".length);
    else if (a === "--cache-dir" && argv[i + 1]) opts.cacheDir = argv[++i];
    else if (a.startsWith("--cache-dir=")) opts.cacheDir = a.slice("--cache-dir=".length);
  }

  if (opts.help) {
    console.log(`Usage: leakmeter statusline [options]

Options:
  --install              Safely configure statusLine in ~/.claude/settings.json
  --transcript <path>    Read a specific session .jsonl instead of stdin transcript_path
  --lang <en|ko>         Output language (default: en)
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
      `Could not read ${res.settingsPath} as settings (${res.error}). It was left unchanged.`,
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
    homeDir: opts.homeDir,
    useT3Fallback: Boolean(opts.transcriptPath),
    lang: opts.lang === "ko" ? "ko" : "en",
  });

  const envCols = Number.parseInt(process.env.COLUMNS ?? "", 10);
  const line = formatStatusline(metrics, {
    lang: opts.lang === "ko" ? "ko" : "en",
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
    mode: undefined,
    color: undefined,
    claudeProjectsDir: undefined,
    codexSessionsDir: undefined,
    opencodeDir: undefined,
    homeDir: undefined,
    cacheDir: undefined,
    lang: "en",
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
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
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a.startsWith("--mode=")) opts.mode = a.split("=")[1];
    else if (a === "--api") opts.mode = "api";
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
  --mode <subscriber|api> Override display mode (default: auto from limits / JSONL login auth)
  --opencode-dir <dir>    Override OpenCode data directory
  --lang <en|ko>          Output language (default: en)
  --no-color              Disable ANSI colors
  -h, --help              Show help
`);
    process.exit(0);
  }

  opts.lang = opts.lang === "ko" ? "ko" : "en";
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
    lang: "en",
    baseUrl: undefined,
    strictMcpOut: undefined,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-v" || a === "--version") opts.version = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--include-low-impact") opts.includeLowImpact = true;
    else if (a === "--undo") opts.undo = true;
    else if (a === "--no-baseline") opts.includeSystemBaseline = false;
    else if (a === "--json") opts.json = true;
    else if (a === "--url") opts.urlOnly = true;
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a === "--hide" && argv[i + 1]) opts.hide = argv[++i];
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

async function runInitSubcommand(argv) {
  const opts = {
    targetDir: ".",
    days: 7,
    lang: "en",
    yes: false,
    apply: false,
    global: false,
    pruneUnusedSkills: false,
    includeLowImpact: false,
    noStatusline: false,
    noSkill: false,
    projectSkill: false,
    projectOnly: false,
    agent: "all",
    json: false,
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
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--global") opts.global = true;
    else if (a === "--prune-unused-skills") opts.pruneUnusedSkills = true;
    else if (a === "--include-low-impact") opts.includeLowImpact = true;
    else if (a === "--no-statusline") opts.noStatusline = true;
    else if (a === "--no-skill") opts.noSkill = true;
    else if (a === "--project-skill") opts.projectSkill = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--color") opts.color = true;
    else if (a === "--no-color") opts.color = false;
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--agent" && argv[i + 1]) opts.agent = argv[++i];
    else if (a.startsWith("--agent=")) opts.agent = a.split("=")[1];
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a.startsWith("--mode=")) opts.mode = a.split("=")[1];
    else if (a === "--api") opts.mode = "api";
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
    console.log(`Usage: leakmeter init [path] [options]

Options:
  -y, --yes                Connect statusLine + /leakmeter-doctor without prompting (preview diet unless --apply)
  --apply                  With --yes, also apply safe [PROJECT] fixes (.leakmeter-backup snapshot)
  --global                 With --yes --apply, opt in to global fixes (~/.claude)
  --prune-unused-skills    With --yes --apply, opt in to move 0-call skills into skills.disabled/
  --include-low-impact     Also include date-only (low-impact) header lines
  --no-statusline          Skip Claude Code statusLine installation
  --no-skill               Skip /leakmeter-doctor skill installation
  --project-skill          Install /leakmeter-doctor in project .claude/skills/ instead of ~/.claude/skills/
  --project-only           Scan only target project configs (implies --project-skill & skips statusLine)
  --agent <id>             claude | codex | opencode | all (default: all)
  --days <N>               Observation & JSONL window in days (default: 7)
  --lang <en|ko>           Output language (default: en)
  --json                   Output sanitized JSON summary
  --color / --no-color     Force or disable ANSI color codes
  -h, --help               Show help
`);
    process.exit(0);
  }

  opts.lang = opts.lang === "ko" ? "ko" : "en";
  const { runInitWizard, sanitizeScanSummary } = await import("../src/init.mjs");
  const result = await runInitWizard(opts);

  if (opts.json) {
    await printJson({
          status: result.status,
          integrations: result.integrations,
          beforeScan: sanitizeScanSummary(result.beforeScan),
          afterScan: sanitizeScanSummary(result.afterScan),
          plan: result.plan,
          applied: result.applied,
          selectedProjectIds: result.selectedProjectIds,
          selectedGlobalIds: result.selectedGlobalIds,
        });
  }
  process.exit(0);
}

async function runFixSubcommand(argv) {
  const opts = {
    targetDir: ".",
    days: 7,
    lang: "en",
    plan: false,
    interactive: false,
    apply: false,
    global: false,
    pruneUnusedSkills: false,
    includeLowImpact: false,
    undo: false,
    json: false,
    projectOnly: false,
    agent: "all",
    mode: undefined,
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
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--plan" || a === "--dry-run") opts.plan = true;
    else if (a === "-i" || a === "--interactive") opts.interactive = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--global") opts.global = true;
    else if (a === "--prune-unused-skills") opts.pruneUnusedSkills = true;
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
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a.startsWith("--mode=")) opts.mode = a.split("=")[1];
    else if (a === "--api") opts.mode = "api";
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
  -i, --interactive        Review each action with diff preview and approve item-by-item
  --plan / --dry-run       Show remediation plan only without modifying files
  --apply                  Execute safe [PROJECT] fixes atomically (.leakmeter-backup snapshot)
  --global                 With --apply/--undo: global fixes (~/.claude.json headersHelper, settings TTL)
  --prune-unused-skills    Opt in to move skills with 0 calls in 30 days into skills.disabled/ (reversible via --undo)
  --include-low-impact     Also move date-only (low-impact) header lines with --apply
  --undo                   Undo the latest apply (add --global for ~/.claude changes, incl. statusLine/skill installs)
  --agent <id>             claude | codex | opencode | all (default: all)
  --mode <subscriber|api>  Override display mode (default: auto from limits / JSONL login auth)
  --opencode-dir           Override OpenCode data directory
  --days <N>               Observation & JSONL window in days (default: 7)
  --lang <en|ko>           Output language (default: en)
  --json                   Output sanitized JSON report
  --project-only           Scan only target project configs
  -h, --help               Show help
`);
    process.exit(0);
  }

  if (opts.undo) {
    if (opts.global) {
      const { undoGlobalFixes } = await import("../src/remediate.mjs");
      await printUndone(undoGlobalFixes(opts.homeDir), {
        json: opts.json,
        scope: "global ",
        again: "leakmeter fix --undo --global",
      });
      process.exit(0);
    }
    const { undoLastDiet } = await import("../src/applyDiet.mjs");
    await printUndone(undoLastDiet(opts.targetDir), { json: opts.json, again: "leakmeter fix --undo" });
    process.exit(0);
  }

  const { applyFixToProject, buildFixReport, formatFixReport } =
    await import("../src/fix.mjs");

  const { scanProject } = await import("../src/scanner.mjs");
  const { adviseFromLogs } = await import("../src/levers.mjs");
  const scan = scanProject(opts.targetDir, { projectOnly: opts.projectOnly, homeDir: opts.homeDir });
  const { normalizeSessionAgent } = await import("../src/sessionAudit.mjs");
  const report = buildFixReport({
    scan,
    advice: !opts.projectOnly
      ? adviseFromLogs({
          homeDir: opts.homeDir,
          agent: normalizeSessionAgent(opts.agent),
          claudeProjectsDir: opts.claudeProjectsDir,
          codexSessionsDir: opts.codexSessionsDir,
          opencodeDir: opts.opencodeDir,
          parseCacheDir: opts.cacheDir,
          scan,
        })
      : undefined,
    targetDir: opts.targetDir,
    days: opts.days,
    lang: opts.lang === "ko" ? "ko" : "en",
    projectOnly: opts.projectOnly,
    agent: opts.agent,
    mode: opts.mode === "api" || opts.mode === "subscriber" ? opts.mode : undefined,
    includeLowImpact: opts.includeLowImpact,
    cacheDir: opts.cacheDir,
    claudeProjectsDir: opts.claudeProjectsDir,
    codexSessionsDir: opts.codexSessionsDir,
    opencodeDir: opts.opencodeDir,
    homeDir: opts.homeDir,
    recordObservation: Boolean(opts.apply),
  });

  if (opts.plan) {
    const { formatRemediationPlan } = await import("../src/remediate.mjs");
    if (opts.json) {
      await printJson(report.remediationPlan);
    } else {
      process.stdout.write(
        formatRemediationPlan(report.remediationPlan, {
          lang: opts.lang === "ko" ? "ko" : "en",
          color: opts.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
        }),
      );
    }
    process.exit(0);
  }

  if (opts.interactive) {
    const { runInteractiveFix, sanitizeScanSummary } = await import("../src/init.mjs");
    const interactiveResult = await runInteractiveFix({
      ...opts,
      lang: opts.lang === "ko" ? "ko" : "en",
      silent: opts.json,
      plan: report.remediationPlan,
    });
    if (opts.json) {
      await printJson({
            status: interactiveResult.status,
            beforeScan: sanitizeScanSummary(interactiveResult.beforeScan),
            afterScan: sanitizeScanSummary(interactiveResult.afterScan),
            plan: interactiveResult.plan,
            applied: interactiveResult.applied,
            selectedProjectIds: interactiveResult.selectedProjectIds,
            selectedGlobalIds: interactiveResult.selectedGlobalIds,
          });
    }
    process.exit(0);
  }

  const applied = opts.apply
    ? applyFixToProject(opts.targetDir, {
        includeLowImpact: opts.includeLowImpact,
        global: opts.global,
        pruneUnusedSkills: opts.pruneUnusedSkills,
        homeDir: opts.homeDir,
        projectOnly: opts.projectOnly,
        days: opts.days,
        claudeProjectsDir: opts.claudeProjectsDir,
        plan: report.remediationPlan,
      })
    : null;

  if (opts.json) {
    await printJson({ ...report, applied });
    process.exit(0);
  }

  process.stdout.write(
    formatFixReport(report, {
      lang: opts.lang === "ko" ? "ko" : "en",
      color: opts.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
    }),
  );

  if (applied) {
    if (applied.status === "applied") {
      console.log(
        `\nApplied remediation actions: ${applied.actionsApplied?.join(", ") || "done"}` +
          (applied.totalSavedTokens > 0 ? ` (est. -${applied.totalSavedTokens.toLocaleString()}t)` : ""),
      );
      if (applied.movedCount > 0) {
        console.log(
          `  Volatile header fix: ${applied.primaryFile} lines [${applied.movedLineNumbers.join(", ")}] -> ${applied.archiveFile}`,
        );
      }
      if (applied.promotedSkills?.length > 0) {
        console.log(`  Promoted skills: ${applied.promotedSkills.join(", ")}`);
      }
      if (applied.prunedSkills?.length > 0) {
        console.log(`  Moved to .claude/skills.disabled/: ${applied.prunedSkills.join(", ")}`);
      }
      const { formatLinesKept, formatMovedNote } = await import("../src/applyDiet.mjs");
      const kept = formatLinesKept(applied, opts.lang);
      if (kept) console.log(`  ${kept}`);
      const movedNote = formatMovedNote(applied, opts.lang);
      if (movedNote) console.log(`  ${movedNote}`);
      if (applied.backupDir) {
        console.log(
          `  Backup snapshot: ${applied.backupDir} (rollback anytime with \`leakmeter fix --undo\`)`,
        );
      }
      if (applied.globalResult) {
        if (applied.globalResult.movedSkills.length > 0) {
          console.log(`  Moved to ~/.claude/skills.disabled/: ${applied.globalResult.movedSkills.join(", ")}`);
        }
        console.log(
          `  Global snapshot: ${applied.globalResult.backupRecord} (rollback with \`leakmeter fix --undo --global\`)`,
        );
      }
    } else if (applied.status === "noop") {
      if (applied.skippedLowImpactCount > 0) {
        console.log(
          `\nNo high-impact volatile header lines found in ${applied.primaryFile} (${applied.skippedLowImpactCount} date-only low-impact line(s) skipped; pass --include-low-impact to move them).`,
        );
      } else {
        console.log(
          `\nNo safe automated fixes pending for ${applied.primaryFile} (nothing modified).`,
        );
      }
    } else {
      console.log("\nNo CLAUDE.md found to modify (nothing modified).");
    }
  } else {
    console.log(readOnlyNote(opts.lang));
  }
  process.exit(0);
}

async function runSkillsSubcommand(argv) {
  const opts = {
    targetDir: ".",
    days: 14,
    lang: "en",
    json: false,
    showAll: false,
    includeDirectoryCache: false,
    pruneDryRun: false,
    initTemplate: null,
    projectOnly: false,
    color: undefined,
    homeDir: undefined,
    claudeProjectsDir: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--all") opts.showAll = true;
    else if (a === "--include-directory-cache") opts.includeDirectoryCache = true;
    else if (a === "--prune-dry-run") opts.pruneDryRun = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--color") opts.color = true;
    else if (a === "--no-color") opts.color = false;
    else if (a === "--init" && argv[i + 1]) opts.initTemplate = argv[++i];
    else if (a.startsWith("--init=")) opts.initTemplate = a.split("=")[1];
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (!a.startsWith("-")) opts.targetDir = a;
  }

  if (opts.help) {
    console.log(`Usage: leakmeter skills [path] [options]

Options:
  --days <N>                  Behavior log window in days (default: 14)
  --all                       Show all unused assets & matching recommendations
  --include-directory-cache   Also verify against local plugin-directory-cache-v2.json
  --prune-dry-run             Show what --prune-unused-skills would move to skills.disabled/
  --init <template>           Scaffold local skill (context-hygiene | release-check | session-handoff)
  --project-only              Scan only target project configs
  --lang <en|ko>              Output language (default: en)
  --json                      Output sanitized JSON report
  -h, --help                  Show help
`);
    process.exit(0);
  }

  const { analyzeSkills, formatSkillsReport, scaffoldLocalSkill } =
    await import("../src/skills.mjs");

  if (opts.initTemplate) {
    const res = scaffoldLocalSkill(opts.targetDir, opts.initTemplate, { homeDir: opts.homeDir });
    if (opts.json) {
      await printJson(res);
    } else {
      console.log(
        `\nScaffolded local skill (${res.status}): ${res.file} (L1 ~${res.l1Tokens}t)`,
      );
      console.log(`  Backup snapshot: ${res.backupDir} (rollback with \`leakmeter fix --undo\`)\n`);
    }
    process.exit(0);
  }

  const report = analyzeSkills({
    targetDir: opts.targetDir,
    homeDir: opts.homeDir,
    days: opts.days,
    lang: opts.lang === "ko" ? "ko" : "en",
    projectOnly: opts.projectOnly,
    claudeProjectsDir: opts.claudeProjectsDir,
    includeDirectoryCache: opts.includeDirectoryCache,
  });

  if (opts.pruneDryRun) {
    const { findPrunableSkills } = await import("../src/remediate.mjs");
    const path = await import("node:path");
    const os = await import("node:os");
    const targets = findPrunableSkills({
      absRoot: path.resolve(opts.targetDir),
      homeDir: opts.homeDir ?? os.homedir(),
      claudeProjectsDir: opts.claudeProjectsDir,
      projectOnly: opts.projectOnly,
    }).filter((s) => !opts.projectOnly || s.scope === "project");
    if (opts.json) {
      await printJson({
            dryRun: true,
            status: report.ghostAudit?.status,
            wouldDisable: targets.map((s) => ({
              dirName: s.dirName,
              scope: s.scope,
              relPath: s.relPath,
              l1Tokens: s.l1Tokens,
            })),
          });
    } else {
      console.log(`Prune dry-run (30d of logs, 0 files modified):`);
      if (targets.length === 0) {
        console.log("  No skill is safe to call unused (needs months without use, and no mention in settings, hooks, agents or commands).");
      } else {
        for (const s of targets) {
          console.log(`  [would move] ${s.relPath} (${s.l1Tokens}t L1) -> skills.disabled/${s.dirName} · ${s.evidence.en}`);
        }
      }
    }
    process.exit(0);
  }

  if (opts.json) {
    await printJson(report);
  } else {
    process.stdout.write(
      formatSkillsReport(report, {
        lang: opts.lang === "ko" ? "ko" : "en",
        showAll: opts.showAll,
        color: opts.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
      }),
    );
  }
  process.exit(0);
}

async function runDoctorSubcommand(argv) {
  const opts = {
    targetDir: ".",
    installSkill: false,
    project: false,
    json: false,
    lang: "en",
    days: 14,
    projectOnly: false,
    homeDir: undefined,
    claudeProjectsDir: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      if (argv[i + 1]) opts.targetDir = argv[++i];
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--install-skill") opts.installSkill = true;
    else if (a === "--project") opts.project = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--project-only") opts.projectOnly = true;
    else if (a === "--days" && argv[i + 1]) opts.days = parseDaysArg(argv[++i]);
    else if (a.startsWith("--days=")) opts.days = parseDaysArg(a.split("=")[1]);
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--home-dir" && argv[i + 1]) opts.homeDir = argv[++i];
    else if (a === "--claude-projects-dir" && argv[i + 1]) {
      opts.claudeProjectsDir = argv[++i];
    } else if (!a.startsWith("-")) opts.targetDir = a;
  }

  if (opts.help) {
    console.log(`Usage: leakmeter doctor [path] [options]

Options:
  --install-skill   Install /leakmeter-doctor closed-loop skill into ~/.claude/skills/
  --project         With --install-skill, install into project .claude/skills/ instead
  --days <N>        Behavior log window in days for unused-skill detection (default: 14)
  --project-only    Scan only target project configs
  --lang <en|ko>    Output language (default: en)
  --json            Output sanitized JSON
  -h, --help        Show help
`);
    process.exit(0);
  }

  const [{ buildDoctorPrompt, buildRemediationPlan, installDoctorSkill }, { auditSessionsByAgent }] =
    await Promise.all([
      import("../src/remediate.mjs"),
      import("../src/sessionAudit.mjs"),
    ]);

  if (opts.installSkill) {
    const res = installDoctorSkill({
      targetDir: opts.targetDir,
      homeDir: opts.homeDir,
      project: opts.project || opts.projectOnly,
    });
    if (opts.json) {
      await printJson(res);
    } else {
      console.log(`\nLeakmeter doctor skill ${res.status} (${res.scope}): ${res.file}`);
      if (res.backupDir) console.log(`  Backup snapshot: ${res.backupDir}`);
      if (res.backupPath) console.log(`  Backup: ${res.backupPath}`);
      console.log("  Invoke `/leakmeter-doctor` inside Claude Code to run the closed-loop optimization.\n");
    }
    process.exit(0);
  }

  const telemetry =
    auditSessionsByAgent({
      agent: "claude",
      days: opts.days,
      homeDir: opts.homeDir,
      claudeProjectsDir: opts.claudeProjectsDir,
    }).byAgent.claude ?? null;

  const plan = buildRemediationPlan(opts.targetDir, {
    homeDir: opts.homeDir,
    projectOnly: opts.projectOnly,
    telemetry,
    days: opts.days,
  });
  const prompt = buildDoctorPrompt(plan, { lang: opts.lang === "ko" ? "ko" : "en" });
  if (opts.json) {
    await printJson({ plan, prompt });
  } else {
    console.log(`\n${prompt}\n`);
  }
  process.exit(0);
}

async function runReportSubcommand(argv) {
  const opts = {
    agent: "all",
    cwd: undefined,
    days: 7,
    lang: "en",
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
    else if (a === "--lang" && argv[i + 1]) opts.lang = argv[++i];
    else if (a.startsWith("--lang=")) opts.lang = a.split("=")[1];
    else if (a === "--agent" && argv[i + 1]) opts.agent = argv[++i];
    else if (a.startsWith("--agent=")) opts.agent = a.split("=")[1];
    else if (a === "--cwd" && argv[i + 1]) opts.cwd = argv[++i];
    else if (a.startsWith("--cwd=")) opts.cwd = a.slice("--cwd=".length);
    else if (a === "--hide-paths") opts.hidePaths = true;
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
  --hide-paths           Replace project paths with "project 1", "project 2"... for sharing
  --days <N>             Rolling window in days (default: 7)
  --mode <subscriber|api> Override display mode (default: auto from observed rate_limits)
  --opencode-dir <dir>   Override OpenCode data directory
  --lang <en|ko>         Output language (default: en)
  -h, --help             Show help
`);
    process.exit(0);
  }

  const { buildLeakmeterReport, formatLeakmeterReportText } =
    await import("../src/report.mjs");
  const report = buildLeakmeterReport({
    agent: opts.agent,
    cwd: opts.cwd,
    hidePaths: opts.hidePaths,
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
    process.stdout.write(
      formatLeakmeterReportText(report, { lang: opts.lang === "ko" ? "ko" : "en" }),
    );
  }
  process.exit(0);
}

async function runOpenSubcommand(argv) {
  const opts = { targetDir: ".", lang: "en", open: true };
  const values = {
    "--lang": "lang",
    "--home-dir": "homeDir",
    "--cache-dir": "cacheDir",
    "--claude-projects-dir": "claudeProjectsDir",
    "--codex-sessions-dir": "codexSessionsDir",
    "--opencode-dir": "opencodeDir",
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--help") {
      console.log(`Usage: leakmeter open [path] [options]

Shows your savings ranking, unused skills and MCP servers, and config problems in your browser.
The page is a file on your computer. It loads nothing from the internet and sends nothing.

Options:
  --no-open              Only save the page and print where it is
  --lang <en|ko>         Page language (default: en)
  -h, --help             Show help
`);
      process.exit(0);
    }
    if (argv[i] === "--") opts.targetDir = argv[++i] ?? opts.targetDir;
    else if (argv[i] === "--no-open") opts.open = false;
    else if (values[argv[i]]) opts[values[argv[i]]] = argv[++i];
    else opts.targetDir = argv[i];
  }

  const [{ scanProject }, { adviseFromLogs }, { analyzeSkills }, { buildLeakmeterReport }, { openInBrowser, renderPage, savePage }] =
    await Promise.all([
      import("../src/scanner.mjs"),
      import("../src/levers.mjs"),
      import("../src/skills.mjs"),
      import("../src/report.mjs"),
      import("../src/page.mjs"),
    ]);
  const scan = scanProject(opts.targetDir, { homeDir: opts.homeDir });
  const shared = { ...opts, scan, parseCacheDir: opts.cacheDir };
  const file = savePage(
    renderPage({
      scan,
      advice: adviseFromLogs(shared),
      skills: analyzeSkills({ ...shared, days: 30 }),
      report: buildLeakmeterReport(opts),
      lang: opts.lang,
    }),
    opts.cacheDir,
  );
  const opened = opts.open && (await openInBrowser(file));
  const L = (ko, en) => (opts.lang === "ko" ? ko : en);
  console.log(opened ? L("브라우저에서 열었습니다:", "Opened in your browser:") : L("이 파일을 브라우저에서 여세요:", "Open this file in your browser:"));
  console.log(`  ${file}\n`);
  console.log(readOnlyNote(opts.lang));
  process.exit(0);
}

process.on("uncaughtException", (err) => {
  console.error(`leakmeter: ${err?.message ?? err}`);
  process.exit(1);
});

let rawArgs = process.argv.slice(2);
const subcmd = rawArgs[0];
const command = ["init", "statusline", "watch", "fix", "skills", "doctor", "open", "report"].includes(subcmd) ? subcmd : "scan";
// The status line runs on every turn: an option from another version must not blank it.
if (command !== "statusline" || rawArgs.some((a) => a === "--install" || a.startsWith("--install="))) {
  try {
    rawArgs = command === "scan" ? checkArgs(command, rawArgs) : [subcmd, ...checkArgs(command, rawArgs.slice(1))];
  } catch (err) {
    console.error(`leakmeter: ${err.message}`);
    process.exit(2);
  }
}

if (subcmd === "init") {
  await runInitSubcommand(rawArgs.slice(1));
} else if (subcmd === "statusline") {
  await runStatuslineSubcommand(rawArgs.slice(1));
} else if (subcmd === "watch") {
  await runWatchSubcommand(rawArgs.slice(1));
} else if (subcmd === "fix") {
  await runFixSubcommand(rawArgs.slice(1));
} else if (subcmd === "skills") {
  await runSkillsSubcommand(rawArgs.slice(1));
} else if (subcmd === "doctor") {
  await runDoctorSubcommand(rawArgs.slice(1));
} else if (subcmd === "open") {
  await runOpenSubcommand(rawArgs.slice(1));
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

if (opts.hide) (await import("../src/levers.mjs")).hideAdvice(opts.hide, opts.homeDir);

const [{ applyDietToProject, formatLinesKept, formatMovedNote, undoLastDiet }, { scanProject, writeStrictMcpProfiles }] =
  await Promise.all([
    import("../src/applyDiet.mjs"),
    import("../src/scanner.mjs"),
  ]);

if (opts.undo) {
  await printUndone(undoLastDiet(opts.targetDir), { json: opts.json, again: "leakmeter --undo" });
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

if (opts.urlOnly) {
  console.log(result.webUrl);
  process.exit(0);
}

let advice = null;
let formatAdvice;
if (!opts.projectOnly) {
  const levers = await import("../src/levers.mjs");
  formatAdvice = levers.formatAdvice;
  advice = levers.adviseFromLogs({
    homeDir: opts.homeDir,
    agent: opts.sessionAgent,
    claudeProjectsDir: opts.claudeProjectsDir,
    codexSessionsDir: opts.codexSessionsDir,
    opencodeDir: opts.opencodeDir,
    scan: result,
  });
}

if (opts.json) {
  await printJson({
        ...result,
        ...(advice ? { advice } : {}),
        writtenProfiles,
        applied: appliedResult,
      });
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
if (advice) {
  console.log(formatAdvice(advice, { color: tty, lang: opts.lang }));
  if (advice.sessions > 0) {
    console.log(
      `Real startup size: ${c.bold(advice.startupTokens.toLocaleString())} tokens ${c.dim(`(first request, median of ${advice.sessions} session${advice.sessions === 1 ? "" : "s"}). The part from your files:`)}`,
    );
  }
}
console.log(
  `Grade: ${c.bold(result.grade)} (${result.healthScore}/100)  |  Your files and MCP: ${c.bold(result.startupTokens.toLocaleString())} tokens (${result.contextWindowPct}% of ${winLabel})`,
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
  const autoSave = result.autoFixableSavedTokens ?? 0;
  const mcpSave = result.manualMcpSavedTokens ?? 0;
  const globalDocSave = result.globalInstructionSavedTokens ?? 0;
  if (autoSave > 0 && mcpSave > 0) {
    console.log(
      `\n${c.green(`Potential Diet:`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.green(`[-${result.savedPct}%]`)} ${c.dim(`(auto via \`leakmeter fix -i\`: -${autoSave.toLocaleString()}t · manual MCP disable: -${mcpSave.toLocaleString()}t)`)}`,
    );
  } else if (autoSave > 0) {
    console.log(
      `\n${c.green(`Potential Diet:`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.green(`[-${result.savedPct}%]`)} ${c.dim(`(auto via \`leakmeter fix -i\`: -${autoSave.toLocaleString()}t)`)}`,
    );
  } else if (mcpSave > 0) {
    console.log(
      `\n${c.yellow(`Manual Diet (MCP):`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.yellow(`[-${result.savedPct}%]`)} ${c.dim(`(disable unused MCPs via /mcp; 0t auto project fix)`)}`,
    );
  } else if (globalDocSave > 0) {
    console.log(
      `\n${c.yellow(`Manual Diet (global CLAUDE.md):`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.yellow(`[-${result.savedPct}%]`)} ${c.dim(`(0t auto project fix)`)}`,
    );
  } else {
    console.log(
      `\n${c.green(`Potential Diet:`)} ${result.startupTokens.toLocaleString()}t (${result.grade}) -> ${c.bold(result.afterTokens.toLocaleString())}t (${result.afterGrade})  ${c.green(`[-${result.savedPct}%]`)}`,
    );
  }
}

if (appliedResult) {
  console.log(
    `\n${c.green("Applied Diet Safely:")} ${appliedResult.primaryFile} (${appliedResult.beforeTokens}t -> ${appliedResult.afterTokens}t, saved ${appliedResult.savedTokens}t)`,
  );
  const kept = formatLinesKept(appliedResult, opts.lang);
  if (kept) console.log(`  ${kept}`);
  const movedNote = formatMovedNote(appliedResult, opts.lang);
  if (movedNote) console.log(`  ${movedNote}`);
  console.log(`  Backup snapshot: ${appliedResult.backupDir} (rollback anytime with --undo)`);
}

if (result.secrets.length > 0) {
  console.log(`\n${c.red(`SECURITY WARNING: ${result.secrets.length} potential secret(s) detected:`)}`);
  for (const s of result.secrets) {
    console.log(`  ! ${s.fileName}:${s.line} (${s.kind})`);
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
  const { describeFinding } = await import("../src/watch.mjs");
  console.log(`\n${c.bold("Worth fixing in your files:")}`);
  for (const f of result.findings) {
    const tag =
      f.severity === "critical"
        ? c.red("[CRITICAL]")
        : f.severity === "warning"
          ? c.yellow("[WARNING]")
          : c.dim("[INFO]");
    const save = f.saveableTokens > 0 ? c.green(` (-${f.saveableTokens.toLocaleString()}t est.)`) : "";
    const [what, todo] = describeFinding(f, opts.lang);
    console.log(`  ${tag} ${what}${save}\n         ${c.cyan("→")} ${todo}`);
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
      if (a.turnsCount === 0 && (a.statusMessageEn || a.statusMessageKo)) {
        console.log(`  • ${names[id] ?? id}: ${a.statusMessageEn ?? a.statusMessageKo}`);
        continue;
      }
      if (a.turnsCount === 0) continue;
      const mStr = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
      const sStr = a.subagentCacheHitRatePct !== null ? `${a.subagentCacheHitRatePct}%` : "--";
      const missedStr =
        a.missedSavingsUsd !== null
          ? `$${a.missedSavingsUsd.toFixed(2)}${a.unverifiedMissedTokens > 0 ? ` (+${a.unverifiedMissedTokens.toLocaleString()}t unverified)` : ""}`
          : `${(a.missedSavingsTokens ?? 0).toLocaleString()}t (unverified)`;
      console.log(
        `  • ${names[id] ?? id}: Main ${mStr} (n=${a.mainWarmTurns ?? 0}) | Sub ${sStr} (n=${a.subagentWarmTurns ?? 0}) | Missed Savings ${missedStr} | Write Surcharge ${a.writeSurchargeLabelEn ?? a.writeSurchargeLabelKo}`,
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

if (opts.baseUrl) console.log(`\nWeb viewer: ${c.cyan(result.webUrl)}`);
console.log(c.dim("\nNext: `leakmeter fix` for all of it, `leakmeter fix -i` to change settings one by one.\n"));
if (!opts.apply && !opts.strictMcpOut) console.log(readOnlyNote(opts.lang));
