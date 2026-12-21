import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const OBSERVATION_LOG_FILENAME = "rate-limit-observations.jsonl";
export const OBSERVATION_RETENTION_DAYS = 7;
export const OBSERVATION_MAX_BYTES = 256 * 1024;
export const OBSERVATION_MAX_ENTRIES = 2000;

export function defaultStatuslineCacheDir() {
  // Not os.tmpdir(): macOS clears it on restart, which wipes the rate-limit observation log.
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "leakmeter");
}

export function observationLogPath(cacheDir = defaultStatuslineCacheDir()) {
  return path.join(cacheDir, OBSERVATION_LOG_FILENAME);
}

function hashSessionId(sessionId) {
  if (!sessionId || typeof sessionId !== "string") return null;
  return crypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 12);
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function sanitizeMissCauses(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const n = toFiniteNumber(v);
    if (n !== null && n > 0 && /^[a-z0-9_.-]{1,48}$/i.test(k)) {
      out[k] = Math.floor(n);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const ts = toFiniteNumber(raw.ts);
  if (ts === null || ts <= 0) return null;
  const h5PctRaw = toFiniteNumber(raw.h5Pct);
  const d7PctRaw = toFiniteNumber(raw.d7Pct);
  const h5ResetsAt = toFiniteNumber(raw.h5ResetsAt);
  const d7ResetsAt = toFiniteNumber(raw.d7ResetsAt);
  const misses = toFiniteNumber(raw.misses);
  const missRecacheTokens = toFiniteNumber(raw.missRecacheTokens);

  return {
    ts: Math.round(ts),
    sid: typeof raw.sid === "string" && /^[a-f0-9]{6,24}$/i.test(raw.sid) ? raw.sid : null,
    h5Pct: h5PctRaw === null ? null : Math.max(0, Math.min(100, Number(h5PctRaw.toFixed(2)))),
    h5ResetsAt: h5ResetsAt !== null && h5ResetsAt > 0 ? Math.round(h5ResetsAt) : null,
    d7Pct: d7PctRaw === null ? null : Math.max(0, Math.min(100, Number(d7PctRaw.toFixed(2)))),
    d7ResetsAt: d7ResetsAt !== null && d7ResetsAt > 0 ? Math.round(d7ResetsAt) : null,
    misses: misses !== null && misses >= 0 ? Math.floor(misses) : null,
    missRecacheTokens:
      missRecacheTokens !== null && missRecacheTokens >= 0
        ? Math.floor(missRecacheTokens)
        : null,
    missCauses: sanitizeMissCauses(raw.missCauses),
  };
}

/**
 * Read observation entries retained within the last `days` days (default 7).
 */
export function readLimitObservations(options = {}) {
  const cacheDir = options.cacheDir ?? defaultStatuslineCacheDir();
  const days = Math.max(1, Math.min(30, Number(options.days ?? OBSERVATION_RETENTION_DAYS) || OBSERVATION_RETENTION_DAYS));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const logFile = observationLogPath(cacheDir);

  if (!fs.existsSync(logFile)) return [];
  let content = "";
  try {
    content = fs.readFileSync(logFile, "utf8");
  } catch {
    return [];
  }

  const out = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = sanitizeEntry(JSON.parse(trimmed));
      if (entry && entry.ts >= cutoffMs) {
        out.push(entry);
      }
    } catch {
      // skip corrupt line
    }
  }
  return out;
}

function pruneAndWrite(logFile, entries, maxBytes, maxEntries) {
  let kept = entries.slice(-maxEntries);
  let serialized = kept.map((e) => JSON.stringify(e)).join("\n");
  if (serialized.length > 0) serialized += "\n";

  while (kept.length > 1 && Buffer.byteLength(serialized, "utf8") > maxBytes) {
    const dropCount = Math.max(1, Math.floor(kept.length * 0.2));
    kept = kept.slice(dropCount);
    serialized = `${kept.map((e) => JSON.stringify(e)).join("\n")}\n`;
  }

  fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(logFile, serialized, { mode: 0o600 });
}

function sameMissCauses(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i] || a[ka[i]] !== b[kb[i]]) return false;
  }
  return true;
}

function isDuplicateObservation(prev, next) {
  if (!prev || !next) return false;
  return (
    prev.sid === next.sid &&
    prev.h5Pct === next.h5Pct &&
    prev.d7Pct === next.d7Pct &&
    prev.misses === next.misses &&
    prev.missRecacheTokens === next.missRecacheTokens &&
    sameMissCauses(prev.missCauses, next.missCauses)
  );
}

/**
 * Append a compact rate-limit / prompt-cache observation and return whether misses increased
 * since the previous observation for the same session.
 * Skips appending if identical to the immediately preceding entry on
 * (sid, h5Pct, d7Pct, misses, missRecacheTokens, missCauses).
 */
export function recordLimitObservation({
  cacheDir = defaultStatuslineCacheDir(),
  nowMs = Date.now(),
  sessionId = null,
  rateLimits = null,
  promptCache = null,
  maxBytes = OBSERVATION_MAX_BYTES,
  maxEntries = OBSERVATION_MAX_ENTRIES,
  retentionDays = OBSERVATION_RETENTION_DAYS,
}) {
  const h5Pct = toFiniteNumber(rateLimits?.fiveHour?.usedPct);
  const h5ResetsAt = toFiniteNumber(rateLimits?.fiveHour?.resetsAt);
  const d7Pct = toFiniteNumber(rateLimits?.sevenDay?.usedPct);
  const d7ResetsAt = toFiniteNumber(rateLimits?.sevenDay?.resetsAt);
  const misses = toFiniteNumber(promptCache?.misses);
  const missRecacheTokens = toFiniteNumber(promptCache?.missRecacheTokens);
  const missCauses = sanitizeMissCauses(promptCache?.missCauses);

  if (h5Pct === null && d7Pct === null && misses === null) {
    return { recorded: false, newMiss: false, prevMisses: null };
  }

  const sid = hashSessionId(sessionId);
  const entry = sanitizeEntry({
    ts: nowMs,
    sid,
    h5Pct,
    h5ResetsAt,
    d7Pct,
    d7ResetsAt,
    misses,
    missRecacheTokens,
    missCauses,
  });
  if (!entry) return { recorded: false, newMiss: false, prevMisses: null };

  const logFile = observationLogPath(cacheDir);
  let prevMisses = null;
  let needsPrune = false;
  let existingSize = 0;

  if (fs.existsSync(logFile)) {
    try {
      existingSize = fs.statSync(logFile).size;
      if (existingSize > maxBytes - 512) {
        needsPrune = true;
      }
      const existing = readLimitObservations({ cacheDir, days: retentionDays, nowMs });
      const lastEntry = existing.length > 0 ? existing[existing.length - 1] : null;
      if (isDuplicateObservation(lastEntry, entry)) {
        return {
          recorded: false,
          skippedDuplicate: true,
          newMiss: false,
          prevMisses: lastEntry.misses,
          entry,
        };
      }
      for (let i = existing.length - 1; i >= 0; i--) {
        const e = existing[i];
        if (sid !== null && e.sid === sid && e.misses !== null) {
          prevMisses = e.misses;
          break;
        }
        if (sid === null && e.sid === null && e.misses !== null) {
          prevMisses = e.misses;
          break;
        }
      }
      if (needsPrune) {
        existing.push(entry);
        pruneAndWrite(logFile, existing, maxBytes, maxEntries);
      } else {
        fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
        fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      }
    } catch {
      return { recorded: false, newMiss: false, prevMisses };
    }
  } else {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      return { recorded: false, newMiss: false, prevMisses };
    }
  }

  const newMiss =
    entry.misses !== null &&
    (prevMisses !== null ? entry.misses > prevMisses : entry.misses > 0);

  return { recorded: true, newMiss, prevMisses, entry };
}

function parseEpochSec(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return Math.round(val >= 1e12 ? val / 1000 : val);
  }
  if (typeof val === "string") {
    const ms = Date.parse(val);
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms / 1000);
  }
  return null;
}

export function isPathInsideTmpDir(targetPath) {
  if (!targetPath || typeof targetPath !== "string") return false;
  const resolved = path.resolve(targetPath);
  const candidates = new Set([path.resolve(os.tmpdir())]);
  try {
    candidates.add(fs.realpathSync(os.tmpdir()));
  } catch {
    // ignore
  }
  for (const tmpRoot of candidates) {
    const withSep = tmpRoot.endsWith(path.sep) ? tmpRoot : `${tmpRoot}${path.sep}`;
    if (resolved === tmpRoot || resolved.startsWith(withSep)) return true;
  }
  return false;
}

/**
 * Read non-PII numeric rate-limit windows from T3 Code's cached Claude provider probe.
 * Never reads or retains email, workspaceId, tokens, or account identifiers.
 */
export function readT3ClaudeUsageLimits(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const filePath =
    options.t3ClaudeCachePath ??
    path.join(homeDir, ".t3", "caches", "claudeAgent.json");
  if (!fs.existsSync(filePath)) return null;

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const isAuthenticated = parsed?.auth?.status === "authenticated";
  const checkedStr = parsed?.usageLimits?.checkedAt ?? parsed?.checkedAt;
  let checkedAtMs = typeof checkedStr === "string" ? Date.parse(checkedStr) : NaN;
  if (!Number.isFinite(checkedAtMs) || checkedAtMs <= 0) {
    try {
      checkedAtMs = fs.statSync(filePath).mtimeMs;
    } catch {
      checkedAtMs = Date.now();
    }
  }
  checkedAtMs = Math.round(checkedAtMs);

  const windows = Array.isArray(parsed?.usageLimits?.windows)
    ? parsed.usageLimits.windows
    : [];
  let fiveHour = null;
  let sevenDay = null;
  for (const w of windows) {
    if (!w || typeof w !== "object") continue;
    const pctRaw = toFiniteNumber(w.usedPercent);
    if (pctRaw === null) continue;
    const usedPct = Math.max(0, Math.min(100, Number(pctRaw.toFixed(2))));
    const resetsAt = parseEpochSec(w.resetsAt);
    if (w.id === "five_hour") {
      fiveHour = { usedPct, resetsAt, ts: checkedAtMs };
    } else if (w.id === "seven_day") {
      sevenDay = { usedPct, resetsAt, ts: checkedAtMs };
    }
  }

  if (!fiveHour && !sevenDay) return null;

  return {
    source: "t3-cache",
    isAuthenticated,
    checkedAtMs,
    fiveHour,
    sevenDay,
  };
}

/**
 * Merge official statusLine observations with T3 Code's cached `usageLimits` fallback.
 * Official statusLine entries win when present and at least as fresh as the T3 cache.
 */
export function mergeLimitSummaryWithT3Fallback(limitSummary, t3Limits, options = {}) {
  const days = Math.max(
    1,
    Math.min(
      30,
      Number(options.days ?? limitSummary?.days ?? OBSERVATION_RETENTION_DAYS) ||
        OBSERVATION_RETENTION_DAYS,
    ),
  );
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;

  let latestFiveHour = limitSummary?.latestFiveHour ?? null;
  let latestSevenDay = limitSummary?.latestSevenDay ?? null;
  let latestTs = limitSummary?.latestTs ?? null;
  let limitSource = latestFiveHour || latestSevenDay ? "statusline" : "none";
  let usedT3 = false;

  if (
    t3Limits &&
    (t3Limits.fiveHour || t3Limits.sevenDay) &&
    Number.isFinite(t3Limits.checkedAtMs) &&
    t3Limits.checkedAtMs >= cutoffMs
  ) {
    if (
      t3Limits.fiveHour &&
      (!latestFiveHour || t3Limits.checkedAtMs > (latestFiveHour.ts ?? 0))
    ) {
      latestFiveHour = { ...t3Limits.fiveHour };
      usedT3 = true;
    }
    if (
      t3Limits.sevenDay &&
      (!latestSevenDay || t3Limits.checkedAtMs > (latestSevenDay.ts ?? 0))
    ) {
      latestSevenDay = { ...t3Limits.sevenDay };
      usedT3 = true;
    }
    if (usedT3) {
      limitSource = "t3-cache";
      latestTs = Math.max(latestTs ?? 0, t3Limits.checkedAtMs);
      const isDefaultCache =
        !options.cacheDir ||
        path.resolve(options.cacheDir) === path.resolve(defaultStatuslineCacheDir());
      const tmpFixture =
        isDefaultCache &&
        (isPathInsideTmpDir(options.homeDir) ||
          isPathInsideTmpDir(options.t3ClaudeCachePath));
      if (options.recordObservation === true && !tmpFixture) {
        recordLimitObservation({
          cacheDir: options.cacheDir ?? defaultStatuslineCacheDir(),
          nowMs: t3Limits.checkedAtMs,
          sessionId: "t3-cache",
          rateLimits: {
            fiveHour: t3Limits.fiveHour,
            sevenDay: t3Limits.sevenDay,
          },
        });
      }
    }
  }

  return {
    ...limitSummary,
    latestFiveHour,
    latestSevenDay,
    latestTs,
    limitSource,
  };
}

/**
 * Summarize observed five-hour rate-limit changes across intervals where `misses` increased.
 * Never computes a diff across session changes or window resets (`resets_at` change).
 * Observational only — NOT causal (rate limits are shared with claude.ai and other devices).
 */
export function summarizeLimitObservations(entries, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const days = Math.max(1, Math.min(30, Number(options.days ?? OBSERVATION_RETENTION_DAYS) || OBSERVATION_RETENTION_DAYS));
  const cutoffMs = nowMs - days * 86_400_000;

  const filtered = (Array.isArray(entries) ? entries : [])
    .map(sanitizeEntry)
    .filter((e) => e && e.ts >= cutoffMs)
    .sort((a, b) => a.ts - b.ts);

  const prevBySid = new Map();
  const maxCausesBySid = new Map();
  let missWindowDeltaPct = 0;
  let missEvents = 0;
  let missIntervals = 0;
  let missRecacheTokens = 0;
  let latestFiveHour = null;
  let latestSevenDay = null;
  let latestTs = null;

  for (const e of filtered) {
    latestTs = e.ts;
    if (e.h5Pct !== null) {
      latestFiveHour = { usedPct: e.h5Pct, resetsAt: e.h5ResetsAt, ts: e.ts };
    }
    if (e.d7Pct !== null) {
      latestSevenDay = { usedPct: e.d7Pct, resetsAt: e.d7ResetsAt, ts: e.ts };
    }

    const sessionKey = e.sid ?? "__anon__";

    if (e.missCauses) {
      let causeMap = maxCausesBySid.get(sessionKey);
      if (!causeMap) {
        causeMap = {};
        maxCausesBySid.set(sessionKey, causeMap);
      }
      for (const [cause, cnt] of Object.entries(e.missCauses)) {
        causeMap[cause] = Math.max(causeMap[cause] ?? 0, cnt);
      }
    }

    const prev = prevBySid.get(sessionKey);
    if (
      prev &&
      e.misses !== null &&
      prev.misses !== null &&
      e.misses > prev.misses
    ) {
      const sameWindow =
        prev.h5ResetsAt !== null &&
        e.h5ResetsAt !== null &&
        prev.h5ResetsAt === e.h5ResetsAt;
      const pctValid =
        prev.h5Pct !== null &&
        e.h5Pct !== null &&
        e.h5Pct >= prev.h5Pct;

      // Never diff across session or resets_at window boundaries.
      if (sameWindow && pctValid) {
        missWindowDeltaPct += e.h5Pct - prev.h5Pct;
        missEvents += e.misses - prev.misses;
        missIntervals += 1;
        if (
          e.missRecacheTokens !== null &&
          prev.missRecacheTokens !== null &&
          e.missRecacheTokens >= prev.missRecacheTokens
        ) {
          missRecacheTokens += e.missRecacheTokens - prev.missRecacheTokens;
        }
      }
    }

    prevBySid.set(sessionKey, e);
  }

  const missCauses = {};
  for (const causeMap of maxCausesBySid.values()) {
    for (const [cause, cnt] of Object.entries(causeMap)) {
      missCauses[cause] = (missCauses[cause] ?? 0) + cnt;
    }
  }

  return {
    observed: true,
    causal: false,
    days,
    totalEntries: filtered.length,
    latestTs,
    latestFiveHour,
    latestSevenDay,
    missWindowDeltaPct: Number(missWindowDeltaPct.toFixed(1)),
    missEvents,
    missIntervals,
    missRecacheTokens,
    missCauses,
  };
}
