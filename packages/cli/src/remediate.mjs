import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  archivePointer,
  assertInsideRoot,
  canMoveText,
  dropLines,
  fileHash,
  isHomeDir,
  isMovable,
  joinWithPointers,
  matchFormat,
  mergeArchiveIndex,
  readIfExists,
  splitMarkdownSectionsWithText,
  tidyBlock,
  toSlug,
  withSnapshot,
} from "./applyDiet.mjs";
import {
  authHeaderKey,
  DISABLED_SKILLS_DIRNAME,
  forEachMcpMap,
  parseSettings,
  undoGlobalFixes,
  withGlobalJournal,
} from "./globalJournal.mjs";
import {
  estimateTokens,
  extractImports,
  findVolatileCacheBreakerLines,
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  redactSecrets,
  scanProject,
  scanSecrets,
  secretHits,
  WORKFLOW_HEADING_RE,
} from "./scanner.mjs";
import { auditSessionsByAgent } from "./sessionAudit.mjs";
import { analyzeSkills } from "./skills.mjs";

export { undoGlobalFixes };

const PRIMARY_FILES = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
const VOLATILE_REL = "docs/volatile-metadata.md";
const ARCHIVE_REL = "docs/context-archive.md";
const INDEX_REL = "docs/INDEX.md";
const MEMORY_ARCHIVE_REL = "docs/memory-archive.md";
const GITHUB_MCP_HOSTS = /^(?:api\.githubcopilot\.com|api\.github\.com)$/;
const PRUNE_MIN_DAYS = 30;

/** The gh login that Claude Code's helper script would use, or null. */
function readGhLogin() {
  if (process.platform === "win32") return null; // the helper is a shell script
  const ghPath = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(path.isAbsolute)
    .map((dir) => path.join(dir, "gh"))
    .find((file) => fs.existsSync(file));
  if (!ghPath) return null;
  const { GH_TOKEN, GITHUB_TOKEN, ...env } = process.env;
  try {
    const token = execFileSync(ghPath, ["auth", "token"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    return token ? { ghPath, token } : null;
  } catch {
    return null;
  }
}

function buildSkillContentFromSection(sec, sourceRel) {
  const description =
    `${sec.heading} workflow extracted from ${sourceRel}. Load when running this procedure.`.slice(0, 180);
  return [
    "---",
    `name: ${sec.slug}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    tidyBlock(sec.text),
    "",
  ].join("\n");
}

const skillPointer = (sec) =>
  `- **${sec.heading}** (${sec.tokens.toLocaleString()}t → skill) → \`.claude/skills/${sec.slug}/SKILL.md\``;

const SKILL_SYNTAX_OR_REL_LINK_RE = /!`|(?<![\\$])\$(?:ARGUMENTS|\d)\b|\]\((?!https?:|#|mailto:)[^)\s]+\)/;

export function detectPromotableWorkflowSections(units, absRoot, usedSlugs = new Set(), homeDir = null) {
  const slugTaken = (slug) =>
    usedSlugs.has(slug) ||
    fs.existsSync(path.join(absRoot, ".claude", "skills", slug)) ||
    fs.existsSync(path.join(absRoot, ".claude", "commands", `${slug}.md`)) ||
    (homeDir &&
      (fs.existsSync(path.join(homeDir, ".claude", "skills", slug)) ||
        fs.existsSync(path.join(homeDir, ".claude", "commands", `${slug}.md`))));
  return units
    .filter(
      (sec) =>
        !sec.isProtectedCore &&
        !sec.looksLikeChangelog &&
        !SKILL_SYNTAX_OR_REL_LINK_RE.test(sec.text) &&
        ((WORKFLOW_HEADING_RE.test(sec.heading) && sec.tokens >= 300) ||
          (sec.hasLargeCodeBlock && sec.tokens >= 350)),
    )
    .map((unit) => {
      const base = toSlug(unit.heading);
      let slug = base;
      for (let n = 2; slugTaken(slug); n++) {
        slug = `${base.slice(0, 36)}-${n}`;
      }
      usedSlugs.add(slug);
      return { ...unit, slug, unit };
    });
}

/** What Claude Code reads of a memory file: the first 200 lines / 25 KB. */
function loadedPart(content) {
  const head = content.split("\n").slice(0, MEMORY_MAX_LINES).join("\n");
  return Buffer.from(head).subarray(0, MEMORY_MAX_BYTES).toString("utf8");
}

const countTextLines = (text) => text.replace(/\n$/, "").split("\n").length;
const MEMORY_POINTER = `- **Older entries** → \`@${MEMORY_ARCHIVE_REL}\``;

/** Moves whole unprotected sections out of a memory file that is too long to be read in full. */
export function planMemoryTruncationGuard(content, relPath) {
  const beforeLines = countTextLines(content);
  const beforeBytes = Buffer.byteLength(content, "utf8");
  const none = { needed: false, beforeLines, afterLines: beforeLines, beforeBytes, afterBytes: beforeBytes };
  if (beforeLines <= MEMORY_MAX_LINES && beforeBytes <= MEMORY_MAX_BYTES) return none;

  const units = splitMarkdownSectionsWithText(content, relPath);
  const candidates = units.filter((u) => !u.isProtectedCore);
  const dateOf = (u) => u.heading.match(/20\d{2}-\d{2}-\d{2}/)?.[0];
  // Oldest first when every section is dated. Otherwise from the end: that part is not read today either.
  if (candidates.every(dateOf)) candidates.sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  else candidates.reverse();

  const moved = new Set();
  const pointers = content.includes(MEMORY_POINTER) ? [] : [MEMORY_POINTER];
  for (const unit of candidates) {
    moved.add(unit);
    const slimContent = matchFormat(
      content,
      joinWithPointers(units.filter((u) => !moved.has(u)).map((u) => u.text), pointers),
    );
    const afterLines = countTextLines(slimContent);
    const afterBytes = Buffer.byteLength(slimContent, "utf8");
    if (afterLines > MEMORY_MAX_LINES || afterBytes > MEMORY_MAX_BYTES) continue;
    return {
      needed: true,
      beforeLines,
      afterLines,
      beforeBytes,
      afterBytes,
      savedTokens: Math.max(0, estimateTokens(loadedPart(content)) - estimateTokens(slimContent)),
      slimContent,
      archivedText: units.filter((u) => moved.has(u)).map((u) => tidyBlock(u.text)).join("\n\n"),
    };
  }
  return none; // the rules alone are too long: only a person can shorten them
}

const isMemoryTruncatedRel = (rel) => /(?:^|\/)(?:memory|note)\.md$/i.test(rel);
const loadedTokens = (rel, text) =>
  estimateTokens(isMemoryTruncatedRel(rel) ? loadedPart(text) : text);

/**
 * Plaintext secrets in .mcp.json that could become ${NAME}. Only when an environment variable
 * already holds exactly that value; nothing else in the file changes.
 */
function planProjectMcpSecretRedaction(absRoot) {
  const results = [];
  for (const rel of [".mcp.json", "mcp.json"]) {
    let content;
    try {
      content = readIfExists(absRoot, rel);
    } catch {
      continue;
    }
    const hits = secretHits(content, rel);
    if (hits.length === 0) continue;
    // mcp.json is not Claude Code's file; its reader may not expand ${NAME}.
    const names = rel === ".mcp.json" ? Object.keys(process.env).filter((n) => /^[A-Za-z_]\w*$/.test(n)) : [];
    const envByValue = new Map();
    const replacements = hits.map(({ value, kind, line, maskedPreview }) => {
      if (!envByValue.has(value)) {
        envByValue.set(value, names.find((n) => process.env[n] === value) ?? null);
      }
      return { kind, line, maskedPreview, envName: envByValue.get(value) };
    });
    // Replace longest secret values first so a shorter secret cannot corrupt a longer one containing it.
    let nextText = content;
    for (const [value, envName] of [...envByValue.entries()]
      .filter(([, envName]) => Boolean(envName))
      .sort((a, b) => b[0].length - a[0].length)) {
      nextText = nextText.split(value).join(`\${${envName}}`);
    }
    results.push({
      file: rel,
      content,
      nextText,
      replacements: replacements.filter((r) => r.envName),
      manual: replacements.filter((r) => !r.envName),
    });
  }
  return results;
}

/** GitHub MCP servers whose stored token is the one `gh` would hand out anyway. */
function planGlobalGithubHeadersHelper(homeDir, ghLogin) {
  const claudeJsonPath = path.join(homeDir, ".claude.json");
  let parsed;
  try {
    parsed = parseSettings(fs.readFileSync(claudeJsonPath, "utf8"), claudeJsonPath);
  } catch {
    return null;
  }
  const servers = [];
  forEachMcpMap(parsed, (map, proj) => {
    if (!map || typeof map !== "object") return;
    for (const [name, cfg] of Object.entries(map)) {
      if (cfg?.headersHelper || !isGithubServer(cfg)) continue;
      servers.push({
        scope: proj === null ? "global" : path.basename(proj) || "project",
        name: redactSecrets(name),
        token: cfg.headers[authHeaderKey(cfg.headers)].match(/^Bearer\s+(\S+)$/i)[1],
      });
    }
  });
  if (servers.length === 0) return null;
  const login = ghLogin === undefined ? readGhLogin() : ghLogin;
  const usable = Boolean(login) && !/[\s'"`$\\;&|()<>!*?[\]#~]/.test(homeDir);
  return {
    claudeJsonPath,
    helperScriptPath: path.join(homeDir, ".claude", "hooks", "leakmeter-gh-headers.sh"),
    login,
    hasGhLogin: Boolean(login),
    convertible: servers.filter((s) => usable && s.token === login.token).map(({ scope, name }) => ({ scope, name })),
    servers: servers.map(({ scope, name }) => ({ scope, name })),
  };
}

function isGithubServer(cfg) {
  const auth = cfg?.headers?.[authHeaderKey(cfg?.headers)];
  if (typeof auth !== "string" || !/^Bearer\s+[^\s$]+$/i.test(auth)) return false;
  try {
    const url = new URL(cfg.url);
    return url.protocol === "https:" && GITHUB_MCP_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

function collectStartupImports(absRoot, files) {
  const imported = new Set();
  for (const { rel } of files) {
    let real;
    try {
      real = assertInsideRoot(absRoot, path.join(absRoot, rel));
    } catch {
      continue;
    }
    const text = fs.readFileSync(real, "utf8");
    for (const imp of extractImports(text)) {
      for (const dir of [path.dirname(path.join(absRoot, rel)), absRoot]) {
        imported.add(path.relative(absRoot, path.resolve(dir, imp)).replace(/\\/g, "/"));
      }
    }
  }
  return imported;
}

/**
 * What can leave each instruction file. The plan, the preview and apply all read this one
 * result, so what is shown is what happens.
 */
function planInstructionFiles(absRoot, includeLowImpact, homeDir = null) {
  if (isHomeDir(absRoot, homeDir ?? os.homedir()) || isHomeDir(absRoot)) return [];
  const usedSlugs = new Set();
  const files = listInstructionFiles(absRoot);
  const startupImports = collectStartupImports(absRoot, files);
  let agentsInode = null;
  try {
    const agentsAbs = assertInsideRoot(absRoot, path.join(absRoot, "AGENTS.md"));
    const st = fs.statSync(agentsAbs);
    if (st.isFile()) agentsInode = `${st.dev}:${st.ino}`;
  } catch {
    // no AGENTS.md
  }
  return files.map(({ rel, isPrimary }) => {
    const real = assertInsideRoot(absRoot, path.join(absRoot, rel));
    const st = fs.statSync(real);
    const content = fs.readFileSync(real, "utf8");
    const units = splitMarkdownSectionsWithText(content, rel);
    const allVolatile =
      isPrimary && path.basename(rel) === "CLAUDE.md" ? findVolatileCacheBreakerLines(content, 35).filter((m) => m.movable) : [];
    let volatile = startupImports.has(VOLATILE_REL)
      ? []
      : allVolatile.filter((m) => includeLowImpact || m.impact === "high");
    // Codex and others read AGENTS.md (even when symlinked/shared with CLAUDE.md) and do not know .claude/skills.
    const isSharedWithAgents =
      path.basename(real) === "AGENTS.md" || (agentsInode !== null && `${st.dev}:${st.ino}` === agentsInode);
    let promoted = isSharedWithAgents ? [] : detectPromotableWorkflowSections(units, absRoot, usedSlugs, homeDir);
    // Asking git costs a process: only when there is something to move.
    if (volatile.length > 0 && !canMoveText(absRoot, rel, [VOLATILE_REL])) volatile = [];
    if (promoted.length > 0 && !canMoveText(absRoot, rel, [".claude/skills/x/SKILL.md"])) promoted = [];
    const promotedUnits = new Set(promoted.map((p) => p.unit));
    let offloaded = startupImports.has(ARCHIVE_REL)
      ? []
      : units.filter((u) => !promotedUnits.has(u) && isMovable(u));
    if (offloaded.length > 0 && !canMoveText(absRoot, rel, [ARCHIVE_REL, INDEX_REL])) offloaded = [];
    return {
      rel,
      isPrimary,
      content,
      units,
      volatile,
      skippedLowImpactCount: allVolatile.length - volatile.length,
      promoted,
      offloaded,
    };
  });
}

/** The main instruction file, then project files it imports, then AGENTS.md. Each real file once. */
function listInstructionFiles(absRoot) {
  const out = [];
  const seen = new Set();
  const add = (rel, isPrimary) => {
    let real;
    try {
      real = assertInsideRoot(absRoot, path.join(absRoot, rel));
      const stat = fs.statSync(real);
      const id = `${stat.dev}:${stat.ino}`; // same for symlinks, hard links and other letter case
      if (!stat.isFile() || seen.has(id)) return null;
      seen.add(id);
    } catch {
      return null; // missing, or a link that leaves the project
    }
    out.push({ rel, isPrimary });
    return real;
  };
  const primaryRel = findPrimaryInstructionFile(absRoot);
  if (!primaryRel) return out;
  const primaryReal = add(primaryRel, true);
  if (!primaryReal) return out;
  const imports = extractImports(fs.readFileSync(primaryReal, "utf8")).flatMap((imp) =>
    [path.dirname(path.join(absRoot, primaryRel)), absRoot].map((dir) =>
      path.relative(absRoot, path.resolve(dir, imp)).replace(/\\/g, "/"),
    ),
  );
  for (const rel of [...imports, ".claude/note.md", "AGENTS.md"]) {
    // README, docs and other imports have readers besides the agent: leave them alone.
    // Scoped rules, skills, commands and agents are not loaded at startup.
    const isOurs =
      /^(?:AGENTS|CLAUDE)\.md$/.test(rel) ||
      /^\.claude\/(?!(?:rules|skills|skills\.disabled|\.disabled|commands|agents)\/).*\.md$/.test(rel);
    if (isOurs && !MEMORY_FILES.includes(rel)) add(rel, false);
  }
  return out;
}

const MEMORY_FILES = ["MEMORY.md", ".claude/MEMORY.md"];

function findPrimaryInstructionFile(absRoot) {
  const rel = PRIMARY_FILES.find((f) => fs.existsSync(path.join(absRoot, f)));
  if (rel) assertInsideRoot(absRoot, path.join(absRoot, rel)); // throws for links out of the project
  return rel ?? null;
}

function instructionActions(info) {
  const { rel, isPrimary, volatile, promoted, offloaded } = info;
  const suffix = isPrimary ? "" : `:${rel}`;
  const actions = [];
  // The first moved section also costs the pointer list's own heading.
  let headingCost = info.content.includes("## On-Demand Context") ? 0 : 15;
  const base = { targetFile: rel, scope: "project", risk: "safe" };
  if (volatile.length > 0) {
    actions.push({
      ...base,
      id: "volatile_header",
      kind: "volatile_header",
      files: [rel, VOLATILE_REL],
      estimatedSavedTokens: volatile.length * 8,
      lineNumbers: volatile.map((m) => m.line),
      titleKo: `상단 변동 메타데이터 ${volatile.length}줄 분리`,
      titleEn: `Move ${volatile.length} volatile header line(s) out of ${rel}`,
      detailKo: `${rel} 상단 35줄 변동 항목을 ${VOLATILE_REL}로 안전 이동`,
      detailEn: `Move top-35 volatile lines from ${rel} to ${VOLATILE_REL}`,
    });
  }
  const promotedUnits = new Set(promoted.map((p) => p.unit));
  const offloadedUnits = new Set(offloaded);
  let baseText = info.content;
  if (promoted.length > 0) {
    const list = promoted.map((p) => `${p.heading}→.claude/skills/${p.slug}/SKILL.md`).join(", ");
    const afterPromote = matchFormat(
      info.content,
      joinWithPointers(
        info.units.filter((u) => !promotedUnits.has(u)).map((u) => u.text),
        promoted.map(skillPointer),
      ),
    );
    const promoL1 = promoted.reduce((sum, p) => sum + skillL1Tokens(p, rel), 0);
    const promoSaved = Math.max(0, loadedTokens(rel, baseText) - loadedTokens(rel, afterPromote) - promoL1);
    baseText = afterPromote;
    actions.push({
      ...base,
      id: `promote_workflow_to_skill${suffix}`,
      kind: "promote_workflow_to_skill",
      files: [rel, ...promoted.map((p) => `.claude/skills/${p.slug}/SKILL.md`)],
      estimatedSavedTokens: promoSaved,
      sections: promoted.map(({ heading, slug, tokens }) => ({ heading, slug, tokens })),
      titleKo: `${rel} 절차 섹션 ${promoted.length}개 → 필요할 때 읽는 스킬로 이동`,
      titleEn: `Promote ${promoted.length} workflow section(s) from ${rel} to .claude/skills/`,
      detailKo: list,
      detailEn: list,
    });
    headingCost = 0;
  }
  if (offloaded.length > 0) {
    const afterAll = matchFormat(
      info.content,
      joinWithPointers(
        info.units.filter((u) => !promotedUnits.has(u) && !offloadedUnits.has(u)).map((u) => u.text),
        [...promoted.map(skillPointer), ...offloaded.map(archivePointer)],
      ),
    );
    const slimSaved = Math.max(0, loadedTokens(rel, baseText) - loadedTokens(rel, afterAll));
    actions.push({
      ...base,
      id: `slim_instructions${suffix}`,
      kind: "slim_instructions",
      files: [rel, ARCHIVE_REL, INDEX_REL],
      estimatedSavedTokens: slimSaved,
      offloadedCount: offloaded.length,
      titleKo: `${rel} 슬림화 (섹션 ${offloaded.length}개를 ${ARCHIVE_REL}로 이동)`,
      titleEn: `Slim ${rel} (move ${offloaded.length} section(s) to ${ARCHIVE_REL})`,
      detailKo: "규칙으로 읽히는 줄(Never/Always/Must/금지/필수 등)이 하나라도 있는 섹션은 옮기지 않음 · 줄 삭제 없음",
      detailEn: "Sections with any rule-like line (never, always, must, only, avoid, ...) stay · no line is deleted",
    });
  }
  return actions;
}

/** Startup tokens per project file that moving sections would save. */
export function estimateInstructionSavings(targetDir, homeDir) {
  try {
    const absRoot = fs.realpathSync(path.resolve(targetDir));
    if (isHomeDir(absRoot, homeDir)) return new Map();
    return new Map(
      planInstructionFiles(absRoot, false, homeDir).map((info) => [
        info.rel,
        instructionActions(info)
          .filter((a) => a.kind !== "volatile_header")
          .reduce((sum, a) => sum + a.estimatedSavedTokens, 0),
      ]),
    );
  } catch {
    return new Map(); // e.g. an instruction file that links out of the project
  }
}

const savedByMove = (unit, pointer) => Math.max(0, unit.tokens - estimateTokens(pointer));
const skillL1Tokens = (sec, rel) =>
  estimateTokens(buildSkillContentFromSection(sec, rel).split("\n").slice(0, 4).join("\n"));

const skillNames = (skills) => skills.map((s) => redactSecrets(s.dirName)).join(", ");

/** Skills that something other than a logged call depends on. */
function isReferencedSkill(skill, haystack) {
  return [skill.dirName, skill.name].some((n) => n && haystack.includes(String(n).toLowerCase()));
}

function readSkillReferences(absRoot, homeDir) {
  const texts = [];
  const readFile = (file) => {
    try {
      if (fs.statSync(file).size < 1024 * 1024) texts.push(fs.readFileSync(file, "utf8"));
    } catch {
      // missing or unreadable
    }
  };
  for (const base of [path.join(homeDir, ".claude"), path.join(absRoot, ".claude")]) {
    for (const f of ["settings.json", "settings.local.json", "CLAUDE.md", "note.md"]) readFile(path.join(base, f));
    for (const dir of ["agents", "commands", "hooks", "rules"]) {
      try {
        for (const e of fs.readdirSync(path.join(base, dir), { recursive: true, withFileTypes: true })) {
          if (e.isFile()) readFile(path.join(e.parentPath, e.name));
        }
      } catch {
        // no such folder
      }
    }
  }
  for (const f of ["CLAUDE.md", "AGENTS.md"]) readFile(path.join(absRoot, f));
  return texts.join("\n").toLowerCase();
}

/** Skill folders that another tool's skill folder links to: moving them would break that link. */
function linkedSkillDirs(homeDir, absRoot) {
  const linked = new Set();
  for (const root of [homeDir, absRoot]) {
    for (const tool of [".agents", ".codex", ".cursor", ".gemini", ".gemini/antigravity", ".config/opencode"]) {
      const dir = path.join(root, tool, "skills");
      if (!fs.existsSync(dir)) continue;
      for (const name of ["", ...fs.readdirSync(dir)]) {
        try {
          linked.add(fs.realpathSync(path.join(dir, name)));
        } catch {
          // dangling link
        }
      }
    }
  }
  return linked;
}

/** Skills never called in 30+ days of logs, older than that, and not referenced anywhere. */
export function findPrunableSkills({ absRoot, homeDir, telemetry, scan, projectOnly, claudeProjectsDir, parseCacheDir, skillsAudit, nowMs = Date.now() }) {
  let audit = skillsAudit;
  if (!audit) {
    const longTelemetry =
      telemetry && (telemetry.days === undefined || telemetry.days >= PRUNE_MIN_DAYS)
        ? telemetry
        : (auditSessionsByAgent({
            agent: "claude",
            days: PRUNE_MIN_DAYS,
            nowMs,
            homeDir,
            claudeProjectsDir,
            parseCacheDir,
          }).byAgent.claude ?? null);
    audit = analyzeSkills({
      targetDir: absRoot,
      homeDir,
      days: PRUNE_MIN_DAYS,
      scan,
      telemetry: longTelemetry,
      projectOnly,
    });
  }
  if (audit?.ghostAudit?.status !== "ok") return [];
  const earliestLogMs = audit?.behaviorSummary?.earliestLogMs ?? null;
  if (
    typeof earliestLogMs === "number" &&
    earliestLogMs > 0 &&
    nowMs - earliestLogMs < (PRUNE_MIN_DAYS - 1) * 86_400_000
  ) {
    return [];
  }
  const references = readSkillReferences(absRoot, homeDir);
  const linked = linkedSkillDirs(homeDir, absRoot);
  const newest = nowMs - PRUNE_MIN_DAYS * 86_400_000;
  return audit.ghostAudit.unusedSkills.filter((s) => {
    const dir = path.join(s.scope === "global" ? homeDir : absRoot, ".claude", "skills", s.dirName);
    try {
      const parentStat = fs.lstatSync(path.dirname(dir));
      if (parentStat.isSymbolicLink()) return false;
      const stat = fs.lstatSync(dir);
      const skillMdPath = path.join(dir, "SKILL.md");
      const skillMdMtime = fs.existsSync(skillMdPath) ? fs.statSync(skillMdPath).mtimeMs : 0;
      return (
        stat.isDirectory() &&
        Math.max(stat.birthtimeMs, stat.mtimeMs, skillMdMtime) < newest &&
        !linked.has(fs.realpathSync(dir)) &&
        !linked.has(fs.realpathSync(path.dirname(dir))) &&
        !isReferencedSkill(s, references)
      );
    } catch {
      return false;
    }
  });
}

export function buildRemediationPlan(targetDir = ".", options = {}) {
  const resolvedInput = path.resolve(targetDir);
  let absRoot = resolvedInput;
  try {
    absRoot = fs.realpathSync(resolvedInput);
  } catch {
    absRoot = resolvedInput;
  }
  const homeDir = options.homeDir ?? os.homedir();
  const projectOnly = Boolean(options.projectOnly);
  const includeLowImpact = Boolean(options.includeLowImpact);

  const scan =
    options.scan ??
    scanProject(absRoot, {
      projectOnly,
      homeDir,
    });
  const telemetry = options.telemetry ?? null;

  const globalActions = [];
  const isHome = isHomeDir(absRoot, homeDir) || isHomeDir(absRoot);

  // 1-3. Instruction files
  const primaryRel = findPrimaryInstructionFile(absRoot);
  const infos = isHome ? [] : planInstructionFiles(absRoot, includeLowImpact, homeDir);
  const fileHashes = {};
  for (const info of infos) fileHashes[info.rel] = fileHash(path.join(absRoot, info.rel));
  const projectActions = infos.flatMap(instructionActions);
  const skippedLowImpactVolatileCount = infos.reduce((n, i) => n + i.skippedLowImpactCount, 0);

  // 4. Memory files longer than Claude Code reads
  const startupImports = isHome ? new Set() : collectStartupImports(absRoot, listInstructionFiles(absRoot));
  const seenMemory = new Set();
  for (const rel of isHome ? [] : MEMORY_FILES) {
    let content;
    try {
      const real = assertInsideRoot(absRoot, path.join(absRoot, rel));
      const { dev, ino } = fs.statSync(real);
      if (seenMemory.has(`${dev}:${ino}`)) continue;
      seenMemory.add(`${dev}:${ino}`);
      content = fs.readFileSync(real, "utf8");
    } catch {
      continue;
    }
    const memPlan = planMemoryTruncationGuard(content, rel);
    if (!memPlan.needed || startupImports.has(MEMORY_ARCHIVE_REL) || !canMoveText(absRoot, rel, [MEMORY_ARCHIVE_REL])) continue;
    fileHashes[rel] = fileHash(path.join(absRoot, rel));
    projectActions.push({
      id: `memory_truncation_guard:${rel}`,
      kind: "memory_truncation_guard",
      targetFile: rel,
      scope: "project",
      risk: "safe",
      files: [rel, MEMORY_ARCHIVE_REL],
      estimatedSavedTokens: memPlan.savedTokens,
      beforeLines: memPlan.beforeLines,
      afterLines: memPlan.afterLines,
      titleKo: `${rel} 잘림 방지 (${memPlan.beforeLines}→${memPlan.afterLines}줄)`,
      titleEn: `Prevent truncation in ${rel} (${memPlan.beforeLines}→${memPlan.afterLines} lines)`,
      detailKo: `규칙이 없는 섹션을 통째로 ${MEMORY_ARCHIVE_REL}로 이동 (200줄/25KB 이후는 원래 읽히지 않음)`,
      detailEn: `Move whole rule-free sections to ${MEMORY_ARCHIVE_REL} (Claude Code stops reading at 200 lines / 25 KB)`,
    });
  }

  // 5. Project .mcp.json plaintext secrets
  for (const mp of isHome ? [] : planProjectMcpSecretRedaction(absRoot)) {
    fileHashes[mp.file] = fileHash(path.join(absRoot, mp.file));
    const base = { kind: "redact_project_mcp_secrets", scope: "project", files: [mp.file], estimatedSavedTokens: 0 };
    if (mp.replacements.length > 0) {
      const names = [...new Set(mp.replacements.map((r) => r.envName))].join(", ");
      projectActions.push({
        ...base,
        id: `redact_project_mcp_secrets:${mp.file}`,
        // Not "safe": Claude Code started from an app icon, or a teammate, may lack the variable.
        risk: "opt-in",
        optInFlag: "fix -i",
        replacements: mp.replacements,
        titleKo: `${mp.file} 평문 시크릿 ${mp.replacements.length}건 → \${ENV_VAR} 치환 (옵트인)`,
        titleEn: `Replace ${mp.replacements.length} plaintext secret(s) in ${mp.file} with \${ENV_VAR} (opt-in)`,
        detailKo: `Claude Code를 켜는 환경 모두에 ${names} 값이 있어야 함(없으면 MCP 서버가 끊김) · \`leakmeter fix -i\`에서만 적용 · 노출된 키는 재발급 권장`,
        detailEn: `${names} must be set wherever Claude Code starts, or the MCP server stops working · only via \`leakmeter fix -i\` · rotate the exposed key`,
      });
    }
    if (mp.manual.length > 0) {
      const lines = mp.manual.map((r) => `L${r.line} ${r.kind}`).join(", ");
      projectActions.push({
        ...base,
        id: `redact_project_mcp_secrets:${mp.file}:manual`,
        risk: "manual",
        replacements: mp.manual,
        titleKo: `${mp.file} 평문 시크릿 ${mp.manual.length}건 — 직접 확인 필요`,
        titleEn: `${mp.manual.length} plaintext secret(s) in ${mp.file} need a manual change`,
        detailKo: `${lines} · 값을 환경 변수로 옮기고 파일에는 \${이름}을 적은 뒤 키 재발급`,
        detailEn: `${lines} · move the value to an environment variable, write \${NAME} in the file, rotate the key`,
      });
    }
  }

  // 6. Strict MCP profiles. An existing profile may have been edited: never overwrite one.
  const profiles = isHome ? {} : (scan?.projectMcpProfiles ?? {});
  const newProfiles = Object.keys(profiles).filter(
    (name) => !fs.existsSync(path.join(absRoot, ".claude", "mcp-profiles", name)),
  );
  const newProfileRels = newProfiles.map((n) => `.claude/mcp-profiles/${n}`);
  const mcpSources = isHome
    ? []
    : [".mcp.json", "mcp.json"].filter((f) => fs.existsSync(path.join(absRoot, f)));
  const ownServers = Object.values(profiles).reduce((n, o) => n + Object.keys(o.mcpServers).length, 0);
  if (
    newProfiles.length > 0 &&
    ownServers > 0 &&
    mcpSources.length > 0 &&
    mcpSources.every((src) => canMoveText(absRoot, src, newProfileRels)) &&
    (ownServers >= 3 || (scan?.findings ?? []).some((f) => f.ruleId === "MCP_HEAVY_OUTLIER"))
  ) {
    projectActions.push({
      id: "strict_mcp_profiles",
      kind: "strict_mcp_profiles",
      scope: "project",
      risk: "safe",
      files: newProfileRels,
      servers: Object.fromEntries(newProfiles.map((n) => [n, Object.keys(profiles[n].mcpServers).map(redactSecrets)])),
      estimatedSavedTokens: 0,
      titleKo: `작업별 --strict-mcp-config 프로파일 ${newProfiles.length}종 생성`,
      titleEn: `Generate ${newProfiles.length} scoped --strict-mcp-config profile(s)`,
      detailKo: `.claude/mcp-profiles/에 새 파일만 추가 (직접 쓰기 전에는 영향 없음)`,
      detailEn: `Only adds files in .claude/mcp-profiles/ (no effect until you use them)`,
    });
  }

  // 7. Unused skills prune (opt-in)
  const prunable = !options.skillsAudit && !telemetry?.behaviorTelemetry ? [] : findPrunableSkills({
    absRoot,
    homeDir,
    telemetry,
    scan,
    projectOnly,
    claudeProjectsDir: options.claudeProjectsDir,
    parseCacheDir: options.parseCacheDir,
    skillsAudit: options.skillsAudit,
    nowMs: options.nowMs,
  });
  {
    const unusedProjectSkills = isHome ? [] : prunable.filter((s) => s.scope === "project");
    const unusedGlobalSkills = prunable.filter((s) => s.scope === "global");
    if (unusedProjectSkills.length > 0) {
      projectActions.push({
        id: "prune_unused_skills:project",
        kind: "prune_unused_skills",
        scope: "project",
        risk: "opt-in",
        optInFlag: "--prune-unused-skills",
        files: unusedProjectSkills.map((s) => s.relPath),
        skills: unusedProjectSkills.map((s) => ({
          dirName: s.dirName,
          l1Tokens: s.l1Tokens,
        })),
        estimatedSavedTokens: unusedProjectSkills.reduce(
          (sum, s) => sum + (s.l1Tokens ?? 0),
          0,
        ),
        titleKo: `프로젝트 미사용 스킬 ${unusedProjectSkills.length}개 .claude/skills.disabled/ 이동 (옵트인)`,
        titleEn: `Move ${unusedProjectSkills.length} unused project skill(s) to .claude/skills.disabled/ (opt-in)`,
        detailKo: `${skillNames(unusedProjectSkills)} · \`leakmeter fix --apply --prune-unused-skills\`로 이동 (--undo 복원 가능)`,
        detailEn: `${skillNames(unusedProjectSkills)} · pass --prune-unused-skills with --apply (reversible via --undo)`,
      });
    }
    if (!projectOnly && unusedGlobalSkills.length > 0) {
      globalActions.push({
        id: "prune_unused_skills:global",
        kind: "prune_unused_skills",
        scope: "global",
        risk: "opt-in",
        optInFlag: "--global --prune-unused-skills",
        files: unusedGlobalSkills.map((s) => s.relPath),
        skills: unusedGlobalSkills.map((s) => ({
          dirName: s.dirName,
          l1Tokens: s.l1Tokens,
        })),
        estimatedSavedTokens: unusedGlobalSkills.reduce(
          (sum, s) => sum + (s.l1Tokens ?? 0),
          0,
        ),
        titleKo: `전역 미사용 스킬 ${unusedGlobalSkills.length}개 ~/.claude/skills.disabled/ 이동 (옵트인)`,
        titleEn: `Move ${unusedGlobalSkills.length} unused global skill(s) to ~/.claude/skills.disabled/ (opt-in)`,
        detailKo: `${skillNames(unusedGlobalSkills)} · \`leakmeter fix --apply --global --prune-unused-skills\` (--undo --global 복원)`,
        detailEn: `${skillNames(unusedGlobalSkills)} · pass --global --prune-unused-skills with --apply (reversible via --undo --global)`,
      });
    }
  }

  // 8. Global GitHub MCP plaintext token -> headersHelper (opt-in)
  const gh = projectOnly ? null : planGlobalGithubHeadersHelper(homeDir, options.ghLogin);
  if (gh) {
    const ready = gh.convertible.length > 0;
    const names = (ready ? gh.convertible : gh.servers).map((s) => s.name).join(", ");
    globalActions.push({
      id: "global_github_headers_helper",
      kind: "global_github_headers_helper",
      scope: "global",
      risk: ready ? "opt-in" : "manual",
      optInFlag: "--global",
      hasGhCli: ready,
      files: ["~/.claude.json", "~/.claude/hooks/leakmeter-gh-headers.sh"],
      servers: ready ? gh.convertible : gh.servers,
      estimatedSavedTokens: 0,
      titleKo: ready
        ? `~/.claude.json GitHub 토큰 → headersHelper(gh auth token) 전환`
        : `~/.claude.json에 GitHub 토큰이 평문으로 있음 — 직접 확인 필요`,
      titleEn: ready
        ? `Migrate ~/.claude.json GitHub token to headersHelper (gh auth token)`
        : `Plaintext GitHub token in ~/.claude.json needs a manual change`,
      detailKo: ready
        ? `대상: ${names} · 지금 토큰이 \`gh auth token\`과 같음을 확인함 · 백업 파일엔 토큰이 평문으로 남음(되돌리면 삭제) · 확인 뒤 토큰 재발급`
        : gh.hasGhLogin
          ? `대상: ${names} · \`gh auth token\`과 다른 토큰이라 자동 전환하면 권한이 달라질 수 있어 건드리지 않음`
          : `대상: ${names} · \`gh auth login\` 후 다시 실행하면 같은 토큰인지 확인함`,
      detailEn: ready
        ? `Servers: ${names} · checked: \`gh auth token\` returns this same token · the backup still holds it in plain text (removed by undo) · rotate it once you're happy`
        : gh.hasGhLogin
          ? `Servers: ${names} · it differs from \`gh auth token\`, so converting could change permissions; left alone`
          : `Servers: ${names} · run \`gh auth login\` and retry to check whether it is the same token`,
    });
  }

  // 9. Evidence-gated global subagentPromptCacheTtl: "1h" (opt-in)
  const subWarm = telemetry?.subagentWarmTurns ?? 0;
  const over5mShare = telemetry?.subagentGapStats?.over5mSharePct ?? 0;
  if (!projectOnly && subWarm >= 5 && over5mShare >= 50) {
    const settingsPath = path.join(homeDir, ".claude", "settings.json");
    let current;
    let editable = true;
    try {
      current = fs.existsSync(settingsPath)
        ? parseSettings(fs.readFileSync(settingsPath, "utf8"), settingsPath).subagentPromptCacheTtl
        : undefined;
    } catch {
      editable = false; // not plain JSON: leave it alone
    }
    if (editable && current !== "1h") {
      globalActions.push({
        id: "global_subagent_ttl",
        kind: "global_subagent_ttl",
        scope: "global",
        risk: "opt-in",
        optInFlag: "--global",
        files: ["~/.claude/settings.json"],
        previousValue: current ?? null,
        estimatedSavedTokens: 0,
        titleKo: `subagentPromptCacheTtl: "1h" 설정 (근거 충족: n=${subWarm}, 5분 초과 ${over5mShare}%)`,
        titleEn: `Set subagentPromptCacheTtl: "1h" (n=${subWarm}, >5m share ${over5mShare}%)`,
        detailKo:
          "주의: 1h 쓰기는 2.0x(5m 1.25x 대비 +60%)이므로 5분 초과 재사용 시에만 유리",
        detailEn:
          "Trade-off: 1h writes cost 2.0x vs 1.25x (+60%); pays off on >5m reuse",
      });
    }
  }

  const allActions = [...projectActions, ...globalActions];
  const safeProjectActions = projectActions.filter((a) => a.risk === "safe");
  const estimatedSavedTokens = safeProjectActions.reduce(
    (s, a) => s + (a.estimatedSavedTokens ?? 0),
    0,
  );

  return {
    targetDir: absRoot,
    primaryFile: primaryRel ?? null,
    fileHashes,
    projectActions,
    globalActions,
    allActions,
    estimatedSavedTokens,
    hasProjectFixes: safeProjectActions.length > 0,
    hasGlobalFixes: globalActions.length > 0,
    skippedLowImpactVolatileCount,
  };
}

function applyGlobalFixesInternal({ homeDir, plan, pruneUnusedSkills, ghLogin, selectedSet = null }) {
  const actionsToRun = plan.globalActions.filter((a) => {
    if (a.risk === "manual") return false;
    if (selectedSet !== null) return selectedSet.has(a.id);
    return a.kind !== "prune_unused_skills" || Boolean(pruneUnusedSkills);
  });
  if (actionsToRun.length === 0) return null;

  return withGlobalJournal(homeDir, ({ record, recordPath, writeFile, editJson, moveDir }) => {
    for (const act of actionsToRun) {
      if (act.kind === "global_github_headers_helper") {
        const ghPlan = planGlobalGithubHeadersHelper(homeDir, ghLogin);
        if (!ghPlan || ghPlan.convertible.length === 0) continue;
        const { ghPath, token } = ghPlan.login;
        record.helperScriptPath = ghPlan.helperScriptPath;
        writeFile(
          ghPlan.helperScriptPath,
          "gh-helper",
          [
            "#!/bin/sh",
            "# Written by leakmeter. Prints the GitHub login of the gh CLI for Claude Code's MCP servers.",
            `TOKEN="$(env -u GH_TOKEN -u GITHUB_TOKEN '${ghPath.replace(/'/g, "'\\''")}' auth token 2>/dev/null)" || exit 1`,
            '[ -n "$TOKEN" ] || exit 1',
            `printf '{"Authorization":"Bearer %s"}\\n' "$TOKEN"`,
            "",
          ].join("\n"),
          0o700,
        );
        editJson(
          ghPlan.claudeJsonPath,
          "claude-json",
          (obj) =>
            forEachMcpMap(obj, (map) => {
              for (const cfg of Object.values(map ?? {})) {
                if (cfg?.headersHelper || !isGithubServer(cfg)) continue;
                const key = authHeaderKey(cfg.headers);
                if (cfg.headers[key].replace(/^Bearer\s+/i, "") !== token) continue;
                cfg.headersHelper = ghPlan.helperScriptPath;
                delete cfg.headers[key];
                if (Object.keys(cfg.headers).length === 0) delete cfg.headers;
              }
            }),
          0o600,
        );
        record.actionsApplied.push("global_github_headers_helper");
      } else if (act.kind === "global_subagent_ttl") {
        editJson(path.join(homeDir, ".claude", "settings.json"), "settings", (obj) => {
          obj.subagentPromptCacheTtl = "1h";
        });
        record.actionsApplied.push("global_subagent_ttl");
      } else if (act.kind === "prune_unused_skills") {
        const skillsRoot = path.join(homeDir, ".claude", "skills");
        // Outside skills/ so Claude Code cannot discover them.
        const disabledRoot = path.join(
          homeDir,
          ".claude",
          DISABLED_SKILLS_DIRNAME,
        );
        for (const sk of act.skills ?? []) {
          const from = path.join(skillsRoot, sk.dirName);
          const to = path.join(disabledRoot, sk.dirName);
          if (fs.existsSync(from) && !fs.existsSync(to)) {
            moveDir(from, to);
          }
        }
        if (record.movedDirs.length > 0) {
          record.actionsApplied.push("prune_unused_skills:global");
        }
      }
    }
  if (record.actionsApplied.length === 0) return null;
  return {
    backupRecord: recordPath,
    actionsApplied: record.actionsApplied,
    backupsCount: record.backups.length,
    movedSkillsCount: record.movedDirs.length,
    movedSkills: record.movedDirs.map((m) => path.basename(m.from)),
  };
  });
}


export function applyRemediationPlan(targetDir = ".", options = {}) {
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  const homeDir = options.homeDir ?? os.homedir();
  const includeLowImpact = Boolean(options.includeLowImpact);
  const pruneUnusedSkills = Boolean(options.pruneUnusedSkills);
  const applyGlobal = Boolean(options.global) && !options.projectOnly;
  const selectedSet =
    options.selectedActionIds != null
      ? new Set(options.selectedActionIds)
      : null;

  const isHome = isHomeDir(absRoot, homeDir) || isHomeDir(absRoot);
  // Throws for a link that leaves the project, before anything else happens.
  const primaryRel = findPrimaryInstructionFile(absRoot);

  const scan =
    options.scan ??
    scanProject(absRoot, {
      projectOnly: Boolean(options.projectOnly),
      homeDir,
    });
  const plan =
    options.plan ??
    buildRemediationPlan(absRoot, {
      ...options,
      homeDir,
      scan,
      includeLowImpact,
    });

  const eligibleProjectActions = plan.projectActions.filter((a) => {
    if (isHome || a.risk === "manual") return false;
    if (selectedSet !== null) return selectedSet.has(a.id);
    return a.risk === "safe" || (a.kind === "prune_unused_skills" && pruneUnusedSkills);
  });

  // Pre-validate symlink safety and ensure planned files have not changed since preview.
  const plannedHashes = options.plan?.fileHashes;
  for (const act of eligibleProjectActions) {
    for (const rel of act.files ?? []) {
      const abs = assertInsideRoot(absRoot, path.join(absRoot, rel));
      if (plannedHashes && Object.prototype.hasOwnProperty.call(plannedHashes, rel)) {
        if (fileHash(abs) !== plannedHashes[rel]) {
          throw new Error(`${rel} changed since the plan was built; re-run to review the updated plan.`);
        }
      }
    }
  }

  let globalResult = null;
  if (applyGlobal) {
    globalResult = applyGlobalFixesInternal({
      homeDir,
      plan,
      pruneUnusedSkills,
      ghLogin: options.ghLogin,
      selectedSet,
    });
  }

  if (eligibleProjectActions.length === 0) {
    return {
      status: globalResult ? "applied" : primaryRel ? "noop" : "no_claude_md",
      primaryFile: primaryRel,
      backupDir: null,
      archiveFile: null,
      movedLineNumbers: [],
      movedKeys: [],
      movedCount: 0,
      skippedLowImpactCount: plan.skippedLowImpactVolatileCount,
      includeLowImpact,
      actionsApplied: globalResult ? globalResult.actionsApplied : [],
      modifiedFiles: [],
      createdFiles: [],
      promotedSkills: [],
      prunedSkills: [],
      totalSavedTokens: 0,
      globalResult,
    };
  }

  const modifiedFiles = new Set();
  const createdFiles = new Set();
  const actionsApplied = [];
  const promotedSkills = [];
  const prunedSkills = [];
  let movedLineNumbers = [];
  let movedKeys = [];
  let volatileArchiveFile = null;
  let totalSavedTokens = 0;

  const applyProject = (snap) => {
    const write = (relPath, text, writeOptions) => {
      const rel = relPath.replace(/\\/g, "/");
      (snap.write(rel, text, writeOptions) ? modifiedFiles : createdFiles).add(rel);
    };
    const has = (id) => eligibleProjectActions.some((a) => a.id === id);

    for (const info of planInstructionFiles(absRoot, includeLowImpact, homeDir)) {
      const { rel, content, units } = info;
      const suffix = info.isPrimary ? "" : `:${rel}`;
      const ids = {
        volatile: "volatile_header",
        promote: `promote_workflow_to_skill${suffix}`,
        slim: `slim_instructions${suffix}`,
      };
      const volatile = info.isPrimary && has(ids.volatile) ? info.volatile : [];
      const promoted = has(ids.promote) ? info.promoted : [];
      const offloaded = has(ids.slim) ? info.offloaded : [];
      if (volatile.length + promoted.length + offloaded.length === 0) continue;

      const volatileLines = new Set(volatile.map((m) => m.line));
      const textOf = (unit) =>
        unit.text
          .split("\n")
          .filter((_, i) => !volatileLines.has(unit.start + i + 1))
          .join("\n");

      // Moved text is written to its new home before it leaves the old one.
      if (volatile.length > 0) {
        const lines = content
          .split(/\r?\n/)
          .filter((_, i) => volatileLines.has(i + 1))
          .map((l) => l.replace(/^\uFEFF/, ""));
        const header = readIfExists(absRoot, VOLATILE_REL).trimEnd() || `# Volatile Metadata (moved from ${rel})`;
        write(VOLATILE_REL, `${header}\n\n${lines.join("\n")}\n`, { modeFrom: rel });
        volatileArchiveFile = VOLATILE_REL;
        movedLineNumbers = volatile.map((m) => m.line);
        movedKeys = volatile.map((m) => m.key);
        actionsApplied.push(ids.volatile);
      }
      let l1Tokens = 0;
      for (const p of promoted) {
        const skillRel = `.claude/skills/${p.slug}/SKILL.md`;
        write(skillRel, buildSkillContentFromSection({ ...p, text: textOf(p.unit) }, rel), { modeFrom: rel });
        promotedSkills.push(skillRel);
        l1Tokens += skillL1Tokens(p, rel);
        actionsApplied.push(ids.promote);
      }
      if (offloaded.length > 0) {
        write(
          ARCHIVE_REL,
          `${[
            readIfExists(absRoot, ARCHIVE_REL).trimEnd() || "# Context Archive (offloaded by Leakmeter)",
            ...offloaded.map((u) => `<!-- source: ${rel} -->\n\n${tidyBlock(textOf(u))}`),
          ].join("\n\n")}\n`,
          { modeFrom: rel },
        );
        write(
          INDEX_REL,
          mergeArchiveIndex(
            readIfExists(absRoot, INDEX_REL),
            offloaded.map(
              (u) => `| \`${rel}\` → \`${ARCHIVE_REL}\` | ${u.heading.replace(/\|/g, "\\|")} | ${u.tokens.toLocaleString()} |`,
            ),
          ),
          { modeFrom: rel },
        );
        actionsApplied.push(ids.slim);
      }

      const moved = new Set([...promoted.map((p) => p.unit), ...offloaded]);
      const next =
        moved.size === 0
          ? matchFormat(content, dropLines(content, volatileLines)) // every other byte stays
          : matchFormat(
              content,
              joinWithPointers(units.filter((u) => !moved.has(u)).map(textOf), [
                ...promoted.map(skillPointer),
                ...offloaded.map(archivePointer),
              ]),
            );
      write(rel, next, { expected: content });
      totalSavedTokens += Math.max(0, loadedTokens(rel, content) - loadedTokens(rel, next) - l1Tokens);
    }

    for (const act of eligibleProjectActions.filter((a) => a.kind === "memory_truncation_guard")) {
      const rel = act.files[0];
      const original = readIfExists(absRoot, rel);
      const memPlan = planMemoryTruncationGuard(original, rel);
      if (!memPlan.needed) continue;
      const header =
        readIfExists(absRoot, MEMORY_ARCHIVE_REL).trimEnd() ||
        "# Memory Archive (offloaded to stay under 200 lines / 25 KB)";
      write(MEMORY_ARCHIVE_REL, `${header}\n\n${memPlan.archivedText}\n`, { modeFrom: rel });
      write(rel, memPlan.slimContent, { expected: original });
      totalSavedTokens += memPlan.savedTokens;
      actionsApplied.push(act.id);
    }
    snap.assertNothingLost();

    for (const mp of planProjectMcpSecretRedaction(absRoot)) {
      const id = `redact_project_mcp_secrets:${mp.file}`;
      if (!has(id) || mp.replacements.length === 0) continue;
      write(mp.file, mp.nextText, { expected: mp.content });
      actionsApplied.push(id);
    }

    const profileAct = eligibleProjectActions.find((a) => a.kind === "strict_mcp_profiles");
    if (profileAct) {
      const profiles = scan?.projectMcpProfiles ?? {};
      const mcpSource = [".mcp.json", "mcp.json"].find((f) => fs.existsSync(path.join(absRoot, f)));
      for (const rel of profileAct.files) {
        const profile = profiles[path.basename(rel)];
        if (profile && !fs.existsSync(path.join(absRoot, rel))) {
          write(rel, `${JSON.stringify(profile, null, 2)}\n`, mcpSource ? { modeFrom: mcpSource } : undefined);
        }
      }
      actionsApplied.push(profileAct.id);
    }

    // Opt-in project skill pruning
    if (pruneUnusedSkills || selectedSet?.has("prune_unused_skills:project")) {
      const pruneAct = eligibleProjectActions.find(
        (a) => a.kind === "prune_unused_skills" && a.scope === "project",
      );
      if (pruneAct) {
        const disabledRelDir = path.join(".claude", DISABLED_SKILLS_DIRNAME);
        for (const sk of pruneAct.skills ?? []) {
          const fromRel = path.join(".claude", "skills", sk.dirName);
          const toRel = path.join(disabledRelDir, sk.dirName);
          const fromAbs = assertInsideRoot(absRoot, path.join(absRoot, fromRel));
          const toAbs = assertInsideRoot(absRoot, path.join(absRoot, toRel));
          if (fs.existsSync(fromAbs) && !fs.existsSync(toAbs)) {
            snap.moveDir(fromRel, toRel);
            prunedSkills.push(fromRel.replace(/\\/g, "/"));
            totalSavedTokens += sk.l1Tokens ?? 0;
          }
        }
        if (prunedSkills.length > 0)
          actionsApplied.push("prune_unused_skills:project");
      }
    }

    return snap.backupRelDir;
  };

  let backupRelDir;
  try {
    backupRelDir = withSnapshot(absRoot, "remediation_apply", applyProject);
  } catch (err) {
    if (globalResult) {
      try {
        undoGlobalFixes(homeDir);
      } catch (undoErr) {
        err.message += ` The global changes are still in place: ${undoErr.message}`;
      }
    }
    throw err;
  }

  return {
    status: "applied",
    primaryFile: primaryRel,
    backupDir: backupRelDir,
    archiveFile: volatileArchiveFile,
    movedLineNumbers,
    movedKeys,
    movedCount: movedLineNumbers.length,
    skippedLowImpactCount: plan.skippedLowImpactVolatileCount,
    includeLowImpact,
    actionsApplied: Array.from(new Set(actionsApplied)),
    modifiedFiles: Array.from(modifiedFiles),
    createdFiles: Array.from(createdFiles),
    promotedSkills,
    prunedSkills,
    totalSavedTokens,
    globalResult,
  };
}

function sanitizePreviewLine(line) {
  const raw = String(line ?? "");
  const hits = scanSecrets(raw, "preview");
  if (hits.length > 0) {
    return `[redacted: ${hits.map((h) => `${h.kind} ${h.maskedPreview}`).join(", ")}]`;
  }
  return raw.length > 140 ? `${raw.slice(0, 137)}...` : raw;
}

/**
 * Generate a 100% read-only, secret-redacted diff preview for a single remediation action.
 */
export function previewRemediationAction(targetDir = ".", action, options = {}) {
  const resolvedInput = path.resolve(targetDir);
  let absRoot = resolvedInput;
  try {
    absRoot = fs.realpathSync(resolvedInput);
  } catch {
    absRoot = resolvedInput;
  }
  const includeLowImpact = Boolean(options.includeLowImpact);

  if (!action || typeof action !== "object") {
    return {
      actionId: "",
      kind: "unknown",
      scope: "project",
      summary: "No action provided",
      diffLines: [],
    };
  }

  // Validate symlink containment for all project-scoped targets before reading anything.
  if (action.scope === "project") {
    for (const rel of action.files ?? []) {
      assertInsideRoot(absRoot, path.join(absRoot, rel));
    }
  }

  const diffLines = [];
  let summary = action.titleEn ?? action.titleKo ?? action.id;

  const info = ["volatile_header", "promote_workflow_to_skill", "slim_instructions"].includes(action.kind)
    ? planInstructionFiles(absRoot, includeLowImpact, options.homeDir ?? null).find((i) =>
        action.targetFile ? i.rel === action.targetFile : i.isPrimary,
      )
    : null;
  const show = (line) => diffLines.push(sanitizePreviewLine(line));
  const showMoved = (unit) => {
    const lines = unit.text.split("\n").filter((l) => l.trim());
    for (const line of lines.slice(0, 6)) show(`- ${line}`);
    if (lines.length > 6) diffLines.push(`  ... (+${lines.length - 6} more line(s) of this section)`);
  };

  if (action.kind === "volatile_header" && info) {
    const allLines = info.content.split(/\r?\n/);
    diffLines.push(`--- ${info.rel}`, `+++ ${VOLATILE_REL} (append)`);
    for (const { line } of info.volatile) diffLines.push(`- L${line}: ${sanitizePreviewLine(allLines[line - 1])}`);
    diffLines.push(`+ [moved to ${VOLATILE_REL}]`);
    summary = `Move ${info.volatile.length} volatile header line(s) from ${info.rel} to ${VOLATILE_REL}`;
  } else if (action.kind === "promote_workflow_to_skill" && info) {
    for (const sec of info.promoted) {
      diffLines.push(`--- ${info.rel} (${sec.tokens.toLocaleString()}t, ${sec.lines} lines)`);
      showMoved(sec);
      show(`+ ${skillPointer(sec)}`);
      diffLines.push(`+++ .claude/skills/${sec.slug}/SKILL.md`);
      for (const line of buildSkillContentFromSection(sec, info.rel).split("\n").slice(0, 4)) show(`+ ${line}`);
    }
    summary = `Promote ${info.promoted.length} workflow section(s) from ${info.rel} into .claude/skills/`;
  } else if (action.kind === "slim_instructions" && info) {
    for (const sec of info.offloaded) {
      diffLines.push(`--- ${info.rel} (${sec.tokens.toLocaleString()}t, ${sec.lines} lines)`);
      showMoved(sec);
      show(`+ ${archivePointer(sec)}`);
    }
    diffLines.push(`+++ ${ARCHIVE_REL} (append)`, `+++ ${INDEX_REL} (append)`);
    summary = `Slim ${info.rel}: move ${info.offloaded.length} section(s) to ${ARCHIVE_REL}`;
  } else if (action.kind === "memory_truncation_guard") {
    const rel = action.files?.[0];
    const memPlan = planMemoryTruncationGuard(rel ? readIfExists(absRoot, rel) : "", rel);
    if (memPlan.needed) {
      diffLines.push(
        `--- ${rel} (${memPlan.beforeLines} lines)`,
        `+++ ${rel} (${memPlan.afterLines} lines)`,
        `+++ ${MEMORY_ARCHIVE_REL} (append)`,
      );
      const moved = memPlan.archivedText.split("\n").filter((l) => l.trim());
      for (const line of moved.slice(0, 12)) show(`- ${line}`);
      if (moved.length > 12) diffLines.push(`  ... (+${moved.length - 12} more moved line(s))`);
      diffLines.push(`+ ${MEMORY_POINTER}`);
      summary = `Move sections from ${rel} to ${MEMORY_ARCHIVE_REL} (${memPlan.beforeLines} -> ${memPlan.afterLines} lines)`;
    }
  } else if (action.kind === "redact_project_mcp_secrets") {
    const rel = action.files?.[0] ?? ".mcp.json";
    diffLines.push(`--- ${rel}`);
    diffLines.push(`+++ ${rel}`);
    for (const rep of action.replacements ?? []) {
      diffLines.push(`- L${rep.line}: "${rep.maskedPreview}"`);
      if (rep.envName) diffLines.push(`+ L${rep.line}: "\${${rep.envName}}"`);
    }
    diffLines.push("! The variable must be set wherever Claude Code starts (terminal, app icon, teammates).");
    summary = `Replace ${(action.replacements ?? []).length} plaintext secret(s) in ${rel} with env placeholders`;
  } else if (action.kind === "strict_mcp_profiles") {
    for (const rel of action.files ?? []) {
      const names = action.servers?.[path.basename(rel)] ?? [];
      diffLines.push(names.length > 0 ? `+++ ${rel} (${names.join(", ")})` : `+++ ${rel}`);
    }
    summary = `Generate ${(action.files ?? []).length} scoped --strict-mcp-config profile(s)`;
  } else if (action.kind === "prune_unused_skills") {
    const base = action.scope === "global" ? "~/.claude" : ".claude";
    const skills = action.skills ?? [];
    for (const sk of skills) {
      diffLines.push(
        `- ${base}/skills/${sk.dirName}/ (0 calls, ~${sk.l1Tokens ?? 0}t L1)`,
      );
      diffLines.push(`+ ${base}/${DISABLED_SKILLS_DIRNAME}/${sk.dirName}/`);
    }
    summary = `Move ${skills.length} unused ${action.scope} skill(s) to ${base}/${DISABLED_SKILLS_DIRNAME}/`;
  } else if (action.kind === "global_github_headers_helper") {
    diffLines.push("--- ~/.claude.json");
    diffLines.push("+++ ~/.claude.json");
    for (const srv of action.servers ?? []) {
      diffLines.push(
        `- [${srv.scope}] ${srv.name}.headers.Authorization: "Bearer ••••"`,
      );
      diffLines.push(
        `+ [${srv.scope}] ${srv.name}.headersHelper: "~/.claude/hooks/leakmeter-gh-headers.sh"`,
      );
    }
    diffLines.push(
      "+++ ~/.claude/hooks/leakmeter-gh-headers.sh (chmod 700, runs `gh auth token`)",
    );
    diffLines.push(
      "! Backup copy keeps plaintext token; rotate it once verified.",
    );
    summary = `Migrate ${(action.servers ?? []).length} GitHub MCP token(s) in ~/.claude.json to headersHelper`;
  } else if (action.kind === "global_subagent_ttl") {
    diffLines.push("--- ~/.claude/settings.json");
    diffLines.push("+++ ~/.claude/settings.json");
    if (action.previousValue != null) {
      diffLines.push(`- "subagentPromptCacheTtl": ${JSON.stringify(action.previousValue)}`);
    }
    diffLines.push('+ "subagentPromptCacheTtl": "1h"');
    diffLines.push(
      "! Trade-off: 1h writes cost 2.0x vs 1.25x (+60%); pays off only on >5m reuse.",
    );
    summary = 'Set subagentPromptCacheTtl to "1h" in ~/.claude/settings.json';
  } else {
    for (const rel of action.files ?? []) {
      diffLines.push(`  ${sanitizePreviewLine(rel)}`);
    }
  }

  return {
    actionId: action.id,
    kind: action.kind,
    scope: action.scope,
    summary,
    diffLines,
  };
}

export const DOCTOR_SKILL_CONTENT = [
  "---",
  "name: leakmeter-doctor",
  'description: "Closed-loop context & prompt-cache doctor using leakmeter CLI. Measure, present plan, get approval, apply fixes, propose prose diffs, and verify."',
  "---",
  "",
  "# Leakmeter Doctor (Closed-Loop Remediation)",
  "",
  "Run these 5 steps whenever the user invokes `/leakmeter-doctor`:",
  "1. **Measure (Read-Only)**: Run `leakmeter report --json` and `leakmeter fix --plan --json` (0 bytes uploaded, 0 files modified).",
  "2. **Present Plan & Ask Approval**: Summarize detected structural actions, estimated startup token savings, and optional global actions (`~/.claude`). Never modify files without explicit user approval.",
  "3. **Apply Approved Structural Fixes**: After approval, run `leakmeter fix --apply` (or `leakmeter fix -i` for per-item review; creates `.leakmeter-backup` for `--undo`). Never pass `--global` or `--prune-unused-skills` unless explicitly approved.",
  "4. **Semantic Diet (Human-Guided)**: Propose concrete diffs to compress remaining bloated prose in `CLAUDE.md` / `MEMORY.md` while keeping 100% of `Never` / `Always` / `Must` / security / build / test invariants intact. Apply only after user confirms the diff.",
  "5. **Verify & Proof**: Re-run `leakmeter --project-only --json` and report exact Before -> After startup tokens, grade, and `leakmeter fix --undo`.",
  "",
].join("\n");

export function installDoctorSkill({
  targetDir = ".",
  homeDir = os.homedir(),
  project = false,
} = {}) {
  const skillBody = DOCTOR_SKILL_CONTENT;

  if (project) {
    const absRoot = fs.realpathSync(path.resolve(targetDir));
    if (isHomeDir(absRoot, homeDir) || isHomeDir(absRoot)) {
      throw new Error("This is your home folder, not a project. Nothing was changed.");
    }
    const fileRel = path.join(".claude", "skills", "leakmeter-doctor", "SKILL.md");
    if (readIfExists(absRoot, fileRel) === skillBody) {
      return { status: "already_up_to_date", scope: "project", file: fileRel };
    }
    const { existed, backupRelDir } = withSnapshot(
      absRoot,
      "doctor_skill_install",
      (snap) => ({
        existed: snap.write(fileRel, skillBody),
        backupRelDir: snap.backupRelDir,
      }),
    );
    return {
      status: existed ? "updated" : "installed",
      scope: "project",
      file: fileRel.replace(/\\/g, "/"),
      backupDir: backupRelDir,
    };
  }

  const dest = path.join(
    homeDir,
    ".claude",
    "skills",
    "leakmeter-doctor",
    "SKILL.md",
  );
  const file = "~/.claude/skills/leakmeter-doctor/SKILL.md";
  const existed = fs.existsSync(dest);
  if (existed && fs.readFileSync(dest, "utf8") === skillBody) {
    return { status: "already_up_to_date", scope: "global", file, backupPath: null };
  }
  const backupPath = withGlobalJournal(homeDir, ({ record, writeFile }) => {
    writeFile(dest, "doctor-skill", skillBody);
    return record.backups[0]?.backupPath ?? null;
  });
  return {
    status: existed ? "updated" : "installed",
    scope: "global",
    file,
    backupPath,
  };
}

export function buildDoctorPrompt(plan, options = {}) {
  const lang = options.lang === "en" ? "en" : "ko";
  const projLines = (plan?.projectActions ?? []).map(
    (a) => `- [${a.risk}] ${lang === "en" ? a.titleEn : a.titleKo}`,
  );
  const globLines = (plan?.globalActions ?? []).map(
    (a) =>
      `- [${a.optInFlag ?? "--global"}] ${lang === "en" ? a.titleEn : a.titleKo}`,
  );
  if (lang === "en") {
    return [
      "Run a closed-loop Leakmeter optimization on this repository:",
      "1. Run `leakmeter report --json` and `leakmeter fix --plan --json` (read-only).",
      "2. Show me the plan and ask for approval BEFORE running `leakmeter fix --apply` (or `leakmeter fix -i` for per-item review; creates `.leakmeter-backup`).",
      projLines.length > 0
        ? "Detected project actions:\n" + projLines.join("\n")
        : "No structural project bloat detected.",
      globLines.length > 0
        ? "Optional global actions (never run without explicit approval):\n" + globLines.join("\n")
        : "",
      "3. Propose diffs to compress remaining long prose without dropping any Never/Always/Must/security/build/test invariants; apply only after I approve.",
      "4. Re-run `leakmeter --project-only --json` and report exact Before -> After numbers.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  return [
    "이 저장소에 Leakmeter 폐루프 최적화를 진행해줘:",
    "1. `leakmeter report --json`과 `leakmeter fix --plan --json`으로 현재 상태를 먼저 측정해(읽기 전용).",
    "2. `leakmeter fix --apply`(또는 항목별 검토 `leakmeter fix -i`, `.leakmeter-backup` 자동 생성)를 실행하기 전에 계획을 먼저 보여주고 승인을 받아.",
    projLines.length > 0
      ? "감지된 프로젝트 보완 항목:\n" + projLines.join("\n")
      : "구조적 프로젝트 비대화 항목 없음.",
    globLines.length > 0
      ? "선택적 전역 항목(명시적 승인 없이는 절대 실행 금지):\n" + globLines.join("\n")
      : "",
    "3. 남은 장문 규칙은 Never/Always/Must/보안/빌드/테스트 핵심 규칙을 100% 보존하며 압축 diff를 제안하고, 승인 후에만 적용해.",
    "4. `leakmeter --project-only --json`으로 재측정해 Before -> After 수치를 보고해.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function formatRemediationPlan(plan, options = {}) {
  const lang = options.lang === "en" ? "en" : "ko";
  const color = Boolean(options.color);
  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  if (!plan || plan.allActions.length === 0) {
    return c.green(
      lang === "en"
        ? "No automated remediation actions queued.\n"
        : "자동 보완 대기 항목이 없습니다.\n",
    );
  }

  const lines = [];
  lines.push(
    c.bold(
      c.cyan(
        lang === "en"
          ? `Auto-Remediation Plan (est. -${plan.estimatedSavedTokens.toLocaleString()}t safe project)`
          : `자동 보완 계획 (안전 프로젝트 예상 -${plan.estimatedSavedTokens.toLocaleString()}t)`,
      ),
    ),
  );
  lines.push(c.dim("─".repeat(72)));

  for (const a of plan.projectActions) {
    const badge =
      a.risk === "safe" ? c.green("[PROJECT]") : c.yellow("[OPT-IN]");
    const save =
      a.estimatedSavedTokens > 0
        ? c.green(` (-${a.estimatedSavedTokens.toLocaleString()}t)`)
        : "";
    lines.push(
      `  ${badge} ${c.bold(lang === "en" ? a.titleEn : a.titleKo)}${save}`,
    );
    lines.push(`           ${c.dim(lang === "en" ? a.detailEn : a.detailKo)}`);
  }

  for (const a of plan.globalActions) {
    const save =
      a.estimatedSavedTokens > 0
        ? c.green(` (-${a.estimatedSavedTokens.toLocaleString()}t)`)
        : "";
    lines.push(
      `  ${c.yellow("[GLOBAL]")}  ${c.bold(lang === "en" ? a.titleEn : a.titleKo)}${save}`,
    );
    lines.push(`           ${c.dim(lang === "en" ? a.detailEn : a.detailKo)}`);
  }

  if (plan.hasProjectFixes) {
    lines.push(
      c.dim(
        lang === "en"
          ? "\nRun `leakmeter fix -i` to review & approve item-by-item, or `leakmeter fix --apply` for safe [PROJECT] fixes (rollback: `leakmeter fix --undo`)."
          : "\n적용: `leakmeter fix -i` (항목별 diff 확인·승인) 또는 `leakmeter fix --apply` ([PROJECT] 안전 실행 · 원복: `leakmeter fix --undo`).",
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}
