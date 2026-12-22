import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BACKUP_ROOT,
  isHomeDir,
  splitMarkdownSectionsWithText,
  toSlug,
  withSnapshot,
} from "./applyDiet.mjs";
import { estimateTokens, redactSecrets, scanProject } from "./scanner.mjs";
import { auditSessionsByAgent, mcpRecordFile } from "./sessionAudit.mjs";
import { mcpEvidence, readSkillRecord, skillEvidence, updateMcpRecord } from "./usageEvidence.mjs";

const SKILL_CATALOG_PATH = new URL("../data/skill-catalog.json", import.meta.url);
const PASSIVE_PLUGIN_RE =
  /(-lsp$|^ponytail$|^eli5$|^i-have-adhd$|output-style$|^hookify$|^security-guidance$)/i;
const WORKFLOW_HEADING_RE =
  /\b(deploy|deployment|release|publish|testing|test\s+guide|workflow|runbook|migration|debug|debugging|ci\/cd|guide|how\s+to|checklist|playbook|procedure)\b|배포|릴리즈|테스트\s*가이드|워크플로|절차|가이드|체크리스트|마이그레이션|디버깅/i;
const ANSI_RE = /\x1b\[[0-9;]*m/g;

let cachedBuiltinCatalog = null;
const marketplaceCache = new Map(); // path -> { mtimeMs, data }
const directoryCache = new Map(); // path -> { mtimeMs, data }

export const SKILL_TEMPLATES = {
  "context-hygiene": {
    id: "context-hygiene",
    description:
      "Audit and slim CLAUDE.md, MEMORY.md, and MCP startup context without dropping core invariants.",
    titleKo: "컨텍스트 위생 점검",
    body: `# Context Hygiene

Use this skill when \`CLAUDE.md\`, \`MEMORY.md\`, or startup context grows bloated or cache hit rates drop.

## Checklist
1. Run \`leakmeter fix --plan --json\` to inspect volatile header lines and bloat.
2. Keep invariant rules (\`Never\`, \`Always\`, \`Must\`, security, build/test commands) intact at the top.
3. Move changelogs, dated progress notes, and long code examples (>20 lines) to \`docs/\` and keep 1-line \`@docs/...\` pointers.
4. Keep \`MEMORY.md\` strictly under 200 lines and 25 KB to avoid silent truncation.
5. Re-run \`leakmeter --project-only --json\` to verify startup token reduction.
`,
  },
  "release-check": {
    id: "release-check",
    description:
      "Run pre-release checks covering tests, typecheck, build, packaging, and version parity before tagging.",
    titleKo: "릴리즈 전 검증",
    body: `# Release Check

Run this workflow before committing a release bump or pushing a \`v*\` tag.

## Steps
1. Verify test suite passes with zero failures (\`npm test\`).
2. Verify types and production build (\`npm run typecheck && npm run build\`).
3. Confirm package version matches CLI \`VERSION\` constant and \`git diff\` has no stray secrets or debug files.
4. Run \`npm pack --dry-run\` inside the published package directory to inspect bundled files.
5. Wait for explicit user confirmation before pushing tags or publishing.
`,
  },
  "session-handoff": {
    id: "session-handoff",
    description:
      "Write a compact session handoff summary before /clear so new sessions start clean with low cache-write cost.",
    titleKo: "세션 인수인계 요약",
    body: `# Session Handoff

Use before \`/clear\` or when stepping away past the prompt-cache TTL window.

## Output Format (<= 30 lines)
- **Goal**: 1 sentence stating what is being built or fixed.
- **Done**: Verified edits and passing commands only.
- **Pending**: Exact next file(s) and verification step.
- **Gotchas**: Constraints, failing checks, or non-obvious decisions.
`,
  },
};

function readJsonSafe(filePath, maxBytes = 256 * 1024) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function parseFrontmatterMini(content) {
  const m = String(content).match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return { fmBytes: 0, name: null, description: null };
  const fmText = m[0];
  let name = null;
  let description = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
  }
  return { fmBytes: fmText.length, fmText, name, description };
}

function normalizeSlug(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .split("@")[0]
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function displayCols(str) {
  const clean = String(str).replace(ANSI_RE, "");
  let w = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0);
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      cp === 0x26a0
    ) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

function fitOverlayLine(str, maxCols) {
  const raw = String(str).replace(/[\r\n]+/g, " ");
  if (maxCols <= 0) return "";
  if (displayCols(raw) <= maxCols) return raw;
  const target = Math.max(1, maxCols - 1);
  let cols = 0;
  let out = "";
  let i = 0;
  let sawAnsi = false;
  while (i < raw.length) {
    if (raw[i] === "\x1b" && raw[i + 1] === "[") {
      const m = raw.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) {
        out += m[0];
        sawAnsi = true;
        i += m[0].length;
        continue;
      }
    }
    const cp = raw.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = displayCols(ch);
    if (cols + cw > target) {
      out += "…";
      break;
    }
    out += ch;
    cols += cw;
    i += ch.length;
  }
  if (sawAnsi && !out.endsWith("\x1b[0m")) out += "\x1b[0m";
  return out;
}

export function loadBuiltinSkillCatalog() {
  if (cachedBuiltinCatalog) return cachedBuiltinCatalog;
  const raw = JSON.parse(fs.readFileSync(SKILL_CATALOG_PATH, "utf8"));
  cachedBuiltinCatalog = Array.isArray(raw) ? raw : [];
  return cachedBuiltinCatalog;
}

export function loadLocalOfficialCatalog(homeDir = os.homedir(), options = {}) {
  const includeDirectoryCache = Boolean(options.includeDirectoryCache);
  const builtin = loadBuiltinSkillCatalog();
  const marketPath = path.join(
    homeDir,
    ".claude",
    "plugins",
    "marketplaces",
    "claude-plugins-official",
    ".claude-plugin",
    "marketplace.json",
  );
  const dirCachePath = path.join(
    homeDir,
    ".claude",
    "plugins",
    "plugin-directory-cache-v2.json",
  );

  let marketBySlug = null;
  let marketplaceCount = 0;
  try {
    const stat = fs.statSync(marketPath);
    if (stat.isFile() && stat.size <= 4 * 1024 * 1024) {
      const cached = marketplaceCache.get(marketPath);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        marketBySlug = cached.data;
      } else {
        const parsed = JSON.parse(fs.readFileSync(marketPath, "utf8"));
        const map = new Map();
        for (const p of Array.isArray(parsed?.plugins) ? parsed.plugins : []) {
          if (p && typeof p.name === "string" && p.name.trim()) {
            map.set(p.name.trim().toLowerCase(), p);
          }
        }
        marketBySlug = map;
        marketplaceCache.set(marketPath, { mtimeMs: stat.mtimeMs, data: map });
      }
      marketplaceCount = marketBySlug.size;
    }
  } catch {
    marketBySlug = null;
  }

  let reviewedBySlug = null;
  let reviewedDirectoryCount = 0;
  if (includeDirectoryCache) {
    try {
      const stat = fs.statSync(dirCachePath);
      if (stat.isFile() && stat.size <= 24 * 1024 * 1024) {
        const cached = directoryCache.get(dirCachePath);
        if (cached && cached.mtimeMs === stat.mtimeMs) {
          reviewedBySlug = cached.data;
        } else {
          const parsed = JSON.parse(fs.readFileSync(dirCachePath, "utf8"));
          const map = new Map();
          const entryNames = parsed?.entryNames ?? {};
          for (const listing of Array.isArray(parsed?.listings) ? parsed.listings : []) {
            const surfaces = Array.isArray(listing?.surfaces) ? listing.surfaces : [];
            const reviewState = listing?.checks?.review?.state;
            if (!surfaces.includes("claude_code") || reviewState !== "done") continue;
            const byType = listing?.checks?.review?.by?.type ?? "partner";
            const slug = normalizeSlug(entryNames[listing.id] ?? listing.name);
            if (!slug) continue;
            map.set(slug, {
              slug,
              name: listing.name ?? slug,
              summary: typeof listing.summary === "string" ? listing.summary : "",
              reviewedBy: byType === "anthropic" ? "anthropic" : "partner",
              repoUrl: listing?.source?.repository?.url ?? null,
            });
          }
          reviewedBySlug = map;
          directoryCache.set(dirCachePath, { mtimeMs: stat.mtimeMs, data: map });
        }
        reviewedDirectoryCount = reviewedBySlug.size;
      }
    } catch {
      reviewedBySlug = null;
    }
  }

  const catalogEntries = builtin.map((entry) => {
    const slugKey = String(entry.slug ?? entry.id).toLowerCase();
    const liveMarket = marketBySlug?.get(slugKey) ?? null;
    const liveReview = reviewedBySlug?.get(slugKey) ?? null;
    return {
      ...entry,
      category: liveMarket?.category || entry.category,
      summaryEn:
        (typeof liveMarket?.description === "string" && liveMarket.description.trim()) ||
        (liveReview?.summary && liveReview.summary.trim()) ||
        entry.summaryEn,
      reviewedBy: liveReview?.reviewedBy ?? entry.reviewedBy,
      sourceUrl: liveReview?.repoUrl || entry.sourceUrl,
      verifiedInLocalMarketplace: Boolean(liveMarket),
      verifiedInDirectoryCache: Boolean(liveReview),
    };
  });

  const source =
    marketBySlug && reviewedBySlug
      ? "local-directory+marketplace"
      : marketBySlug
        ? "local-marketplace"
        : reviewedBySlug
          ? "local-directory"
          : "builtin-fallback";

  return {
    catalogEntries,
    source,
    marketplaceCount,
    reviewedDirectoryCount,
  };
}

function scanSkillDir(skillsDir, scope, absRootForRel) {
  const out = [];
  if (!fs.existsSync(skillsDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (
      ent.name.startsWith(".") ||
      ent.name === ".disabled" ||
      ent.name === ".trash" ||
      ent.name === "synced" ||
      redactSecrets(ent.name) !== ent.name // control characters, or a key pasted as a name
    ) {
      continue;
    }
    const skillMdPath = path.join(skillsDir, ent.name, "SKILL.md");
    if (!fs.existsSync(skillMdPath)) continue;
    try {
      const stat = fs.statSync(skillMdPath);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const content = fs.readFileSync(skillMdPath, "utf8");
      const fm = parseFrontmatterMini(content);
      const totalTokens = estimateTokens(content);
      const l1Tokens = fm.fmText ? estimateTokens(fm.fmText) : Math.min(80, totalTokens);
      const l2Tokens = Math.max(0, totalTokens - l1Tokens);
      const relPath =
        scope === "project"
          ? path.relative(absRootForRel, path.join(skillsDir, ent.name)).replace(/\\/g, "/")
          : `~/.claude/skills/${ent.name}`;
      out.push({
        dirName: ent.name,
        name: redactSecrets(fm.name || ent.name),
        addedMs: fs.statSync(path.join(skillsDir, ent.name)).birthtimeMs || stat.mtimeMs,
        scope,
        relPath,
        l1Tokens,
        l2Tokens,
        isHeavyL2: l2Tokens > 2500,
      });
    } catch {
      // skip unreadable skill
    }
  }
  return out;
}

export function detectInstalledAssets({ targetDir = ".", homeDir = os.homedir() } = {}) {
  const absTarget = path.resolve(targetDir);
  const absHome = path.resolve(homeDir);
  const skills = [];

  if (absTarget !== absHome) {
    skills.push(
      ...scanSkillDir(path.join(absTarget, ".claude", "skills"), "project", absTarget),
    );
  }
  skills.push(...scanSkillDir(path.join(absHome, ".claude", "skills"), "global", absHome));

  const installedPluginsJson = readJsonSafe(
    path.join(absHome, ".claude", "plugins", "installed_plugins.json"),
    1024 * 1024,
  );
  const settingsJson = readJsonSafe(
    path.join(absHome, ".claude", "settings.json"),
    512 * 1024,
  );
  const enabledMap =
    settingsJson?.enabledPlugins && typeof settingsJson.enabledPlugins === "object"
      ? settingsJson.enabledPlugins
      : {};
  const pluginEntries =
    installedPluginsJson?.plugins && typeof installedPluginsJson.plugins === "object"
      ? installedPluginsJson.plugins
      : {};

  const pluginIds = new Set([...Object.keys(pluginEntries), ...Object.keys(enabledMap)]);
  const plugins = [];
  for (const id of Array.from(pluginIds).sort()) {
    const enabled = id in enabledMap ? Boolean(enabledMap[id]) : true;
    if (!enabled) continue;
    const atIdx = id.indexOf("@");
    const slug = atIdx >= 0 ? id.slice(0, atIdx) : id;
    const marketplace = atIdx >= 0 ? id.slice(atIdx + 1) : "unknown";
    const metaArr = Array.isArray(pluginEntries[id]) ? pluginEntries[id] : [];
    const version = metaArr[0]?.version ?? null;
    plugins.push({
      id,
      slug,
      marketplace,
      version,
      isPassiveLike: PASSIVE_PLUGIN_RE.test(slug),
    });
  }

  const installedSlugs = new Set();
  for (const s of skills) {
    installedSlugs.add(normalizeSlug(s.dirName));
    installedSlugs.add(normalizeSlug(s.name));
  }
  for (const p of plugins) {
    installedSlugs.add(normalizeSlug(p.slug));
  }

  return { skills, plugins, installedSlugs };
}

export function detectProjectSignals(targetDir = ".") {
  const absRoot = path.resolve(targetDir);
  const signals = new Set();
  const labels = [];

  const add = (sig, label) => {
    if (!signals.has(sig)) {
      signals.add(sig);
      if (label && !labels.includes(label)) labels.push(label);
    }
  };

  const pkg = readJsonSafe(path.join(absRoot, "package.json"), 256 * 1024);
  if (pkg && typeof pkg === "object") {
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
      ...(pkg.peerDependencies ?? {}),
    };
    if ("next" in allDeps) add("next", "Next.js");
    if ("react" in allDeps) add("react", "React");
    if ("tailwindcss" in allDeps) add("tailwindcss", "Tailwind CSS");
    if ("typescript" in allDeps) add("typescript", "TypeScript");
    if ("vitest" in allDeps) add("vitest", "Vitest");
    if ("jest" in allDeps) add("jest", "Jest");
    if ("playwright" in allDeps || "@playwright/test" in allDeps) add("playwright", "Playwright");
    if ("wrangler" in allDeps || "@cloudflare/workers-types" in allDeps)
      add("cloudflare", "Cloudflare Workers");
    if ("@supabase/supabase-js" in allDeps || "supabase" in allDeps) add("supabase", "Supabase");
    if ("vite" in allDeps) add("vite", "Vite");
    if ("eslint" in allDeps) add("eslint", "ESLint");
    if ("prisma" in allDeps) add("prisma", "Prisma");
    if ("drizzle-orm" in allDeps) add("drizzle", "Drizzle");
  }

  const exists = (rel) => fs.existsSync(path.join(absRoot, rel));
  if (exists("tsconfig.json")) add("typescript", "TypeScript");
  if (
    exists("next.config.ts") ||
    exists("next.config.mjs") ||
    exists("next.config.js")
  ) {
    add("next", "Next.js");
  }
  if (exists("wrangler.jsonc") || exists("wrangler.toml") || exists("wrangler.json")) {
    add("cloudflare", "Cloudflare Workers");
  }
  if (
    exists("playwright.config.ts") ||
    exists("playwright.config.mjs") ||
    exists("playwright.config.js")
  ) {
    add("playwright", "Playwright");
  }
  if (exists("vercel.json")) add("vercel", "Vercel");
  if (exists("supabase")) add("supabase", "Supabase");
  if (exists("Package.swift")) add("swift", "Swift");
  try {
    for (const ent of fs.readdirSync(absRoot, { withFileTypes: true })) {
      if (
        ent.isDirectory() &&
        (ent.name.endsWith(".xcodeproj") || ent.name.endsWith(".xcworkspace"))
      ) {
        add("swift", "Swift");
        break;
      }
    }
  } catch {
    // ignore unreadable root
  }
  if (exists("pyproject.toml") || exists("requirements.txt")) add("python", "Python");
  if (exists("Cargo.toml")) add("rust", "Rust");
  if (exists("go.mod")) add("go", "Go");
  if (exists(".github/workflows")) add("github-actions", "GitHub Actions");
  if (exists(".git")) add("git", "Git");
  if (exists("CLAUDE.md") || exists(".claude/CLAUDE.md")) add("claude-md", null);
  if (exists(".claude/skills")) add("claude-skills", null);

  return { signals, detectedStackLabels: labels };
}

function keyMatchesUsage(names, countMapObj) {
  const keys = Object.keys(countMapObj ?? {});
  if (keys.length === 0) return 0;
  let total = 0;
  const plain = (n) => String(n ?? "").trim().replace(/^\//, "").toLowerCase().replace(/_/g, "-");
  const targets = names
    .map(plain)
    .filter(Boolean);
  for (const rawKey of keys) {
    const lk = plain(rawKey);
    const matched = targets.some(
      (t) => lk === t || lk.endsWith(`:${t}`) || lk.startsWith(`${t}:`),
    );
    if (matched) total += Number(countMapObj[rawKey] ?? 0) || 0;
  }
  return total;
}

export function mcpKeyMatchesUsage(cleanKey, mcpServerCounts) {
  const target = String(cleanKey ?? "").trim().toLowerCase();
  if (!target) return 0;
  let total = 0;
  for (const [rawKey, count] of Object.entries(mcpServerCounts ?? {})) {
    const lk = rawKey.toLowerCase();
    if (lk === target || lk.startsWith(`${target}-`) || lk.startsWith(`${target}_`) || target.startsWith(`${lk}-`) || target.startsWith(`${lk}_`)) {
      total += Number(count ?? 0) || 0;
    }
  }
  return total;
}

export function auditGhostAssets({
  installed,
  mcpServers = [],
  behaviorTelemetry = null,
  days = 14,
} = {}) {
  const skills = installed?.skills ?? [];
  const plugins = installed?.plugins ?? [];
  const heavyInstalledSkills = skills.filter((s) => s.isHeavyL2);
  const hasSessionData = Boolean(
    behaviorTelemetry &&
      (behaviorTelemetry.toolCallCount > 0 || behaviorTelemetry.toolResultCount > 0),
  );

  if (!hasSessionData) {
    return {
      status: "insufficient_logs",
      days,
      unusedSkills: [],
      activeSkills: [],
      unusedPlugins: [],
      passivePlugins: [],
      ghostMcps: [],
      heavyInstalledSkills,
      unusedSkillL1Tokens: 0,
      ghostMcpStartupTokens: 0,
    };
  }

  const skillCounts = behaviorTelemetry.skillCounts ?? {};
  const mcpServerCounts = behaviorTelemetry.mcpServerCounts ?? {};

  const SELF_PROTECTED_SKILLS = new Set(["leakmeter-doctor"]);
  const unusedSkills = [];
  const activeSkills = [];
  for (const sk of skills) {
    const skillCalls = keyMatchesUsage([sk.name, sk.dirName], skillCounts);
    const mcpCalls = mcpKeyMatchesUsage(sk.dirName, mcpServerCounts);
    const calls = skillCalls + mcpCalls;
    if (calls > 0) activeSkills.push({ ...sk, calls });
    else if (
      SELF_PROTECTED_SKILLS.has(normalizeSlug(sk.dirName)) ||
      SELF_PROTECTED_SKILLS.has(normalizeSlug(sk.name))
    ) {
      // Never flag Leakmeter's own doctor skill as unused (especially right after `init` installs it).
      continue;
    } else unusedSkills.push({ ...sk, calls: 0 });
  }

  const unusedPlugins = [];
  const passivePlugins = [];
  for (const pl of plugins) {
    if (pl.isPassiveLike) {
      passivePlugins.push({
        ...pl,
        noteKo: "훅/LSP/출력스타일 기반 (Skill 호출 로그에 안 잡힘 — 미사용으로 단정 안 함)",
        noteEn: "Hook/LSP/output-style plugin (not logged as Skill calls — not flagged unused)",
      });
      continue;
    }
    const calls =
      keyMatchesUsage([pl.slug], skillCounts) + mcpKeyMatchesUsage(pl.slug, mcpServerCounts);
    if (calls === 0) unusedPlugins.push({ ...pl, calls: 0 });
  }

  const ghostMcps = [];
  for (const m of mcpServers) {
    const calls = mcpKeyMatchesUsage(m.cleanKey ?? m.name, mcpServerCounts);
    if (calls === 0) {
      ghostMcps.push({
        name: m.name,
        cleanKey: m.cleanKey ?? m.name,
        estimatedFullTokens: m.estimatedTokens ?? 0,
        recommendedProfile: m.recommendedProfile ?? "ops",
      });
    }
  }

  const unusedSkillL1Tokens = unusedSkills.reduce((s, x) => s + (x.l1Tokens ?? 0), 0);
  const ghostMcpStartupTokens = Math.round(
    ghostMcps.reduce((s, x) => s + (x.estimatedFullTokens ?? 0), 0) * 0.15,
  );

  return {
    status: "ok",
    days,
    unusedSkills,
    activeSkills,
    unusedPlugins,
    passivePlugins,
    ghostMcps,
    heavyInstalledSkills,
    unusedSkillL1Tokens,
    ghostMcpStartupTokens,
  };
}

function findPromotionCandidates(scan) {
  const candidates = [];
  const files = Array.isArray(scan?.files) ? scan.files : [];
  for (const f of files) {
    if (f.kind !== "claude_md" && f.kind !== "agents_md") continue;
    if (typeof f.content !== "string" || !f.name) continue;
    if (f.name.startsWith("~")) continue; // project files only
    const sections = splitMarkdownSectionsWithText(f.content, f.name);
    for (const sec of sections) {
      if (sec.isProtectedCore || sec.looksLikeChangelog) continue;
      if (
        (WORKFLOW_HEADING_RE.test(sec.heading) && sec.tokens >= 300) ||
        (sec.hasLargeCodeBlock && sec.tokens >= 350)
      ) {
        candidates.push({
          fileName: f.name,
          heading: sec.heading,
          slug: toSlug(sec.heading),
          tokens: sec.tokens,
        });
      }
    }
  }
  return candidates;
}

function buildTokenImpactLabel(entry, lang) {
  if (entry.addsMcp) {
    const t = Number(entry.estimatedMcpTokens ?? 0).toLocaleString();
    return lang === "en"
      ? `Includes MCP (~${t}t full schema — install only where needed)`
      : `MCP 포함 (전체 스키마 ~${t}t · 필요 프로젝트에만 권장)`;
  }
  if (entry.tokenImpact === "lsp") {
    return lang === "en"
      ? "LSP code intelligence (MCP 0t)"
      : "LSP 코드인텔 (MCP 0t)";
  }
  return lang === "en"
    ? "Lightweight skill (only its short description stays loaded · MCP 0t)"
    : "경량 스킬 (짧은 설명만 상시 로드 · MCP 0t)";
}

export function analyzeSkills(options = {}) {
  const targetDir = options.targetDir ?? ".";
  const absRoot = path.resolve(targetDir);
  const homeDir = options.homeDir ?? os.homedir();
  const days = Math.max(1, Math.min(90, Number(options.days ?? 14) || 14));
  const lang = options.lang === "en" ? "en" : "ko";
  const maxRecommendations = Math.max(1, Number(options.maxRecommendations ?? 5) || 5);
  const includeDirectoryCache = Boolean(options.includeDirectoryCache);

  const scan =
    options.scan ??
    scanProject(absRoot, {
      projectOnly: Boolean(options.projectOnly),
      homeDir,
    });

  const telemetry =
    options.telemetry ??
    options.sessionAudit?.byAgent?.claude ??
    auditSessionsByAgent({
      agent: "claude",
      days,
      homeDir,
      claudeProjectsDir: options.claudeProjectsDir,
      parseCacheDir: options.parseCacheDir,
    }).byAgent.claude ??
    null;

  const behaviorTelemetry = telemetry?.behaviorTelemetry ?? null;
  const installed = detectInstalledAssets({ targetDir: absRoot, homeDir });
  const { signals: stackSignals, detectedStackLabels } = detectProjectSignals(absRoot);
  const catalogInfo = loadLocalOfficialCatalog(homeDir, { includeDirectoryCache });
  const ghostAudit = auditGhostAssets({
    installed,
    mcpServers: scan?.mcpServers ?? [],
    behaviorTelemetry,
    days,
  });
  const nowMs = options.nowMs ?? Date.now();
  const skillRecord = readSkillRecord(homeDir, nowMs);
  for (const s of ghostAudit.unusedSkills) s.evidence = skillEvidence(s, skillRecord, { nowMs, logDays: days });
  // Only `leakmeter` and `fix` read enough days of logs to start or extend the record.
  const mcpRecord = updateMcpRecord({
    file: mcpRecordFile(options.claudeProjectsDir ?? path.join(homeDir, ".claude", "projects"), options.parseCacheDir),
    serverNames: ghostAudit.ghostMcps.map((m) => m.cleanKey),
    history: behaviorTelemetry ?? {},
    homeDir,
    nowMs,
    save: false,
  });
  for (const m of ghostAudit.ghostMcps) m.evidence = mcpEvidence(m.cleanKey, mcpRecord, nowMs);
  // Longest unused first: those are the easiest to let go.
  ghostAudit.unusedSkills.sort((a, b) => (b.evidence.idleDays ?? 0) - (a.evidence.idleDays ?? 0));
  const promotionCandidates = findPromotionCandidates(scan);
  const findingIds = new Set((scan?.findings ?? []).map((f) => f.ruleId));

  const diagActive = new Set(findingIds);
  if (
    behaviorTelemetry &&
    (behaviorTelemetry.toolErrorRatePct >= 5 || behaviorTelemetry.toolErrorCount >= 15)
  ) {
    diagActive.add("TOOL_ERRORS");
  }
  const webLookupCount =
    (behaviorTelemetry?.toolCounts?.WebFetch ?? 0) +
    (behaviorTelemetry?.toolCounts?.WebSearch ?? 0);
  if (webLookupCount >= 10) {
    diagActive.add("HIGH_WEB_LOOKUP");
  }
  if (promotionCandidates.length > 0) {
    diagActive.add("PROMOTABLE_WORKFLOW");
  }

  const recommendations = [];
  for (const entry of catalogInfo.catalogEntries) {
    const slugNorm = normalizeSlug(entry.slug);
    const aliases = Array.isArray(entry.aliases) ? entry.aliases.map(normalizeSlug) : [];
    if (
      installed.installedSlugs.has(slugNorm) ||
      aliases.some((a) => installed.installedSlugs.has(a))
    ) {
      continue;
    }

    const matchedStacks = (entry.stackSignals ?? []).filter((s) =>
      stackSignals.has(s),
    );
    // Never recommend a language LSP for a language absent from the target project.
    if (
      entry.tokenImpact === "lsp" &&
      (entry.stackSignals ?? []).length > 0 &&
      matchedStacks.length === 0
    ) {
      continue;
    }

    let score = 0;
    const reasonsKo = [];
    const reasonsEn = [];

    // 1. Behavior: edited file extensions
    const extHits = [];
    let extTotal = 0;
    for (const ext of entry.extSignals ?? []) {
      const n = Number(behaviorTelemetry?.editedExtensions?.[ext] ?? 0);
      if (n > 0) {
        extHits.push(`${ext}(${n})`);
        extTotal += n;
      }
    }
    if (extTotal >= 3) {
      score += 35;
      reasonsKo.push(`최근 ${days}일간 ${extHits.join("·")} 편집 ${extTotal}회`);
      reasonsEn.push(`${extTotal} edits to ${extHits.join(", ")} in ${days}d`);
    }

    // 2. Behavior: bash command verbs
    const bashHits = [];
    let bashTotal = 0;
    for (const verb of entry.bashSignals ?? []) {
      const n = Number(behaviorTelemetry?.bashVerbs?.[verb] ?? 0);
      if (n > 0) {
        bashHits.push(verb);
        bashTotal += n;
      }
    }
    if (bashTotal >= 5) {
      score += 30;
      reasonsKo.push(`최근 ${days}일간 ${bashHits.join("/")} 실행 ${bashTotal}회`);
      reasonsEn.push(`${bashTotal} ${bashHits.join("/")} runs in ${days}d`);
    }

    // 3. Diagnostic & behavior error / lookup matches
    const diagHits = (entry.diagnosticSignals ?? []).filter((d) => diagActive.has(d));
    if (diagHits.length > 0) {
      if (diagHits.includes("CLAUDE_MD_BLOAT")) {
        score += 45;
        reasonsKo.push("지침 비대화 감지(CLAUDE.md)");
        reasonsEn.push("Detected instruction bloat or memory truncation risk");
      } else if (diagHits.includes("SECRET_EXPOSURE_RISK")) {
        score += 45;
        reasonsKo.push("설정 파일 평문 토큰 경고 감지");
        reasonsEn.push("Plaintext secret warning detected in config");
      } else if (diagHits.includes("PROMPT_CACHE_BREAKER")) {
        score += 30;
        reasonsKo.push("상단 변동 메타데이터(PROMPT_CACHE_BREAKER) 감지");
        reasonsEn.push("Volatile header cache breaker detected");
      } else if (diagHits.includes("PROMOTABLE_WORKFLOW")) {
        score += 25;
        reasonsKo.push(`스킬 승격 가능 절차 섹션 ${promotionCandidates.length}건`);
        reasonsEn.push(`${promotionCandidates.length} workflow section(s) eligible for Skill promotion`);
      } else if (diagHits.includes("SKILL_ALWAYS_LOADED")) {
        score += 25;
        reasonsKo.push("비대 스킬 또는 상시 규칙 감지");
        reasonsEn.push("Heavy skill or always-loaded rule detected");
      }
      if (diagHits.includes("TOOL_ERRORS")) {
        score += 20;
        reasonsKo.push(
          `최근 ${days}일간 툴 에러 ${behaviorTelemetry.toolErrorCount}/${behaviorTelemetry.toolResultCount}건 (${behaviorTelemetry.toolErrorRatePct}%)`,
        );
        reasonsEn.push(
          `${behaviorTelemetry.toolErrorCount}/${behaviorTelemetry.toolResultCount} tool errors (${behaviorTelemetry.toolErrorRatePct}%) in ${days}d`,
        );
      }
      if (diagHits.includes("HIGH_WEB_LOOKUP")) {
        score += 30;
        reasonsKo.push(`문서 웹 조회 ${webLookupCount}회`);
        reasonsEn.push(`${webLookupCount} WebFetch/WebSearch lookups in ${days}d`);
      }
    }

    // 4. Project stack signals
    if (matchedStacks.length > 0) {
      const stackBonus = Math.min(35, matchedStacks.length * 20);
      score += stackBonus;
      const pretty = matchedStacks
        .map((s) =>
          s === "claude-md"
            ? "CLAUDE.md"
            : s === "claude-skills"
              ? ".claude/skills"
              : s === "github-actions"
                ? "GitHub Actions"
                : s,
        )
        .join(" + ");
      reasonsKo.push(`프로젝트 스택: ${pretty}`);
      reasonsEn.push(`Project stack: ${pretty}`);
    }

    if (score < 20) continue;
    // Slight preference for zero-MCP lightweight skills/LSPs when tied.
    if (!entry.addsMcp) score += 5;

    recommendations.push({
      id: entry.id,
      slug: entry.slug,
      name: entry.name,
      category: entry.category,
      reviewedBy: entry.reviewedBy,
      trustBadgeKo: entry.reviewedBy === "anthropic" ? "Anthropic 공식" : "Partner 검증",
      trustBadgeEn: entry.reviewedBy === "anthropic" ? "Anthropic Official" : "Partner Reviewed",
      tokenImpact: entry.tokenImpact,
      addsMcp: Boolean(entry.addsMcp),
      estimatedMcpTokens: entry.estimatedMcpTokens ?? 0,
      tokenImpactLabelKo: buildTokenImpactLabel(entry, "ko"),
      tokenImpactLabelEn: buildTokenImpactLabel(entry, "en"),
      installCommand: entry.installCommand,
      sourceUrl: entry.sourceUrl,
      summaryKo: entry.summaryKo,
      summaryEn: entry.summaryEn,
      score,
      reasonsKo,
      reasonsEn,
    });
  }

  recommendations.sort((a, b) => b.score - a.score || Number(a.addsMcp) - Number(b.addsMcp));

  return {
    targetDir: absRoot,
    days,
    catalogSource: catalogInfo.source,
    marketplaceCount: catalogInfo.marketplaceCount,
    reviewedDirectoryCount: catalogInfo.reviewedDirectoryCount,
    detectedStackLabels,
    behaviorSummary: behaviorTelemetry
      ? {
          toolCallCount: behaviorTelemetry.toolCallCount,
          toolResultCount: behaviorTelemetry.toolResultCount,
          toolErrorCount: behaviorTelemetry.toolErrorCount,
          toolErrorRatePct: behaviorTelemetry.toolErrorRatePct,
          activeSkillsCount: Object.keys(behaviorTelemetry.skillCounts ?? {}).length,
          activeMcpsCount: Object.keys(behaviorTelemetry.mcpServerCounts ?? {}).length,
          ...(typeof behaviorTelemetry.earliestLogMs === "number"
            ? { earliestLogMs: behaviorTelemetry.earliestLogMs }
            : {}),
        }
      : null,
    installedCount: {
      skills: installed.skills.length,
      plugins: installed.plugins.length,
    },
    ghostAudit,
    recommendations: recommendations.slice(0, maxRecommendations),
    allRecommendations: recommendations,
    promotionCandidates,
  };
}

export function scaffoldLocalSkill(targetDir = ".", templateId = "", options = {}) {
  const tpl = SKILL_TEMPLATES[String(templateId ?? "").trim().toLowerCase()];
  if (!tpl) {
    const valid = Object.keys(SKILL_TEMPLATES).join(", ");
    throw new Error(`Unknown skill template "${templateId}". Choose one of: ${valid}`);
  }
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  if (isHomeDir(absRoot, options?.homeDir) || isHomeDir(absRoot)) {
    throw new Error("This is your home folder, not a project. Nothing was changed.");
  }
  const skillDirRel = path.join(".claude", "skills", tpl.id);
  const skillFileRel = path.join(skillDirRel, "SKILL.md");

  const content = [
    "---",
    `name: ${tpl.id}`,
    `description: ${tpl.description}`,
    "---",
    "",
    tpl.body.trim(),
    "",
  ].join("\n");

  const { existed, backupRelDir } = withSnapshot(absRoot, "skill_scaffold", (snap) => ({
    existed: snap.write(skillFileRel, content),
    backupRelDir: snap.backupRelDir,
  }));

  return {
    status: existed ? "updated" : "created",
    templateId: tpl.id,
    file: skillFileRel.replace(/\\/g, "/"),
    backupDir: backupRelDir,
    l1Tokens: estimateTokens(`---\nname: ${tpl.id}\ndescription: ${tpl.description}\n---`),
  };
}

export function formatSkillsReport(report, options = {}) {
  const lang = options.lang === "en" ? "en" : "ko";
  const color = Boolean(options.color);
  const showAll = Boolean(options.showAll);
  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const lines = [];
  lines.push(
    `${c.bold(c.cyan("Leakmeter Skills"))} ${c.dim(`(${report.days}d · ${report.catalogSource} · 0-Upload Local)`)}`,
  );
  lines.push(c.dim("─".repeat(72)));

  if (report.detectedStackLabels?.length > 0) {
    lines.push(
      `${c.bold(lang === "en" ? "Stack:" : "감지 스택:")} ${report.detectedStackLabels.join(", ")}`,
    );
  }
  if (report.behaviorSummary) {
    const b = report.behaviorSummary;
    lines.push(
      c.dim(
        lang === "en"
          ? `Logs: ${b.toolCallCount} tool calls · ${b.toolErrorCount}/${b.toolResultCount} errors (${b.toolErrorRatePct}%) · ${b.activeSkillsCount} skill/slash cmds invoked · ${b.activeMcpsCount} MCPs used`
          : `로그: 툴 호출 ${b.toolCallCount}회 · 에러 ${b.toolErrorCount}/${b.toolResultCount}건(${b.toolErrorRatePct}%) · 호출된 스킬/슬래시 ${b.activeSkillsCount}종 · 사용 MCP ${b.activeMcpsCount}개`,
      ),
    );
  }

  // 1. Ghost Audit (Subtraction)
  lines.push("");
  lines.push(
    c.bold(
      lang === "en"
        ? `1. Ghost Audit (${report.days}d unused installed assets)`
        : `1. Ghost 점검 (최근 ${report.days}일간 호출 0회 항목)`,
    ),
  );
  const g = report.ghostAudit;
  if (g.status === "insufficient_logs") {
    lines.push(
      c.dim(
        lang === "en"
          ? "   Insufficient tool_use logs in this window — skipping unused judgment."
          : "   해당 기간 tool_use 로그가 부족해 미사용 단정을 보류합니다.",
      ),
    );
  } else {
    lines.push(
      lang === "en"
        ? `   Installed skills (${g.unusedSkills.length + g.activeSkills.length}): ${g.unusedSkills.length} unused (~${g.unusedSkillL1Tokens.toLocaleString()}t L1/session) · ${g.activeSkills.length} active · Ghost MCPs: ${g.ghostMcps.length}`
        : `   설치 스킬(${g.unusedSkills.length + g.activeSkills.length}개): 미사용 ${g.unusedSkills.length}개 (L1 ~${g.unusedSkillL1Tokens.toLocaleString()}t/세션) · 활성 ${g.activeSkills.length}개 · 미사용 MCP: ${g.ghostMcps.length}개`,
    );
    if (g.unusedSkills.length > 0) {
      const shown = showAll ? g.unusedSkills : g.unusedSkills.slice(0, 8);
      for (const s of shown) {
        lines.push(`   ${c.yellow(`• ${s.dirName}`)} ${c.dim(`${lang === "en" ? s.evidence.en : s.evidence.ko} · ${s.l1Tokens}t`)}`);
      }
      const more = g.unusedSkills.length - shown.length;
      if (more > 0) lines.push(c.dim(lang === "en" ? `     +${more} more: leakmeter skills --all` : `     외 ${more}개: leakmeter skills --all`));
    }
    if (g.ghostMcps.length > 0) {
      const sample = g.ghostMcps
        .slice(0, showAll ? 20 : 6)
        .map((m) => `${m.cleanKey} (${lang === "en" ? m.evidence.en : m.evidence.ko})`)
        .join(", ");
      lines.push(
        c.yellow(
          `   • ${lang === "en" ? `MCP not called in ${report.days} days:` : `${report.days}일 동안 안 부른 MCP:`} ${sample} (${lang === "en" ? "together" : "합계"} ~${g.ghostMcpStartupTokens.toLocaleString()}t ${lang === "en" ? "at startup" : "시작 시"})`,
        ),
      );
    }
    if (g.passivePlugins.length > 0) {
      lines.push(
        c.dim(
          lang === "en"
            ? `   • Passive (hook/LSP/style, not flagged unused): ${g.passivePlugins.map((p) => p.slug).join(", ")}`
            : `   • 상시·훅·LSP(미사용 단정 제외): ${g.passivePlugins.map((p) => p.slug).join(", ")}`,
        ),
      );
    }
    if (g.unusedPlugins.length > 0) {
      lines.push(
        c.yellow(
          `   • ${lang === "en" ? "Unused plugins:" : "미사용 플러그인:"} ${g.unusedPlugins.map((p) => p.slug).join(", ")}`,
        ),
      );
    }
    if (g.heavyInstalledSkills.length > 0) {
      lines.push(
        c.dim(
          `   • ${lang === "en" ? "Heavy L2 skills (>2,500t body):" : "본문이 큰 설치 스킬(>2,500t):"} ${g.heavyInstalledSkills.map((s) => `${s.dirName}(${s.l2Tokens}t)`).join(", ")}`,
        ),
      );
    }
  }

  // 2. Recommendations (Addition)
  const recs = showAll ? report.allRecommendations : report.recommendations;
  lines.push("");
  lines.push(
    c.bold(
      lang === "en"
        ? `2. Recommended Official Skills (${recs.length})`
        : `2. 맞춤 검증 스킬 추천 (${recs.length}건 · 설치된 항목 제외)`,
    ),
  );
  if (recs.length === 0) {
    lines.push(
      c.green(
        lang === "en"
          ? "   No extra official skills strongly matched right now."
          : "   현재 추가로 꼭 필요한 미설치 공식 스킬이 없습니다.",
      ),
    );
  } else {
    recs.forEach((r, idx) => {
      const badge = lang === "en" ? r.trustBadgeEn : r.trustBadgeKo;
      const impact = lang === "en" ? r.tokenImpactLabelEn : r.tokenImpactLabelKo;
      const reason = (lang === "en" ? r.reasonsEn : r.reasonsKo).join(" · ");
      const impactStyled = r.addsMcp ? c.yellow(impact) : c.green(impact);
      lines.push(
        `   ${idx + 1}. ${c.bold(r.name)} ${c.dim(`[${badge}]`)} — ${impactStyled}`,
      );
      lines.push(`      ${lang === "en" ? "Why:" : "근거:"} ${reason}`);
      lines.push(`      ${c.cyan(r.installCommand)}`);
    });
  }

  if (report.promotionCandidates?.length > 0) {
    lines.push("");
    lines.push(
      c.bold(
        lang === "en"
          ? `3. Workflow Sections Promotable to .claude/skills/ (${report.promotionCandidates.length})`
          : `3. 로컬 스킬 승격 후보 (${report.promotionCandidates.length}건 — \`leakmeter fix --apply\`)`,
      ),
    );
    for (const p of report.promotionCandidates.slice(0, 5)) {
      lines.push(`   • ${p.fileName} > ${p.heading} (~${p.tokens}t) → .claude/skills/${p.slug}/SKILL.md`);
    }
  }

  lines.push("");
  lines.push(
    c.dim(
      lang === "en"
        ? "Templates: `leakmeter skills --init <context-hygiene|release-check|session-handoff>`"
        : "로컬 경량 스킬 생성: `leakmeter skills --init <context-hygiene|release-check|session-handoff>`",
    ),
  );
  return `${lines.join("\n")}\n`;
}

export function renderWatchSkillsOverlay(report, options = {}) {
  const L = (ko, en) => (options.lang === "en" ? en : ko);
  const width = Math.max(40, Math.min(120, Number(options.width ?? 80) || 80));
  const color = Boolean(options.color);
  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const lines = [];
  const div = c.dim("─".repeat(width));
  lines.push(
    fitOverlayLine(
      `${c.bold(c.cyan(`Leakmeter Skills (${report.days}d)`))} ${c.dim(`· ${report.catalogSource}`)}`,
      width,
    ),
  );
  lines.push(fitOverlayLine(div, width));

  const g = report.ghostAudit;
  if (g.status === "insufficient_logs") {
    lines.push(fitOverlayLine(c.dim(L("Ghost 점검: tool_use 로그 부족으로 보류", "Unused check: not enough tool_use logs yet")), width));
  } else {
    lines.push(
      fitOverlayLine(
        L(`${c.bold("Ghost(호출 0회):")} 스킬 ${g.unusedSkills.length}개(L1 ~${g.unusedSkillL1Tokens}t) · MCP ${g.ghostMcps.length}개 · 플러그인 ${g.unusedPlugins.length}개`, `${c.bold("Unused (0 calls):")} ${g.unusedSkills.length} skills (L1 ~${g.unusedSkillL1Tokens}t) · ${g.ghostMcps.length} MCP · ${g.unusedPlugins.length} plugins`),
        width,
      ),
    );
    if (g.unusedSkills.length > 0) {
      lines.push(
        fitOverlayLine(
          c.yellow(`  ${L("스킬", "Skills")}: ${g.unusedSkills.slice(0, 5).map((s) => s.dirName).join(", ")}${g.unusedSkills.length > 5 ? L(` 외 ${g.unusedSkills.length - 5}`, ` +${g.unusedSkills.length - 5}`) : ""}`),
          width,
        ),
      );
    }
    if (g.ghostMcps.length > 0) {
      lines.push(
        fitOverlayLine(
          c.yellow(`  MCP: ${g.ghostMcps.slice(0, 4).map((m) => m.cleanKey).join(", ")}`),
          width,
        ),
      );
    }
    if (g.passivePlugins.length > 0) {
      lines.push(
        fitOverlayLine(
          c.dim(`  ${L("상시·훅·LSP(제외)", "Always-on/hook/LSP (excluded)")}: ${g.passivePlugins.map((p) => p.slug).join(", ")}`),
          width,
        ),
      );
    }
  }

  lines.push(fitOverlayLine(div, width));
  lines.push(fitOverlayLine(c.bold(c.cyan(L(`맞춤 추천 공식 스킬 (Top ${report.recommendations.length})`, `Recommended official skills (top ${report.recommendations.length})`))), width));
  if (report.recommendations.length === 0) {
    lines.push(fitOverlayLine(c.green(L("  현재 추가 권장 공식 스킬 없음", "  No extra official skills recommended")), width));
  } else {
    report.recommendations.slice(0, 5).forEach((r, idx) => {
      const impact = r.addsMcp ? c.yellow(L("MCP포함", "has MCP")) : r.tokenImpact === "lsp" ? c.green("LSP") : c.green(L("경량", "light"));
      lines.push(
        fitOverlayLine(
          `  ${idx + 1}. ${c.bold(r.slug)} [${r.reviewedBy === "anthropic" ? L("공식", "official") : "Partner"}·${impact}] ${L(r.reasonsKo[0], r.reasonsEn?.[0]) ?? ""}`,
          width,
        ),
      );
      lines.push(fitOverlayLine(`     ${c.dim(r.installCommand)}`, width));
    });
  }

  lines.push(fitOverlayLine(div, width));
  lines.push(fitOverlayLine(c.dim(L("[s/Esc/b] 돌아가기  [r] 갱신  [q] 종료", "[s/Esc/b] back  [r] refresh  [q] quit")), width));
  return `${lines.join("\n")}\n`;
}
