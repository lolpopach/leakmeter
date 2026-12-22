import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { defaultStatuslineCacheDir, isPathInsideTmpDir } from "./limitLog.mjs";
import {
  computeCacheWriteSurchargeUsd,
  computeLayerWriteSurchargeUsd,
  computeMissedSavingsUsd,
  computeTurnActualCostUsd,
  normalizeProviderName,
  resolveModelRate,
  resolveProviderBillingProfile,
} from "./pricing.mjs";

const require = createRequire(import.meta.url);

const READ_CHUNK_BYTES = 2 * 1024 * 1024;
const BUST_PREFIX_MIN_TOKENS = 5_000;

export const SUPPORTED_SESSION_AGENTS = ["claude", "codex", "opencode"];

export const DEFAULT_ORCA_OPENCODE_ROOT = path.join(
  "Library",
  "Application Support",
  "orca",
  "managed-data-accounts",
  "opencode",
);

function roundUsd(v) {
  return Number(v.toFixed(2));
}

function formatDayKey(tsMs) {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function normalizeCwdPath(inputPath) {
  if (!inputPath || typeof inputPath !== "string") return null;
  const trimmed = inputPath.trim();
  if (!trimmed) return null;
  try {
    return path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

function shortHash(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function resolveCwdCandidates(filterCwd, homeDir = os.homedir()) {
  const norm = normalizeCwdPath(filterCwd);
  if (!norm) return null;
  const set = new Set([norm]);
  const anonNorm = anonymizeCwd(norm, homeDir);
  if (anonNorm) set.add(anonNorm);
  try {
    if (fs.existsSync(filterCwd)) {
      const real = normalizeCwdPath(fs.realpathSync(filterCwd));
      if (real) {
        set.add(real);
        const anonReal = anonymizeCwd(real, homeDir);
        if (anonReal) set.add(anonReal);
      }
    }
  } catch {
    // ignore realpath errors
  }
  return Array.from(set);
}

export function encodeClaudeProjectDir(dirPath) {
  const norm = normalizeCwdPath(dirPath);
  if (!norm) return "";
  return norm.replace(/[^a-zA-Z0-9-]/g, "-");
}

function anonymizeCwd(inputPath, homeDir = os.homedir()) {
  if (!inputPath || typeof inputPath !== "string") return null;
  let out = inputPath.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  if (homeDir) {
    const normHome = homeDir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normHome && (out === normHome || out.startsWith(`${normHome}/`))) {
      out = `~${out.slice(normHome.length)}`;
    }
  }
  return out
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\/Users\/[^/\s"'`]+/g, "~");
}

function matchesCwdFilter(candidateCwd, filterCandidates, homeDir = os.homedir(), memo = null) {
  if (!filterCandidates || filterCandidates.length === 0) return true;
  if (!candidateCwd) return false;
  if (memo && memo.has(candidateCwd)) return memo.get(candidateCwd);
  const res = (() => {
    const trimmed = String(candidateCwd).trim();
    if (!trimmed) return false;
    const expanded =
      trimmed === "~" || trimmed.startsWith("~/")
        ? homeDir
          ? `${homeDir.replace(/\\/g, "/").replace(/\/+$/, "")}${trimmed.slice(1)}`
          : trimmed
        : trimmed;
    const candNorm =
      trimmed.startsWith("~/") || trimmed === "~"
        ? trimmed.replace(/\/+$/, "") || "~"
        : normalizeCwdPath(trimmed);
    const expandedNorm = normalizeCwdPath(expanded);
    const candAnon = anonymizeCwd(expandedNorm ?? trimmed, homeDir);
    for (const target of filterCandidates) {
      if (candNorm && (candNorm === target || candNorm.startsWith(`${target}/`))) return true;
      if (expandedNorm && (expandedNorm === target || expandedNorm.startsWith(`${target}/`))) return true;
      if (candAnon && (candAnon === target || candAnon.startsWith(`${target}/`))) return true;
    }
    try {
      if (expandedNorm && fs.existsSync(expandedNorm)) {
        const candReal = normalizeCwdPath(fs.realpathSync(expandedNorm));
        if (candReal) {
          const candRealAnon = anonymizeCwd(candReal, homeDir);
          for (const target of filterCandidates) {
            if (candReal === target || candReal.startsWith(`${target}/`)) return true;
            if (candRealAnon && (candRealAnon === target || candRealAnon.startsWith(`${target}/`))) return true;
          }
        }
      }
    } catch {
      // ignore
    }
    return false;
  })();
  if (memo) memo.set(candidateCwd, res);
  return res;
}

function claudeDirMatchesFilter(filePath, claudeProjectsDir, filterCandidates) {
  if (!filterCandidates || filterCandidates.length === 0) return true;
  const rel = path.relative(claudeProjectsDir, filePath);
  const topDir = rel.split(path.sep)[0] ?? "";
  if (!topDir) return false;
  for (const target of filterCandidates) {
    const enc = encodeClaudeProjectDir(target);
    if (enc && (topDir === enc || topDir.startsWith(`${enc}-`))) {
      return true;
    }
  }
  return false;
}

function parseTimestampMs(val) {
  if (val === undefined || val === null) return 0;
  if (typeof val === "number" && Number.isFinite(val)) {
    // Heuristic: seconds vs milliseconds
    return val > 0 && val < 1e12 ? val * 1000 : val;
  }
  if (typeof val === "string") {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function collectJsonlFiles(rootDir, maxDepth = 3, depth = 0, out = []) {
  if (depth > maxDepth || !fs.existsSync(rootDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) {
      collectJsonlFiles(full, maxDepth, depth + 1, out);
    } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

function streamLinesSync(filePath, onLine, fileSizeHint = 0) {
  const fd = fs.openSync(filePath, "r");
  const size = fileSizeHint > 0 ? fileSizeHint : fs.fstatSync(fd).size;
  const chunkBytes = Math.min(READ_CHUNK_BYTES, Math.max(4096, size));
  const buf = Buffer.allocUnsafe(chunkBytes);
  const decoder = new StringDecoder("utf8");
  let carry = "";

  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, chunkBytes, null)) > 0) {
      const chunkStr = decoder.write(buf.subarray(0, bytesRead));
      const combined = carry + chunkStr;
      const lines = combined.split(/\r?\n/);
      carry = lines.pop() ?? "";
      for (const line of lines) {
        onLine(line);
      }
    }
    const tail = carry + decoder.end();
    if (tail.trim()) onLine(tail);
  } finally {
    fs.closeSync(fd);
  }
}

/** Changes when any session log grows, appears or goes away. Costs one stat per file and reads nothing. */
export function sessionLogSignature({ homeDir = os.homedir(), claudeProjectsDir, codexSessionsDir, opencodeDir } = {}) {
  const files = [
    ...collectJsonlFiles(claudeProjectsDir ?? path.join(homeDir, ".claude", "projects"), 3),
    ...collectJsonlFiles(codexSessionsDir ?? path.join(homeDir, ".codex", "sessions"), 4),
    ...discoverOpenCodeDirs({ opencodeDir, homeDir }).flatMap(({ dir }) =>
      ["opencode.db", "opencode.db-wal"].map((name) => path.join(dir, name)),
    ),
  ];
  return fileSignature(files);
}

export function fileSignature(files) {
  const hash = crypto.createHash("sha1");
  for (const file of files) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    hash.update(`${file}|${stat ? `${stat.ino}|${stat.size}|${stat.mtimeMs}` : "-"}\n`);
  }
  return hash.digest("hex");
}

export function normalizeSessionAgent(agentArg) {
  const lower = String(agentArg || "all").toLowerCase().trim();
  if (lower === "claude" || lower === "claude-code" || lower === "claude-code-tool-search" || lower === "claude-code-legacy") {
    return "claude";
  }
  if (lower === "codex" || lower === "codex-cli") return "codex";
  if (lower === "opencode" || lower === "open-code") return "opencode";
  return "all";
}

function discoverOpenCodeDirs(options = {}) {
  if (options.opencodeDir) {
    return [{ dir: path.resolve(options.opencodeDir), source: "custom" }];
  }
  const homeDir = options.homeDir ?? os.homedir();
  const dirs = [];
  const defaultDir = path.join(homeDir, ".local", "share", "opencode");
  if (fs.existsSync(defaultDir)) {
    dirs.push({ dir: defaultDir, source: "default" });
  }
  // Known Orca isolated OpenCode data path — scanned ONLY when present on disk.
  const orcaRoot = path.join(homeDir, DEFAULT_ORCA_OPENCODE_ROOT);
  if (fs.existsSync(orcaRoot)) {
    try {
      for (const ent of fs.readdirSync(orcaRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const candidate = path.join(orcaRoot, ent.name, "data", "opencode");
        if (fs.existsSync(candidate)) {
          dirs.push({ dir: candidate, source: "orca" });
        }
      }
    } catch {
      // skip unreadable Orca directory
    }
  }
  return dirs;
}

function buildPrescriptions({
  agent,
  bustByReason,
  mainCacheHitRatePct,
  subagentCacheHitRatePct,
  subagentWarmTurns,
  subagentChainsCount,
  subagentMissExtraUsd,
  ttlMode,
}) {
  const out = [];
  if (bustByReason.prefixMutation.events > 0) {
    const isClaude = agent === "claude";
    out.push({
      id: "stabilize-prefix",
      severity: bustByReason.prefixMutation.extraUsd >= 10 ? "critical" : "warning",
      titleEn: isClaude
        ? `Freeze static CLAUDE.md prefix (${bustByReason.prefixMutation.events} mid-session busts)`
        : `Freeze static prompt prefix (${bustByReason.prefixMutation.events} mid-session busts)`,
      titleKo: isClaude
        ? `CLAUDE.md 상단 프리픽스 고정 (중도 캐시 붕괴 ${bustByReason.prefixMutation.events}회)`
        : `상단 지침 프리픽스 고정 (중도 캐시 붕괴 ${bustByReason.prefixMutation.events}회)`,
      detailEn:
        "Prefix mutations or mid-session tool changes invalidated active caches within active windows. Keep timestamps/logs out of top instructions and stabilize tool lists.",
      detailKo:
        "짧은 간격 내에 지침 상단이나 도구 목록이 바뀌어 캐시가 깨졌습니다. 변동 날짜/로그를 지침 상단에서 제거하고 도구 구성을 고정하세요.",
      impactUsd: roundUsd(bustByReason.prefixMutation.extraUsd),
    });
  }
  if (bustByReason.ttlExpiry.events > 0) {
    const isBestEffort = ttlMode === "best-effort";
    out.push({
      id: isBestEffort ? "cache-eviction-gaps" : "ttl-idle-gaps",
      severity: bustByReason.ttlExpiry.extraUsd >= 10 ? "warning" : "info",
      titleEn: isBestEffort
        ? `Possible cache eviction after idle gap (${bustByReason.ttlExpiry.events} events, provider best-effort)`
        : `Consolidate idle gaps >5m/1h or start fresh /clear (${bustByReason.ttlExpiry.events} TTL expirations)`,
      titleKo: isBestEffort
        ? `캐시 축출 가능(제공사 best-effort) (${bustByReason.ttlExpiry.events}회 감지)`
        : `장시간 유휴 후 작업 전 /clear 권장 (TTL 만료 ${bustByReason.ttlExpiry.events}회)`,
      detailEn: isBestEffort
        ? "This provider uses best-effort cache retention (capacity/routing can evict entries without a guaranteed TTL). Avoid asserting exact TTL expiry; batch follow-ups closer together."
        : "Resuming giant stale threads after TTL expiry forces rewriting the full history at 1.25x–2.0x. Run `/clear` with a slim summary between distinct tasks.",
      detailKo: isBestEffort
        ? "해당 제공사는 TTL을 보장하지 않는 best-effort 캐시를 사용하므로 'TTL 만료'로 단정할 수 없습니다(용량/라우팅에 따라 축출 가능). 연속 요청 간격을 줄이세요."
        : "캐시 TTL 만료 후 큰 스레드를 그대로 이어가면 전체 컨텍스트를 1.25배~2배 단가로 다시 씁니다. 작업 단위가 바뀔 때 `/clear`로 초기화하세요.",
      impactUsd: roundUsd(bustByReason.ttlExpiry.extraUsd),
    });
  }
  if (
    subagentWarmTurns > 0 &&
    subagentCacheHitRatePct !== null &&
    mainCacheHitRatePct !== null &&
    mainCacheHitRatePct - subagentCacheHitRatePct >= 25
  ) {
    const chainNoteEn = subagentChainsCount > 0 ? `/${subagentChainsCount} chains` : "";
    const chainNoteKo = subagentChainsCount > 0 ? `/${subagentChainsCount}체인` : "";
    out.push({
      id: "subagent-ttl-gap",
      severity: subagentWarmTurns >= 5 ? "warning" : "info",
      titleEn: `Scope down startup context before launching subagents (${mainCacheHitRatePct}% main vs ${subagentCacheHitRatePct}% sub, excl. Turn 1, n=${subagentWarmTurns}${chainNoteEn})`,
      titleKo: `서브에이전트 호출 전 시작 컨텍스트 최소화 (메인 ${mainCacheHitRatePct}% vs 서브 ${subagentCacheHitRatePct}%, 첫 턴 제외 n=${subagentWarmTurns}${chainNoteKo})`,
      detailEn:
        "Calculated excluding each chain's Turn-1 cold start (1-turn chains excluded from denominator). Check prefix stability or startup context size before changing TTL.",
      detailKo:
        "체인별 첫 턴(콜드스타트)을 제외한 기준입니다(첫 턴만 있는 체인은 분모 제외). TTL 변경 전 프리픽스 안정성과 시작 컨텍스트 크기를 먼저 점검하세요.",
      impactUsd: roundUsd(subagentMissExtraUsd),
    });
  }
  if (bustByReason.modelSwitch.events > 0) {
    out.push({
      id: "avoid-model-flip",
      severity: "info",
      titleEn: `Avoid mid-thread model switches (${bustByReason.modelSwitch.events} events)`,
      titleKo: `동일 세션 내 잦은 모델 전환 줄이기 (${bustByReason.modelSwitch.events}회 감지)`,
      detailEn:
        "Switching models inside a live thread cannot reuse the previous model's KV prefix cache. Start complex reasoning fresh on the target model.",
      detailKo:
        "진행 중인 스레드에서 모델을 바꾸면 이전 모델의 프리픽스 캐시를 재사용하지 못합니다. 모델 전환 시 새 세션으로 시작하세요.",
      impactUsd: roundUsd(bustByReason.modelSwitch.extraUsd),
    });
  }
  return out.slice(0, 5);
}

/**
 * Adapter 1: Claude Code JSONL (~/.claude/projects)
 * Field semantics (Anthropic Messages API):
 * - usage.input_tokens EXCLUDES cache_read_input_tokens and cache_creation_input_tokens.
 * - Reads ONLY numeric usage metadata and booleans — 0 bytes of prompt text retained.
 */
// Per-file parse cache: numeric usage rows only (no prompt text). Unchanged files are not reread;
// growing (append-only) session files are read from the last consumed byte offset.
/** A key pasted where a skill name belongs must not be stored. */
const LOOKS_SECRET_RE = /^(?:sk-|sk_|rk_|gh[pousr]_|github_pat_|AIza|AKIA|npm_|xox|eyJ)[\w-]{12,}/;

const CLAUDE_PARSE_CACHE_VERSION = 9;
const MAX_WINDOW_MS = 91 * 86_400_000; // --days is capped at 90

/** Null for a temporary projects folder without its own cacheDir: that must never pollute ~/.cache/leakmeter. */
function claudeCacheFile(claudeProjectsDir, cacheDir, prefix = `claude-parse-v${CLAUDE_PARSE_CACHE_VERSION}`) {
  if (cacheDir == null && isPathInsideTmpDir(claudeProjectsDir)) return null;
  const dir = cacheDir ?? defaultStatuslineCacheDir();
  let h = 0;
  for (const ch of path.resolve(claudeProjectsDir)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return path.join(dir, `${prefix}-${(h >>> 0).toString(36)}.json`);
}

/** Where the dates of MCP calls are remembered. */
export const mcpRecordFile = (claudeProjectsDir, cacheDir) => claudeCacheFile(claudeProjectsDir, cacheDir, "mcp-usage");

/** The cache as this process last read or wrote it, so `watch` and `fix` do not re-parse megabytes of JSON. */
let parseCacheMemo = null;

function rememberParseCache(cachePath, stat, files) {
  parseCacheMemo = { cachePath, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, files };
}

function loadClaudeParseCache(cachePath) {
  try {
    const stat = fs.statSync(cachePath);
    const m = parseCacheMemo;
    if (m?.cachePath === cachePath && m.ino === stat.ino && m.size === stat.size && m.mtimeMs === stat.mtimeMs) return m.files;
    const obj = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (obj?.v === CLAUDE_PARSE_CACHE_VERSION && obj.files && typeof obj.files === "object") {
      rememberParseCache(cachePath, stat, obj.files);
      return obj.files;
    }
  } catch {
    // missing or corrupt cache: full parse
  }
  return {};
}

function saveClaudeParseCache(cachePath, files) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(cachePath)) {
      // First run after an upgrade: older versions' caches can never be read again.
      for (const name of fs.readdirSync(path.dirname(cachePath))) {
        const v = Number(/^claude-parse-v(\d+)-[0-9a-z]+\.json$/.exec(name)?.[1] ?? Infinity);
        if (v < CLAUDE_PARSE_CACHE_VERSION) fs.rmSync(path.join(path.dirname(cachePath), name), { force: true });
      }
    }
    const tmp = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: CLAUDE_PARSE_CACHE_VERSION, files }), { mode: 0o600 });
    const stat = fs.statSync(tmp);
    fs.renameSync(tmp, cachePath);
    rememberParseCache(cachePath, stat, files);
  } catch {
    // cache is an optimization only
  }
}

/**
 * Sampled fingerprint of bytes [0, offset): head, 16 evenly spaced probes, and the bytes just before offset.
 * Catches rewrites that insert/remove/shift content (compaction, truncation + regrow).
 * shortcut: a same-length in-place edit between probes is not detected; a full hash costs ~16ms per 20MB log.
 */
function readTailFingerprint(filePath, offset) {
  if (!(offset > 0)) return "";
  const PROBES = 16;
  const PROBE = 64;
  const spans = [[0, Math.min(512, offset)]];
  for (let i = 1; i < PROBES; i++) {
    const at = Math.floor((offset * i) / PROBES);
    spans.push([at, Math.min(PROBE, offset - at)]);
  }
  spans.push([Math.max(0, offset - 256), Math.min(256, offset)]);
  const hash = crypto.createHash("sha256");
  hash.update(`len:${offset}|`);
  const fd = fs.openSync(filePath, "r");
  try {
    for (const [at, len] of spans) {
      const buf = Buffer.alloc(len);
      const read = fs.readSync(fd, buf, 0, len, at);
      hash.update(`${at}:${read}:`);
      hash.update(buf.subarray(0, read));
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

/** Streams complete lines from byte `start`; returns the offset just past the last newline. */
function streamLinesFromOffset(filePath, start, onLine, fileSizeHint = 0) {
  const fd = fs.openSync(filePath, "r");
  const size = fileSizeHint > 0 ? fileSizeHint : fs.fstatSync(fd).size;
  const bytesToRead = Math.max(4096, size - start);
  const chunkBytes = Math.min(READ_CHUNK_BYTES, bytesToRead);
  const buf = Buffer.allocUnsafe(chunkBytes);
  let pos = start;
  let carry = null;
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, chunkBytes, pos)) > 0) {
      pos += n;
      const data = carry ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      let s = 0;
      let i;
      while ((i = data.indexOf(10, s)) !== -1) {
        onLine(data.toString("utf8", s, i));
        s = i + 1;
      }
      carry = s < data.length ? Buffer.from(data.subarray(s)) : null;
    }
    const consumed = pos - (carry ? carry.length : 0);
    // An unterminated tail is parsed now but re-read next time (dedupe by message id absorbs it).
    if (carry) onLine(carry.toString("utf8"));
    return consumed;
  } finally {
    fs.closeSync(fd);
  }
}

const ALLOWED_BASH_VERBS = new Set([
  "git",
  "gh",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "vitest",
  "jest",
  "playwright",
  "tsc",
  "eslint",
  "biome",
  "wrangler",
  "supabase",
  "vercel",
  "docker",
  "pytest",
  "python",
  "python3",
  "uv",
  "cargo",
  "rustc",
  "swift",
  "xcodebuild",
  "go",
  "make",
  "kubectl",
  "terraform",
]);

function extractAllowlistedBashVerb(cmd) {
  if (typeof cmd !== "string") return null;
  let rest = cmd.trim();
  // Strip optional leading `cd <dir> &&` / `;` prefixes
  for (let i = 0; i < 4; i++) {
    const cdMatch = rest.match(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/);
    if (cdMatch) {
      rest = rest.slice(cdMatch[0].length);
      continue;
    }
    const envMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|]*)\s+/);
    if (envMatch) {
      rest = rest.slice(envMatch[0].length);
      continue;
    }
    break;
  }
  const token = rest.split(/[\s;&|]/)[0]?.replace(/^["']|["']$/g, "") ?? "";
  const base = path.basename(token).toLowerCase();
  return ALLOWED_BASH_VERBS.has(base) ? base : null;
}

function sortCountMap(map) {
  const out = {};
  for (const key of Array.from(map.keys()).sort()) {
    out[key] = map.get(key);
  }
  return out;
}

// Row layout: [key, sessionId, cwd|null, isSidechain(0/1), rawAgentId, ts, model, uncachedInput, cacheRead, cacheWrite, eph5m, eph1h, output]
// bRow layout: [bKey, ts, rowCwd|null, toolName|null (slash command), skillName|null, mcpServer|null, editedExt|null, bashVerb|null]
// rRow layout: [rKey, ts, rowCwd|null, isError(0/1)]
// dRow layout: [dKey, ts, rowCwd|null, isSidechain(0/1), reasonType, missedTokens]
function parseClaudeUsageRows(filePath, fileKey, fallbackSession, entry) {
  let lastKnownCwd = entry.lastCwd ?? null;
  let anon = entry.anon ?? 0;
  let lineIndex = entry.lineIndex ?? 0;
  const rows = entry.rows;
  entry.bRows = Array.isArray(entry.bRows) ? entry.bRows : [];
  entry.rRows = Array.isArray(entry.rRows) ? entry.rRows : [];
  entry.dRows = Array.isArray(entry.dRows) ? entry.dRows : [];
  entry.sawLoginAuth = Boolean(entry.sawLoginAuth);
  entry.sawApiKeyAuth = Boolean(entry.sawApiKeyAuth);
  const bRows = entry.bRows;
  const rRows = entry.rRows;
  const dRows = entry.dRows;
  // Advisor calls and compactions, keyed by id.
  const advisor = (entry.advisor ??= {});
  const compactions = (entry.compactions ??= {});
  // Claude writes one line per content block with the same message id: keep the heaviest row per key.
  const rowIdx = new Map(rows.map((r, i) => [r[0], i]));
  const bRowIdx = new Map(bRows.map((r, i) => [r[0], i]));
  const rRowIdx = new Map(rRows.map((r, i) => [r[0], i]));
  const dRowIdx = new Map(dRows.map((r, i) => [r[0], i]));
  entry.offset = streamLinesFromOffset(filePath, entry.offset ?? 0, (line) => {
    const curLine = lineIndex++;
    if (
      !line ||
      (!line.includes('"usage"') &&
        !line.includes('"tool_use"') &&
        !line.includes('"tool_result"') &&
        !line.includes("<command-name>") &&
        !line.includes('"api-request-route"') &&
        !line.includes('"session-owner"') &&
        !line.includes('"compact_boundary"') &&
        !line.includes('"diagnostics"'))
    ) {
      return;
    }
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    if (obj.type === "api-request-route") {
      if (obj.credential === "login" || obj.credential === "oauth") {
        entry.sawLoginAuth = true;
      } else if (obj.credential === "api_key" || obj.credential === "apiKey") {
        entry.sawApiKeyAuth = true;
      }
      return;
    }
    if (obj.type === "session-owner") {
      if (obj.via === "login") entry.sawLoginAuth = true;
      return;
    }
    if (typeof obj.cwd === "string" && obj.cwd.trim()) lastKnownCwd = obj.cwd.trim();
    const rowCwd =
      typeof obj.cwd === "string" && obj.cwd.trim() ? obj.cwd.trim() : lastKnownCwd;
    const ts = obj.timestamp !== undefined ? Math.max(0, parseTimestampMs(obj.timestamp)) : 0;

    if (obj.type === "system" && obj.subtype === "compact_boundary") {
      if (!obj.isSidechain) {
        compactions[obj.uuid ?? `${fileKey}:${curLine}`] = [String(obj.sessionId ?? fallbackSession), ts, rowCwd];
      }
      return;
    }

    // Server-side Anthropic cache miss reason (no prompt text or IDs retained beyond dedupe key).
    const cmr = obj?.message?.diagnostics?.cache_miss_reason;
    if (
      cmr &&
      typeof cmr === "object" &&
      typeof cmr.type === "string" &&
      /^[a-z0-9_.-]{1,48}$/i.test(cmr.type)
    ) {
      const dKey = obj.message?.id
        ? `msg:${obj.message.id}`
        : obj.uuid
          ? `uuid:${obj.uuid}`
          : `diag:${fileKey}:${curLine}`;
      const missedTokens = Math.max(0, Number(cmr.cache_missed_input_tokens ?? 0) || 0);
      const dRow = [dKey, ts, rowCwd, obj.isSidechain ? 1 : 0, cmr.type, missedTokens];
      const prevD = dRowIdx.get(dKey);
      if (prevD === undefined) {
        dRowIdx.set(dKey, dRows.length);
        dRows.push(dRow);
      } else if (missedTokens >= dRows[prevD][5]) {
        dRows[prevD] = dRow;
      }
    }

    // Metadata-only behavior extraction (0 bytes of prompt text, file paths, or command args retained).
    const content = obj?.message?.content;
    // A typed `/name` is logged as a user line, not a Skill tool call; count it as that skill's use (name only, never args).
    if (obj?.type === "user") {
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content) && typeof content[0]?.text === "string"
            ? content[0].text
            : "";
      const cmd =
        /^\s*(?:<command-(?:message|args|contents)>[^<]*<\/command-\w+>\s*)*<command-name>\s*\/?([A-Za-z0-9][\w.:-]{0,79})(?:\s[^<]*)?<\/command-name>/.exec(
          text,
        );
      if (cmd && !LOOKS_SECRET_RE.test(cmd[1])) {
        const cKey = `cmd:${obj.uuid ?? `${fileKey}:${curLine}`}`;
        if (!bRowIdx.has(cKey)) {
          bRowIdx.set(cKey, bRows.length);
          bRows.push([cKey, ts, rowCwd, null, cmd[1], null, null, null]);
        }
      }
    }
    if (Array.isArray(content)) {
      for (let blockIdx = 0; blockIdx < content.length; blockIdx++) {
        const block = content[blockIdx];
        if (!block || typeof block !== "object") continue;
        if (block.type === "tool_use" && typeof block.name === "string") {
          const bKey = block.id
            ? `tu:${block.id}`
            : obj.message?.id
              ? `tu:${obj.message.id}:${blockIdx}`
              : `tu:${fileKey}:${curLine}:${blockIdx}`;
          const toolName = block.name.slice(0, 64);
          let skillName = null;
          if (toolName === "Skill" && typeof block.input?.skill === "string") {
            const trimmed = block.input.skill.trim();
            if (trimmed && !/[\r\n\s]/.test(trimmed) && !LOOKS_SECRET_RE.test(trimmed)) {
              skillName = trimmed.slice(0, 80);
            }
          }
          let mcpServer = null;
          if (toolName.startsWith("mcp__")) {
            const seg = toolName.split("__")[1];
            if (seg) mcpServer = seg.slice(0, 64);
          }
          let editedExt = null;
          if (
            toolName === "Edit" ||
            toolName === "Write" ||
            toolName === "MultiEdit" ||
            toolName === "NotebookEdit"
          ) {
            const fp = block.input?.file_path ?? block.input?.path;
            if (typeof fp === "string" && fp.trim()) {
              const ext = path.extname(fp.trim()).toLowerCase();
              if (/^\.[a-z0-9]{1,10}$/.test(ext)) editedExt = ext;
            }
          }
          let bashVerb = null;
          if (toolName === "Bash" && typeof block.input?.command === "string") {
            bashVerb = extractAllowlistedBashVerb(block.input.command);
          }
          const bRow = [bKey, ts, rowCwd, toolName, skillName, mcpServer, editedExt, bashVerb];
          const prevB = bRowIdx.get(bKey);
          if (prevB === undefined) {
            bRowIdx.set(bKey, bRows.length);
            bRows.push(bRow);
          } else {
            bRows[prevB] = bRow;
          }
        } else if (block.type === "tool_result") {
          const rKey = block.tool_use_id
            ? `tr:${block.tool_use_id}`
            : `tr:${obj.uuid ?? fileKey}:${curLine}:${blockIdx}`;
          const rRow = [rKey, ts, rowCwd, block.is_error ? 1 : 0];
          const prevR = rRowIdx.get(rKey);
          if (prevR === undefined) {
            rRowIdx.set(rKey, rRows.length);
            rRows.push(rRow);
          } else {
            rRows[prevR] = rRow;
          }
        }
      }
    }

    const usage = obj?.message?.usage;
    if (!usage || typeof usage !== "object") return;
    const num = (v) => Math.max(0, Number(v ?? 0) || 0);
    // The advisor's own request is not part of the message totals.
    for (const [i, it] of (Array.isArray(usage.iterations) ? usage.iterations : []).entries()) {
      if (it?.type !== "advisor_message") continue;
      advisor[`${obj.message?.id ?? obj.uuid ?? `${fileKey}:${curLine}`}:${i}`] = [
        ts,
        rowCwd,
        String(it.model ?? ""),
        num(it.input_tokens),
        num(it.cache_read_input_tokens),
        num(it.cache_creation_input_tokens),
        num(it.output_tokens),
      ];
    }
    const uncachedInput = num(usage.input_tokens);
    const output = num(usage.output_tokens);
    const cacheRead = num(usage.cache_read_input_tokens);
    const cacheWrite = num(usage.cache_creation_input_tokens);
    if (uncachedInput + output + cacheRead + cacheWrite === 0) return;
    const key = obj.message?.id
      ? `msg:${obj.message.id}`
      : obj.uuid
        ? `uuid:${obj.uuid}`
        : `anon:${fileKey}:${anon++}`;
    const rawAgentId =
      typeof obj.agentId === "string" && obj.agentId.trim()
        ? obj.agentId.trim()
        : typeof obj.agent_id === "string" && obj.agent_id.trim()
          ? obj.agent_id.trim()
          : "";
    const row = [
      key,
      String(obj.sessionId ?? obj.session_id ?? fallbackSession),
      rowCwd,
      obj.isSidechain ? 1 : 0,
      rawAgentId,
      ts,
      String(obj.message?.model ?? "claude-sonnet-5-5"),
      uncachedInput,
      cacheRead,
      cacheWrite,
      num(usage.cache_creation?.ephemeral_5m_input_tokens),
      num(usage.cache_creation?.ephemeral_1h_input_tokens),
      output,
      /^(?:low|medium|high|xhigh|max)$/.test(obj.effort) ? obj.effort : null,
    ];
    const prev = rowIdx.get(key);
    if (prev === undefined) {
      rowIdx.set(key, rows.length);
      rows.push(row);
    } else if (uncachedInput + output + cacheRead + cacheWrite >= rows[prev][7] + rows[prev][12] + rows[prev][8] + rows[prev][9]) {
      rows[prev] = row;
    }
  });
  entry.lastCwd = lastKnownCwd;
  entry.anon = anon;
  entry.lineIndex = lineIndex;
}

function readClaudeTurns({ claudeProjectsDir, cutoffMs, nowMs, filterCwd, cacheDir, useCache = true }) {
  const filterCandidates = resolveCwdCandidates(filterCwd);
  const jsonlFiles = collectJsonlFiles(claudeProjectsDir, 3);
  const turnMap = new Map();
  const bMap = new Map();
  const rMap = new Map();
  const dMap = new Map();
  const advisorMap = new Map();
  const compactionMap = new Map();
  let filesScanned = 0;
  let totalBytesScanned = 0;
  let loginFilesCount = 0;
  let apiKeyFilesCount = 0;
  let earliestLogMs = null;
  const noteLogMs = (ms) => {
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
      earliestLogMs = earliestLogMs === null ? ms : Math.min(earliestLogMs, ms);
    }
  };

  const cachePath = useCache ? claudeCacheFile(claudeProjectsDir, cacheDir) : null;
  const oldCache = cachePath ? loadClaudeParseCache(cachePath) : {};
  // A shorter time window or a --cwd filter must not evict files another run needs (`watch` reads 7 and 30 days in turn).
  const newCache = {};
  let cacheDirty = false;

  for (const filePath of jsonlFiles) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs < cutoffMs - 86_400_000) {
        noteLogMs(stat.mtimeMs);
        if (oldCache[filePath] && stat.mtimeMs >= nowMs - MAX_WINDOW_MS) newCache[filePath] = oldCache[filePath];
        continue;
      }
      const dirMatched = claudeDirMatchesFilter(filePath, claudeProjectsDir, filterCandidates);
      if (filterCandidates && !dirMatched) {
        if (oldCache[filePath]) newCache[filePath] = oldCache[filePath];
        continue;
      }
      filesScanned++;
      totalBytesScanned += stat.size;
      const fallbackSession = path.basename(filePath, ".jsonl");
      const fileKey = path.relative(claudeProjectsDir, filePath) || path.basename(filePath);
      const topProjectDir = fileKey.split(path.sep)[0] || "";

      let entry = oldCache[filePath];
      const unchanged = entry && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs;
      if (!unchanged) {
        // Appended file: continue from offset, but only if the bytes before it are unchanged.
        if (
          !entry ||
          !(stat.size > entry.size) ||
          !Array.isArray(entry.rows) ||
          !Array.isArray(entry.bRows) ||
          !Array.isArray(entry.rRows) ||
          !Array.isArray(entry.dRows) ||
          !entry.advisor ||
          !entry.compactions ||
          readTailFingerprint(filePath, entry.offset) !== entry.tail
        ) {
          entry = {
            offset: 0,
            rows: [],
            bRows: [],
            rRows: [],
            dRows: [],
            advisor: {},
            compactions: {},
            sawLoginAuth: false,
            sawApiKeyAuth: false,
            lastCwd: null,
            anon: 0,
            lineIndex: 0,
          };
        }
        parseClaudeUsageRows(filePath, fileKey, fallbackSession, entry);
        entry.tail = readTailFingerprint(filePath, entry.offset);
        entry.size = stat.size;
        entry.mtimeMs = stat.mtimeMs;
        cacheDirty = true;
      }
      newCache[filePath] = entry;

      let fileHadMatchedTurn = false;
      for (const r of entry.rows) {
        const [key, sessionId, rowCwd, sidechain, rawAgentId, tsMs, model, uncachedInput, cacheRead, cacheWrite, eph5m, eph1h, output, effort] = r;
        if (tsMs > 0 && tsMs < cutoffMs) continue;
        if (filterCandidates) {
          const okByEvent = rowCwd ? matchesCwdFilter(rowCwd, filterCandidates) : dirMatched;
          if (!okByEvent) continue;
        }
        fileHadMatchedTurn = true;
        const isSidechain = sidechain === 1;
        const subChainId = rawAgentId ? `agent:${rawAgentId}` : `file:${fileKey}`;
        const weight = uncachedInput + output + cacheRead + cacheWrite;
        const candidate = {
          agent: "claude",
          sessionId,
          cwd: rowCwd || (topProjectDir ? `claude-project:${topProjectDir}` : null),
          isSidechain,
          chainId: isSidechain ? `sub:${subChainId}` : "main",
          ts: tsMs,
          dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(nowMs),
          model,
          provider: "anthropic",
          uncachedInput,
          cacheRead,
          cacheWrite,
          cacheWriteTtl: eph1h > eph5m ? "1h" : cacheWrite > 0 ? "5m" : null,
          eph5m,
          eph1h,
          output,
          effort,
          weight,
        };
        const existing = turnMap.get(key);
        if (!existing || candidate.weight >= existing.weight) turnMap.set(key, candidate);
      }

      const inScope = (tsMs, rowCwd) =>
        !(tsMs > 0 && tsMs < cutoffMs) &&
        (!filterCandidates || (rowCwd ? matchesCwdFilter(rowCwd, filterCandidates) : dirMatched));
      for (const [id, [ts, rowCwd, model, uncachedInput, cacheRead, cacheWrite, output]] of Object.entries(entry.advisor)) {
        if (inScope(ts, rowCwd)) advisorMap.set(id, { ts, model, uncachedInput, cacheRead, cacheWrite, eph5m: 0, eph1h: 0, output });
      }
      for (const [id, [sessionId, ts, rowCwd]] of Object.entries(entry.compactions)) {
        if (inScope(ts, rowCwd)) compactionMap.set(id, { sessionId, ts });
      }

      if (Array.isArray(entry.bRows)) {
        for (const br of entry.bRows) {
          const [bKey, tsMs, rowCwd] = br;
          if (tsMs > 0 && tsMs < cutoffMs) continue;
          if (filterCandidates) {
            const okByEvent = rowCwd ? matchesCwdFilter(rowCwd, filterCandidates) : dirMatched;
            if (!okByEvent) continue;
          }
          bMap.set(bKey, br);
        }
      }

      if (fileHadMatchedTurn) {
        if (entry.sawLoginAuth) loginFilesCount++;
        if (entry.sawApiKeyAuth) apiKeyFilesCount++;
      }

      if (Array.isArray(entry.dRows)) {
        for (const dr of entry.dRows) {
          const [dKey, tsMs, rowCwd, , , missedTokens] = dr;
          if (tsMs > 0 && tsMs < cutoffMs) continue;
          if (filterCandidates) {
            const okByEvent = rowCwd ? matchesCwdFilter(rowCwd, filterCandidates) : dirMatched;
            if (!okByEvent) continue;
          }
          const existingD = dMap.get(dKey);
          if (!existingD || missedTokens >= existingD[5]) {
            dMap.set(dKey, dr);
          }
        }
      }

      if (Array.isArray(entry.rRows)) {
        for (const rr of entry.rRows) {
          const [rKey, tsMs, rowCwd] = rr;
          if (tsMs > 0 && tsMs < cutoffMs) continue;
          if (filterCandidates) {
            const okByEvent = rowCwd ? matchesCwdFilter(rowCwd, filterCandidates) : dirMatched;
            if (!okByEvent) continue;
          }
          rMap.set(rKey, rr);
        }
      }
    } catch {
      // skip unreadable file
    }
  }

  if (cachePath && (cacheDirty || Object.keys(oldCache).length !== Object.keys(newCache).length)) {
    saveClaudeParseCache(cachePath, newCache);
  }

  const toolCounts = new Map();
  const skillCounts = new Map();
  const mcpServerCounts = new Map();
  const mcpServerLastMs = {};
  const editedExtensions = new Map();
  const bashVerbs = new Map();
  let toolCallCount = 0;

  for (const br of bMap.values()) {
    const [, tsMs, , toolName, skillName, mcpServer, editedExt, bashVerb] = br;
    noteLogMs(tsMs);
    if (toolName) toolCallCount++; // slash-command rows have no tool
    if (toolName) toolCounts.set(toolName, (toolCounts.get(toolName) ?? 0) + 1);
    if (skillName) skillCounts.set(skillName, (skillCounts.get(skillName) ?? 0) + 1);
    if (mcpServer) {
      mcpServerCounts.set(mcpServer, (mcpServerCounts.get(mcpServer) ?? 0) + 1);
      mcpServerLastMs[mcpServer] = Math.max(mcpServerLastMs[mcpServer] ?? 0, tsMs);
    }
    if (editedExt) editedExtensions.set(editedExt, (editedExtensions.get(editedExt) ?? 0) + 1);
    if (bashVerb) bashVerbs.set(bashVerb, (bashVerbs.get(bashVerb) ?? 0) + 1);
  }

  let toolResultCount = 0;
  let toolErrorCount = 0;
  for (const rr of rMap.values()) {
    noteLogMs(rr[1]);
    toolResultCount++;
    if (rr[3] === 1) toolErrorCount++;
  }

  const behaviorTelemetry = {
    toolCounts: sortCountMap(toolCounts),
    skillCounts: sortCountMap(skillCounts),
    mcpServerCounts: sortCountMap(mcpServerCounts),
    mcpServerLastMs,
    editedExtensions: sortCountMap(editedExtensions),
    bashVerbs: sortCountMap(bashVerbs),
    toolCallCount,
    toolResultCount,
    toolErrorCount,
    toolErrorRatePct:
      toolResultCount > 0 ? Number(((toolErrorCount / toolResultCount) * 100).toFixed(1)) : 0,
    ...(earliestLogMs !== null ? { earliestLogMs } : {}),
  };

  const diagReasons = new Map();
  let diagTotalEvents = 0;
  let diagTotalMissedTokens = 0;
  let coldOrNotFoundEvents = 0;
  let unavailableEvents = 0;
  for (const dr of dMap.values()) {
    const [, , , isSide, reasonType, missedTokens] = dr;
    if (reasonType === "previous_message_not_found") {
      coldOrNotFoundEvents++;
      continue;
    }
    if (reasonType === "unavailable") {
      unavailableEvents++;
      continue;
    }
    let rec = diagReasons.get(reasonType);
    if (!rec) {
      rec = { count: 0, sidechainCount: 0, missedTokens: 0 };
      diagReasons.set(reasonType, rec);
    }
    rec.count += 1;
    if (isSide === 1) rec.sidechainCount += 1;
    rec.missedTokens += missedTokens;
    diagTotalEvents += 1;
    diagTotalMissedTokens += missedTokens;
  }
  const diagByReason = {};
  for (const k of Array.from(diagReasons.keys()).sort()) {
    diagByReason[k] = diagReasons.get(k);
  }
  const serverCacheDiagnostics = {
    byReason: diagByReason,
    totalEvents: diagTotalEvents,
    totalMissedTokens: diagTotalMissedTokens,
    coldOrNotFoundEvents,
    unavailableEvents,
  };
  const authSummary = {
    hasLoginAuth: loginFilesCount > 0,
    hasApiKeyAuth: apiKeyFilesCount > 0,
    loginFilesCount,
    apiKeyFilesCount,
  };

  return {
    agent: "claude",
    turns: Array.from(turnMap.values()),
    advisorCalls: Array.from(advisorMap.values()),
    compactions: Array.from(compactionMap.values()),
    filesScanned,
    totalBytesScanned,
    dataStatus: turnMap.size > 0 ? "ok" : "no_data",
    statusMessageKo: null,
    statusMessageEn: null,
    extra: { behaviorTelemetry, authSummary, serverCacheDiagnostics },
  };
}

/**
 * Adapter 2: OpenAI Codex CLI rollout JSONL (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)
 * Field semantics (empirically verified across 528 local events + OpenAI API spec):
 * - payload.info.last_token_usage.input_tokens INCLUDES cached_input_tokens
 *   (input_tokens >= cached_input_tokens in 528/528 events; input_tokens + output_tokens === total_tokens).
 * - Therefore: uncachedInput = Math.max(0, input_tokens - cached_input_tokens).
 * - Consecutive token_count events can emit identical total_token_usage snapshots -> deduped.
 * - Reads ONLY numeric usage metadata, model/provider/version strings, and IDs — 0 bytes of prompt text retained.
 */
function readCodexTurns({ codexSessionsDir, cutoffMs, nowMs, filterCwd }) {
  const filterCandidates = resolveCwdCandidates(filterCwd);
  const jsonlFiles = collectJsonlFiles(codexSessionsDir, 4);
  const turns = [];
  let filesScanned = 0;
  let totalBytesScanned = 0;
  let filesWithTokenCount = 0;
  let filesWithoutTokenCount = 0;
  let recentFilesWithoutTokenCount = 0;
  const cliVersions = new Set();

  for (const filePath of jsonlFiles) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs < cutoffMs - 86_400_000) {
        continue;
      }
      filesScanned++;
      totalBytesScanned += stat.size;

      let sessionId = path.basename(filePath, ".jsonl");
      let currentModel = "codex-unknown";
      let currentProvider = "openai";
      let currentCwd = null;
      let isSidechain = false;
      let chainId = "main";
      let fileHasTokenCount = false;
      let fileHasRecentLine = stat.mtimeMs >= cutoffMs;
      let prevTotalSignature = null;
      let fileMatchedCwd = !filterCandidates;

      streamLinesSync(filePath, (line) => {
        if (!line) return;
        const wantMeta = line.includes('"session_meta"');
        const wantCtx = line.includes('"turn_context"');
        const wantTc = line.includes('"token_count"');
        if (!wantMeta && !wantCtx && !wantTc) return;

        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          return;
        }

        const tsMs = parseTimestampMs(obj.timestamp);
        if (tsMs >= cutoffMs) fileHasRecentLine = true;

        if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
          const p = obj.payload;
          if (typeof p.id === "string" && p.id.trim()) sessionId = p.id.trim();
          if (typeof p.cwd === "string" && p.cwd.trim()) {
            currentCwd = p.cwd.trim();
            if (filterCandidates && matchesCwdFilter(currentCwd, filterCandidates)) {
              fileMatchedCwd = true;
            }
          }
          if (typeof p.cli_version === "string" && p.cli_version.trim()) {
            cliVersions.add(p.cli_version.trim());
          }
          if (typeof p.model_provider === "string" && p.model_provider.trim()) {
            currentProvider = normalizeProviderName(p.model_provider, currentModel);
          }
          // Subagent / fork detection when Codex records it
          const forkId =
            typeof p.forked_from_id === "string" && p.forked_from_id.trim()
              ? p.forked_from_id.trim()
              : typeof p.parent_thread_id === "string" && p.parent_thread_id.trim()
                ? p.parent_thread_id.trim()
                : "";
          const hasSubagentSource =
            p.source && typeof p.source === "object" && Boolean(p.source.subagent);
          const hasAgentRole = Boolean(p.agent_role || p.agent_nickname);
          if (forkId || hasSubagentSource || hasAgentRole) {
            isSidechain = true;
            chainId = forkId
              ? `sub:fork:${sessionId}`
              : `sub:role:${sessionId}`;
          }
          return;
        }

        if (obj.type === "turn_context" && obj.payload && typeof obj.payload === "object") {
          if (typeof obj.payload.cwd === "string" && obj.payload.cwd.trim()) {
            currentCwd = obj.payload.cwd.trim();
            if (filterCandidates && matchesCwdFilter(currentCwd, filterCandidates)) {
              fileMatchedCwd = true;
            }
          }
          if (typeof obj.payload.model === "string" && obj.payload.model.trim()) {
            currentModel = obj.payload.model.trim();
            currentProvider = normalizeProviderName(currentProvider, currentModel);
          }
          return;
        }

        if (
          obj.type === "event_msg" &&
          obj.payload?.type === "token_count"
        ) {
          fileHasTokenCount = true;
          const info = obj.payload.info;
          const last = info?.last_token_usage;
          if (!last || typeof last !== "object") return;

          // Deduplicate repeated total_token_usage emissions (observed in Codex 0.45+)
          const tot = info?.total_token_usage;
          if (tot && typeof tot === "object") {
            const sig = `${tot.input_tokens ?? 0}:${tot.cached_input_tokens ?? 0}:${tot.output_tokens ?? 0}:${tot.total_tokens ?? 0}`;
            if (sig === prevTotalSignature) return;
            prevTotalSignature = sig;
          }

          if (tsMs > 0 && tsMs < cutoffMs) return;
          if (filterCandidates && !matchesCwdFilter(currentCwd, filterCandidates)) return;

          const totalInput = Math.max(0, Number(last.input_tokens ?? 0) || 0);
          const cacheRead = Math.min(
            totalInput,
            Math.max(0, Number(last.cached_input_tokens ?? 0) || 0),
          );
          // Part of input_tokens, like the cached ones (newer Codex versions only).
          const cacheWrite = Math.min(
            totalInput - cacheRead,
            Math.max(0, Number(last.cache_write_input_tokens ?? 0) || 0),
          );
          const uncachedInput = totalInput - cacheRead - cacheWrite;
          const output = Math.max(0, Number(last.output_tokens ?? 0) || 0);
          const weight = totalInput + output;
          if (weight === 0) return;

          turns.push({
            agent: "codex",
            sessionId,
            cwd: currentCwd,
            isSidechain,
            chainId,
            ts: tsMs,
            dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(nowMs),
            model: currentModel,
            provider: normalizeProviderName(currentProvider, currentModel),
            uncachedInput,
            cacheRead,
            cacheWrite,
            cacheWriteTtl: null,
            eph5m: 0,
            eph1h: 0,
            output,
            weight,
          });
        }
      });

      if (fileHasTokenCount) {
        if (fileMatchedCwd) filesWithTokenCount++;
      } else if (fileMatchedCwd) {
        filesWithoutTokenCount++;
        if (fileHasRecentLine) recentFilesWithoutTokenCount++;
      }
    } catch {
      // skip unreadable file
    }
  }

  let dataStatus = "no_data";
  let statusMessageKo = null;
  let statusMessageEn = null;

  if (turns.length > 0) {
    dataStatus = "ok";
  } else if (recentFilesWithoutTokenCount > 0) {
    dataStatus = "no_cache_telemetry";
    const verText = cliVersions.size > 0 ? ` (${Array.from(cliVersions).join(", ")})` : "";
    statusMessageKo = `이 버전은 캐시 정보 없음${verText} — 최근 세션 로그 ${recentFilesWithoutTokenCount}개에 token_count 이벤트 없음`;
    statusMessageEn = `No cache telemetry in this Codex version${verText} — ${recentFilesWithoutTokenCount} recent rollout file(s) lack token_count events`;
  }

  return {
    agent: "codex",
    turns,
    filesScanned,
    totalBytesScanned,
    dataStatus,
    statusMessageKo,
    statusMessageEn,
    extra: {
      filesWithTokenCount,
      filesWithoutTokenCount,
      recentFilesWithoutTokenCount,
      detectedCliVersions: Array.from(cliVersions),
    },
  };
}

function loadLegacyOpenCodeSessionMeta(storageDir) {
  const parentMap = new Map();
  const dirMap = new Map();
  const sesDir = path.join(storageDir, "session");
  if (!fs.existsSync(sesDir)) return { parentMap, dirMap };
  try {
    for (const proj of fs.readdirSync(sesDir, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      const projPath = path.join(sesDir, proj.name);
      for (const f of fs.readdirSync(projPath, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".json")) continue;
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(projPath, f.name), "utf8"));
          const sid = typeof obj?.id === "string" ? obj.id : null;
          const pid =
            typeof obj?.parentID === "string" && obj.parentID.trim()
              ? obj.parentID.trim()
              : typeof obj?.parent_id === "string" && obj.parent_id.trim()
                ? obj.parent_id.trim()
                : null;
          const dir =
            typeof obj?.directory === "string" && obj.directory.trim()
              ? obj.directory.trim()
              : typeof obj?.cwd === "string" && obj.cwd.trim()
                ? obj.cwd.trim()
                : null;
          if (sid && pid) parentMap.set(sid, pid);
          if (sid && dir) dirMap.set(sid, dir);
        } catch {
          // skip invalid session json
        }
      }
    }
  } catch {
    // skip unreadable dir
  }
  return { parentMap, dirMap };
}

function readOpenCodeLegacyJsonDir(dataDir, { cutoffMs, nowMs, turns, filterCandidates }) {
  const storageDir = path.join(dataDir, "storage");
  const msgDir = path.join(storageDir, "message");
  if (!fs.existsSync(msgDir)) return { filesScanned: 0, totalBytesScanned: 0 };

  // Session parentID marks subagent/child sessions.
  // NOTE: In OpenCode message JSON, parentID starts with "msg_" (previous message ID inside same session),
  // NOT a session parentID! Only session.parentID (or message parentID starting with "ses_") denotes a child session.
  const { parentMap: sessionParents, dirMap: sessionDirs } =
    loadLegacyOpenCodeSessionMeta(storageDir);
  let filesScanned = 0;
  let totalBytesScanned = 0;

  let sesEntries;
  try {
    sesEntries = fs.readdirSync(msgDir, { withFileTypes: true });
  } catch {
    return { filesScanned, totalBytesScanned };
  }

  for (const sesEnt of sesEntries) {
    if (!sesEnt.isDirectory()) continue;
    const sesPath = path.join(msgDir, sesEnt.name);
    let msgEntries;
    try {
      msgEntries = fs.readdirSync(sesPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const msgEnt of msgEntries) {
      if (!msgEnt.isFile() || !msgEnt.name.endsWith(".json")) continue;
      const fullPath = path.join(sesPath, msgEnt.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoffMs - 86_400_000) continue;
        filesScanned++;
        totalBytesScanned += stat.size;

        const raw = fs.readFileSync(fullPath, "utf8");
        if (!raw.includes('"tokens"')) continue;
        const obj = JSON.parse(raw);
        if (obj?.role && obj.role !== "assistant") continue;
        const tokens = obj?.tokens;
        if (!tokens || typeof tokens !== "object") continue;

        const tsMs = parseTimestampMs(
          obj?.time?.completed ?? obj?.time?.created ?? obj?.time,
        );
        if (tsMs > 0 && tsMs < cutoffMs) continue;

        const sessionId = String(obj.sessionID ?? sesEnt.name);
        const turnCwd =
          sessionDirs.get(sessionId) ??
          (typeof obj?.directory === "string" && obj.directory.trim()
            ? obj.directory.trim()
            : typeof obj?.cwd === "string" && obj.cwd.trim()
              ? obj.cwd.trim()
              : null);
        if (filterCandidates && !matchesCwdFilter(turnCwd, filterCandidates)) continue;

        // Verified from anomalyco/opencode packages/schema/src/token-usage.ts:
        // total(tokens) = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
        // => tokens.input EXCLUDES cache.read and cache.write.
        const uncachedInput = Math.max(0, Number(tokens.input ?? 0) || 0);
        const cacheRead = Math.max(0, Number(tokens.cache?.read ?? 0) || 0);
        const cacheWrite = Math.max(0, Number(tokens.cache?.write ?? 0) || 0);
        const output =
          Math.max(0, Number(tokens.output ?? 0) || 0) +
          Math.max(0, Number(tokens.reasoning ?? 0) || 0);

        const weight = uncachedInput + cacheRead + cacheWrite + output;
        if (weight === 0) continue;

        const msgParentIsSession =
          typeof obj.parentID === "string" && obj.parentID.startsWith("ses_");
        const isChildSession =
          sessionParents.has(sessionId) || msgParentIsSession;
        const model = String(obj.modelID ?? obj.model?.id ?? "unknown-model");
        const provider = normalizeProviderName(obj.providerID ?? obj.model?.providerID, model);

        turns.push({
          agent: "opencode",
          sessionId,
          cwd: turnCwd,
          isSidechain: isChildSession,
          chainId: isChildSession ? `sub:ses:${sessionId}` : "main",
          ts: tsMs,
          dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(nowMs),
          model,
          provider,
          uncachedInput,
          cacheRead,
          cacheWrite,
          cacheWriteTtl: null,
          eph5m: 0,
          eph1h: 0,
          output,
          weight,
        });
      } catch {
        // skip unreadable/malformed json
      }
    }
  }

  return { filesScanned, totalBytesScanned };
}

function tryLoadNodeSqlite() {
  try {
    const mod = require("node:sqlite");
    if (mod && typeof mod.DatabaseSync === "function") return mod;
  } catch {
    // node:sqlite unavailable (Node < 22.5 or disabled)
  }
  return null;
}

function readOpenCodeSqliteDb(dbPath, { cutoffMs, nowMs, turns, filterCandidates }) {
  const sqliteMod = tryLoadNodeSqlite();
  if (!sqliteMod) {
    return {
      filesScanned: 0,
      totalBytesScanned: 0,
      sqliteSkipped: true,
      sqliteNoticeKo:
        "node:sqlite 미지원 환경 — opencode.db 건너뜀 (Node 22+ 필요)",
      sqliteNoticeEn:
        "node:sqlite unavailable — skipped opencode.db (requires Node 22+)",
    };
  }

  let db;
  let totalBytesScanned = 0;
  try {
    totalBytesScanned = fs.statSync(dbPath).size;
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });

    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name),
    );

    // A half-upgraded database can hold the new tables while they are still empty.
    const isNew =
      tables.has("session_message") &&
      (!tables.has("message") || Boolean(db.prepare("SELECT 1 FROM session_message LIMIT 1").get()));
    const messageTable = isNew ? "session_message" : tables.has("message") ? "message" : null;
    const sessionTable = (isNew ? ["session_v2", "session"] : ["session", "session_v2"]).find((t) => tables.has(t)) ?? null;

    if (!messageTable) {
      return { filesScanned: 1, totalBytesScanned, sqliteSkipped: false };
    }

    const sessionParents = new Map();
    const sessionDirs = new Map();
    if (sessionTable) {
      const sCols = new Set(
        db
          .prepare(`PRAGMA table_info(${sessionTable})`)
          .all()
          .map((c) => c.name),
      );
      const parentCol = sCols.has("parent_id")
        ? "parent_id"
        : sCols.has("parentID")
          ? "parentID"
          : null;
      const dirCol = sCols.has("directory")
        ? "directory"
        : sCols.has("cwd")
          ? "cwd"
          : null;
      if (sCols.has("id") && (parentCol || dirCol)) {
        const sSelect = ["id"];
        if (parentCol) sSelect.push(`${parentCol} AS pid`);
        if (dirCol) sSelect.push(`${dirCol} AS dir`);
        const rows = db
          .prepare(`SELECT ${sSelect.join(", ")} FROM ${sessionTable}`)
          .all();
        for (const r of rows) {
          if (!r.id) continue;
          const sid = String(r.id);
          if (r.pid) sessionParents.set(sid, String(r.pid));
          if (r.dir) sessionDirs.set(sid, String(r.dir));
        }
      }
    }

    const mCols = new Set(
      db
        .prepare(`PRAGMA table_info(${messageTable})`)
        .all()
        .map((c) => c.name),
    );
    const sidCol = mCols.has("session_id")
      ? "session_id"
      : mCols.has("sessionID")
        ? "sessionID"
        : null;
    const tsCol = mCols.has("time_created")
      ? "time_created"
      : mCols.has("created_at")
        ? "created_at"
        : null;
    const hasDataCol = mCols.has("data");
    if (!hasDataCol) {
      return { filesScanned: 1, totalBytesScanned, sqliteSkipped: false };
    }

    const selectParts = ["data"];
    if (sidCol) selectParts.push(`${sidCol} AS sid`);
    if (tsCol) selectParts.push(`${tsCol} AS ts`);
    const whereClause =
      tsCol ? ` WHERE ${tsCol} >= ?` : "";
    const stmt = db.prepare(
      `SELECT ${selectParts.join(", ")} FROM ${messageTable}${whereClause}`,
    );
    const rows = tsCol ? stmt.all(Math.floor(cutoffMs)) : stmt.all();

    for (const row of rows) {
      if (typeof row?.data !== "string" || !row.data.includes('"tokens"')) {
        continue;
      }
      let obj;
      try {
        obj = JSON.parse(row.data);
      } catch {
        continue;
      }
      if (obj?.role && obj.role !== "assistant") continue;
      const tokens = obj?.tokens;
      if (!tokens || typeof tokens !== "object") continue;

      const tsMs = parseTimestampMs(
        obj?.time?.completed ?? obj?.time?.created ?? row.ts,
      );
      if (tsMs > 0 && tsMs < cutoffMs) continue;

      const sessionId = String(obj.sessionID ?? row.sid ?? "unknown");
      const turnCwd =
        sessionDirs.get(sessionId) ??
        (typeof obj?.directory === "string" && obj.directory.trim()
          ? obj.directory.trim()
          : typeof obj?.cwd === "string" && obj.cwd.trim()
            ? obj.cwd.trim()
            : null);
      if (filterCandidates && !matchesCwdFilter(turnCwd, filterCandidates)) continue;

      const uncachedInput = Math.max(0, Number(tokens.input ?? 0) || 0);
      const cacheRead = Math.max(0, Number(tokens.cache?.read ?? 0) || 0);
      const cacheWrite = Math.max(0, Number(tokens.cache?.write ?? 0) || 0);
      const output =
        Math.max(0, Number(tokens.output ?? 0) || 0) +
        Math.max(0, Number(tokens.reasoning ?? 0) || 0);

      const weight = uncachedInput + cacheRead + cacheWrite + output;
      if (weight === 0) continue;

      const msgParentIsSession =
        typeof obj.parentID === "string" && obj.parentID.startsWith("ses_");
      const isChildSession =
        sessionParents.has(sessionId) || msgParentIsSession;
      const model = String(obj.modelID ?? obj.model?.id ?? "unknown-model");
      const provider = normalizeProviderName(obj.providerID ?? obj.model?.providerID, model);

      turns.push({
        agent: "opencode",
        sessionId,
        cwd: turnCwd,
        isSidechain: isChildSession,
        chainId: isChildSession ? `sub:ses:${sessionId}` : "main",
        ts: tsMs,
        dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(nowMs),
        model,
        provider,
        uncachedInput,
        cacheRead,
        cacheWrite,
        cacheWriteTtl: null,
        eph5m: 0,
        eph1h: 0,
        output,
        weight,
      });
    }

    return { filesScanned: 1, totalBytesScanned, sqliteSkipped: false };
  } catch {
    return { filesScanned: 0, totalBytesScanned: 0, sqliteSkipped: false };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
}

/**
 * Adapter 3: OpenCode (~/.local/share/opencode, plus optional Orca isolated dir if present)
 * Supports both legacy storage/message/<ses>/<msg>.json and 1.2+ opencode.db (via Node 22+ node:sqlite).
 */
function readOpenCodeTurns({ opencodeDir, homeDir, cutoffMs, nowMs, filterCwd }) {
  const filterCandidates = resolveCwdCandidates(filterCwd);
  const roots = discoverOpenCodeDirs({ opencodeDir, homeDir });
  const turns = [];
  let filesScanned = 0;
  let totalBytesScanned = 0;
  let sqliteSkipped = false;
  let sqliteNoticeKo = null;
  let sqliteNoticeEn = null;
  let dbFound = false;

  for (const { dir } of roots) {
    const legacyRes = readOpenCodeLegacyJsonDir(dir, {
      cutoffMs,
      nowMs,
      turns,
      filterCandidates,
    });
    filesScanned += legacyRes.filesScanned;
    totalBytesScanned += legacyRes.totalBytesScanned;

    const dbPath = path.join(dir, "opencode.db");
    if (fs.existsSync(dbPath)) {
      dbFound = true;
      const dbRes = readOpenCodeSqliteDb(dbPath, {
        cutoffMs,
        nowMs,
        turns,
        filterCandidates,
      });
      filesScanned += dbRes.filesScanned;
      totalBytesScanned += dbRes.totalBytesScanned;
      if (dbRes.sqliteSkipped) {
        sqliteSkipped = true;
        sqliteNoticeKo = dbRes.sqliteNoticeKo;
        sqliteNoticeEn = dbRes.sqliteNoticeEn;
      }
    }
  }

  let dataStatus = "no_data";
  let statusMessageKo = null;
  let statusMessageEn = null;
  if (turns.length > 0) {
    dataStatus = "ok";
    if (sqliteSkipped) {
      statusMessageKo = sqliteNoticeKo;
      statusMessageEn = sqliteNoticeEn;
    }
  } else if (sqliteSkipped) {
    dataStatus = "sqlite_unavailable";
    statusMessageKo = sqliteNoticeKo;
    statusMessageEn = sqliteNoticeEn;
  }

  return {
    agent: "opencode",
    turns,
    filesScanned,
    totalBytesScanned,
    dataStatus,
    statusMessageKo,
    statusMessageEn,
    extra: {
      scannedDirs: roots.map((r) => r.source),
      dbFound,
      sqliteSkipped,
    },
  };
}

/**
 * Shared Turn-1-excluded aggregator producing both legacy Claude fields
 * and the new 2-layer metrics (Missed Savings + Write Surcharge / N/A).
 */
export function aggregateNormalizedTurns(turns, meta = {}) {
  const agent = meta.agent ?? "claude";
  const days = meta.days ?? 7;
  const nowMs = meta.nowMs ?? Date.now();
  const startedAt = meta.startedAt ?? performance.now();

  const sessions = new Set();
  const chainGroups = new Map();

  let mainTurns = 0;
  let subagentTurns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let ephemeral5mTokens = 0;
  let ephemeral1hTokens = 0;

  for (const t of turns) {
    sessions.add(t.sessionId);
    inputTokens += t.uncachedInput;
    outputTokens += t.output;
    cacheReadTokens += t.cacheRead;
    cacheCreationTokens += t.cacheWrite;
    ephemeral5mTokens += t.eph5m;
    ephemeral1hTokens += t.eph1h;

    const chainKey = t.isSidechain
      ? `${t.sessionId}:${t.chainId}`
      : `${t.sessionId}:main`;
    const arr = chainGroups.get(chainKey);
    if (arr) arr.push(t);
    else chainGroups.set(chainKey, [t]);
  }

  let mainCacheRead = 0;
  let mainPromptTotal = 0;
  let mainWarmTurns = 0;
  let mainWarmCacheRead = 0;
  let mainWarmPromptTotal = 0;
  let mainColdStartWriteTokens = 0;
  let mainChainsCount = 0;
  let singleTurnMainChains = 0;

  let subCacheRead = 0;
  let subPromptTotal = 0;
  let subagentWarmTurns = 0;
  let subWarmCacheRead = 0;
  let subWarmPromptTotal = 0;
  let subagentColdStartWriteTokens = 0;
  let subagentMissExtraUsd = 0;
  let subagentGapPairs = 0;
  let subagentOver5mPairs = 0;
  let subagentOver5mBusts = 0;
  let subagentShortBusts = 0;
  let subagentModelSwitchBusts = 0;
  let subagentOver5mRecacheTokens = 0;
  let subagent5mWriteTokens = 0;
  let subagentChainsCount = 0;
  let singleTurnSubagentChains = 0;

  let coldStartWriteTokens = 0;
  let coldStartExtraUsd = 0;
  let incrementalWriteTokens = 0;
  let incrementalExtraUsd = 0;
  let cacheBustWriteTokens = 0;
  let cacheBustEvents = 0;
  let avoidableBustExtraUsd = 0;
  let totalCacheWriteSurchargeUsd = 0;
  let estimatedActualCostUsd = 0;

  // Layer 1 & Layer 2 metrics
  let missedSavingsTokens = 0;
  let missedSavingsUsdSum = 0;
  let verifiedMissedTurns = 0;
  let unverifiedMissedTokens = 0;
  let layerWriteSurchargeUsdSum = 0;
  let sawSurchargeMode = false;
  let sawNaWriteMode = false;
  let sawUnknownWriteMode = false;
  let sawGuaranteedTtl = false;
  let sawBestEffortTtl = false;
  let evictionPossibleEvents = 0;

  const bustByReason = {
    ttlExpiry: { events: 0, tokens: 0, extraUsd: 0 },
    prefixMutation: { events: 0, tokens: 0, extraUsd: 0 },
    modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
  };
  const dailyMap = new Map();
  const modelMap = new Map();
  const sessionSummaries = [];

  for (const chainTurns of chainGroups.values()) {
    chainTurns.sort((a, b) => a.ts - b.ts);
    const isSidechain = chainTurns[0].isSidechain;
    if (isSidechain) {
      subagentChainsCount++;
      if (chainTurns.length === 1) singleTurnSubagentChains++;
    } else {
      mainChainsCount++;
      if (chainTurns.length === 1) singleTurnMainChains++;
    }

    let sCacheRead = 0;
    let sPromptTotal = 0;
    let sBustEvents = 0;
    let sBustTokens = 0;
    let sBustUsd = 0;
    const reasonCounts = {
      ttl_expiry: 0,
      prefix_mutation: 0,
      model_switch: 0,
      subagent_cold: 0,
    };

    for (let i = 0; i < chainTurns.length; i++) {
      const t = chainTurns[i];
      const promptSum = t.uncachedInput + t.cacheRead + t.cacheWrite;
      const rate = resolveModelRate(t.model, promptSum);
      const billing = resolveProviderBillingProfile(t.provider, t.model, { nowMs });

      if (billing.writeSurchargeMode === "surcharge") sawSurchargeMode = true;
      else if (billing.writeSurchargeMode === "none") sawNaWriteMode = true;
      else sawUnknownWriteMode = true;

      if (billing.cacheTtlMode === "guaranteed") sawGuaranteedTtl = true;
      else if (billing.cacheTtlMode === "best-effort") sawBestEffortTtl = true;

      const legacyTurn = {
        inputTokens: t.uncachedInput,
        outputTokens: t.output,
        cacheReadTokens: t.cacheRead,
        cacheCreationTokens: t.cacheWrite,
        eph5m: t.eph5m,
        eph1h: t.eph1h,
      };

      const turnCost = computeTurnActualCostUsd(legacyTurn, rate);
      const surcharge =
        billing.writeSurchargeMode === "surcharge" && t.cacheWrite > 0
          ? computeCacheWriteSurchargeUsd(legacyTurn, rate)
          : 0;
      const layerWrite = computeLayerWriteSurchargeUsd(t, rate, billing);
      if (layerWrite.status === "surcharge" && layerWrite.usd !== null) {
        layerWriteSurchargeUsdSum += layerWrite.usd;
      }

      if (rate.verified) estimatedActualCostUsd += turnCost;
      totalCacheWriteSurchargeUsd += surcharge;

      if (isSidechain) {
        subagentTurns++;
        subCacheRead += t.cacheRead;
        subPromptTotal += promptSum;
        const accounted = t.eph5m + t.eph1h;
        subagent5mWriteTokens += t.eph5m + Math.max(0, t.cacheWrite - accounted);
      } else {
        mainTurns++;
        mainCacheRead += t.cacheRead;
        mainPromptTotal += promptSum;
      }

      sCacheRead += t.cacheRead;
      sPromptTotal += promptSum;

      const mEntry = modelMap.get(rate.label) ?? {
        turns: 0,
        cacheRead: 0,
        promptTotal: 0,
        estimatedCostUsd: 0,
      };
      mEntry.turns++;
      mEntry.cacheRead += t.cacheRead;
      mEntry.promptTotal += promptSum;
      if (rate.verified) mEntry.estimatedCostUsd += turnCost;
      modelMap.set(rate.label, mEntry);

      const dEntry = dailyMap.get(t.dayKey) ?? {
        turns: 0,
        cacheRead: 0,
        promptTotal: 0,
        bustEvents: 0,
        actualCostUsd: 0,
        bustExtraUsd: 0,
      };
      dEntry.turns++;
      dEntry.cacheRead += t.cacheRead;
      dEntry.promptTotal += promptSum;
      if (rate.verified) dEntry.actualCostUsd += turnCost;

      if (i === 0) {
        coldStartWriteTokens += t.cacheWrite;
        coldStartExtraUsd += surcharge;
        if (isSidechain) {
          subagentColdStartWriteTokens += t.cacheWrite;
          if (t.cacheWrite >= BUST_PREFIX_MIN_TOKENS) {
            reasonCounts.subagent_cold++;
          }
        } else {
          mainColdStartWriteTokens += t.cacheWrite;
        }
      } else {
        if (isSidechain) {
          subagentWarmTurns++;
          subWarmCacheRead += t.cacheRead;
          subWarmPromptTotal += promptSum;
        } else {
          mainWarmTurns++;
          mainWarmCacheRead += t.cacheRead;
          mainWarmPromptTotal += promptSum;
        }
        const prev = chainTurns[i - 1];
        const gapSecAll =
          prev.ts > 0 && t.ts > prev.ts ? (t.ts - prev.ts) / 1000 : null;
        if (isSidechain && gapSecAll !== null) {
          subagentGapPairs++;
          if (gapSecAll > 300) subagentOver5mPairs++;
        }

        // For write-reporting providers (Claude/OpenCode Anthropic): exact prior logic.
        // For non-write-reporting providers (e.g. Codex / implicit Gemini): detect prefix drop in cacheRead.
        const prevCtx =
          prev.cacheWrite > 0 || t.cacheWrite > 0
            ? prev.cacheRead + prev.cacheWrite
            : prev.cacheRead + prev.uncachedInput;
        const freshRewritten = t.cacheWrite > 0 ? t.cacheWrite : t.uncachedInput;
        const isMidSessionBust =
          prevCtx >= BUST_PREFIX_MIN_TOKENS &&
          freshRewritten >= BUST_PREFIX_MIN_TOKENS &&
          t.cacheRead < prevCtx * 0.5;

        if (isMidSessionBust) {
          const missedTok =
            t.cacheWrite > 0
              ? t.cacheWrite
              : Math.max(0, Math.min(t.uncachedInput, prevCtx - t.cacheRead));
          const turnMissedUsd = computeMissedSavingsUsd(missedTok, rate);
          const turnWriteExtra =
            layerWrite.status === "surcharge" && layerWrite.usd !== null
              ? layerWrite.usd
              : 0;
          const turnExtraUsd =
            agent === "claude"
              ? surcharge
              : (turnMissedUsd ?? 0) + turnWriteExtra;

          missedSavingsTokens += missedTok;
          if (turnMissedUsd !== null) {
            missedSavingsUsdSum += turnMissedUsd;
            verifiedMissedTurns++;
          } else {
            unverifiedMissedTokens += missedTok;
          }

          cacheBustWriteTokens += freshRewritten;
          cacheBustEvents++;
          avoidableBustExtraUsd += turnExtraUsd;
          sBustEvents++;
          sBustTokens += freshRewritten;
          sBustUsd += turnExtraUsd;
          dEntry.bustEvents++;
          dEntry.bustExtraUsd += turnExtraUsd;
          if (isSidechain) subagentMissExtraUsd += turnExtraUsd;

          const prevUsed1h = prev.eph1h > prev.eph5m;
          const ttlThresholdSec = prevUsed1h ? 3600 : 300;
          const gapSec = gapSecAll ?? 0;

          if (resolveModelRate(prev.model, 0).label !== rate.label) {
            bustByReason.modelSwitch.events++;
            bustByReason.modelSwitch.tokens += freshRewritten;
            bustByReason.modelSwitch.extraUsd += turnExtraUsd;
            reasonCounts.model_switch++;
            if (isSidechain) subagentModelSwitchBusts++;
          } else if (gapSec > ttlThresholdSec) {
            bustByReason.ttlExpiry.events++;
            bustByReason.ttlExpiry.tokens += freshRewritten;
            bustByReason.ttlExpiry.extraUsd += turnExtraUsd;
            reasonCounts.ttl_expiry++;
            if (billing.cacheTtlMode === "best-effort") {
              evictionPossibleEvents++;
            }
            if (isSidechain) {
              subagentOver5mBusts++;
              subagentOver5mRecacheTokens += freshRewritten;
            }
          } else {
            bustByReason.prefixMutation.events++;
            bustByReason.prefixMutation.tokens += freshRewritten;
            bustByReason.prefixMutation.extraUsd += turnExtraUsd;
            reasonCounts.prefix_mutation++;
            if (isSidechain) subagentShortBusts++;
          }
        } else {
          incrementalWriteTokens += t.cacheWrite;
          incrementalExtraUsd += surcharge;
        }
      }

      dailyMap.set(t.dayKey, dEntry);
    }

    if (sBustEvents > 0) {
      sessionSummaries.push({
        isSidechain,
        turns: chainTurns.length,
        cacheRead: sCacheRead,
        promptTotal: sPromptTotal,
        bustEvents: sBustEvents,
        bustWriteTokens: sBustTokens,
        avoidableBustExtraUsd: sBustUsd,
        reasonCounts,
      });
    }
  }

  const totalPromptTokens = inputTokens + cacheReadTokens + cacheCreationTokens;
  const cacheHitRatePct =
    totalPromptTokens > 0
      ? Number(((cacheReadTokens / totalPromptTokens) * 100).toFixed(1))
      : 0;
  // Primary hit rates exclude Turn-1 cold start of every session/chain for fair comparison.
  const mainCacheHitRatePct =
    mainWarmPromptTotal > 0
      ? Number(((mainWarmCacheRead / mainWarmPromptTotal) * 100).toFixed(1))
      : null;
  const subagentCacheHitRatePct =
    subWarmPromptTotal > 0
      ? Number(((subWarmCacheRead / subWarmPromptTotal) * 100).toFixed(1))
      : null;
  // Secondary hit rates include Turn-1 cold starts as supporting context.
  const mainCacheHitRateInclColdPct =
    mainPromptTotal > 0
      ? Number(((mainCacheRead / mainPromptTotal) * 100).toFixed(1))
      : null;
  const subagentCacheHitRateInclColdPct =
    subPromptTotal > 0
      ? Number(((subCacheRead / subPromptTotal) * 100).toFixed(1))
      : null;

  const dailyTrend = Array.from(dailyMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-14)
    .map(([date, d]) => ({
      date,
      turns: d.turns,
      cacheHitRatePct:
        d.promptTotal > 0
          ? Number(((d.cacheRead / d.promptTotal) * 100).toFixed(1))
          : 0,
      bustEvents: d.bustEvents,
      actualCostUsd: roundUsd(d.actualCostUsd),
      bustExtraUsd: roundUsd(d.bustExtraUsd),
    }));

  const modelBreakdown = Array.from(modelMap.entries())
    .sort((a, b) => b[1].estimatedCostUsd - a[1].estimatedCostUsd || b[1].turns - a[1].turns)
    .slice(0, 6)
    .map(([model, m]) => ({
      model,
      turns: m.turns,
      cacheHitRatePct:
        m.promptTotal > 0
          ? Number(((m.cacheRead / m.promptTotal) * 100).toFixed(1))
          : 0,
      estimatedCostUsd: roundUsd(m.estimatedCostUsd),
      sharePct:
        estimatedActualCostUsd > 0
          ? Number(((m.estimatedCostUsd / estimatedActualCostUsd) * 100).toFixed(1))
          : 0,
    }));

  const pickDominantReason = (counts, isSub) => {
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (entries[0][1] > 0) return entries[0][0];
    return isSub ? "subagent_cold" : "ttl_expiry";
  };

  const worstSessions = sessionSummaries
    .sort(
      (a, b) =>
        b.avoidableBustExtraUsd - a.avoidableBustExtraUsd ||
        b.bustWriteTokens - a.bustWriteTokens,
    )
    .slice(0, 5)
    .map((s, idx) => ({
      label: `Session #${idx + 1}${s.isSidechain ? " (Subagent)" : ""}`,
      isSidechain: s.isSidechain,
      turns: s.turns,
      cacheHitRatePct:
        s.promptTotal > 0
          ? Number(((s.cacheRead / s.promptTotal) * 100).toFixed(1))
          : 0,
      bustEvents: s.bustEvents,
      bustWriteTokens: s.bustWriteTokens,
      avoidableBustExtraUsd: roundUsd(s.avoidableBustExtraUsd),
      dominantReason: pickDominantReason(s.reasonCounts, s.isSidechain),
    }));

  const avoidableTotalUsd = roundUsd(avoidableBustExtraUsd);

  const subagentTotalBusts = subagentOver5mBusts + subagentShortBusts;
  const subagentOver5mSharePct =
    subagentTotalBusts > 0
      ? Math.round((subagentOver5mBusts / subagentTotalBusts) * 100)
      : subagentGapPairs > 0
        ? Math.round((subagentOver5mPairs / subagentGapPairs) * 100)
        : null;
  const subagentGapStats = {
    chainsCount: subagentChainsCount,
    gapPairs: subagentGapPairs,
    over5mPairs: subagentOver5mPairs,
    over5mBusts: subagentOver5mBusts,
    shortBusts: subagentShortBusts,
    modelSwitchBusts: subagentModelSwitchBusts,
    totalNonModelBusts: subagentTotalBusts,
    over5mSharePct: subagentOver5mSharePct,
    over5mRecacheTokens: subagentOver5mRecacheTokens,
    write5mTokens: subagent5mWriteTokens,
  };

  let ttlMode = "unknown";
  if (sawGuaranteedTtl && sawBestEffortTtl) ttlMode = "mixed";
  else if (sawGuaranteedTtl) ttlMode = "guaranteed";
  else if (sawBestEffortTtl) ttlMode = "best-effort";

  let writeSurchargeStatus = "unknown";
  let writeSurchargeUsd = null;
  let writeSurchargeLabelKo = "미확인";
  let writeSurchargeLabelEn = "Unverified";
  if (sawSurchargeMode) {
    writeSurchargeStatus = "surcharge";
    writeSurchargeUsd = roundUsd(layerWriteSurchargeUsdSum);
    writeSurchargeLabelKo = `$${writeSurchargeUsd.toFixed(2)}`;
    writeSurchargeLabelEn = `$${writeSurchargeUsd.toFixed(2)}`;
  } else if (sawNaWriteMode && !sawUnknownWriteMode) {
    writeSurchargeStatus = "na";
    writeSurchargeUsd = null;
    writeSurchargeLabelKo = "N/A (할증 없음)";
    writeSurchargeLabelEn = "N/A (no surcharge)";
  }

  const missedSavingsVerified =
    missedSavingsTokens === 0
      ? true
      : verifiedMissedTurns > 0 && unverifiedMissedTokens === 0;
  const missedSavingsUsd =
    missedSavingsTokens === 0
      ? 0
      : verifiedMissedTurns > 0
        ? roundUsd(missedSavingsUsdSum)
        : null;

  return {
    agent,
    dataStatus: meta.dataStatus ?? (turns.length > 0 ? "ok" : "no_data"),
    statusMessageKo: meta.statusMessageKo ?? null,
    statusMessageEn: meta.statusMessageEn ?? null,
    ...(meta.extra ?? {}),
    days,
    isDemoSample: false,
    filesScanned: meta.filesScanned ?? 0,
    totalBytesScanned: meta.totalBytesScanned ?? 0,
    parseDurationMs: Math.round(performance.now() - startedAt),
    sessionsCount: sessions.size,
    turnsCount: turns.length,
    mainTurns,
    subagentTurns,
    mainWarmTurns,
    subagentWarmTurns,
    mainChainsCount,
    subagentChainsCount,
    singleTurnMainChains,
    singleTurnSubagentChains,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    ephemeral5mTokens,
    ephemeral1hTokens,
    cacheHitRatePct,
    subagentCacheHitRatePct,
    mainCacheHitRatePct,
    subagentCacheHitRateInclColdPct,
    mainCacheHitRateInclColdPct,
    mainColdStartWriteTokens,
    subagentColdStartWriteTokens,
    estimatedActualCostUsd: roundUsd(estimatedActualCostUsd),
    estimatedCacheMissExtraUsd: avoidableTotalUsd,
    coldStartWriteTokens,
    coldStartExtraUsd: roundUsd(coldStartExtraUsd),
    incrementalWriteTokens,
    incrementalExtraUsd: roundUsd(incrementalExtraUsd),
    cacheBustWriteTokens,
    cacheBustEvents,
    avoidableBustExtraUsd: roundUsd(avoidableBustExtraUsd),
    totalCacheWriteSurchargeUsd: roundUsd(totalCacheWriteSurchargeUsd),
    // 2-layer cross-provider metrics
    missedSavingsTokens,
    missedSavingsUsd,
    missedSavingsVerified,
    unverifiedMissedTokens,
    writeSurchargeStatus,
    writeSurchargeUsd,
    writeSurchargeLabelKo,
    writeSurchargeLabelEn,
    ttlMode,
    evictionPossibleEvents,
    bustByReason: {
      ttlExpiry: {
        ...bustByReason.ttlExpiry,
        extraUsd: roundUsd(bustByReason.ttlExpiry.extraUsd),
      },
      prefixMutation: {
        ...bustByReason.prefixMutation,
        extraUsd: roundUsd(bustByReason.prefixMutation.extraUsd),
      },
      modelSwitch: {
        ...bustByReason.modelSwitch,
        extraUsd: roundUsd(bustByReason.modelSwitch.extraUsd),
      },
    },
    dailyTrend,
    modelBreakdown,
    worstSessions,
    prescriptions: buildPrescriptions({
      agent,
      bustByReason,
      mainCacheHitRatePct,
      subagentCacheHitRatePct,
      subagentWarmTurns,
      subagentChainsCount,
      subagentMissExtraUsd,
      ttlMode,
    }),
    subagentGapStats,
  };
}

/**
 * Constant-memory streaming JSONL usage aggregator for Claude Code.
 * Reads ONLY numeric usage metadata and booleans — 0 bytes of prompt text are ever retained or emitted.
 */
/** Numeric per-request history (no text) of Codex and OpenCode, for simulations. */
export function readOtherAgentTurns({ days = 30, nowMs = Date.now(), homeDir = os.homedir(), codexSessionsDir, opencodeDir } = {}) {
  const cutoffMs = nowMs - days * 86_400_000;
  return [
    ...readCodexTurns({ codexSessionsDir: codexSessionsDir ?? path.join(homeDir, ".codex", "sessions"), cutoffMs, nowMs }).turns,
    ...readOpenCodeTurns({ opencodeDir, homeDir, cutoffMs, nowMs }).turns,
  ];
}

/** Numeric per-request history (no text) for simulations. Same reader and cache as the audits. */
export function readClaudeHistory({ days = 30, nowMs = Date.now(), homeDir = os.homedir(), claudeProjectsDir, parseCacheDir } = {}) {
  const r = readClaudeTurns({
    claudeProjectsDir: claudeProjectsDir ?? path.join(homeDir, ".claude/projects"),
    cutoffMs: nowMs - days * 86_400_000,
    nowMs,
    cacheDir: parseCacheDir,
  });
  return {
    turns: r.turns,
    advisorCalls: r.advisorCalls,
    compactions: r.compactions,
    mcpServerLastMs: r.extra.behaviorTelemetry.mcpServerLastMs,
    earliestLogMs: r.extra.behaviorTelemetry.earliestLogMs,
    authSummary: r.extra.authSummary,
  };
}

export function auditClaudeSessions(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();
  const homeDir = options.homeDir ?? os.homedir();
  const claudeProjectsDir =
    options.claudeProjectsDir ?? path.join(homeDir, ".claude/projects");

  const readRes = readClaudeTurns({
    claudeProjectsDir,
    cutoffMs,
    nowMs,
    filterCwd: options.cwd,
    cacheDir: options.parseCacheDir,
    useCache: options.parseCache !== false,
  });
  return aggregateNormalizedTurns(readRes.turns, {
    ...readRes,
    days,
    nowMs,
    startedAt,
  });
}

export function auditCodexSessions(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();
  const homeDir = options.homeDir ?? os.homedir();
  const codexSessionsDir =
    options.codexSessionsDir ?? path.join(homeDir, ".codex", "sessions");

  const readRes = readCodexTurns({
    codexSessionsDir,
    cutoffMs,
    nowMs,
    filterCwd: options.cwd,
  });
  return aggregateNormalizedTurns(readRes.turns, {
    ...readRes,
    days,
    nowMs,
    startedAt,
  });
}

export function auditOpenCodeSessions(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();
  const homeDir = options.homeDir ?? os.homedir();

  const readRes = readOpenCodeTurns({
    opencodeDir: options.opencodeDir,
    homeDir,
    cutoffMs,
    nowMs,
    filterCwd: options.cwd,
  });
  return aggregateNormalizedTurns(readRes.turns, {
    ...readRes,
    days,
    nowMs,
    startedAt,
  });
}

function buildWorktreeGroups(readResults, { days, nowMs, homeDir, filterCwd, maxWorktrees = 12 }) {
  const groups = new Map();
  const filterCandidates = resolveCwdCandidates(filterCwd);

  for (const res of readResults) {
    if (!res || !Array.isArray(res.turns) || res.turns.length === 0) continue;
    for (const turn of res.turns) {
      const rawCwd = typeof turn.cwd === "string" && turn.cwd.trim() ? turn.cwd.trim() : null;
      let anonPath = "(unknown)";
      let label = "(unknown)";
      let isCurrent = false;
      if (rawCwd) {
        if (rawCwd.startsWith("claude-project:")) {
          const encName = rawCwd.slice("claude-project:".length);
          anonPath = `~/${encName}`;
          label = encName;
        } else {
          anonPath = anonymizeCwd(rawCwd, homeDir) ?? "(unknown)";
          const clean = rawCwd.replace(/\\/g, "/").replace(/\/+$/, "");
          const parts = clean.split("/").filter(Boolean);
          label = parts[parts.length - 1] ?? anonPath;
          if (filterCandidates) {
            isCurrent = matchesCwdFilter(rawCwd, filterCandidates);
          }
        }
      }
      const key = anonPath;
      let entry = groups.get(key);
      if (!entry) {
        entry = {
          key,
          label,
          path: anonPath,
          isCurrent,
          latestTs: 0,
          totalTurns: 0,
          turnsByAgent: {},
        };
        groups.set(key, entry);
      }
      if (isCurrent) entry.isCurrent = true;
      if (turn.ts > entry.latestTs) entry.latestTs = turn.ts;
      entry.totalTurns++;
      if (!entry.turnsByAgent[res.agent]) entry.turnsByAgent[res.agent] = [];
      entry.turnsByAgent[res.agent].push(turn);
    }
  }

  return Array.from(groups.values())
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.latestTs - a.latestTs || b.totalTurns - a.totalTurns)
    .slice(0, maxWorktrees)
    .map((entry) => {
      const byAgent = {};
      for (const [agId, turns] of Object.entries(entry.turnsByAgent)) {
        byAgent[agId] = aggregateNormalizedTurns(turns, {
          agent: agId,
          days,
          nowMs,
          dataStatus: "ok",
        });
      }
      return {
        label: entry.label,
        path: entry.path,
        isCurrent: entry.isCurrent,
        latestTs: entry.latestTs || null,
        totalTurns: entry.totalTurns,
        byAgent,
      };
    });
}

/**
 * Audit sessions across selected agent(s): "claude" | "codex" | "opencode" | "all" (default: "all").
 * Returns per-agent summaries and the list of agents that actually have data or an explicit status note.
 * When `includeWorktrees` is true, also groups turns by anonymized cwd (`~`-redacted) without rescanning disk.
 */
export function auditSessionsByAgent(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();
  const homeDir = options.homeDir ?? os.homedir();
  const target = normalizeSessionAgent(options.agent ?? "all");

  const wantClaude = target === "all" || target === "claude";
  const wantCodex = target === "all" || target === "codex";
  const wantOpenCode = target === "all" || target === "opencode";

  const readResults = [];
  const byAgent = {};
  if (wantClaude) {
    const claudeProjectsDir =
      options.claudeProjectsDir ?? path.join(homeDir, ".claude/projects");
    const r = readClaudeTurns({
      claudeProjectsDir,
      cutoffMs,
      nowMs,
      filterCwd: options.cwd,
      cacheDir: options.parseCacheDir,
      useCache: options.parseCache !== false,
    });
    readResults.push(r);
    byAgent.claude = aggregateNormalizedTurns(r.turns, { ...r, days, nowMs, startedAt });
  }
  if (wantCodex) {
    const codexSessionsDir =
      options.codexSessionsDir ?? path.join(homeDir, ".codex", "sessions");
    const r = readCodexTurns({
      codexSessionsDir,
      cutoffMs,
      nowMs,
      filterCwd: options.cwd,
    });
    readResults.push(r);
    byAgent.codex = aggregateNormalizedTurns(r.turns, { ...r, days, nowMs, startedAt });
  }
  if (wantOpenCode) {
    const r = readOpenCodeTurns({
      opencodeDir: options.opencodeDir,
      homeDir,
      cutoffMs,
      nowMs,
      filterCwd: options.cwd,
    });
    readResults.push(r);
    byAgent.opencode = aggregateNormalizedTurns(r.turns, { ...r, days, nowMs, startedAt });
  }

  const activeAgents = Object.keys(byAgent).filter(
    (k) => byAgent[k].turnsCount > 0 || byAgent[k].dataStatus !== "no_data",
  );
  const agentsWithTurns = Object.keys(byAgent).filter(
    (k) => byAgent[k].turnsCount > 0,
  );

  const out = {
    requestedAgent: target,
    days,
    parseDurationMs: Math.round(performance.now() - startedAt),
    byAgent,
    activeAgents,
    agentsWithTurns,
  };

  if (options.includeWorktrees) {
    out.worktrees = buildWorktreeGroups(readResults, {
      days,
      nowMs,
      homeDir,
      filterCwd: options.cwd,
      maxWorktrees: options.maxWorktrees ?? 12,
    });
  }

  return out;
}
