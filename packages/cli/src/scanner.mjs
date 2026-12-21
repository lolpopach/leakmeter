import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchMcpServer } from "./mcpCatalog.mjs";
import { estimateInstructionSavings } from "./remediate.mjs";
import {
  auditClaudeSessions,
  auditSessionsByAgent,
  normalizeSessionAgent,
} from "./sessionAudit.mjs";

export const SYSTEM_BASELINE_TOKENS = 3500;
export const MEMORY_MAX_LINES = 200;
export const MEMORY_MAX_BYTES = 25600;

export const AGENT_PROFILES = {
  "claude-code-tool-search": {
    id: "claude-code-tool-search",
    mcpStartupMultiplier: 0.15,
    defaultWindowTokens: 1000000,
  },
  "claude-code-legacy": {
    id: "claude-code-legacy",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 1000000,
  },
  cursor: {
    id: "cursor",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200000,
  },
  codex: {
    id: "codex",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200000,
  },
  "claude-desktop": {
    id: "claude-desktop",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200000,
  },
};

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "out",
  "dist",
  "build",
  "vendor",
  ".wrangler",
  ".venv",
  "coverage",
  ".leakmeter-backup",
  ".contextdiet-backup",
  "skills.disabled",
  ".disabled",
]);

export const SECRET_PATTERNS = [
  { kind: "Anthropic API Key", regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "Stripe Live Key", regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { kind: "OpenAI API Key", regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: "GitHub Token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { kind: "GitHub Fine-Grained PAT", regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { kind: "Google / Gemini API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "npm Access Token", regex: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  { kind: "AWS Access Key ID", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "Slack Token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  {
    kind: "Private Key Block",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
  },
  {
    kind: "JWT Bearer Token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
];

const BEARER_HEADER_RE = /Authorization\s*:\s*(?:Bearer|Basic)\s+([A-Za-z0-9._+/=-]{16,})/gi;

const INLINE_ENV_ASSIGNMENT =
  /(?:^|\s|["'])([A-Z0-9_]*(?:API_KEY|SECRET_KEY|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_KEY|NPM_TOKEN|_TOKEN|_KEY))["']?\s*[:=]\s*["']?([^\s"'`,;}{]{12,})(["']?)/g;

const IGNORED_ENV_KEY_PREFIX = /^(?:SHA256|SHA512|MD5|HASH|CHECKSUM|PUBLIC)_/i;

const INLINE_PLACEHOLDER_RE =
  /(?:your[_-]|example|fake|demo|sample|placeholder|dummy|changeme|replace[_-]?me|redact|process\.env|\$\{|<[a-z_]+>|x{6,}|0{8,}|123456)/i;

const STRICT_PREFIX_PLACEHOLDER_RE =
  /(?:your[_-]|example|fake|demo|sample|placeholder|dummy|changeme|replace[_-]?me|redact|process\.env|\$\{|<[a-z_]+>|x{6,})/i;

export function maskSecretValue(raw) {
  const trimmed = raw.trim();
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 6)}••••••${trimmed.slice(-4)}`;
}

export function anonymizePath(inputPath, homeDir = os.homedir()) {
  let out = inputPath;
  if (homeDir) {
    out = out.split(homeDir).join("~");
  }
  return out
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~");
}

export function redactSensitiveText(text, homeDir = os.homedir()) {
  return redactSecrets(anonymizePath(text, homeDir));
}

export function redactSecrets(text) {
  let out = text;
  for (const p of SECRET_PATTERNS) {
    out = out.replace(p.regex, (m) =>
      STRICT_PREFIX_PLACEHOLDER_RE.test(m)
        ? m
        : `[REDACTED:${maskSecretValue(m)}]`,
    );
  }
  out = out.replace(BEARER_HEADER_RE, (full, tokenVal) => {
    if (STRICT_PREFIX_PLACEHOLDER_RE.test(tokenVal)) return full;
    return full.replace(tokenVal, `[REDACTED:${maskSecretValue(tokenVal)}]`);
  });
  out = out.replace(
    INLINE_ENV_ASSIGNMENT,
    (full, keyName, val, suffix) => {
      if (
        IGNORED_ENV_KEY_PREFIX.test(keyName) ||
        INLINE_PLACEHOLDER_RE.test(val)
      ) {
        return full;
      }
      const sep = full.includes("=") ? "=" : ": ";
      return `${keyName}${sep}[REDACTED:${maskSecretValue(val)}]${suffix}`;
    },
  );
  return out;
}

export function scanSecrets(text, fileName) {
  return secretHits(text, fileName).map(({ value, ...finding }) => finding);
}

/** Like scanSecrets, but with the raw `value`: for comparing only, never print or store it. */
export function secretHits(text, fileName) {
  const findings = [];
  const seenPerLine = new Set();
  const lines = text.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;
    for (const p of SECRET_PATTERNS) {
      p.regex.lastIndex = 0;
      let m;
      while ((m = p.regex.exec(lineText)) !== null) {
        const val = m[0];
        if (
          p.kind === "OpenAI API Key" &&
          (val.startsWith("sk-ant-") || val.startsWith("sk_live_"))
        ) {
          continue;
        }
        if (STRICT_PREFIX_PLACEHOLDER_RE.test(val)) continue;
        const key = `${lineNum}:${val}`;
        if (seenPerLine.has(key)) continue;
        seenPerLine.add(key);
        findings.push({
          fileName,
          line: lineNum,
          kind: p.kind,
          maskedPreview: maskSecretValue(val),
          value: val,
        });
      }
    }

    BEARER_HEADER_RE.lastIndex = 0;
    let bm;
    while ((bm = BEARER_HEADER_RE.exec(lineText)) !== null) {
      const tokenVal = bm[1] ?? "";
      if (STRICT_PREFIX_PLACEHOLDER_RE.test(tokenVal)) continue;
      const key = `${lineNum}:${tokenVal}`;
      if (seenPerLine.has(key)) continue;
      seenPerLine.add(key);
      findings.push({
        fileName,
        line: lineNum,
        kind: "Bearer Token",
        maskedPreview: maskSecretValue(tokenVal),
        value: tokenVal,
      });
    }

    INLINE_ENV_ASSIGNMENT.lastIndex = 0;
    let em;
    while ((em = INLINE_ENV_ASSIGNMENT.exec(lineText)) !== null) {
      const keyName = em[1]?.replace(/["':=\s]/g, "") ?? "SECRET";
      const val = em[2] ?? "";
      if (IGNORED_ENV_KEY_PREFIX.test(keyName)) continue;
      if (INLINE_PLACEHOLDER_RE.test(val)) continue;
      const key = `${lineNum}:${val}`;
      if (seenPerLine.has(key)) continue;
      seenPerLine.add(key);
      findings.push({
        fileName,
        line: lineNum,
        kind: `Inline ${keyName}`,
        maskedPreview: maskSecretValue(val),
        value: val,
      });
    }
  });

  return findings;
}

/**
 * Calibrated zero-dependency BPE approximation matching cl100k_base within ±8%.
 */
export function estimateTokens(text) {
  if (!text) return 0;

  let tokens = 0;
  const newlines = (text.match(/\r?\n/g) ?? []).length;
  const mergedNewlinePunct = (text.match(/[;,{}:]\r?\n/g) ?? []).length;
  const indentRuns = (text.match(/ {2,}/g) ?? []).reduce(
    (sum, run) => sum + Math.ceil(run.length / 4),
    0,
  );
  tokens +=
    Math.max(0, newlines * 0.76 - mergedNewlinePunct * 0.3) + indentRuns * 0.45;

  const numericSeps = (text.match(/\d[.,]\d/g) ?? []).length;
  tokens += numericSeps * 0.36;

  const inlineCodeSeps = (text.match(/`/g) ?? []).length;
  tokens += inlineCodeSeps * 0.16;

  const body = text.replace(/\r?\n/g, " ");
  const parts =
    body.match(
      /[A-Za-z]+|\d+|[\uAC00-\uD7A3]|[\u3040-\u30FF\u4E00-\u9FFF]|\s?\||\s?[^\s|A-Za-z0-9\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]+/g,
    ) ?? [];

  for (const p of parts) {
    if (p[0] === " ") {
      const sym = p.slice(1);
      if (sym === "|") tokens += 1.0;
      else if (/^(.)\1{2,}$/.test(sym)) tokens += 1.1;
      else tokens += sym.length === 1 ? 0.74 : Math.max(1, sym.length * 0.56);
      continue;
    }
    const code = p.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      tokens += 1.29;
    } else if (
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x4e00 && code <= 0x9fff)
    ) {
      tokens += 1.35;
    } else if (/^[A-Za-z]+$/.test(p)) {
      const caps = (p.slice(1).match(/[A-Z]/g) ?? []).length;
      tokens +=
        (p.length <= 10 ? 0.97 : 1 + (p.length - 8) / 5.2) + caps * 0.23;
    } else if (/^\d+$/.test(p)) {
      tokens += Math.ceil(p.length / 2.7);
    } else if (p === "|") {
      tokens += 1.0;
    } else if (/^(.)\1{2,}$/.test(p)) {
      tokens += 1.1;
    } else {
      tokens += p.length === 1 ? 0.58 : Math.max(1.0, p.length * 0.6);
    }
  }

  return Math.round(tokens);
}

function stripJsonCommentsAndTrailingCommas(input) {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i++;
      } else if (ch === "\n") {
        out += ch;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i++;
      continue;
    }
    out += ch;
  }

  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }
  return cleaned;
}

function classifyFile(filePath, content) {
  const lower = filePath.replace(/\\/g, "/").toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (
    base === ".mcp.json" ||
    base === "mcp.json" ||
    base === "mcp_config.json" ||
    base === "claude_desktop_config.json" ||
    base === ".claude.json" ||
    base === "settings.json" ||
    base === "settings.local.json" ||
    base === "hooks.json" ||
    base.endsWith("-mcp.json")
  ) {
    return "mcp_config";
  }
  if (base === "skill.md" || (lower.includes("/skills/") && base.endsWith(".md"))) {
    return "skill_md";
  }
  if (lower.includes(".claude/rules/") && base.endsWith(".md")) {
    return "claude_rule";
  }
  if (base === ".cursorrules" || base.endsWith(".mdc") || lower.includes(".cursor/rules/")) {
    return "cursor_rules";
  }
  if (base === "memory.md" || base === "note.md" || lower.endsWith("/.claude/note.md")) {
    return "memory_md";
  }
  if (base === "agents.md" || base === "gemini.md" || base === "copilot-instructions.md") {
    return "agents_md";
  }
  if (base === "claude.md" || base.includes("claude.md")) return "claude_md";
  if ((base.endsWith(".json") || base.endsWith(".jsonc")) && /"mcpServers"|"mcp_servers"/i.test(content)) {
    return "mcp_config";
  }
  return "other_config";
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return undefined;
  const info = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const val = kv[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name") info.name = val;
    if (key === "description") info.description = val;
    if (key === "globs") info.globs = val;
    if (key === "paths") info.paths = val;
    if (key === "alwaysApply") info.alwaysApply = val.toLowerCase() === "true";
  }
  return info;
}

const IMPORT_PATH_RE = /(?:^|\s)@([a-zA-Z0-9_./-]+\.(?:md|txt))/g;

export function extractImports(content) {
  const imports = new Set();
  const lines = content.split(/\r?\n/);
  const mask = markdownMask(lines);
  for (const [i, line] of lines.entries()) {
    if (mask[i]) continue;
    IMPORT_PATH_RE.lastIndex = 0;
    let m;
    while ((m = IMPORT_PATH_RE.exec(line)) !== null) {
      if (m[1]) imports.add(m[1].replace(/^\.\//, ""));
    }
  }
  return Array.from(imports);
}

function discoverFiles(targetDir, options = {}) {
  const absTarget = path.resolve(targetDir);
  const homeDir = options.homeDir ?? os.homedir();
  const found = new Map();
  const unresolvedImports = new Set();

  const tryAdd = (absPath, scope) => {
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > 512_000) return null;
      const real = fs.realpathSync(absPath);
      if (found.has(real)) return found.get(real);
      const content = fs.readFileSync(real, "utf8");
      const label =
        scope === "project"
          ? path.relative(absTarget, absPath) || path.basename(absPath)
          : anonymizePath(absPath, homeDir);
      const rec = { label, content, absDir: path.dirname(absPath), scope };
      found.set(real, rec);
      return rec;
    } catch {
      return null;
    }
  };

  for (const rel of [
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".claude/note.md",
    ".claude/MEMORY.md",
    "MEMORY.md",
    "AGENTS.md",
    "GEMINI.md",
    ".mcp.json",
    "mcp.json",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".cursorrules",
    ".github/copilot-instructions.md",
  ]) {
    tryAdd(path.join(absTarget, rel), "project");
  }

  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        const full = path.join(dir, ent.name);
        const rel = path.relative(absTarget, full).replace(/\\/g, "/");
        if (
          ent.name === "CLAUDE.md" ||
          ent.name === "AGENTS.md" ||
          ent.name === "SKILL.md" ||
          ent.name === ".mcp.json" ||
          ent.name.endsWith(".mdc") ||
          rel.includes(".cursor/rules/") ||
          rel.includes(".claude/rules/") ||
          rel.includes(".claude/skills/")
        ) {
          tryAdd(full, "project");
        }
      }
    }
  };
  // Home is not a project: walking it sweeps every agent's skill dirs and nested repos into "startup" cost.
  if (absTarget !== path.resolve(homeDir)) walk(absTarget, 0);

  if (!options.projectOnly) {
    const globalCandidates = [
      path.join(homeDir, ".claude/CLAUDE.md"),
      path.join(homeDir, ".claude/settings.json"),
      path.join(homeDir, ".claude/settings.local.json"),
      path.join(homeDir, ".claude.json"),
      path.join(homeDir, ".cursor/mcp.json"),
      path.join(homeDir, ".gemini/antigravity/mcp_config.json"),
      path.join(
        homeDir,
        "Library/Application Support/Claude/claude_desktop_config.json",
      ),
    ];
    for (const gc of globalCandidates) {
      tryAdd(gc, "global");
    }

    const globalSkillsDir = path.join(homeDir, ".claude", "skills");
    if (fs.existsSync(globalSkillsDir)) {
      try {
        for (const ent of fs.readdirSync(globalSkillsDir, {
          withFileTypes: true,
        })) {
          if (
            !ent.isDirectory() ||
            ent.name.startsWith(".") ||
            ent.name === ".disabled" ||
            ent.name === "skills.disabled"
          ) {
            continue;
          }
          tryAdd(path.join(globalSkillsDir, ent.name, "SKILL.md"), "global");
        }
      } catch {
        // ignore unreadable global skills dir
      }
    }
  }

  // Follow explicit @imports up to 1 hop inside project/global dirs
  for (const rec of Array.from(found.values())) {
    if (rec.label.endsWith(".json") || rec.label.endsWith(".jsonc")) continue;
    for (const imp of extractImports(rec.content)) {
      const candidateAbs = path.resolve(rec.absDir, imp);
      const added = tryAdd(candidateAbs, rec.scope);
      if (!added) {
        const fromRoot = path.resolve(absTarget, imp);
        if (!tryAdd(fromRoot, "project")) {
          unresolvedImports.add(imp);
        }
      }
    }
  }

  return {
    records: Array.from(found.values()),
    unresolvedImports: Array.from(unresolvedImports),
  };
}

const POINTER_RE =
  /(?:@[a-zA-Z0-9_./-]+\.(?:md|txt|json|ya?ml|ts|tsx|js|py)|(?:\bdocs\/|\b\.claude\/)[a-zA-Z0-9_./-]+)/;
const CHANGELOG_HEADING_RE =
  /\b(changelog|change\s*log|history|session\s*log|diary|recent\s*(?:changes|updates)|release\s*notes|progress\s*(?:log|notes|report|history))\b|^\s*(?:updates?|progress|logs?)\s*$|(?:^|\s)(?:변경\s*(?:이력|내역|사항|기록|로그)|(?:작업|개발|세션|진행)\s*(?:로그|일지|이력|기록)|일지|히스토리)/i;
export const WORKFLOW_HEADING_RE =
  /\b(deploy|deployment|release|publish|testing|test\s+guide|workflow|runbook|migration|debug|debugging|ci\/cd|guide|how\s+to|checklist|playbook|procedure)\b|배포|릴리즈|테스트\s*가이드|워크플로|절차|가이드|체크리스트|마이그레이션|디버깅/i;
const BULLET_DATE_LINE_RE =
  /^\s*[-*•]\s*(?:\*\*)?(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\/\d{1,2}\s*[:\-–])/;
// Sections with one of these headings, or with any line that reads like a rule, never leave startup context.
const CORE_HEADING_RE =
  /\b(core|invariants?|security|safety|guardrails?|auth|authentication|rules?|commands?|stack|build|tests?|testing|verify|verification|contract|architecture|constraints?|conventions?|guidelines?|working\s+agreements?|team\s+agreements?|coding\s+standards?|style\s+guide|best\s+practices?|setup|env|environment|decisions?|status|state|gotchas?|warnings?|cautions?|on-demand\s+context)\b|보안|안전|인증|권한|필수|핵심|명령|규칙|원칙|주의|경고|금지|검증|결정|컨벤션|현황|상태|빌드|테스트|이어받기|작업\s*방식|협업\s*규칙/i;
const STRONG_RULE_RE =
  /\b(never|always|must|mustn['’]t|do\s+not|don['’]t|critical|warning)\b|절대|반드시|금지|필수|경고|[가-힣]+지\s*(?:말|마|않)/i;
const RULE_RE =
  /\b(avoid|only|require[ds]?|mandatory|forbidden|prohibited|not\s+allowed|disallowed|cannot|can['’]t|won['’]t|shouldn['’]t|should|shall|ensure|prefer|rather\s+than|instead\s+of|unless|important|caution|secrets?|rls|typecheck|security)\b|(?:^|[-*•]\s+)no\s+[a-z]|\bbefore\s+(?:pushing|committing|merging|touching|deploying)\b|\bask\b[^.\n]{0,40}\bbefore\b|\b(?:keep\s+\w+\s+under|leave\s+[\w./-]+\s+alone|use\s+(?:pnpm|yarn|bun|uv|poetry))\b|주의|중요|해야|만\s*(?:사용|쓴|써|허용)|[가-힣]+지\s*(?:말|마|않)|말\s*것|할\s*것|안\s*(?:됨|된다|돼)|(?:세요|십시오|하라|해라|마라|말라)[.!]?\s*$/i;
const PAIRED_MARKER_RE = /<!--\s*[\w.-]+:(start|end)\b/gi;
const REF_LINK_DEF_RE = /^\s*\[[^\]^\s][^\]]*\]:\s+\S+/;
const IMPORT_LINE_RE = /(?:^|\s)@[~\w.][\w./~-]*/;
export const VOLATILE_CACHE_BREAKER_RE =
  /^(?:updated|last[_\s-]?updated|date|timestamp|git[_\s-]?branch|current[_\s-]?time)\s*[:=]/i;
export const DATE_ONLY_VALUE_RE =
  /^(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|20\d{2}[-/.]\d{1,2}|20\d{2}년\s*\d{1,2}월(?:\s*\d{1,2}일)?|\d{1,2}[-/.]\d{1,2}[-/.]20\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+20\d{2})$/i;
const ALWAYS_HIGH_IMPACT_KEYS = new Set([
  "timestamp",
  "git_branch",
  "git-branch",
  "git branch",
  "current_time",
  "current-time",
  "current time",
]);

/** "high" | "low", or null when the value is not metadata but a sentence such as "Date: always store UTC". */
function classifyVolatileImpact(rawKey, rawValue) {
  const cleaned = String(rawValue ?? "")
    .trim()
    .replace(/\s+#.*$/, "")
    .replace(/^["'`]|["'`]$/g, "")
    .trim();
  if (DATE_ONLY_VALUE_RE.test(cleaned)) {
    return ALWAYS_HIGH_IMPACT_KEYS.has(rawKey.toLowerCase()) ? "high" : "low";
  }
  const words = cleaned.split(/\s+/).length;
  const looksDynamic =
    /\b\d{1,2}:\d{2}(?::\d{2})?\b|T\d{2}:\d{2}|\b\d{9,13}\b|\$\(|\$\{|^`|%Y|%H|%M|now\(\)/i.test(cleaned);
  if (looksDynamic) return words <= 6 && !STRONG_RULE_RE.test(cleaned) ? "high" : null;
  // A bare branch name.
  if (/branch/i.test(rawKey) && words === 1 && /^[\w./-]+$/.test(cleaned)) return "high";
  return null;
}

/**
 * Find volatile cache-breaker lines in the top `headLimit` lines (default 35).
 * Returns ONLY line numbers, matched key names, ruleId, and impact ("high" | "low") — never raw line contents.
 * Date-only values (e.g. `updated: 2026-12-18`) are classified as "low" impact (daily change vs 1h main TTL).
 */
export function findVolatileCacheBreakerLines(content, headLimit = 35) {
  if (!content || typeof content !== "string") return [];
  const lines = content.split(/\r?\n/).slice(0, headLimit);
  const mask = markdownMask(lines);
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (mask[i] === "fence" || mask[i] === "other" || trimmed.startsWith("<!--")) continue;
    const m = trimmed.match(
      /^(updated|last[_\s-]?updated|date|timestamp|git[_\s-]?branch|current[_\s-]?time)\s*[:=]\s*(.*)$/i,
    );
    const impact = m ? classifyVolatileImpact(m[1], m[2]) : null;
    if (impact) {
      matches.push({
        line: i + 1,
        key: m[1].toLowerCase(),
        ruleId: "PROMPT_CACHE_BREAKER",
        impact,
        movable: mask[i] !== "frontmatter", // other tools read frontmatter
      });
    }
  }
  return matches;
}

/** Strips CommonMark inline code spans (single or multi-backtick) on one line. */
function stripInlineCode(line) {
  let out = "";
  for (let i = 0; i < line.length; ) {
    if (line[i] === "`") {
      let len = 0;
      while (line[i + len] === "`") len++;
      const ticks = "`".repeat(len);
      let end = i + len;
      let found = -1;
      while (end < line.length) {
        const idx = line.indexOf(ticks, end);
        if (idx < 0) break;
        if (line[idx - 1] !== "`" && line[idx + len] !== "`") {
          found = idx;
          break;
        }
        end = idx + 1;
      }
      if (found >= 0) {
        i = found + len;
        continue;
      }
      out += ticks;
      i += len;
    } else {
      out += line[i++];
    }
  }
  return out;
}

/** For each line: "fence", "frontmatter", "other" (HTML comment) or null. A "#" there is no heading. */
export function markdownMask(lines) {
  const mask = new Array(lines.length).fill(null);
  let i = 0;
  if (lines[0]?.replace(/^\uFEFF/, "").trimEnd() === "---") {
    const end = lines.findIndex((l, n) => n > 0 && l.trimEnd() === "---");
    if (end > 0) for (; i <= end; i++) mask[i] = "frontmatter";
  }
  let fence = null;
  let inComment = false;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (inComment) {
      mask[i] = "other";
      if (line.includes("-->")) inComment = false;
      continue;
    }
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      mask[i] = "fence";
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
      continue;
    }
    if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = m[1];
      mask[i] = "fence";
      continue;
    }
    const stripped = stripInlineCode(line);
    const open = stripped.lastIndexOf("<!--");
    if (open >= 0 && !stripped.includes("-->", open)) {
      inComment = true;
      if (open === 0) mask[i] = "other";
    }
  }
  return mask;
}

/** Sections including their text. Never put the result into a report: it holds file contents. */
export function sectionsWithText(content, fileName) {
  const lines = content.split(/\r?\n/);
  const mask = markdownMask(lines);
  const sections = [];
  let heading = "(Preamble)";
  let level = 0;
  let start = 0;
  let h1Core = false;
  let h2Protected = false;
  let openMarkers = 0;

  const push = (end) => {
    const own = lines.slice(start, end);
    if (!own.some((l) => l.trim().length > 0)) return;
    const text = own.join("\n");
    let fenceLen = 0;
    let maxFence = 0;
    const prose = [];
    let hasPairedMarker = openMarkers > 0;
    own.forEach((l, i) => {
      if (mask[start + i] === "fence") maxFence = Math.max(maxFence, ++fenceLen);
      else {
        fenceLen = 0;
        prose.push(l);
        PAIRED_MARKER_RE.lastIndex = 0;
        let mm;
        while ((mm = PAIRED_MARKER_RE.exec(l)) !== null) {
          hasPairedMarker = true;
          if (mm[1].toLowerCase() === "start") openMarkers++;
          else openMarkers = Math.max(0, openMarkers - 1);
        }
      }
    });
    const looksLikeChangelog =
      CHANGELOG_HEADING_RE.test(heading) ||
      prose.filter((l) => BULLET_DATE_LINE_RE.test(l)).length >= 3;
    const isCoreHeading = CORE_HEADING_RE.test(heading);
    const h1Applies = h1Core && !looksLikeChangelog && !WORKFLOW_HEADING_RE.test(heading);
    const inheritedCore =
      (level === 2 && h1Applies) || (level === 3 && (h2Protected || h1Applies));
    const isProtectedCore =
      level === 0 ||
      isCoreHeading ||
      inheritedCore ||
      hasPairedMarker ||
      // Even in a code block: with an unclosed fence, readers disagree on where the code ends.
      own.some((l) => /^\s*@\S+\.(?:md|txt)\b/.test(l)) ||
      prose.some(
        (l) =>
          IMPORT_LINE_RE.test(l) || // moving an @import would unload what it imports
          REF_LINK_DEF_RE.test(l) || // reference link definitions may be used by kept sections
          STRONG_RULE_RE.test(l) ||
          RULE_RE.test(l),
      );
    sections.push({
      fileName,
      heading: redactSecrets(heading),
      level,
      start,
      tokens: estimateTokens(text),
      lines: own.length,
      hasLargeCodeBlock: maxFence > 22, // 20 lines plus the two fence lines
      looksLikeChangelog,
      isProtectedCore,
      text,
    });
    if (level === 1) {
      h1Core = isCoreHeading;
      h2Protected = false;
    } else if (level === 2) {
      h2Protected = isProtectedCore;
    }
  };

  lines.forEach((line, i) => {
    const m = mask[i] ? null : line.match(/^(#{1,3})\s+(.+)$/);
    if (!m) return;
    push(i);
    heading = m[2].trim();
    level = m[1].length;
    start = i;
  });
  push(lines.length);
  return sections;
}

export function parseSections(content, fileName) {
  return sectionsWithText(content, fileName).map(({ text, start, ...meta }) => meta);
}

const SECRET_NAME_RE =
  /key|token|secret|pass|pwd|(?:^|[_-])pw(?:$|[_-])|auth|cred|cookie|session|dsn|ur[il]|webhook|private|bearer|sign|(?:^|[_-])pat(?:$|[_-])|jwt|cert/i;
const HEADER_FLAG_RE = /^(?:-H|--header|-u|--user|-p|-k|-t)$/i;

/** Scrubs opaque secret tokens embedded in URL path segments (e.g. /mcp/s/<token>/mcp). */
function scrubUrlPathTokens(v) {
  return v.replace(/(https?:\/\/[^\s"'`<>]+)/gi, (url) =>
    url
      .replace(
        /(\/(?:s|t|token|key|secret|auth|api[-_]?key|hook|webhook)\/)([A-Za-z0-9._~-]{16,})(?=\/|$|[?#])/gi,
        "$1[REDACTED]",
      )
      .replace(/(\/)([A-Za-z0-9_-]{24,})(?=\/|$|[?#])/g, (m, slash, seg) =>
        /[A-Z]/.test(seg) && /[a-z]/.test(seg) && /\d/.test(seg) ? `${slash}[REDACTED]` : m,
      ),
  );
}

/** Copy of a server config that can be printed or written into a project: no secret values. */
function shareableMcpConfig(raw) {
  const text = (v) =>
    scrubUrlPathTokens(
      redactSecrets(v)
        .replace(/(:\/\/)[^/\s@]+@/g, "$1[REDACTED]@")
        .replace(/([?&][^=&\s]*=)[^&\s]+/g, "$1[REDACTED]"),
    );
  const isSensitiveValue = (name, v) =>
    typeof v === "string" &&
    !v.includes("${") &&
    (SECRET_NAME_RE.test(name) || scanSecrets(v, "mcp").length > 0 || /:\/\/[^/\s@]+@/.test(v));
  const visit = (value, parent) => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) {
      return value.map((item, i) => {
        const flag = String(value[i - 1] ?? "");
        if (typeof item !== "string") return visit(item);
        if (/^--?/.test(flag) && !flag.includes("=") && !item.startsWith("-")) {
          if (SECRET_NAME_RE.test(flag) || (HEADER_FLAG_RE.test(flag) && !item.includes("${"))) {
            return "[REDACTED]";
          }
        }
        const eq = item.match(/^([^=\s]+)=(.+)$/s);
        if (eq && isSensitiveValue(eq[1], eq[2])) return `${eq[1]}=[REDACTED]`;
        const hdr = item.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.+)$/s);
        if (hdr && !hdr[2].includes("${") && (SECRET_NAME_RE.test(hdr[1]) || scanSecrets(item, "mcp").length > 0)) {
          return "[REDACTED]";
        }
        return text(item);
      });
    }
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        if (parent === "headers" || parent === "http_headers") {
          if (typeof v === "string" && !v.includes("${")) return [k, "[REDACTED]"];
          return [k, visit(v, k)];
        }
        if (parent === "env") {
          return isSensitiveValue(k, v)
            ? [k, `\${${k.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}}`]
            : [k, visit(v, k)];
        }
        return [k, visit(v, k)];
      }),
    );
  };
  return visit(raw);
}

function parseMcpServers(content, fileName, homeDir) {
  try {
    let parsed;
    try {
      parsed = JSON.parse(content); // fast path: ~/.claude.json is plain JSON and often 200KB+
    } catch {
      parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(content));
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const maps = [];
    for (const key of ["mcpServers", "mcp_servers", "servers"]) {
      if (parsed[key] && typeof parsed[key] === "object" && !Array.isArray(parsed[key])) {
        maps.push({ scope: "global", servers: parsed[key] });
      }
    }
    if (parsed.mcp?.servers && typeof parsed.mcp.servers === "object") {
      maps.push({ scope: "mcp", servers: parsed.mcp.servers });
    }
    if (parsed.projects && typeof parsed.projects === "object") {
      for (const [projPath, projVal] of Object.entries(parsed.projects)) {
        if (projVal?.mcpServers && typeof projVal.mcpServers === "object") {
          maps.push({
            scope: anonymizePath(projPath, homeDir),
            servers: projVal.mcpServers,
          });
        }
      }
    }

    const out = [];
    for (const { scope, servers } of maps) {
      for (const [key, raw] of Object.entries(servers)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.disabled === true) {
          continue;
        }
        const match = matchMcpServer(key, raw);
        out.push({
          id: `mcp-${fileName}-${key}`.replace(/[^a-zA-Z0-9_-]/g, "_"),
          name: scope === "global" || scope === "mcp" ? key : `${key} (${scope})`,
          cleanKey: key,
          fileName,
          ...match,
          rawConfig: shareableMcpConfig(raw),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function computeFileLoadProfile(kind, name, content, tokens, lines, frontmatter) {
  const lower = name.toLowerCase();
  if (kind === "skill_md") {
    const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
    const startupTokens = fmMatch
      ? estimateTokens(fmMatch[0])
      : Math.min(80, tokens);
    return {
      loadMode: "frontmatter_only",
      startupTokens,
      onDemandTokens: Math.max(0, tokens - startupTokens),
      truncatedLines: 0,
    };
  }
  if (kind === "cursor_rules") {
    const isAlways =
      lower.endsWith(".cursorrules") || frontmatter?.alwaysApply === true;
    return isAlways
      ? { loadMode: "always", startupTokens: tokens, onDemandTokens: 0, truncatedLines: 0 }
      : { loadMode: "on_demand", startupTokens: 0, onDemandTokens: tokens, truncatedLines: 0 };
  }
  if (kind === "claude_rule") {
    const scoped = Boolean(frontmatter?.globs || frontmatter?.paths);
    return scoped
      ? { loadMode: "on_demand", startupTokens: 0, onDemandTokens: tokens, truncatedLines: 0 }
      : { loadMode: "always", startupTokens: tokens, onDemandTokens: 0, truncatedLines: 0 };
  }
  if (kind === "memory_md") {
    const rawLines = content.split(/\r?\n/);
    const activeLines = [];
    let activeBytes = 0;
    let truncatedLines = 0;
    for (let i = 0; i < rawLines.length; i++) {
      const lb = Buffer.byteLength(`${rawLines[i]}\n`, "utf8");
      if (i < MEMORY_MAX_LINES && activeBytes + lb <= MEMORY_MAX_BYTES) {
        activeLines.push(rawLines[i]);
        activeBytes += lb;
      } else {
        truncatedLines = rawLines.length - i;
        break;
      }
    }
    const startupTokens =
      truncatedLines > 0 ? estimateTokens(activeLines.join("\n")) : tokens;
    return {
      loadMode: "always",
      startupTokens,
      onDemandTokens: 0,
      truncatedLines: Math.max(0, truncatedLines),
    };
  }
  return {
    loadMode: "always",
    startupTokens: tokens,
    onDemandTokens: 0,
    truncatedLines: 0,
  };
}

function computeScoreAndGrade(userTokens, findings) {
  let base;
  if (userTokens <= 2500) base = 98 - Math.round((userTokens / 2500) * 4);
  else if (userTokens <= 6500) base = 93 - Math.round(((userTokens - 2500) / 4000) * 11);
  else if (userTokens <= 14000) base = 81 - Math.round(((userTokens - 6500) / 7500) * 14);
  else if (userTokens <= 24000) base = 66 - Math.round(((userTokens - 14000) / 10000) * 17);
  else if (userTokens <= 38000) base = 48 - Math.round(((userTokens - 24000) / 14000) * 18);
  else base = Math.max(5, 29 - Math.round(((userTokens - 38000) / 25000) * 24));

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const hasProjectSecret = findings.some(
    (f) => f.ruleId === "SECRET_EXPOSURE_RISK" && f.severity === "critical",
  );
  const hasLocalOnlySecret = findings.some(
    (f) => f.ruleId === "SECRET_EXPOSURE_RISK" && f.severity !== "critical",
  );
  const healthScore = Math.max(
    0,
    Math.min(
      100,
      base -
        (criticals * 6 +
          warnings * 2 +
          (hasProjectSecret ? 12 : hasLocalOnlySecret ? 4 : 0)),
    ),
  );

  let grade;
  if (userTokens <= 2500 && criticals === 0 && warnings === 0) grade = "S";
  else if (userTokens <= 6500 && criticals === 0) grade = "A";
  else if (userTokens <= 14000 && criticals <= 1) grade = "B";
  else if (userTokens <= 24000) grade = "C";
  else if (userTokens <= 38000) grade = "D";
  else grade = "F";

  const order = ["S", "A", "B", "C", "D", "F"];
  if (criticals >= 3 && order.indexOf(grade) < order.indexOf("D")) grade = "D";
  if (hasProjectSecret && order.indexOf(grade) < order.indexOf("C")) grade = "C";
  return { healthScore, grade };
}

function encodeBase64Url(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

// Neutral viewer base URL constant — empty by default so CLI emits local #report=... only.
// Replace with a neutral custom domain or GitHub Pages URL when available.
export const DEFAULT_WEB_VIEWER_URL = "";

export function scanProject(targetDir = ".", options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const includeSystemBaseline = options.includeSystemBaseline ?? true;
  const targetAgent = AGENT_PROFILES[options.agent]
    ? options.agent
    : "claude-code-tool-search";
  const agentProfile = AGENT_PROFILES[targetAgent];
  const baseUrl = String(options.baseUrl ?? DEFAULT_WEB_VIEWER_URL)
    .trim()
    .replace(/\/$/, "");

  const { records: rawFiles, unresolvedImports } = discoverFiles(targetDir, {
    projectOnly: Boolean(options.projectOnly),
    homeDir,
  });

  const files = [];
  const mcpServers = [];
  const secrets = [];

  for (const rf of rawFiles) {
    const kind = classifyFile(rf.label, rf.content);
    secrets.push(
      ...scanSecrets(rf.content, rf.label).map((s) => ({
        ...s,
        scope: rf.scope ?? "project",
      })),
    );

    if (kind === "mcp_config") {
      const srvs = parseMcpServers(rf.content, rf.label, homeDir);
      mcpServers.push(...srvs.map((m) => ({ ...m, scope: rf.scope ?? "project" })));
      files.push({
        name: rf.label,
        scope: rf.scope ?? "project",
        kind,
        loadMode: "mcp_config",
        tokens: 0,
        startupTokens: 0,
        onDemandTokens: 0,
        lines: rf.content.split(/\r?\n/).length,
        bytes: Buffer.byteLength(rf.content, "utf8"),
        truncatedLines: 0,
        sections: [],
        hasModularPointers: false,
      });
    } else {
      const frontmatter = parseFrontmatter(rf.content);
      const sections = parseSections(rf.content, rf.label);
      const tokens = estimateTokens(rf.content);
      const lines = rf.content.split(/\r?\n/).length;
      const bytes = Buffer.byteLength(rf.content, "utf8");
      const load = computeFileLoadProfile(
        kind,
        rf.label,
        rf.content,
        tokens,
        lines,
        frontmatter,
      );
      files.push({
        name: rf.label,
        scope: rf.scope ?? "project",
        kind,
        loadMode: load.loadMode,
        tokens,
        startupTokens: load.startupTokens,
        onDemandTokens: load.onDemandTokens,
        lines,
        bytes,
        truncatedLines: load.truncatedLines,
        sections,
        hasModularPointers: POINTER_RE.test(rf.content),
        content: rf.content,
      });
    }
  }

  const instructionTokens = files
    .filter((f) => f.kind !== "mcp_config")
    .reduce((s, f) => s + f.startupTokens, 0);
  const onDemandTokens = files
    .filter((f) => f.kind !== "mcp_config")
    .reduce((s, f) => s + f.onDemandTokens, 0);
  const fullMcpTokens = mcpServers.reduce((s, m) => s + m.estimatedTokens, 0);
  const mcpTokens = Math.round(fullMcpTokens * agentProfile.mcpStartupMultiplier);
  const systemBaselineTokens = includeSystemBaseline ? SYSTEM_BASELINE_TOKENS : 0;
  const userTokens = instructionTokens + mcpTokens;
  const startupTokens = userTokens + systemBaselineTokens;

  // Evaluate 12 diagnostic rules matching web engine
  const findings = [];
  if (mcpTokens > 12000) {
    findings.push({
      ruleId: "MCP_TOKEN_OVERLOAD",
      severity: mcpTokens > 25000 ? "critical" : "warning",
      saveableTokens: Math.round(
        mcpServers
          .filter((m) => m.recommendedProfile !== "coding")
          .reduce((s, m) => s + m.estimatedTokens, 0) *
          agentProfile.mcpStartupMultiplier,
      ),
      affected: mcpServers
        .slice(0, 4)
        .map((m) => `${m.name} (~${m.estimatedTokens}t full)`),
    });
  } else if (
    targetAgent === "claude-code-tool-search" &&
    fullMcpTokens > 30000
  ) {
    findings.push({
      ruleId: "MCP_TOKEN_OVERLOAD",
      severity: "info",
      saveableTokens: 0,
      affected: mcpServers
        .slice(0, 4)
        .map((m) => `${m.name} (~${m.estimatedTokens}t full)`),
    });
  }

  if (mcpServers.length > 5) {
    findings.push({
      ruleId: "MCP_SERVER_COUNT",
      severity:
        targetAgent === "claude-code-tool-search"
          ? "info"
          : mcpServers.length > 10
            ? "critical"
            : "warning",
      saveableTokens: 0,
      affected: mcpServers.map((m) => m.name),
    });
  }

  const heavyMcps = mcpServers.filter((m) => m.estimatedTokens >= 5000);
  if (heavyMcps.length > 0) {
    findings.push({
      ruleId: "MCP_HEAVY_OUTLIER",
      severity:
        targetAgent === "claude-code-tool-search"
          ? "info"
          : heavyMcps.some((m) => m.estimatedTokens >= 12000)
            ? "critical"
            : "warning",
      saveableTokens:
        mcpTokens > 12000
          ? 0
          : Math.round(
              heavyMcps.reduce((s, m) => s + m.estimatedTokens, 0) *
                agentProfile.mcpStartupMultiplier,
            ),
      affected: heavyMcps.map((m) => `${m.name} (~${m.estimatedTokens}t full)`),
    });
  }

  const bloatedMains = files.filter(
    (f) =>
      (f.kind === "claude_md" ||
        f.kind === "agents_md" ||
        f.kind === "memory_md" ||
        (f.kind === "claude_rule" && f.loadMode === "always")) &&
      (f.lines > 100 || f.startupTokens > 1500),
  );
  if (bloatedMains.length > 0) {
    findings.push({
      ruleId: "CLAUDE_MD_BLOAT",
      severity: bloatedMains.some(
        (f) => f.lines > 250 || f.startupTokens > 3000,
      )
        ? "critical"
        : "warning",
      saveableTokens: bloatedMains.reduce(
        (s, f) => s + Math.max(0, f.startupTokens - 900),
        0,
      ),
      affected: bloatedMains.map((f) => f.name),
    });
  }

  const alwaysFiles = files.filter(
    (f) => f.kind !== "mcp_config" && f.loadMode === "always",
  );

  const logSecs = alwaysFiles.flatMap((f) =>
    f.sections.filter((s) => s.looksLikeChangelog),
  );
  if (logSecs.length > 0) {
    const lt = logSecs.reduce((s, x) => s + x.tokens, 0);
    findings.push({
      ruleId: "APPEND_ONLY_LOG_DRIFT",
      severity: lt > 1200 ? "critical" : "warning",
      saveableTokens: Math.max(0, lt - logSecs.length * 25),
      affected: logSecs.map((x) => `${x.fileName} > ${x.heading}`),
    });
  }

  const verboseSecs = alwaysFiles.flatMap((f) =>
    f.sections.filter((s) => s.hasLargeCodeBlock && !s.looksLikeChangelog),
  );
  if (verboseSecs.length > 0) {
    const vt = verboseSecs.reduce((s, x) => s + Math.round(x.tokens * 0.65), 0);
    findings.push({
      ruleId: "VERBOSE_EXAMPLES_INLINE",
      severity: vt > 1000 ? "warning" : "info",
      saveableTokens: Math.max(0, vt - verboseSecs.length * 25),
      affected: verboseSecs.map((x) => `${x.fileName} > ${x.heading}`),
    });
  }

  const dupCandidates = [];
  for (const f of alwaysFiles.filter((x) => typeof x.content === "string")) {
    let inFence = false;
    for (const line of f.content.split(/\r?\n/)) {
      if (/^(?:```|~~~)/.test(line.trim())) {
        inFence = !inFence;
        continue;
      }
      if (inFence || /^#{1,6}\s/.test(line.trim())) continue;
      const norm = line
        .trim()
        .replace(/^[-*•]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/[`*_]/g, "")
        .replace(/\s+/g, " ")
        .toLowerCase();
      if (norm.length < 24) continue;
      const words = new Set(
        norm
          .split(/\s+/)
          .map((w) => w.replace(/[^a-z0-9가-힣_-]/g, ""))
          .filter((w) => w.length >= 2),
      );
      dupCandidates.push({
        file: f.name,
        raw: line.trim(),
        norm,
        tokens: estimateTokens(line),
        words,
      });
    }
  }
  const dupIds = new Set();
  const dupAffected = [];
  let dupTokens = 0;
  for (let i = 0; i < dupCandidates.length; i++) {
    if (dupIds.has(i)) continue;
    for (let j = i + 1; j < dupCandidates.length; j++) {
      if (dupIds.has(j)) continue;
      const a = dupCandidates[i];
      const b = dupCandidates[j];
      let sim = 0;
      if (a.norm === b.norm) sim = 1;
      else if (a.words.size > 0 && b.words.size > 0) {
        let inter = 0;
        for (const w of a.words) if (b.words.has(w)) inter++;
        sim = inter / (a.words.size + b.words.size - inter);
      }
      if (sim >= 0.72) {
        dupIds.add(j);
        dupTokens += b.tokens;
        if (dupAffected.length < 5) dupAffected.push(`${b.file}: "${redactSecrets(b.raw).slice(0, 44)}"`);
      }
    }
  }
  if (dupIds.size > 0) {
    findings.push({
      ruleId: "DUPLICATE_RULES",
      severity: dupIds.size >= 4 ? "warning" : "info",
      saveableTokens: dupTokens,
      affected: dupAffected,
    });
  }

  const heavySkills = files.filter(
    (f) => f.kind === "skill_md" && f.onDemandTokens > 2500,
  );
  const alwaysCursorRules = files.filter(
    (f) => f.kind === "cursor_rules" && f.loadMode === "always",
  );
  const alwaysCursorTokens = alwaysCursorRules.reduce(
    (s, f) => s + f.startupTokens,
    0,
  );
  if (
    heavySkills.length > 0 ||
    alwaysCursorRules.length > 3 ||
    alwaysCursorTokens > 2000
  ) {
    const startupSave = Math.max(0, alwaysCursorTokens - 900);
    findings.push({
      ruleId: "SKILL_ALWAYS_LOADED",
      severity: startupSave > 2000 ? "warning" : "info",
      saveableTokens: startupSave,
      affected: [
        ...heavySkills.map(
          (f) => `${f.name} (L1: ${f.startupTokens}t / L2: ${f.onDemandTokens}t)`,
        ),
        ...alwaysCursorRules.map((f) => `${f.name} (alwaysApply)`),
      ],
    });
  }

  if (secrets.length > 0) {
    const projectSecrets = secrets.filter((s) => s.scope !== "global");
    const globalSecrets = secrets.filter((s) => s.scope === "global");
    const scope =
      projectSecrets.length > 0 && globalSecrets.length > 0
        ? "mixed"
        : projectSecrets.length > 0
          ? "project"
          : "global";
    const severity = projectSecrets.length > 0 ? "critical" : "warning";
    findings.push({
      ruleId: "SECRET_EXPOSURE_RISK",
      severity,
      scope,
      saveableTokens: 0,
      affected: secrets
        .slice(0, 6)
        .map((s) => `${s.fileName}:${s.line} (${s.maskedPreview})`),
    });
  }

  const unmodularMains = files.filter(
    (f) =>
      (f.kind === "claude_md" || f.kind === "agents_md") &&
      f.startupTokens > 1200 &&
      !f.hasModularPointers,
  );
  if (unmodularMains.length > 0) {
    findings.push({
      ruleId: "MISSING_MODULAR_POINTERS",
      severity: unmodularMains.some((f) => f.startupTokens > 2200)
        ? "warning"
        : "info",
      saveableTokens: 0,
      affected: unmodularMains.map((f) => f.name),
    });
  }

  // Rule 11: PROMPT_CACHE_BREAKER
  const prefixBreakers = [];
  let hasHighImpactBreaker = false;
  for (const f of alwaysFiles) {
    const volatileMatches = findVolatileCacheBreakerLines(f.content ?? "", 35);
    const hasHighVolatile = volatileMatches.some((m) => m.impact === "high");
    const hasLowVolatile = volatileMatches.some((m) => m.impact === "low");
    const hasLogsInMain =
      (f.kind === "claude_md" || f.kind === "agents_md") &&
      f.sections.some((s) => s.looksLikeChangelog);
    if (hasHighVolatile || hasLogsInMain) {
      hasHighImpactBreaker = true;
      prefixBreakers.push(
        hasHighVolatile
          ? `${f.name} (dynamic/timestamp metadata in top 35 lines)`
          : `${f.name} (changelog mutates prefix)`,
      );
    } else if (hasLowVolatile) {
      prefixBreakers.push(`${f.name} (date-only metadata, low impact)`);
    }
  }
  if (prefixBreakers.length > 0) {
    findings.push({
      ruleId: "PROMPT_CACHE_BREAKER",
      severity: hasHighImpactBreaker ? "warning" : "info",
      saveableTokens: 0,
      affected: prefixBreakers,
    });
  }

  // Rule 12: MEMORY_TRUNCATION_RISK
  const truncatedMemories = files.filter(
    (f) => f.kind === "memory_md" && f.truncatedLines > 0,
  );
  if (truncatedMemories.length > 0) {
    const w = truncatedMemories[0];
    findings.push({
      ruleId: "MEMORY_TRUNCATION_RISK",
      severity: w.lines > 280 || w.bytes > 32000 ? "critical" : "warning",
      saveableTokens: 0,
      affected: truncatedMemories.map(
        (m) => `${m.name} (${m.lines} lines, ${m.truncatedLines} dropped)`,
      ),
    });
  }

  const { healthScore, grade } = computeScoreAndGrade(userTokens, findings);

  // Recommended slim projection (preserving isProtectedCore!)
  const keptMcps = mcpServers.filter(
    (m) => m.recommendedProfile === "coding" && m.estimatedTokens < 4000,
  );
  const afterMcpTokens = Math.round(
    keptMcps.reduce((s, m) => s + m.estimatedTokens, 0) *
      agentProfile.mcpStartupMultiplier,
  );
  // For project files, exactly what `leakmeter fix --apply` would move.
  const projectSavings = estimateInstructionSavings(targetDir, homeDir);
  const calcFileOffloadSaved = (f) => {
    if (f.loadMode !== "always") return 0;
    if (f.scope === "project") return Math.min(f.startupTokens, projectSavings.get(f.name) ?? 0);
    const kept = f.sections.filter(
      (s) =>
        s.isProtectedCore ||
        (!s.looksLikeChangelog && !s.hasLargeCodeBlock && s.tokens < 500),
    );
    const offloaded = f.sections.length - kept.length;
    const afterF = Math.min(
      f.startupTokens,
      kept.reduce((a, b) => a + b.tokens, 0) + offloaded * 25,
    );
    return Math.max(0, f.startupTokens - afterF);
  };
  const afterInstructionTokens = files
    .filter((f) => f.kind !== "mcp_config")
    .reduce((sum, f) => sum + (f.startupTokens - calcFileOffloadSaved(f)), 0);
  const autoFixableSavedTokens = files
    .filter(
      (f) =>
        f.kind !== "mcp_config" &&
        f.scope === "project" &&
        f.loadMode === "always",
    )
    .reduce((sum, f) => sum + calcFileOffloadSaved(f), 0);
  const globalInstructionSavedTokens = files
    .filter(
      (f) =>
        f.kind !== "mcp_config" &&
        f.scope === "global" &&
        f.loadMode === "always",
    )
    .reduce((sum, f) => sum + calcFileOffloadSaved(f), 0);
  const manualMcpSavedTokens = Math.max(0, mcpTokens - afterMcpTokens);

  const afterTokens =
    afterInstructionTokens + afterMcpTokens + systemBaselineTokens;
  const afterInfo = computeScoreAndGrade(
    afterInstructionTokens + afterMcpTokens,
    findings.filter((f) => f.ruleId === "SECRET_EXPOSURE_RISK"),
  );

  const topCulprits = [
    ...files
      .filter((f) => f.kind !== "mcp_config" && f.startupTokens > 0)
      .map((f) => ({
        id: f.name,
        label:
          f.loadMode === "frontmatter_only"
            ? `${f.name} (L1 frontmatter)`
            : f.name,
        kind: "file",
        tokens: f.startupTokens,
        sharePct:
          startupTokens > 0
            ? Number(((f.startupTokens / startupTokens) * 100).toFixed(1))
            : 0,
        isEstimate: false,
      })),
    ...mcpServers.map((m) => {
      const eff = Math.round(
        m.estimatedTokens * agentProfile.mcpStartupMultiplier,
      );
      return {
        id: m.id,
        label:
          agentProfile.mcpStartupMultiplier < 1
            ? `${m.name} (Tool Search)`
            : m.name,
        kind: "mcp",
        tokens: eff,
        sharePct:
          startupTokens > 0
            ? Number(((eff / startupTokens) * 100).toFixed(1))
            : 0,
        isEstimate: true,
      };
    }),
  ].sort((a, b) => b.tokens - a.tokens);

  if (includeSystemBaseline) {
    topCulprits.push({
      id: "system-baseline",
      label: "Agent System Prompt Baseline (est.)",
      kind: "baseline",
      tokens: SYSTEM_BASELINE_TOKENS,
      sharePct:
        startupTokens > 0
          ? Number(((SYSTEM_BASELINE_TOKENS / startupTokens) * 100).toFixed(1))
          : 0,
      isEstimate: true,
    });
  }

  let sessionTelemetry;
  let sessionAuditByAgent;
  if (options.sessionsDays && options.sessionsDays > 0) {
    const requestedSessionAgent = normalizeSessionAgent(
      options.sessionAgent ?? "all",
    );
    sessionAuditByAgent = auditSessionsByAgent({
      agent: requestedSessionAgent,
      days: options.sessionsDays,
      homeDir,
      claudeProjectsDir: options.claudeProjectsDir,
      codexSessionsDir: options.codexSessionsDir,
      opencodeDir: options.opencodeDir,
    });
    sessionTelemetry =
      sessionAuditByAgent.byAgent.claude ??
      (requestedSessionAgent !== "all"
        ? sessionAuditByAgent.byAgent[requestedSessionAgent]
        : null) ??
      auditClaudeSessions({
        days: options.sessionsDays,
        homeDir,
        claudeProjectsDir: options.claudeProjectsDir,
      });
  }

  const createdAt = new Date().toISOString();
  const payload = {
    v: 1,
    createdAt,
    source: "cli",
    targetAgent,
    isVerifiedGroundTruth: false,
    startupTokens,
    instructionTokens,
    onDemandTokens,
    mcpTokens,
    systemBaselineTokens,
    grade,
    healthScore,
    fileCount: files.length,
    mcpCount: mcpServers.length,
    secretCount: secrets.length,
    topCulprits: topCulprits.slice(0, 8),
    findings: findings.slice(0, 12),
    afterTokens,
    afterGrade: afterInfo.grade,
    // Skill and MCP names stay out of a link that may be shared.
    ...(sessionTelemetry ? { sessionTelemetry: { ...sessionTelemetry, behaviorTelemetry: undefined } } : {}),
  };

  const hash = `report=${encodeBase64Url(JSON.stringify(payload))}`;
  const webUrl = baseUrl ? `${baseUrl}/#${hash}` : `#${hash}`;

  const mcpProfiles = buildMcpProfiles(mcpServers);
  // Only the project's own servers: these may be written into the repository.
  const ownServers = mcpServers.filter((m) => m.scope === "project" && /^\.?mcp\.json$/.test(m.fileName));
  const projectMcpProfiles = ownServers.length > 0 ? buildMcpProfiles(ownServers) : {};

  return {
    targetDir: anonymizePath(path.resolve(targetDir), homeDir),
    targetAgent,
    createdAt,
    startupTokens,
    instructionTokens,
    onDemandTokens,
    mcpTokens,
    mcpFullSchemaTokens: fullMcpTokens,
    systemBaselineTokens,
    contextWindowTokens: agentProfile.defaultWindowTokens,
    contextWindowPct: Number(
      Math.min(
        100,
        (startupTokens / agentProfile.defaultWindowTokens) * 100,
      ).toFixed(1),
    ),
    grade,
    healthScore,
    afterTokens,
    afterGrade: afterInfo.grade,
    savedTokens: Math.max(0, startupTokens - afterTokens),
    savedPct:
      startupTokens > 0
        ? Number(
            (
              (Math.max(0, startupTokens - afterTokens) / startupTokens) *
              100
            ).toFixed(1),
          )
        : 0,
    autoFixableSavedTokens,
    manualMcpSavedTokens,
    globalInstructionSavedTokens,
    unresolvedImports,
    files: files.map((f) => ({
      name: f.name,
      scope: f.scope,
      kind: f.kind,
      loadMode: f.loadMode,
      tokens: f.startupTokens,
      onDemandTokens: f.onDemandTokens,
      lines: f.lines,
      truncatedLines: f.truncatedLines,
    })),
    mcpServers: mcpServers.map((m) => ({
      name: m.name,
      estimatedTools: m.estimatedTools,
      estimatedTokens: m.estimatedTokens,
      recommendedProfile: m.recommendedProfile,
      isUnknown: m.isUnknown,
    })),
    secrets,
    findings,
    topCulprits,
    mcpProfiles,
    projectMcpProfiles,
    sessionTelemetry,
    ...(sessionAuditByAgent ? { sessionAuditByAgent } : {}),
    hash,
    webUrl,
  };
}

/** Role-scoped MCP configs. Servers whose URL or arguments hold a secret are left out: a masked one cannot run. */
export function buildMcpProfiles(mcpServers) {
  const profiles = { "coding-mcp.json": { mcpServers: {} } };
  for (const m of mcpServers) {
    if (JSON.stringify(m.rawConfig).includes("[REDACTED")) continue;
    const file = `${m.recommendedProfile}-mcp.json`;
    profiles[file] ??= { mcpServers: {} };
    profiles[file].mcpServers[m.cleanKey] = m.rawConfig;
  }
  return profiles;
}

export function writeStrictMcpProfiles(scanResult, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [fileName, obj] of Object.entries(scanResult.projectMcpProfiles ?? {})) {
    const dest = path.join(outDir, fileName);
    const text = `${JSON.stringify(obj, null, 2)}\n`;
    if (fs.existsSync(dest) && fs.readFileSync(dest, "utf8") !== text) {
      throw new Error(`${dest} already exists with other content; move it or choose another folder.`);
    }
    fs.writeFileSync(dest, text, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(dest, 0o600);
    written.push(dest);
  }
  return written;
}
