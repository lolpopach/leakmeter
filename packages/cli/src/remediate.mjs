import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertInsideRoot,
  backupFile,
  createBackupSnapshotDir,
  fileHash,
  dedupeProseLinesPreservingCode,
  splitMarkdownSectionsWithText,
  toSlug,
  writeFileAtomic,
  writeSnapshotManifest,
} from "./applyDiet.mjs";
import {
  estimateTokens,
  extractImports,
  findVolatileCacheBreakerLines,
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  scanProject,
  scanSecrets,
} from "./scanner.mjs";
import { analyzeSkills } from "./skills.mjs";

const WORKFLOW_HEADING_RE =
  /\b(deploy|deployment|release|publish|testing|test\s+guide|workflow|runbook|migration|debug|debugging|ci\/cd|guide|how\s+to|checklist|playbook|procedure)\b|배포|릴리즈|테스트\s*가이드|워크플로|절차|가이드|체크리스트|마이그레이션|디버깅/i;
const GH_TOKEN_RE =
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/;
const GLOBAL_BACKUP_DIRNAME = ".leakmeter-global-backups";
const DISABLED_SKILLS_DIRNAME = "skills.disabled";
const MEMORY_SAFE_LINES = 175;
const MEMORY_SAFE_BYTES = 20_000;

let cachedHasGhCli = null;

function detectGhCli() {
  if (cachedHasGhCli !== null) return cachedHasGhCli;
  try {
    execFileSync("gh", ["--version"], { stdio: "ignore", timeout: 1500 });
    cachedHasGhCli = true;
  } catch {
    cachedHasGhCli = false;
  }
  return cachedHasGhCli;
}

function makeStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function inferEnvPlaceholder(rawSecret, fieldKey = "") {
  const s = String(rawSecret ?? "");
  if (GH_TOKEN_RE.test(s)) return "GITHUB_TOKEN";
  if (s.startsWith("sk-ant-")) return "ANTHROPIC_API_KEY";
  if (/^(?:sk|rk)_live_/.test(s)) return "STRIPE_SECRET_KEY";
  if (s.startsWith("sk-")) return "OPENAI_API_KEY";
  if (s.startsWith("AIza")) return "GEMINI_API_KEY";
  if (s.startsWith("npm_")) return "NPM_TOKEN";
  if (s.startsWith("AKIA")) return "AWS_ACCESS_KEY_ID";
  if (/^xox[baprs]-/.test(s)) return "SLACK_TOKEN";
  const cleanedKey = String(fieldKey ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/^_+|_+$/g, "");
  if (cleanedKey && cleanedKey !== "AUTHORIZATION") return cleanedKey;
  return "API_TOKEN";
}

function uniqueSlugs(sections) {
  const used = new Set();
  return sections.map((sec) => {
    const base = toSlug(sec.heading);
    let slug = base;
    let n = 2;
    while (used.has(slug)) {
      slug = `${base.slice(0, 36)}-${n++}`;
    }
    used.add(slug);
    return { ...sec, slug };
  });
}

function buildSkillContentFromSection(sec, sourceRel) {
  const cleanDesc =
    `${sec.heading.replace(/["\r\n]/g, " ").trim()} workflow extracted from ${sourceRel}. Load when running this procedure.`.slice(
      0,
      180,
    );
  return [
    "---",
    `name: ${sec.slug}`,
    `description: "${cleanDesc}"`,
    "---",
    "",
    sec.text.trim(),
    "",
  ].join("\n");
}

export function detectPromotableWorkflowSections(content, fileName) {
  if (!content || typeof content !== "string") return [];
  const sections = splitMarkdownSectionsWithText(content, fileName);
  const picked = sections.filter(
    (sec) =>
      !sec.isProtectedCore &&
      !sec.looksLikeChangelog &&
      ((WORKFLOW_HEADING_RE.test(sec.heading) && sec.tokens >= 300) ||
        (sec.hasLargeCodeBlock && sec.tokens >= 350)),
  );
  return uniqueSlugs(picked);
}

export function planMemoryTruncationGuard(content, relPath) {
  if (!content || typeof content !== "string") {
    return { needed: false, beforeLines: 0, afterLines: 0 };
  }
  const allLines = content.split(/\r?\n/);
  const beforeLines = allLines.length;
  const beforeBytes = Buffer.byteLength(content, "utf8");
  if (beforeLines <= MEMORY_MAX_LINES && beforeBytes <= MEMORY_MAX_BYTES) {
    return {
      needed: false,
      beforeLines,
      afterLines: beforeLines,
      beforeBytes,
      afterBytes: beforeBytes,
    };
  }

  const pointerLine = `> Older entries archived → \`@docs/memory-archive.md\``;
  const sections = splitMarkdownSectionsWithText(content, relPath);
  const kept = new Array(sections.length).fill(false);
  const trimmedSectionText = new Map();
  const archivedChunks = [];

  const lineCount = (txt) => txt.split(/\r?\n/).length;
  const byteCount = (txt) => Buffer.byteLength(txt, "utf8");

  let curLines = lineCount(pointerLine) + 2;
  let curBytes = byteCount(pointerLine) + 2;

  // Always keep Preamble (if reasonable) and protected core sections.
  sections.forEach((sec, idx) => {
    if (
      sec.isProtectedCore ||
      (idx === 0 && sec.heading === "(Preamble)" && sec.lines <= 40)
    ) {
      kept[idx] = true;
      curLines += sec.lines + 1;
      curBytes += byteCount(sec.text) + 2;
    }
  });

  // Keep most recent non-core sections first within safe budget.
  for (let idx = sections.length - 1; idx >= 0; idx--) {
    if (kept[idx]) continue;
    const sec = sections[idx];
    const sb = byteCount(sec.text) + 2;
    if (
      curLines + sec.lines + 1 <= MEMORY_SAFE_LINES &&
      curBytes + sb <= MEMORY_SAFE_BYTES
    ) {
      kept[idx] = true;
      curLines += sec.lines + 1;
      curBytes += sb;
    }
  }

  // Fallback for flat/single-section huge memory files (no headings or giant single section).
  if (kept.every((k) => !k) && sections.length > 0) {
    const sec = sections[sections.length - 1];
    const sl = sec.text.split(/\r?\n/);
    if (sl.length > 50) {
      const head = sl.slice(0, 5);
      const tail = sl.slice(-40);
      const archived = sl.slice(5, sl.length - 40);
      kept[sections.length - 1] = true;
      trimmedSectionText.set(
        sections.length - 1,
        [...head, "", ...tail].join("\n"),
      );
      archivedChunks.push(
        `## ${sec.heading} (archived from ${relPath})\n${archived.join("\n")}`,
      );
    }
  } else {
    // Also trim any kept huge single section if still over budget.
    sections.forEach((sec, idx) => {
      if (!kept[idx]) {
        archivedChunks.push(sec.text.trim());
      } else if (curLines > 190 && sec.lines > 80) {
        const sl = sec.text.split(/\r?\n/);
        const head = sl.slice(0, 3);
        const tail = sl.slice(-40);
        const archived = sl.slice(3, sl.length - 40);
        trimmedSectionText.set(idx, [...head, "", ...tail].join("\n"));
        archivedChunks.push(
          `## ${sec.heading} (older lines from ${relPath})\n${archived.join("\n")}`,
        );
        curLines = curLines - sec.lines + head.length + tail.length + 1;
      }
    });
  }

  // Final safety pass: if keeping protected core alone exceeded 190 lines, we can't safely shrink further.
  const keptTexts = [];
  sections.forEach((sec, idx) => {
    if (kept[idx]) {
      keptTexts.push((trimmedSectionText.get(idx) ?? sec.text).trim());
    }
  });
  keptTexts.push(pointerLine);

  const slimContent = `${keptTexts.filter(Boolean).join("\n\n").trim()}\n`;
  const afterLines = slimContent.split(/\r?\n/).length;
  const afterBytes = Buffer.byteLength(slimContent, "utf8");
  const archivedText = archivedChunks.filter(Boolean).join("\n\n").trim();

  if (!archivedText || afterLines >= beforeLines || afterLines > 190) {
    return {
      needed: false,
      beforeLines,
      afterLines,
      beforeBytes,
      afterBytes,
    };
  }

  return {
    needed: true,
    beforeLines,
    afterLines,
    beforeBytes,
    afterBytes,
    savedBytes: Math.max(0, beforeBytes - afterBytes),
    archivedSectionsCount: archivedChunks.length,
    slimContent,
    archivedText,
  };
}

function redactJsonMcpSecrets(parsed, rawSecrets) {
  const secretValues = new Set();
  const replacements = [];

  // Re-collect literal matched previews? No, match directly using scanSecrets per string leaf.
  const replaceLeaf = (serverName, fieldPath, keyName, val) => {
    if (typeof val !== "string" || !val || val.includes("${")) return val;
    const hits = scanSecrets(`${keyName}: ${val}`, "inline");
    // Also detect standalone secret value without key prefix
    const valHits = scanSecrets(val, "inline");
    if (hits.length === 0 && valHits.length === 0) return val;

    const isBearer = /^Bearer\s+(\S{12,})$/i.exec(val.trim());
    if (isBearer) {
      const tokenPart = isBearer[1];
      if (/^\$\{/.test(tokenPart)) return val;
      const envName = inferEnvPlaceholder(tokenPart, keyName);
      replacements.push({
        envName,
        server: serverName,
        fieldPath,
        placeholder: `Bearer \${${envName}}`,
        kind: (valHits[0] ?? hits[0])?.kind ?? "Bearer Token",
        maskedPreview: (valHits[0] ?? hits[0])?.maskedPreview ?? "••••",
      });
      secretValues.add(val);
      return `Bearer \${${envName}}`;
    }

    const envName = inferEnvPlaceholder(val, keyName);
    replacements.push({
      envName,
      server: serverName,
      fieldPath,
      placeholder: `\${${envName}}`,
      kind: (valHits[0] ?? hits[0])?.kind ?? "Secret",
      maskedPreview: (valHits[0] ?? hits[0])?.maskedPreview ?? "••••",
    });
    secretValues.add(val);
    return `\${${envName}}`;
  };

  const cloned = structuredClone(parsed);
  for (const mapKey of ["mcpServers", "mcp_servers"]) {
    const map = cloned?.[mapKey];
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    for (const [srvName, srvCfg] of Object.entries(map)) {
      if (!srvCfg || typeof srvCfg !== "object") continue;
      if (
        srvCfg.env &&
        typeof srvCfg.env === "object" &&
        !Array.isArray(srvCfg.env)
      ) {
        for (const [k, v] of Object.entries(srvCfg.env)) {
          srvCfg.env[k] = replaceLeaf(
            srvName,
            `${mapKey}.${srvName}.env.${k}`,
            k,
            v,
          );
        }
      }
      if (
        srvCfg.headers &&
        typeof srvCfg.headers === "object" &&
        !Array.isArray(srvCfg.headers)
      ) {
        for (const [k, v] of Object.entries(srvCfg.headers)) {
          srvCfg.headers[k] = replaceLeaf(
            srvName,
            `${mapKey}.${srvName}.headers.${k}`,
            k,
            v,
          );
        }
      }
      if (Array.isArray(srvCfg.args)) {
        srvCfg.args = srvCfg.args.map((arg, idx) =>
          replaceLeaf(
            srvName,
            `${mapKey}.${srvName}.args[${idx}]`,
            srvName,
            arg,
          ),
        );
      }
    }
  }

  return {
    nextObj: cloned,
    replacements,
    changed: replacements.length > 0 && rawSecrets >= 0,
  };
}

function planProjectMcpSecretRedaction(absRoot) {
  const results = [];
  for (const rel of [".mcp.json", "mcp.json"]) {
    const candidate = path.join(absRoot, rel);
    if (!fs.existsSync(candidate)) continue;
    let absFile;
    try {
      absFile = assertInsideRoot(absRoot, candidate);
    } catch {
      continue;
    }
    let content;
    let parsed;
    try {
      content = fs.readFileSync(absFile, "utf8");
      parsed = JSON.parse(content);
    } catch {
      continue;
    }
    const foundSecrets = scanSecrets(content, rel);
    if (foundSecrets.length === 0) continue;
    const { nextObj, replacements, changed } = redactJsonMcpSecrets(
      parsed,
      foundSecrets.length,
    );
    if (!changed) continue;
    // shortcut: checks leakmeter's own env as a proxy for the shell that starts Claude Code.
    const missingEnv = [...new Set(replacements.map((r) => r.envName))].filter(
      (n) => !process.env[n],
    );
    results.push({
      file: rel,
      replacements,
      missingEnv,
      nextJson: `${JSON.stringify(nextObj, null, 2)}\n`,
    });
  }
  return results;
}

function planGlobalGithubHeadersHelper(homeDir, hasGhCli) {
  const claudeJsonPath = path.join(homeDir, ".claude.json");
  if (!fs.existsSync(claudeJsonPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const matched = [];
  const checkMap = (map, scopeLabel) => {
    if (!map || typeof map !== "object" || Array.isArray(map)) return;
    for (const [name, cfg] of Object.entries(map)) {
      if (!cfg || typeof cfg !== "object" || cfg.headersHelper) continue;
      const auth = cfg.headers?.Authorization ?? cfg.headers?.authorization;
      if (typeof auth === "string" && GH_TOKEN_RE.test(auth)) {
        matched.push({ scopeLabel, name, map });
      }
    }
  };
  checkMap(parsed.mcpServers, "global");
  if (parsed.projects && typeof parsed.projects === "object") {
    for (const [projPath, projCfg] of Object.entries(parsed.projects)) {
      checkMap(projCfg?.mcpServers, path.basename(projPath) || "project");
    }
  }
  if (matched.length === 0) return null;

  const helperScriptPath = path.join(
    homeDir,
    ".claude",
    "hooks",
    "leakmeter-gh-headers.sh",
  );
  return {
    claudeJsonPath,
    helperScriptPath,
    hasGhCli: Boolean(hasGhCli),
    servers: matched.map((m) => ({ scope: m.scopeLabel, name: m.name })),
  };
}

function computePrimaryInstructionPlan(
  absRoot,
  primaryRel,
  originalContent,
  includeLowImpact,
) {
  const allVolatile = findVolatileCacheBreakerLines(originalContent, 35);
  const volatileToMove = includeLowImpact
    ? allVolatile
    : allVolatile.filter((m) => m.impact === "high");
  const skippedLowImpactCount = allVolatile.length - volatileToMove.length;

  const afterVolatileLines = (() => {
    if (volatileToMove.length === 0) return originalContent;
    const movedSet = new Set(volatileToMove.map((m) => m.line));
    const nl = originalContent.includes("\r\n") ? "\r\n" : "\n";
    return originalContent
      .split(/\r?\n/)
      .filter((_, idx) => !movedSet.has(idx + 1))
      .join(nl);
  })();

  const promotable = detectPromotableWorkflowSections(
    afterVolatileLines,
    primaryRel,
  );
  const promotableHeadings = new Set(
    promotable.map((p) => `${p.heading}::${p.tokens}`),
  );

  const sections = splitMarkdownSectionsWithText(
    afterVolatileLines,
    primaryRel,
  );
  const offloadedSections = [];
  let dedupeReducedTokens = 0;

  for (const sec of sections) {
    if (promotableHeadings.has(`${sec.heading}::${sec.tokens}`)) continue;
    if (sec.isProtectedCore) continue;
    if (sec.looksLikeChangelog || sec.hasLargeCodeBlock || sec.tokens >= 500) {
      offloadedSections.push(sec);
    } else {
      const deduped = dedupeProseLinesPreservingCode(sec.text.trim());
      if (deduped !== sec.text.trim()) {
        const diff = Math.max(0, sec.tokens - estimateTokens(deduped));
        dedupeReducedTokens += diff;
      }
    }
  }

  return {
    allVolatile,
    volatileToMove,
    skippedLowImpactCount,
    promotable,
    offloadedSections,
    dedupeReducedTokens,
  };
}

const GENERATED_ARCHIVE_RELS = new Set([
  "docs/context-archive.md",
  "docs/memory-archive.md",
  "docs/volatile-metadata.md",
  "docs/INDEX.md",
]);

function collectSecondaryInstructionFiles(absRoot, primaryRel) {
  const seenReal = new Set();
  const candidates = [];

  if (primaryRel) {
    const primaryAbs = path.join(absRoot, primaryRel);
    try {
      const safePrimary = assertInsideRoot(absRoot, primaryAbs);
      seenReal.add(fs.realpathSync(safePrimary));
      const primaryContent = fs.readFileSync(safePrimary, "utf8");
      const primaryDir = path.dirname(safePrimary);
      for (const imp of extractImports(primaryContent)) {
        const cleanImp = imp.replace(/^\.\//, "");
        const tryRel = path.resolve(primaryDir, cleanImp);
        const tryRoot = path.resolve(absRoot, cleanImp);
        for (const cand of [tryRel, tryRoot]) {
          try {
            const safe = assertInsideRoot(absRoot, cand);
            if (fs.existsSync(safe) && fs.statSync(safe).isFile()) {
              candidates.push(path.relative(absRoot, safe).replace(/\\/g, "/"));
              break;
            }
          } catch {
            // Skip symlinks or imports outside target project root.
          }
        }
      }
    } catch {
      // Ignore unreadable primary file.
    }
  }

  for (const fallback of [".claude/note.md", "AGENTS.md"]) {
    candidates.push(fallback);
  }

  const results = [];
  for (const rel of candidates) {
    const normRel = rel.replace(/\\/g, "/");
    if (
      GENERATED_ARCHIVE_RELS.has(normRel) ||
      normRel.startsWith(".leakmeter-backup/") ||
      normRel.startsWith(".contextdiet-backup/") ||
      normRel.includes("/skills.disabled/") ||
      normRel.includes("/.disabled/")
    ) {
      continue;
    }
    const candAbs = path.join(absRoot, normRel);
    if (!fs.existsSync(candAbs)) continue;
    let safeAbs;
    let real;
    try {
      safeAbs = assertInsideRoot(absRoot, candAbs);
      if (!fs.statSync(safeAbs).isFile()) continue;
      real = fs.realpathSync(safeAbs);
    } catch {
      continue;
    }
    if (seenReal.has(real)) continue;
    seenReal.add(real);
    const content = fs.readFileSync(safeAbs, "utf8");
    // Leave >200-line / >25KB memory files to memory_truncation_guard.
    if (planMemoryTruncationGuard(content, normRel).needed) continue;
    results.push({ rel: normRel, abs: safeAbs, content });
  }
  return results;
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
  const hasGhCli = options.hasGhCli ?? detectGhCli();

  const scan =
    options.scan ??
    scanProject(absRoot, {
      projectOnly,
      homeDir,
    });
  const telemetry = options.telemetry ?? null;

  const projectActions = [];
  const globalActions = [];
  let skippedLowImpactVolatileCount = 0;

  // 1-3. Primary instruction file (CLAUDE.md / .claude/CLAUDE.md / AGENTS.md)
  const primaryCandidates = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
  const primaryRel = primaryCandidates.find((rel) => {
    try {
      const p = assertInsideRoot(absRoot, path.join(absRoot, rel));
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });

  if (primaryRel) {
    const primaryAbs = path.join(absRoot, primaryRel);
    const content = fs.readFileSync(primaryAbs, "utf8");
    const isClaudeMd =
      primaryRel === "CLAUDE.md" || primaryRel === ".claude/CLAUDE.md";
    const info = computePrimaryInstructionPlan(
      absRoot,
      primaryRel,
      content,
      includeLowImpact,
    );
    skippedLowImpactVolatileCount = info.skippedLowImpactCount;

    if (isClaudeMd && info.volatileToMove.length > 0) {
      projectActions.push({
        id: "volatile_header",
        kind: "volatile_header",
        scope: "project",
        risk: "safe",
        files: [primaryRel, "docs/volatile-metadata.md"],
        estimatedSavedTokens: info.volatileToMove.length * 8,
        lineNumbers: info.volatileToMove.map((m) => m.line),
        titleKo: `상단 변동 메타데이터 ${info.volatileToMove.length}줄 분리`,
        titleEn: `Move ${info.volatileToMove.length} volatile header line(s) out of ${primaryRel}`,
        detailKo: `${primaryRel} 상단 35줄 변동 항목을 docs/volatile-metadata.md로 안전 이동`,
        detailEn: `Move top-35 volatile lines from ${primaryRel} to docs/volatile-metadata.md`,
      });
    }

    if (info.promotable.length > 0) {
      const saved = Math.max(
        0,
        info.promotable.reduce((s, p) => s + Math.max(0, p.tokens - 55), 0),
      );
      projectActions.push({
        id: "promote_workflow_to_skill",
        kind: "promote_workflow_to_skill",
        scope: "project",
        risk: "safe",
        files: [
          primaryRel,
          ...info.promotable.map((p) => `.claude/skills/${p.slug}/SKILL.md`),
        ],
        estimatedSavedTokens: saved,
        sections: info.promotable.map((p) => ({
          heading: p.heading,
          slug: p.slug,
          tokens: p.tokens,
        })),
        titleKo: `비대 절차 섹션 ${info.promotable.length}개 → Progressive Skill 승격`,
        titleEn: `Promote ${info.promotable.length} workflow section(s) to .claude/skills/`,
        detailKo: info.promotable
          .map((p) => `${p.heading}→.claude/skills/${p.slug}/SKILL.md`)
          .join(", "),
        detailEn: info.promotable
          .map((p) => `${p.heading}→.claude/skills/${p.slug}/SKILL.md`)
          .join(", "),
      });
    }

    if (info.offloadedSections.length > 0 || info.dedupeReducedTokens > 0) {
      const offloadSaved = info.offloadedSections.reduce(
        (s, sec) => s + Math.max(0, sec.tokens - 25),
        0,
      );
      projectActions.push({
        id: "slim_instructions",
        kind: "slim_instructions",
        targetFile: primaryRel,
        scope: "project",
        risk: "safe",
        files:
          info.offloadedSections.length > 0
            ? [primaryRel, "docs/context-archive.md", "docs/INDEX.md"]
            : [primaryRel],
        estimatedSavedTokens: offloadSaved + info.dedupeReducedTokens,
        offloadedCount: info.offloadedSections.length,
        dedupeReducedTokens: info.dedupeReducedTokens,
        titleKo:
          info.offloadedSections.length > 0
            ? `${primaryRel} 슬림화 (섹션 ${info.offloadedSections.length}개 아카이브 + 중복 정리)`
            : `${primaryRel} 중복 규칙 라인 정리`,
        titleEn:
          info.offloadedSections.length > 0
            ? `Slim ${primaryRel} (archive ${info.offloadedSections.length} section(s) + dedupe)`
            : `Deduplicate repeated prose lines in ${primaryRel}`,
        detailKo:
          "핵심 불변 규칙(Never/Always/Must/보안/빌드/테스트)은 100% 보존",
        detailEn:
          "Protected core invariants (Never/Always/Must/security/tests) stay intact",
      });
    }
  }

  // 3b. @-imported project instruction files (e.g. .claude/note.md) and secondary AGENTS.md
  for (const secFile of collectSecondaryInstructionFiles(absRoot, primaryRel)) {
    const info = computePrimaryInstructionPlan(
      absRoot,
      secFile.rel,
      secFile.content,
      includeLowImpact,
    );
    if (info.promotable.length > 0) {
      const saved = Math.max(
        0,
        info.promotable.reduce((s, p) => s + Math.max(0, p.tokens - 55), 0),
      );
      projectActions.push({
        id: `promote_workflow_to_skill:${secFile.rel}`,
        kind: "promote_workflow_to_skill",
        targetFile: secFile.rel,
        scope: "project",
        risk: "safe",
        files: [
          secFile.rel,
          ...info.promotable.map((p) => `.claude/skills/${p.slug}/SKILL.md`),
        ],
        estimatedSavedTokens: saved,
        sections: info.promotable.map((p) => ({
          heading: p.heading,
          slug: p.slug,
          tokens: p.tokens,
        })),
        titleKo: `${secFile.rel} 절차 섹션 ${info.promotable.length}개 → Progressive Skill 승격`,
        titleEn: `Promote ${info.promotable.length} workflow section(s) from ${secFile.rel} to .claude/skills/`,
        detailKo: info.promotable
          .map((p) => `${p.heading}→.claude/skills/${p.slug}/SKILL.md`)
          .join(", "),
        detailEn: info.promotable
          .map((p) => `${p.heading}→.claude/skills/${p.slug}/SKILL.md`)
          .join(", "),
      });
    }
    if (info.offloadedSections.length > 0 || info.dedupeReducedTokens > 0) {
      const offloadSaved = info.offloadedSections.reduce(
        (s, sec) => s + Math.max(0, sec.tokens - 25),
        0,
      );
      projectActions.push({
        id: `slim_instructions:${secFile.rel}`,
        kind: "slim_instructions",
        targetFile: secFile.rel,
        scope: "project",
        risk: "safe",
        files:
          info.offloadedSections.length > 0
            ? [secFile.rel, "docs/context-archive.md", "docs/INDEX.md"]
            : [secFile.rel],
        estimatedSavedTokens: offloadSaved + info.dedupeReducedTokens,
        offloadedCount: info.offloadedSections.length,
        dedupeReducedTokens: info.dedupeReducedTokens,
        titleKo:
          info.offloadedSections.length > 0
            ? `${secFile.rel} 슬림화 (섹션 ${info.offloadedSections.length}개 아카이브 + 중복 정리)`
            : `${secFile.rel} 중복 규칙 라인 정리`,
        titleEn:
          info.offloadedSections.length > 0
            ? `Slim ${secFile.rel} (archive ${info.offloadedSections.length} section(s) + dedupe)`
            : `Deduplicate repeated prose lines in ${secFile.rel}`,
        detailKo:
          "핵심 불변 규칙(Never/Always/Must/보안/빌드/테스트)은 100% 보존",
        detailEn:
          "Protected core invariants (Never/Always/Must/security/tests) stay intact",
      });
    }
  }

  // 4. Memory truncation guard (MEMORY.md / .claude/MEMORY.md / .claude/note.md)
  const memoryCandidates = [
    "MEMORY.md",
    ".claude/MEMORY.md",
    ".claude/note.md",
  ];
  const seenMem = new Set();
  for (const rel of memoryCandidates) {
    const absCand = path.join(absRoot, rel);
    if (!fs.existsSync(absCand)) continue;
    let real;
    try {
      real = fs.realpathSync(assertInsideRoot(absRoot, absCand));
    } catch {
      continue;
    }
    if (seenMem.has(real)) continue;
    seenMem.add(real);
    const content = fs.readFileSync(real, "utf8");
    const memPlan = planMemoryTruncationGuard(content, rel);
    if (memPlan.needed) {
      projectActions.push({
        id: `memory_truncation_guard:${rel}`,
        kind: "memory_truncation_guard",
        scope: "project",
        risk: "safe",
        files: [rel, "docs/memory-archive.md"],
        estimatedSavedTokens: Math.max(0, Math.round(memPlan.savedBytes / 4)),
        beforeLines: memPlan.beforeLines,
        afterLines: memPlan.afterLines,
        savedBytes: memPlan.savedBytes,
        titleKo: `${rel} 잘림 방지 (${memPlan.beforeLines}→${memPlan.afterLines}줄)`,
        titleEn: `Prevent truncation in ${rel} (${memPlan.beforeLines}→${memPlan.afterLines} lines)`,
        detailKo: `오래된 기록을 docs/memory-archive.md로 이동하고 핵심 규칙·최신 상태 보존`,
        detailEn: `Archive older entries to docs/memory-archive.md while keeping core & recent state`,
      });
    }
  }

  // 5. Project .mcp.json plaintext secret redaction
  const mcpSecretPlans = planProjectMcpSecretRedaction(absRoot);
  for (const mp of mcpSecretPlans) {
    projectActions.push({
      id: `redact_project_mcp_secrets:${mp.file}`,
      kind: "redact_project_mcp_secrets",
      scope: "project",
      risk: mp.missingEnv.length > 0 ? "manual" : "safe",
      files: [mp.file],
      estimatedSavedTokens: 0,
      replacements: mp.replacements,
      missingEnv: mp.missingEnv,
      titleKo: `${mp.file} 평문 시크릿 ${mp.replacements.length}건 → \${ENV_VAR} 치환`,
      titleEn: `Replace ${mp.replacements.length} plaintext secret(s) in ${mp.file} with \${ENV_VAR}`,
      detailKo:
        mp.missingEnv.length > 0
          ? `먼저 셸 설정에 ${mp.missingEnv.join(", ")} 값을 넣고 다시 --apply (지금 바꾸면 MCP 서버가 끊김) · 키 재발급 권장`
          : `치환 후 노출되었던 키는 재발급(rotate) 권장`,
      detailEn:
        mp.missingEnv.length > 0
          ? `Set ${mp.missingEnv.join(", ")} in your shell first, then rerun --apply (swapping now would break the MCP server) · rotate the key`
          : `Rotate any exposed secret key after redaction`,
    });
  }

  // 6. Strict MCP profiles for project .mcp.json / mcp.json
  const projectMcpFiles = [".mcp.json", "mcp.json"].filter((r) =>
    fs.existsSync(path.join(absRoot, r)),
  );
  const hasProjectMcpWeight =
    projectMcpFiles.length > 0 &&
    (() => {
      let count = 0;
      for (const rel of projectMcpFiles) {
        try {
          const parsed = JSON.parse(
            fs.readFileSync(path.join(absRoot, rel), "utf8"),
          );
          const map = parsed?.mcpServers ?? parsed?.mcp_servers ?? {};
          if (map && typeof map === "object") count += Object.keys(map).length;
        } catch {
          // ignore
        }
      }
      return (
        count >= 3 ||
        (scan?.findings ?? []).some((f) => f.ruleId === "MCP_HEAVY_OUTLIER")
      );
    })();
  if (
    hasProjectMcpWeight &&
    (scan?.mcpServers?.length ?? 0) > 0 &&
    scan?.mcpProfiles
  ) {
    const profileNames = Object.keys(scan.mcpProfiles);
    projectActions.push({
      id: "strict_mcp_profiles",
      kind: "strict_mcp_profiles",
      scope: "project",
      risk: "safe",
      files: profileNames.map((n) => `.claude/mcp-profiles/${n}`),
      estimatedSavedTokens: 0,
      titleKo: `작업별 --strict-mcp-config 프로파일 ${profileNames.length}종 생성`,
      titleEn: `Generate ${profileNames.length} scoped --strict-mcp-config profile(s)`,
      detailKo: `.claude/mcp-profiles/에 역할별 MCP JSON 분리 저장`,
      detailEn: `Write role-scoped MCP JSONs into .claude/mcp-profiles/`,
    });
  }

  // 7. Unused skills prune (opt-in)
  const skillsAudit =
    options.skillsAudit ??
    (telemetry?.behaviorTelemetry
      ? analyzeSkills({
          targetDir: absRoot,
          homeDir,
          days: options.days ?? 14,
          scan,
          telemetry,
          projectOnly: Boolean(options.projectOnly),
        })
      : null);
  if (skillsAudit?.ghostAudit?.status === "ok") {
    const unusedProjectSkills = skillsAudit.ghostAudit.unusedSkills.filter(
      (s) => s.scope === "project",
    );
    const unusedGlobalSkills = skillsAudit.ghostAudit.unusedSkills.filter(
      (s) => s.scope === "global",
    );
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
        detailKo: `\`leakmeter fix --apply --prune-unused-skills\`로 이동 (--undo 복원 가능)`,
        detailEn: `Pass --prune-unused-skills with --apply (reversible via --undo)`,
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
        detailKo: `\`leakmeter fix --apply --global --prune-unused-skills\` (--undo --global 복원)`,
        detailEn: `Pass --global --prune-unused-skills with --apply (reversible via --undo --global)`,
      });
    }
  }

  // 8. Global GitHub MCP plaintext token -> headersHelper (opt-in)
  const ghHelperPlan = !projectOnly
    ? planGlobalGithubHeadersHelper(homeDir, hasGhCli)
    : null;
  if (ghHelperPlan) {
    globalActions.push({
      id: "global_github_headers_helper",
      kind: "global_github_headers_helper",
      scope: "global",
      risk: "opt-in",
      optInFlag: "--global",
      hasGhCli: ghHelperPlan.hasGhCli,
      files: ["~/.claude.json", "~/.claude/hooks/leakmeter-gh-headers.sh"],
      servers: ghHelperPlan.servers,
      estimatedSavedTokens: 0,
      titleKo: ghHelperPlan.hasGhCli
        ? `~/.claude.json GitHub 토큰 → headersHelper(gh auth token) 전환`
        : `~/.claude.json GitHub 토큰 감지 (gh CLI 설치 필요)`,
      titleEn: ghHelperPlan.hasGhCli
        ? `Migrate ~/.claude.json GitHub token to headersHelper (gh auth token)`
        : `GitHub token found in ~/.claude.json (install gh CLI for headersHelper)`,
      detailKo: ghHelperPlan.hasGhCli
        ? `대상: ${ghHelperPlan.servers.map((s) => s.name).join(", ")} · \`--apply --global\`로 백업 후 전환 · 백업 파일엔 토큰이 평문으로 남으니 확인 뒤 토큰 재발급`
        : `\`gh auth login\` 후 \`leakmeter fix --apply --global\` 실행`,
      detailEn: ghHelperPlan.hasGhCli
        ? `Servers: ${ghHelperPlan.servers.map((s) => s.name).join(", ")} · apply with --apply --global · the backup still holds the token in plain text: rotate it once you're happy`
        : `Install & authenticate gh CLI before running --apply --global`,
    });
  }

  // 9. Evidence-gated global subagentPromptCacheTtl: "1h" (opt-in)
  const subWarm = telemetry?.subagentWarmTurns ?? 0;
  const over5mShare = telemetry?.subagentGapStats?.over5mSharePct ?? 0;
  if (!projectOnly && subWarm >= 5 && over5mShare >= 50) {
    const settingsPath = path.join(homeDir, ".claude", "settings.json");
    let alreadySet = false;
    try {
      const sj = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      alreadySet = sj?.subagentPromptCacheTtl === "1h";
    } catch {
      alreadySet = false;
    }
    if (!alreadySet) {
      globalActions.push({
        id: "global_subagent_ttl",
        kind: "global_subagent_ttl",
        scope: "global",
        risk: "opt-in",
        optInFlag: "--global",
        files: ["~/.claude/settings.json"],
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
    projectActions,
    globalActions,
    allActions,
    estimatedSavedTokens,
    hasProjectFixes: safeProjectActions.length > 0,
    hasGlobalFixes: globalActions.length > 0,
    skippedLowImpactVolatileCount,
  };
}

function writeJsonAtomic(file, obj, mode) {
  writeFileAtomic(file, `${JSON.stringify(obj, null, 2)}\n`, mode);
}

function forEachMcpMap(obj, fn) {
  fn(obj?.mcpServers, null);
  if (obj?.projects && typeof obj.projects === "object") {
    for (const [proj, cfg] of Object.entries(obj.projects))
      fn(cfg?.mcpServers, proj);
  }
}

// Undo only leakmeter's own keys, so edits Claude Code made after apply survive.
function revertOwnKeys(tag, target, backupPath, record) {
  if (!fs.existsSync(target)) return false;
  const cur = JSON.parse(fs.readFileSync(target, "utf8"));
  const before =
    backupPath && fs.existsSync(backupPath)
      ? JSON.parse(fs.readFileSync(backupPath, "utf8"))
      : {};
  if (tag === "settings") {
    if (before.subagentPromptCacheTtl === undefined)
      delete cur.subagentPromptCacheTtl;
    else cur.subagentPromptCacheTtl = before.subagentPromptCacheTtl;
  } else if (tag === "claude-json") {
    const beforeMaps = new Map();
    forEachMcpMap(before, (map, proj) => beforeMaps.set(proj, map));
    forEachMcpMap(cur, (map, proj) => {
      if (!map || typeof map !== "object") return;
      for (const [name, cfg] of Object.entries(map)) {
        if (!cfg || cfg.headersHelper !== record.helperScriptPath) continue;
        const oldHeaders = beforeMaps.get(proj)?.[name]?.headers;
        if (!oldHeaders) continue;
        cfg.headers = { ...oldHeaders, ...(cfg.headers ?? {}) };
        delete cfg.headersHelper;
      }
    });
  } else {
    return false;
  }
  writeJsonAtomic(target, cur, 0o600);
  return true;
}

function applyGlobalFixesInternal({
  homeDir,
  plan,
  pruneUnusedSkills,
  hasGhCli,
  selectedSet = null,
}) {
  const actionsToRun = plan.globalActions.filter((a) => {
    if (selectedSet !== null && !selectedSet.has(a.id)) return false;
    if (a.kind === "global_github_headers_helper") return Boolean(hasGhCli);
    if (a.kind === "global_subagent_ttl") return true;
    if (a.kind === "prune_unused_skills")
      return (
        Boolean(pruneUnusedSkills) || Boolean(selectedSet?.has(a.id))
      );
    return false;
  });
  if (actionsToRun.length === 0) return null;

  const stamp = makeStamp();
  const backupDir = path.join(homeDir, ".claude", GLOBAL_BACKUP_DIRNAME);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const record = {
    version: 1,
    createdAt: new Date().toISOString(),
    backups: [], // { target, backupPath, tag }
    createdFiles: [],
    createdTags: {},
    movedDirs: [], // { from, to }
    actionsApplied: [],
  };

  const backupGlobalFile = (targetPath, tag) => {
    if (!fs.existsSync(targetPath)) {
      record.createdFiles.push(targetPath);
      record.createdTags[targetPath] = tag;
      return null;
    }
    const backupPath = `${targetPath}.leakmeter-backup-${stamp}-${tag}.json`;
    fs.copyFileSync(targetPath, backupPath);
    try {
      fs.chmodSync(backupPath, 0o600);
    } catch {
      // ignore chmod errors
    }
    record.backups.push({ target: targetPath, backupPath, tag });
    return backupPath;
  };

  const recordPath = path.join(backupDir, `${stamp}.json`);
  // Save the undo record even if a later action throws.
  try {
    for (const act of actionsToRun) {
      if (act.kind === "global_github_headers_helper") {
        const ghPlan = planGlobalGithubHeadersHelper(homeDir, hasGhCli);
        if (!ghPlan || !ghPlan.hasGhCli) continue;
        backupGlobalFile(ghPlan.claudeJsonPath, "claude-json");
        const helperDir = path.dirname(ghPlan.helperScriptPath);
        fs.mkdirSync(helperDir, { recursive: true, mode: 0o700 });
        const helperExisted = fs.existsSync(ghPlan.helperScriptPath);
        if (helperExisted) {
          backupGlobalFile(ghPlan.helperScriptPath, "gh-helper");
        } else {
          record.createdFiles.push(ghPlan.helperScriptPath);
        }
        fs.writeFileSync(
          ghPlan.helperScriptPath,
          [
            "#!/bin/sh",
            'TOKEN="$(gh auth token 2>/dev/null)" || exit 1',
            '[ -n "$TOKEN" ] || exit 1',
            `printf '{"Authorization":"Bearer %s"}\\n' "$TOKEN"`,
            "",
          ].join("\n"),
          { mode: 0o700 },
        );

        record.helperScriptPath = ghPlan.helperScriptPath;
        const obj = JSON.parse(fs.readFileSync(ghPlan.claudeJsonPath, "utf8"));
        const patchMap = (map) => {
          if (!map || typeof map !== "object") return;
          for (const cfg of Object.values(map)) {
            if (!cfg || typeof cfg !== "object" || cfg.headersHelper) continue;
            const authKey =
              typeof cfg.headers?.Authorization === "string"
                ? "Authorization"
                : typeof cfg.headers?.authorization === "string"
                  ? "authorization"
                  : null;
            if (!authKey || !GH_TOKEN_RE.test(cfg.headers[authKey])) continue;
            cfg.headersHelper = ghPlan.helperScriptPath;
            delete cfg.headers[authKey];
            if (Object.keys(cfg.headers).length === 0) delete cfg.headers;
          }
        };
        forEachMcpMap(obj, patchMap);
        writeJsonAtomic(ghPlan.claudeJsonPath, obj, 0o600);
        record.actionsApplied.push("global_github_headers_helper");
      } else if (act.kind === "global_subagent_ttl") {
        const settingsPath = path.join(homeDir, ".claude", "settings.json");
        backupGlobalFile(settingsPath, "settings");
        let obj = {};
        if (fs.existsSync(settingsPath)) {
          obj = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
        } else {
          fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        }
        obj.subagentPromptCacheTtl = "1h";
        writeJsonAtomic(settingsPath, obj);
        record.actionsApplied.push("global_subagent_ttl");
      } else if (
        act.kind === "prune_unused_skills" &&
        (pruneUnusedSkills || selectedSet?.has(act.id))
      ) {
        const skillsRoot = path.join(homeDir, ".claude", "skills");
        // Outside skills/ so Claude Code cannot discover them.
        const disabledRoot = path.join(
          homeDir,
          ".claude",
          DISABLED_SKILLS_DIRNAME,
        );
        fs.mkdirSync(disabledRoot, { recursive: true });
        for (const sk of act.skills ?? []) {
          const from = path.join(skillsRoot, sk.dirName);
          const to = path.join(disabledRoot, sk.dirName);
          if (fs.existsSync(from) && !fs.existsSync(to)) {
            fs.renameSync(from, to);
            record.movedDirs.push({ from, to });
          }
        }
        if (record.movedDirs.length > 0) {
          record.actionsApplied.push("prune_unused_skills:global");
        }
      }
    }
  } finally {
    if (
      record.backups.length > 0 ||
      record.createdFiles.length > 0 ||
      record.movedDirs.length > 0
    ) {
      for (const b of record.backups) b.afterHash = fileHash(b.target);
      record.createdHashes = Object.fromEntries(
        record.createdFiles.map((f) => [f, fileHash(f)]),
      );
      fs.writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, {
        mode: 0o600,
      });
    }
  }
  if (record.actionsApplied.length === 0) return null;
  return {
    backupRecord: recordPath,
    actionsApplied: record.actionsApplied,
    backupsCount: record.backups.length,
    movedSkillsCount: record.movedDirs.length,
  };
}

export function undoGlobalFixes(homeDir = os.homedir()) {
  const backupDir = path.join(homeDir, ".claude", GLOBAL_BACKUP_DIRNAME);
  if (!fs.existsSync(backupDir)) {
    throw new Error(`No global backup snapshots found in ${backupDir}`);
  }
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const latest = files.pop();
  if (!latest) {
    throw new Error(`No global backup snapshots found in ${backupDir}`);
  }
  const recordPath = path.join(backupDir, latest);
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const restoredFiles = [];
  const removedFiles = [];

  // Claude Code rewrites ~/.claude.json often: never overwrite changes made after apply.
  const canRevertKeys = (tag) =>
    tag === "settings" || (tag === "claude-json" && record.helperScriptPath);
  const isChanged = (f, h) => h !== undefined && fileHash(f) !== h;
  const changed = [
    ...(record.backups ?? [])
      .filter((b) => isChanged(b.target, b.afterHash) && !canRevertKeys(b.tag))
      .map((b) => `${b.target} (backup: ${b.backupPath})`),
    ...Object.entries(record.createdHashes ?? {})
      .filter(
        ([f, h]) => isChanged(f, h) && !canRevertKeys(record.createdTags?.[f]),
      )
      .map(([f]) => f),
  ];
  if (changed.length > 0) {
    throw new Error(
      `Not undone: changed after apply: ${changed.join(", ")}. Backups kept; restore the parts you need by hand.`,
    );
  }

  for (const b of record.backups ?? []) {
    if (isChanged(b.target, b.afterHash)) {
      if (revertOwnKeys(b.tag, b.target, b.backupPath, record))
        restoredFiles.push(b.target);
      if (b.backupPath && fs.existsSync(b.backupPath))
        fs.unlinkSync(b.backupPath);
      continue;
    }
    if (b?.backupPath && fs.existsSync(b.backupPath)) {
      fs.mkdirSync(path.dirname(b.target), { recursive: true });
      fs.copyFileSync(b.backupPath, b.target);
      fs.unlinkSync(b.backupPath);
      restoredFiles.push(b.target);
    }
  }
  for (const f of record.createdFiles ?? []) {
    if (isChanged(f, record.createdHashes?.[f])) {
      if (revertOwnKeys(record.createdTags?.[f], f, null, record))
        restoredFiles.push(f);
      continue;
    }
    if (fs.existsSync(f)) {
      fs.unlinkSync(f);
      removedFiles.push(f);
    }
  }
  for (const m of [...(record.movedDirs ?? [])].reverse()) {
    if (m?.to && fs.existsSync(m.to) && !fs.existsSync(m.from)) {
      fs.mkdirSync(path.dirname(m.from), { recursive: true });
      fs.renameSync(m.to, m.from);
      restoredFiles.push(m.from);
      const p = path.dirname(m.to);
      if (
        path.basename(p) === DISABLED_SKILLS_DIRNAME &&
        fs.existsSync(p) &&
        fs.readdirSync(p).length === 0
      ) {
        fs.rmdirSync(p);
      }
    }
  }
  fs.unlinkSync(recordPath);
  if (fs.readdirSync(backupDir).length === 0) {
    fs.rmdirSync(backupDir);
  }
  return {
    snapshot: latest,
    restoredFiles,
    removedFiles,
  };
}

export function applyRemediationPlan(targetDir = ".", options = {}) {
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  const homeDir = options.homeDir ?? os.homedir();
  const includeLowImpact = Boolean(options.includeLowImpact);
  const pruneUnusedSkills = Boolean(options.pruneUnusedSkills);
  const applyGlobal = Boolean(options.global) && !options.projectOnly;
  const hasGhCli = options.hasGhCli ?? detectGhCli();
  const selectedSet =
    options.selectedActionIds != null
      ? new Set(options.selectedActionIds)
      : null;

  // Check primary file symlink containment strictly first.
  const primaryCandidates = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
  let primaryRel = null;
  for (const rel of primaryCandidates) {
    const absCand = path.join(absRoot, rel);
    if (fs.existsSync(absCand)) {
      assertInsideRoot(absRoot, absCand);
      primaryRel = rel;
      break;
    }
  }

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
      hasGhCli,
      includeLowImpact,
    });

  const eligibleProjectActions = plan.projectActions.filter((a) => {
    if (selectedSet !== null) {
      return (
        selectedSet.has(a.id) &&
        (a.risk === "safe" || a.kind === "prune_unused_skills")
      );
    }
    return (
      a.risk === "safe" ||
      (a.kind === "prune_unused_skills" && pruneUnusedSkills)
    );
  });

  // Pre-validate symlink safety for every planned project target BEFORE creating backup snapshot.
  for (const act of eligibleProjectActions) {
    for (const rel of act.files ?? []) {
      assertInsideRoot(absRoot, path.join(absRoot, rel));
    }
  }

  let globalResult = null;
  if (applyGlobal) {
    globalResult = applyGlobalFixesInternal({
      homeDir,
      plan,
      pruneUnusedSkills,
      hasGhCli,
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

  const { backupRelDir, backupAbsDir, backupFilesDir } =
    createBackupSnapshotDir(absRoot);
  const manifest = {
    version: 1,
    kind: "remediation_apply",
    createdAt: new Date().toISOString(),
    backedUpFiles: [],
    createdFiles: [],
    createdDirs: [],
    movedDirs: [],
  };

  const backedUpSet = new Set();
  const modifiedFiles = new Set();
  const createdFiles = new Set();
  const actionsApplied = [];
  const promotedSkills = [];
  const prunedSkills = [];
  let movedLineNumbers = [];
  let movedKeys = [];
  let volatileArchiveFile = null;
  let totalSavedTokens = 0;

  const trackBackup = (rel) => {
    if (backedUpSet.has(rel)) return false;
    backedUpSet.add(rel);
    const existed = fs.existsSync(
      assertInsideRoot(absRoot, path.join(absRoot, rel)),
    );
    backupFile(absRoot, rel, backupFilesDir, manifest);
    return existed;
  };

  // Primary and secondary instruction files unified transformation
  const allArchivedEntries = [];
  const applyInstructionFile = (
    fileRel,
    { runVolatile, runPromote, runSlim, promoteActionId, slimActionId },
  ) => {
    const fileAbs = assertInsideRoot(absRoot, path.join(absRoot, fileRel));
    if (!fs.existsSync(fileAbs)) return;
    const originalContent = fs.readFileSync(fileAbs, "utf8");
    const beforeTokens = estimateTokens(originalContent);
    const isClaudeMd =
      fileRel === "CLAUDE.md" || fileRel === ".claude/CLAUDE.md";
    const info = computePrimaryInstructionPlan(
      absRoot,
      fileRel,
      originalContent,
      includeLowImpact,
    );

    const newline = originalContent.includes("\r\n") ? "\r\n" : "\n";
    let workingContent = originalContent;

    trackBackup(fileRel);

    // 1. Volatile header move (primary CLAUDE.md only)
    if (runVolatile && isClaudeMd && info.volatileToMove.length > 0) {
      const movedSet = new Set(info.volatileToMove.map((m) => m.line));
      const allLines = originalContent.split(/\r?\n/);
      const keptLines = [];
      const movedLines = [];
      for (let i = 0; i < allLines.length; i++) {
        if (movedSet.has(i + 1)) movedLines.push(allLines[i]);
        else keptLines.push(allLines[i]);
      }
      workingContent = keptLines.join(newline);
      const archiveRel = "docs/volatile-metadata.md";
      const archiveAbs = assertInsideRoot(
        absRoot,
        path.join(absRoot, archiveRel),
      );
      const existed = trackBackup(archiveRel);
      fs.mkdirSync(path.dirname(archiveAbs), { recursive: true });
      const header = fs.existsSync(archiveAbs)
        ? `${fs.readFileSync(archiveAbs, "utf8").trimEnd()}\n\n`
        : `# Volatile Metadata (moved from ${fileRel})\n\n`;
      fs.writeFileSync(
        archiveAbs,
        `${header}${movedLines.join("\n")}\n`,
        "utf8",
      );
      (existed ? modifiedFiles : createdFiles).add(archiveRel);
      volatileArchiveFile = archiveRel;
      movedLineNumbers = info.volatileToMove.map((m) => m.line);
      movedKeys = info.volatileToMove.map((m) => m.key);
      actionsApplied.push("volatile_header");
    }

    // 2. Promote workflow sections & slim remaining sections
    if (runPromote || runSlim) {
      const promotableAll = detectPromotableWorkflowSections(
        workingContent,
        fileRel,
      );
      const promotableByKey = new Map(
        promotableAll.map((p) => [`${p.heading}::${p.tokens}`, p]),
      );
      const sections = splitMarkdownSectionsWithText(workingContent, fileRel);
      const keptBlocks = [];
      const skillPointers = [];
      const archivePointers = [];
      let fileArchivedCount = 0;
      let didDedupe = false;

      for (const sec of sections) {
        const key = `${sec.heading}::${sec.tokens}`;
        if (runPromote && promotableByKey.has(key)) {
          const p = promotableByKey.get(key);
          const skillDirRel = path.join(".claude", "skills", p.slug);
          const skillRel = path.join(skillDirRel, "SKILL.md");
          const skillAbs = assertInsideRoot(
            absRoot,
            path.join(absRoot, skillRel),
          );
          const existed = trackBackup(skillRel);
          if (!fs.existsSync(path.dirname(skillAbs))) {
            manifest.createdDirs.push(skillDirRel);
          }
          fs.mkdirSync(path.dirname(skillAbs), { recursive: true });
          fs.writeFileSync(
            skillAbs,
            buildSkillContentFromSection(p, fileRel),
            "utf8",
          );
          (existed ? modifiedFiles : createdFiles).add(
            skillRel.replace(/\\/g, "/"),
          );
          promotedSkills.push(skillRel.replace(/\\/g, "/"));
          skillPointers.push(
            `- **${p.heading}** (${p.tokens.toLocaleString()}t → skill) → \`.claude/skills/${p.slug}/SKILL.md\``,
          );
        } else if (!runPromote && promotableByKey.has(key)) {
          // Declining workflow promotion must not silently archive it under slim_instructions.
          keptBlocks.push(sec.text.trim());
        } else if (
          runSlim &&
          !sec.isProtectedCore &&
          (sec.looksLikeChangelog || sec.hasLargeCodeBlock || sec.tokens >= 500)
        ) {
          allArchivedEntries.push({ sourceRel: fileRel, sec });
          fileArchivedCount++;
          archivePointers.push(
            `- **${sec.heading}** (${sec.tokens.toLocaleString()}t archived) → \`@docs/context-archive.md#${toSlug(sec.heading)}\``,
          );
        } else if (runSlim && !sec.isProtectedCore) {
          const trimmed = sec.text.trim();
          const deduped = dedupeProseLinesPreservingCode(trimmed);
          if (deduped !== trimmed) didDedupe = true;
          keptBlocks.push(deduped);
        } else {
          keptBlocks.push(sec.text.trim());
        }
      }

      if (skillPointers.length > 0 && promoteActionId) {
        actionsApplied.push(promoteActionId);
      }
      if ((fileArchivedCount > 0 || didDedupe) && slimActionId) {
        actionsApplied.push(slimActionId);
      }

      const pointerLines = [...skillPointers, ...archivePointers];
      const pointerBlock =
        pointerLines.length > 0
          ? [
              "## On-Demand Context (`@docs/` / `.claude/skills/`)",
              ...pointerLines,
            ].join("\n")
          : "";
      workingContent = `${[...keptBlocks, pointerBlock].filter(Boolean).join("\n\n").trim()}\n`;
    }

    fs.writeFileSync(fileAbs, workingContent, "utf8");
    modifiedFiles.add(fileRel);
    const afterTokens = estimateTokens(workingContent);
    totalSavedTokens += Math.max(0, beforeTokens - afterTokens);
  };

  const runVolatile = eligibleProjectActions.some(
    (a) => a.kind === "volatile_header",
  );
  const primaryPromoteAct = eligibleProjectActions.find(
    (a) =>
      a.id === "promote_workflow_to_skill" ||
      (a.kind === "promote_workflow_to_skill" &&
        a.targetFile === primaryRel),
  );
  const primarySlimAct = eligibleProjectActions.find(
    (a) =>
      a.id === "slim_instructions" ||
      (a.kind === "slim_instructions" && a.targetFile === primaryRel),
  );
  if (primaryRel && (runVolatile || primaryPromoteAct || primarySlimAct)) {
    applyInstructionFile(primaryRel, {
      runVolatile,
      runPromote: Boolean(primaryPromoteAct),
      runSlim: Boolean(primarySlimAct),
      promoteActionId: primaryPromoteAct?.id ?? null,
      slimActionId: primarySlimAct?.id ?? null,
    });
  }

  const secondaryTargets = new Set();
  for (const act of eligibleProjectActions) {
    if (
      (act.kind === "promote_workflow_to_skill" ||
        act.kind === "slim_instructions") &&
      act.targetFile &&
      act.targetFile !== primaryRel
    ) {
      secondaryTargets.add(act.targetFile);
    }
  }
  for (const secRel of secondaryTargets) {
    const promoteAct = eligibleProjectActions.find(
      (a) =>
        a.kind === "promote_workflow_to_skill" && a.targetFile === secRel,
    );
    const slimAct = eligibleProjectActions.find(
      (a) => a.kind === "slim_instructions" && a.targetFile === secRel,
    );
    applyInstructionFile(secRel, {
      runVolatile: false,
      runPromote: Boolean(promoteAct),
      runSlim: Boolean(slimAct),
      promoteActionId: promoteAct?.id ?? null,
      slimActionId: slimAct?.id ?? null,
    });
  }

  if (allArchivedEntries.length > 0) {
    const docsArchiveRel = "docs/context-archive.md";
    const docsIndexRel = "docs/INDEX.md";
    const archiveAbs = assertInsideRoot(
      absRoot,
      path.join(absRoot, docsArchiveRel),
    );
    const indexAbs = assertInsideRoot(
      absRoot,
      path.join(absRoot, docsIndexRel),
    );
    const archExisted = trackBackup(docsArchiveRel);
    const idxExisted = trackBackup(docsIndexRel);
    fs.mkdirSync(path.dirname(archiveAbs), { recursive: true });
    const existingArchive =
      archExisted && fs.existsSync(archiveAbs)
        ? `${fs.readFileSync(archiveAbs, "utf8").trimEnd()}\n\n`
        : `# Context Archive (offloaded by Leakmeter)\n\n`;
    const newArchiveChunks = allArchivedEntries.map(
      ({ sourceRel, sec }) => `<!-- source: ${sourceRel} -->\n\n${sec.text.trim()}`,
    );
    fs.writeFileSync(
      archiveAbs,
      `${existingArchive}${newArchiveChunks.join("\n\n")}\n`,
      "utf8",
    );
    (archExisted ? modifiedFiles : createdFiles).add(docsArchiveRel);
    fs.writeFileSync(
      indexAbs,
      [
        "# docs/INDEX.md — On-Demand Context Map",
        "",
        "| Source File | Original Section | Tokens |",
        "|---|---|---:|",
        ...allArchivedEntries.map(
          ({ sourceRel, sec }) =>
            `| \`${sourceRel}\` → \`docs/context-archive.md\` | ${sec.heading} | ${sec.tokens.toLocaleString()} |`,
        ),
        "",
      ].join("\n"),
      "utf8",
    );
    (idxExisted ? modifiedFiles : createdFiles).add(docsIndexRel);
  }

  // Memory truncation guards
  for (const act of eligibleProjectActions.filter(
    (a) => a.kind === "memory_truncation_guard",
  )) {
    const rel = act.files[0];
    const absFile = assertInsideRoot(absRoot, path.join(absRoot, rel));
    const original = fs.readFileSync(absFile, "utf8");
    const memPlan = planMemoryTruncationGuard(original, rel);
    if (!memPlan.needed) continue;
    trackBackup(rel);
    fs.writeFileSync(absFile, memPlan.slimContent, "utf8");
    modifiedFiles.add(rel);

    const archRel = "docs/memory-archive.md";
    const archAbs = assertInsideRoot(absRoot, path.join(absRoot, archRel));
    const archExisted = trackBackup(archRel);
    fs.mkdirSync(path.dirname(archAbs), { recursive: true });
    const prefix = fs.existsSync(archAbs)
      ? `${fs.readFileSync(archAbs, "utf8").trimEnd()}\n\n`
      : `# Memory Archive (offloaded to stay under 200 lines / 25 KB)\n\n`;
    fs.writeFileSync(archAbs, `${prefix}${memPlan.archivedText}\n`, "utf8");
    (archExisted ? modifiedFiles : createdFiles).add(archRel);
    totalSavedTokens += Math.max(0, Math.round(memPlan.savedBytes / 4));
    actionsApplied.push(`memory_truncation_guard:${rel}`);
  }

  // Project .mcp.json secret redactions
  for (const mp of planProjectMcpSecretRedaction(absRoot)) {
    if (
      !eligibleProjectActions.some(
        (a) => a.id === `redact_project_mcp_secrets:${mp.file}`,
      )
    ) {
      continue;
    }
    // Swapping in ${VAR} before VAR exists would break the MCP server.
    if (mp.missingEnv.length > 0) continue;
    const absFile = assertInsideRoot(absRoot, path.join(absRoot, mp.file));
    trackBackup(mp.file);
    fs.writeFileSync(absFile, mp.nextJson, "utf8");
    modifiedFiles.add(mp.file);
    actionsApplied.push(`redact_project_mcp_secrets:${mp.file}`);
  }

  // Strict MCP profiles
  if (
    eligibleProjectActions.some((a) => a.kind === "strict_mcp_profiles") &&
    scan?.mcpProfiles
  ) {
    for (const [profileName, obj] of Object.entries(scan.mcpProfiles)) {
      const rel = path.join(".claude", "mcp-profiles", profileName);
      const abs = assertInsideRoot(absRoot, path.join(absRoot, rel));
      const existed = trackBackup(rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
      (existed ? modifiedFiles : createdFiles).add(rel.replace(/\\/g, "/"));
    }
    actionsApplied.push("strict_mcp_profiles");
  }

  // Opt-in project skill pruning
  if (pruneUnusedSkills || selectedSet?.has("prune_unused_skills:project")) {
    const pruneAct = eligibleProjectActions.find(
      (a) => a.kind === "prune_unused_skills" && a.scope === "project",
    );
    if (pruneAct) {
      const disabledRelDir = path.join(".claude", DISABLED_SKILLS_DIRNAME);
      const disabledAbsDir = assertInsideRoot(
        absRoot,
        path.join(absRoot, disabledRelDir),
      );
      fs.mkdirSync(disabledAbsDir, { recursive: true });
      for (const sk of pruneAct.skills ?? []) {
        const fromRel = path.join(".claude", "skills", sk.dirName);
        const toRel = path.join(disabledRelDir, sk.dirName);
        const fromAbs = assertInsideRoot(absRoot, path.join(absRoot, fromRel));
        const toAbs = assertInsideRoot(absRoot, path.join(absRoot, toRel));
        if (fs.existsSync(fromAbs) && !fs.existsSync(toAbs)) {
          fs.renameSync(fromAbs, toAbs);
          manifest.movedDirs.push({
            from: fromRel.replace(/\\/g, "/"),
            to: toRel.replace(/\\/g, "/"),
          });
          prunedSkills.push(fromRel.replace(/\\/g, "/"));
          totalSavedTokens += sk.l1Tokens ?? 0;
        }
      }
      if (prunedSkills.length > 0)
        actionsApplied.push("prune_unused_skills:project");
    }
  }

  writeSnapshotManifest(absRoot, backupAbsDir, manifest);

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

function findPrimaryInstructionFile(absRoot) {
  const candidates = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
  for (const rel of candidates) {
    const absCand = path.join(absRoot, rel);
    if (fs.existsSync(absCand)) {
      return assertInsideRoot(absRoot, absCand) && rel;
    }
  }
  return null;
}

function collectRemovedDuplicateLines(sections, promotableKeys, offloadedKeys) {
  const removed = [];
  for (const sec of sections) {
    const key = `${sec.heading}::${sec.tokens}`;
    if (sec.isProtectedCore || promotableKeys.has(key) || offloadedKeys.has(key)) {
      continue;
    }
    const seenNorm = new Set();
    let inFence = false;
    for (const line of sec.text.trim().split(/\r?\n/)) {
      if (/^(?:```|~~~)/.test(line.trim())) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const norm = line.trim().replace(/^[-*•]\s+/, "").toLowerCase();
      if (norm.length >= 24 && seenNorm.has(norm)) {
        removed.push(line);
      } else if (norm.length >= 24) {
        seenNorm.add(norm);
      }
    }
  }
  return removed;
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

  if (action.kind === "volatile_header") {
    const primaryRel =
      action.targetFile ??
      action.files?.[0] ??
      findPrimaryInstructionFile(absRoot);
    if (primaryRel) {
      const absPrimary = assertInsideRoot(
        absRoot,
        path.join(absRoot, primaryRel),
      );
      if (fs.existsSync(absPrimary)) {
        const content = fs.readFileSync(absPrimary, "utf8");
        const allLines = content.split(/\r?\n/);
        const info = computePrimaryInstructionPlan(
          absRoot,
          primaryRel,
          content,
          includeLowImpact,
        );
        const linesToShow = info.volatileToMove.length > 0
          ? info.volatileToMove
          : (action.lineNumbers ?? []).map((n) => ({ line: n }));
        diffLines.push(`--- ${primaryRel}`);
        diffLines.push("+++ docs/volatile-metadata.md (append)");
        for (const item of linesToShow.slice(0, 15)) {
          const lineText = allLines[item.line - 1] ?? "";
          diffLines.push(`- L${item.line}: ${sanitizePreviewLine(lineText)}`);
        }
        if (linesToShow.length > 15) {
          diffLines.push(`  ... (+${linesToShow.length - 15} more line(s))`);
        }
        diffLines.push("+ [moved to docs/volatile-metadata.md]");
        summary = `Move ${linesToShow.length} volatile header line(s) from ${primaryRel} to docs/volatile-metadata.md`;
      }
    }
  } else if (action.kind === "promote_workflow_to_skill") {
    const primaryRel =
      action.targetFile ??
      action.files?.[0] ??
      findPrimaryInstructionFile(absRoot);
    if (primaryRel) {
      const absPrimary = assertInsideRoot(
        absRoot,
        path.join(absRoot, primaryRel),
      );
      if (fs.existsSync(absPrimary)) {
        const content = fs.readFileSync(absPrimary, "utf8");
        const info = computePrimaryInstructionPlan(
          absRoot,
          primaryRel,
          content,
          includeLowImpact,
        );
        const sections =
          info.promotable.length > 0
            ? info.promotable
            : detectPromotableWorkflowSections(content, primaryRel);
        diffLines.push(`--- ${primaryRel}`);
        for (const sec of sections) {
          diffLines.push(
            `- ## ${sanitizePreviewLine(sec.heading)} (${sec.tokens.toLocaleString()}t, ${sec.lines} lines)`,
          );
          diffLines.push(
            `+ - **${sanitizePreviewLine(sec.heading)}** (${sec.tokens.toLocaleString()}t -> skill) -> \`.claude/skills/${sec.slug}/SKILL.md\``,
          );
        }
        for (const sec of sections) {
          const skillContent = buildSkillContentFromSection(sec, primaryRel);
          diffLines.push(`+++ .claude/skills/${sec.slug}/SKILL.md`);
          for (const fmLine of skillContent.split("\n").slice(0, 4)) {
            diffLines.push(`+ ${sanitizePreviewLine(fmLine)}`);
          }
        }
        summary = `Promote ${sections.length} workflow section(s) from ${primaryRel} into .claude/skills/`;
      }
    }
  } else if (action.kind === "slim_instructions") {
    const primaryRel =
      action.targetFile ??
      action.files?.[0] ??
      findPrimaryInstructionFile(absRoot);
    if (primaryRel) {
      const absPrimary = assertInsideRoot(
        absRoot,
        path.join(absRoot, primaryRel),
      );
      if (fs.existsSync(absPrimary)) {
        const content = fs.readFileSync(absPrimary, "utf8");
        const info = computePrimaryInstructionPlan(
          absRoot,
          primaryRel,
          content,
          includeLowImpact,
        );
        const afterVolatileLines = (() => {
          const isClaudeMd =
            primaryRel === "CLAUDE.md" || primaryRel === ".claude/CLAUDE.md";
          if (!isClaudeMd || info.volatileToMove.length === 0) return content;
          const movedSet = new Set(info.volatileToMove.map((m) => m.line));
          const nl = content.includes("\r\n") ? "\r\n" : "\n";
          return content
            .split(/\r?\n/)
            .filter((_, idx) => !movedSet.has(idx + 1))
            .join(nl);
        })();
        const promotableKeys = new Set(
          info.promotable.map((p) => `${p.heading}::${p.tokens}`),
        );
        const offloadedKeys = new Set(
          info.offloadedSections.map((o) => `${o.heading}::${o.tokens}`),
        );
        const allSections = splitMarkdownSectionsWithText(
          afterVolatileLines,
          primaryRel,
        );
        const removedDupes = collectRemovedDuplicateLines(
          allSections,
          promotableKeys,
          offloadedKeys,
        );

        diffLines.push(`--- ${primaryRel}`);
        if (info.offloadedSections.length > 0) {
          for (const sec of info.offloadedSections) {
            diffLines.push(
              `- ## ${sanitizePreviewLine(sec.heading)} (${sec.tokens.toLocaleString()}t, ${sec.lines} lines)`,
            );
            diffLines.push(
              `+ -> @docs/context-archive.md#${toSlug(sec.heading)}`,
            );
          }
          diffLines.push("+++ docs/context-archive.md");
          diffLines.push("+++ docs/INDEX.md");
        }
        for (const dup of removedDupes.slice(0, 10)) {
          diffLines.push(`- ${sanitizePreviewLine(dup)}`);
        }
        if (removedDupes.length > 10) {
          diffLines.push(`  ... (+${removedDupes.length - 10} more duplicate line(s))`);
        }
        summary = `Slim ${primaryRel}: archive ${info.offloadedSections.length} section(s), remove ${removedDupes.length} duplicate line(s)`;
      }
    }
  } else if (action.kind === "memory_truncation_guard") {
    const rel = action.files?.[0];
    if (rel) {
      const absFile = assertInsideRoot(absRoot, path.join(absRoot, rel));
      if (fs.existsSync(absFile)) {
        const content = fs.readFileSync(absFile, "utf8");
        const memPlan = planMemoryTruncationGuard(content, rel);
        diffLines.push(`--- ${rel} (${memPlan.beforeLines} lines)`);
        diffLines.push(`+++ ${rel} (${memPlan.afterLines} lines)`);
        diffLines.push("+++ docs/memory-archive.md");
        const archivedLines = (memPlan.archivedText ?? "")
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0);
        for (const line of archivedLines.slice(0, 6)) {
          diffLines.push(`- ${sanitizePreviewLine(line)}`);
        }
        if (archivedLines.length > 6) {
          diffLines.push(`  ... (+${archivedLines.length - 6} more archived line(s))`);
        }
        diffLines.push("+ > Older entries archived → `@docs/memory-archive.md`");
        summary = `Archive older entries from ${rel} (${memPlan.beforeLines} -> ${memPlan.afterLines} lines)`;
      }
    }
  } else if (action.kind === "redact_project_mcp_secrets") {
    const rel = action.files?.[0] ?? ".mcp.json";
    diffLines.push(`--- ${rel}`);
    diffLines.push(`+++ ${rel}`);
    for (const rep of action.replacements ?? []) {
      diffLines.push(`- ${rep.fieldPath}: "${rep.maskedPreview}"`);
      diffLines.push(`+ ${rep.fieldPath}: "${rep.placeholder}"`);
    }
    if ((action.missingEnv ?? []).length > 0) {
      diffLines.push(
        `! Missing env var(s): ${action.missingEnv.join(", ")} (set in shell before applying)`,
      );
    }
    summary = `Replace ${(action.replacements ?? []).length} plaintext secret(s) in ${rel} with env placeholders`;
  } else if (action.kind === "strict_mcp_profiles") {
    const profiles = options.scan?.mcpProfiles ?? null;
    for (const rel of action.files ?? []) {
      const name = path.basename(rel);
      const profileObj = profiles?.[name];
      const serverNames =
        profileObj?.mcpServers && typeof profileObj.mcpServers === "object"
          ? Object.keys(profileObj.mcpServers)
          : [];
      diffLines.push(
        serverNames.length > 0
          ? `+++ ${rel} (${serverNames.join(", ")})`
          : `+++ ${rel}`,
      );
    }
    summary = `Generate ${(action.files ?? []).length} scoped --strict-mcp-config profile(s)`;
  } else if (action.kind === "prune_unused_skills") {
    const base = action.scope === "global" ? "~/.claude" : ".claude";
    const skills = action.skills ?? [];
    for (const sk of skills.slice(0, 20)) {
      diffLines.push(
        `- ${base}/skills/${sk.dirName}/ (0 calls, ~${sk.l1Tokens ?? 0}t L1)`,
      );
      diffLines.push(`+ ${base}/${DISABLED_SKILLS_DIRNAME}/${sk.dirName}/`);
    }
    if (skills.length > 20) {
      diffLines.push(`  ... (+${skills.length - 20} more)`);
    }
    summary = `Move ${skills.length} unused ${action.scope} skill(s) to ${base}/${DISABLED_SKILLS_DIRNAME}/`;
  } else if (action.kind === "global_github_headers_helper") {
    diffLines.push("--- ~/.claude.json");
    diffLines.push("+++ ~/.claude.json");
    for (const srv of action.servers ?? []) {
      diffLines.push(
        `- [${srv.scope}] ${srv.name}.headers.Authorization: "Bearer gho_••••"`,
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
    const dirRel = path.join(".claude", "skills", "leakmeter-doctor");
    const fileRel = path.join(dirRel, "SKILL.md");
    const fileAbs = assertInsideRoot(absRoot, path.join(absRoot, fileRel));
    const { backupRelDir, backupAbsDir, backupFilesDir } =
      createBackupSnapshotDir(absRoot);
    const manifest = {
      version: 1,
      kind: "doctor_skill_install",
      createdAt: new Date().toISOString(),
      backedUpFiles: [],
      createdFiles: [],
      createdDirs: [],
    };
    const existed = fs.existsSync(fileAbs);
    backupFile(absRoot, fileRel, backupFilesDir, manifest);
    if (!fs.existsSync(path.dirname(fileAbs)))
      manifest.createdDirs.push(dirRel);
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true });
    fs.writeFileSync(fileAbs, skillBody, "utf8");
    writeSnapshotManifest(absRoot, backupAbsDir, manifest);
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
  let backupPath = null;
  const existed = fs.existsSync(dest);
  if (existed) {
    backupPath = `${dest}.leakmeter-backup-${makeStamp()}.md`;
    fs.copyFileSync(dest, backupPath);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, skillBody, "utf8");
  return {
    status: existed ? "updated" : "installed",
    scope: "global",
    file: "~/.claude/skills/leakmeter-doctor/SKILL.md",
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
