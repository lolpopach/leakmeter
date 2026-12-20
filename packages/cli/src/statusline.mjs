import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { writeFileAtomic } from "./applyDiet.mjs";
import { fileURLToPath } from "node:url";
import {
  defaultStatuslineCacheDir,
  readT3ClaudeUsageLimits,
  recordLimitObservation,
} from "./limitLog.mjs";
import {
  computeCacheWriteSurchargeUsd,
  resolveModelRate,
} from "./pricing.mjs";

const DEFAULT_COLD_TAIL_BYTES = 2 * 1024 * 1024;
const DEFAULT_SUB_TAIL_BYTES = 512 * 1024;
const BUST_PREFIX_MIN_TOKENS = 5_000;
const RECENT_KEYS_LIMIT = 64;
export const MIN_SUB_SAMPLE_TURNS = 5;

function shortHash(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function roundUsd(val) {
  return Number(val.toFixed(2));
}

function parseTimestampMs(rawTs, fallbackMs = 0) {
  if (typeof rawTs === "number" && Number.isFinite(rawTs)) {
    return rawTs > 1e12 ? rawTs : rawTs * 1000;
  }
  if (typeof rawTs === "string" && rawTs.length > 0) {
    const parsed = Date.parse(rawTs);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseRateLimitWindow(win) {
  if (!win || typeof win !== "object" || Array.isArray(win)) return null;
  const pctRaw = toFiniteNumber(win.used_percentage);
  const resetsRaw = toFiniteNumber(win.resets_at);
  if (pctRaw === null && resetsRaw === null) return null;
  return {
    usedPct: pctRaw === null ? null : Math.max(0, Math.min(100, pctRaw)),
    resetsAt: resetsRaw !== null && resetsRaw > 0 ? Math.round(resetsRaw) : null,
  };
}

function parsePromptCache(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const causesRaw =
    raw.last_miss_cause &&
    typeof raw.last_miss_cause === "object" &&
    !Array.isArray(raw.last_miss_cause)
      ? raw.last_miss_cause
      : null;

  let lastMissCause = null;
  if (causesRaw) {
    const causes = Array.isArray(causesRaw.causes)
      ? causesRaw.causes.filter((c) => typeof c === "string" && c.trim().length > 0)
      : [];
    const sysDelta = toFiniteNumber(causesRaw.system_char_delta);
    lastMissCause = {
      causes,
      toolsAdded: Array.isArray(causesRaw.tools_added)
        ? causesRaw.tools_added.filter((t) => typeof t === "string")
        : toFiniteNumber(causesRaw.tools_added),
      toolsRemoved: Array.isArray(causesRaw.tools_removed)
        ? causesRaw.tools_removed.filter((t) => typeof t === "string")
        : toFiniteNumber(causesRaw.tools_removed),
      systemCharDelta: sysDelta,
    };
  }

  let missCauses = null;
  if (raw.miss_causes && typeof raw.miss_causes === "object" && !Array.isArray(raw.miss_causes)) {
    const mc = {};
    for (const [k, v] of Object.entries(raw.miss_causes)) {
      const n = toFiniteNumber(v);
      if (n !== null && n > 0 && /^[a-z0-9_.-]{1,48}$/i.test(k)) {
        mc[k] = Math.floor(n);
      }
    }
    if (Object.keys(mc).length > 0) missCauses = mc;
  }

  const hitRatioRaw = toFiniteNumber(raw.hit_ratio);
  const missesRaw = toFiniteNumber(raw.misses);
  const requestsRaw = toFiniteNumber(raw.requests);
  const expectedRebuildsRaw = toFiniteNumber(raw.expected_rebuilds);
  const expiresAtRaw = toFiniteNumber(raw.expires_at);
  const cacheWriteRaw = toFiniteNumber(raw.cache_write_tokens);
  const missRecacheRaw = toFiniteNumber(raw.miss_recache_tokens);
  const recacheIfColdRaw = toFiniteNumber(raw.recache_tokens_if_cold);
  const lastMissAtRaw = toFiniteNumber(raw.last_miss_at);

  return {
    ...raw,
    warm: typeof raw.warm === "boolean" ? raw.warm : null,
    caching_observed: typeof raw.caching_observed === "boolean" ? raw.caching_observed : null,
    ttl: raw.ttl === "5m" || raw.ttl === "1h" ? raw.ttl : null,
    expires_at: expiresAtRaw !== null && expiresAtRaw > 0 ? expiresAtRaw : null,
    requests: requestsRaw !== null && requestsRaw >= 0 ? Math.floor(requestsRaw) : null,
    misses: missesRaw !== null && missesRaw >= 0 ? Math.floor(missesRaw) : null,
    expected_rebuilds:
      expectedRebuildsRaw !== null && expectedRebuildsRaw >= 0
        ? Math.floor(expectedRebuildsRaw)
        : null,
    hit_ratio: hitRatioRaw !== null ? Math.max(0, Math.min(1, hitRatioRaw)) : null,
    cache_write_tokens: cacheWriteRaw !== null && cacheWriteRaw >= 0 ? Math.floor(cacheWriteRaw) : null,
    miss_recache_tokens:
      missRecacheRaw !== null && missRecacheRaw >= 0 ? Math.floor(missRecacheRaw) : null,
    last_miss_at: lastMissAtRaw,
    last_miss_cause: lastMissCause,
    miss_causes: missCauses,
    recache_tokens_if_cold:
      recacheIfColdRaw !== null && recacheIfColdRaw >= 0 ? Math.floor(recacheIfColdRaw) : null,
  };
}

/**
 * Parse JSON payload passed on stdin by Claude Code statusLine (type: "command").
 * Official schema reference: https://code.claude.com/docs/en/statusline.md
 */
export function parseStatuslineInput(rawStdin) {
  if (!rawStdin || typeof rawStdin !== "string") return {};
  const trimmed = rawStdin.trim();
  if (!trimmed) return {};
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return {};
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};

  const modelObj =
    obj.model && typeof obj.model === "object"
      ? obj.model
      : typeof obj.model === "string"
        ? { id: obj.model, display_name: obj.model }
        : {};

  const promptCacheObj = parsePromptCache(obj.prompt_cache);

  const rlObj =
    obj.rate_limits && typeof obj.rate_limits === "object" && !Array.isArray(obj.rate_limits)
      ? obj.rate_limits
      : null;
  const fiveHour = rlObj ? parseRateLimitWindow(rlObj.five_hour) : null;
  const sevenDay = rlObj ? parseRateLimitWindow(rlObj.seven_day) : null;
  const rateLimits = fiveHour || sevenDay ? { fiveHour, sevenDay } : null;

  const currentUsage =
    obj.context_window &&
    typeof obj.context_window === "object" &&
    obj.context_window.current_usage &&
    typeof obj.context_window.current_usage === "object"
      ? obj.context_window.current_usage
      : null;

  const costTotalUsd =
    obj.cost && typeof obj.cost === "object" && Number.isFinite(Number(obj.cost.total_cost_usd))
      ? Number(obj.cost.total_cost_usd)
      : null;

  return {
    transcriptPath:
      typeof obj.transcript_path === "string" && obj.transcript_path.trim()
        ? obj.transcript_path.trim()
        : null,
    sessionId:
      typeof obj.session_id === "string" && obj.session_id.trim()
        ? obj.session_id.trim()
        : null,
    modelId:
      typeof modelObj.id === "string" && modelObj.id.trim()
        ? modelObj.id.trim()
        : null,
    modelDisplayName:
      typeof modelObj.display_name === "string" && modelObj.display_name.trim()
        ? modelObj.display_name.trim()
        : null,
    costTotalUsd,
    currentUsage,
    promptCache: promptCacheObj,
    rateLimits,
  };
}

function createEmptyChainState(isSidechain) {
  return {
    isSidechain,
    turnsCount: 0,
    warmTurnsCount: 0,
    promptTotal: 0,
    cacheRead: 0,
    warmPromptTotal: 0,
    warmCacheRead: 0,
    coldWriteTokens: 0,
    leakExtraUsd: 0,
    tailTurn: null,
    prevBeforeTail: null,
  };
}

function createEmptyCacheState(ino, offset) {
  return {
    v: 2,
    ino,
    offset,
    lastCacheTsMs: 0,
    activeTtlSec: 300,
    lastModel: null,
    main: createEmptyChainState(false),
    subInline: createEmptyChainState(true),
    subChains: {},
    subFiles: {},
    recentTurns: [],
  };
}

function isMidSessionBust(prev, curr) {
  if (!prev) return false;
  const prevCtx = prev.cacheReadTokens + prev.cacheCreationTokens;
  return (
    prevCtx >= BUST_PREFIX_MIN_TOKENS &&
    curr.cacheCreationTokens >= BUST_PREFIX_MIN_TOKENS &&
    curr.cacheReadTokens < prevCtx * 0.5
  );
}

function computeTurnLeakUsd(_chain, prevTurn, turn) {
  // Turn-1 cold start is inevitable for both main sessions and short-lived subagent chains.
  if (!prevTurn) return 0;
  const promptTotal =
    turn.inputTokens + turn.cacheReadTokens + turn.cacheCreationTokens;
  const rate = resolveModelRate(turn.model, promptTotal);
  return isMidSessionBust(prevTurn, turn)
    ? computeCacheWriteSurchargeUsd(turn, rate)
    : 0;
}

function ingestUsageRecord(state, chainKey, isSidechain, record) {
  let chain;
  if (chainKey === "main") chain = state.main;
  else if (chainKey === "sub:inline") chain = state.subInline;
  else {
    if (!state.subChains[chainKey]) {
      state.subChains[chainKey] = createEmptyChainState(true);
    }
    chain = state.subChains[chainKey];
  }

  const promptTotal =
    record.inputTokens + record.cacheReadTokens + record.cacheCreationTokens;
  const keyHash = record.msgKey ? shortHash(`${chainKey}:${record.msgKey}`) : null;

  if (keyHash) {
    const existingIdx = state.recentTurns.findIndex((r) => r.keyHash === keyHash);
    if (existingIdx !== -1) {
      const existing = state.recentTurns[existingIdx];
      if (record.weight < existing.weight) return;

      chain.promptTotal = Math.max(0, chain.promptTotal - existing.promptTotal);
      chain.cacheRead = Math.max(0, chain.cacheRead - existing.cacheReadTokens);
      chain.leakExtraUsd = Math.max(0, chain.leakExtraUsd - existing.leakUsd);
      if (existing.hasPrev) {
        chain.warmPromptTotal = Math.max(0, chain.warmPromptTotal - existing.promptTotal);
        chain.warmCacheRead = Math.max(0, chain.warmCacheRead - existing.cacheReadTokens);
      } else {
        chain.coldWriteTokens = Math.max(
          0,
          chain.coldWriteTokens - existing.cacheCreationTokens,
        );
      }

      const isTailUpdate = chain.tailTurn && chain.tailTurn.keyHash === keyHash;
      const prevForEval = isTailUpdate
        ? chain.prevBeforeTail
        : existing.hasPrev
          ? existing.prevSnapshot
          : null;
      const leakUsd = computeTurnLeakUsd(chain, prevForEval, record);

      chain.promptTotal += promptTotal;
      chain.cacheRead += record.cacheReadTokens;
      chain.leakExtraUsd += leakUsd;
      if (prevForEval) {
        chain.warmPromptTotal += promptTotal;
        chain.warmCacheRead += record.cacheReadTokens;
      } else {
        chain.coldWriteTokens += record.cacheCreationTokens;
      }

      const updated = {
        keyHash,
        chainKey,
        weight: record.weight,
        promptTotal,
        cacheReadTokens: record.cacheReadTokens,
        cacheCreationTokens: record.cacheCreationTokens,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        eph5m: record.eph5m,
        eph1h: record.eph1h,
        tsMs: record.tsMs,
        model: record.model,
        leakUsd,
        hasPrev: Boolean(prevForEval),
        prevSnapshot: prevForEval,
      };
      state.recentTurns[existingIdx] = updated;
      if (isTailUpdate) {
        chain.tailTurn = updated;
      }
      if (!isSidechain) {
        if (
          (record.cacheReadTokens > 0 || record.cacheCreationTokens > 0) &&
          record.tsMs >= state.lastCacheTsMs
        ) {
          state.lastCacheTsMs = record.tsMs;
          if (record.eph1h > record.eph5m) state.activeTtlSec = 3600;
          else if (record.eph5m > 0 || record.cacheCreationTokens > 0) {
            state.activeTtlSec = 300;
          }
        }
        state.lastModel = record.model || state.lastModel;
      }
      return;
    }
  }

  const prevTurn = chain.tailTurn;
  const leakUsd = computeTurnLeakUsd(chain, prevTurn, record);

  chain.turnsCount += 1;
  chain.promptTotal += promptTotal;
  chain.cacheRead += record.cacheReadTokens;
  chain.leakExtraUsd += leakUsd;
  if (prevTurn) {
    chain.warmTurnsCount += 1;
    chain.warmPromptTotal += promptTotal;
    chain.warmCacheRead += record.cacheReadTokens;
  } else {
    chain.coldWriteTokens += record.cacheCreationTokens;
  }

  const entry = {
    keyHash,
    chainKey,
    weight: record.weight,
    promptTotal,
    cacheReadTokens: record.cacheReadTokens,
    cacheCreationTokens: record.cacheCreationTokens,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    eph5m: record.eph5m,
    eph1h: record.eph1h,
    tsMs: record.tsMs,
    model: record.model,
    leakUsd,
    hasPrev: Boolean(prevTurn),
    prevSnapshot: prevTurn
      ? {
          cacheReadTokens: prevTurn.cacheReadTokens,
          cacheCreationTokens: prevTurn.cacheCreationTokens,
          model: prevTurn.model,
        }
      : null,
  };

  chain.prevBeforeTail = prevTurn
    ? {
        cacheReadTokens: prevTurn.cacheReadTokens,
        cacheCreationTokens: prevTurn.cacheCreationTokens,
        model: prevTurn.model,
      }
    : null;
  chain.tailTurn = {
    keyHash,
    cacheReadTokens: record.cacheReadTokens,
    cacheCreationTokens: record.cacheCreationTokens,
    model: record.model,
  };

  if (keyHash) {
    state.recentTurns.push(entry);
    if (state.recentTurns.length > RECENT_KEYS_LIMIT) {
      state.recentTurns.splice(0, state.recentTurns.length - RECENT_KEYS_LIMIT);
    }
  }

  if (!isSidechain) {
    if (
      (record.cacheReadTokens > 0 || record.cacheCreationTokens > 0) &&
      record.tsMs >= state.lastCacheTsMs
    ) {
      state.lastCacheTsMs = record.tsMs;
      if (record.eph1h > record.eph5m) state.activeTtlSec = 3600;
      else if (record.eph5m > 0 || record.cacheCreationTokens > 0) {
        state.activeTtlSec = 300;
      }
    }
    state.lastModel = record.model || state.lastModel;
  }
}

function readRangeLines(filePath, startOffset, endOffset, skipPartialFirstLine, fallbackModel, defaultChainKey, forceSidechain, state) {
  const bytesToRead = Math.max(0, endOffset - startOffset);
  if (bytesToRead === 0) return startOffset;

  const fd = fs.openSync(filePath, "r");
  const chunkSize = Math.min(bytesToRead, 512 * 1024);
  const buf = Buffer.allocUnsafe(chunkSize);
  const decoder = new StringDecoder("utf8");
  let pos = startOffset;
  let lastSafeByteOffset = startOffset;
  let carry = "";
  let skippedFirst = !skipPartialFirstLine;
  let consumedBytes = startOffset;

  try {
    while (pos < endOffset) {
      const toRead = Math.min(chunkSize, endOffset - pos);
      const n = fs.readSync(fd, buf, 0, toRead, pos);
      if (n <= 0) break;
      const slice = buf.subarray(0, n);
      const lastLf = slice.lastIndexOf(0x0a);
      if (lastLf !== -1) {
        lastSafeByteOffset = pos + lastLf + 1;
      }
      pos += n;
      const chunkStr = decoder.write(slice);
      const combined = carry + chunkStr;
      const lines = combined.split("\n");
      carry = lines.pop() ?? "";

      for (const rawLine of lines) {
        if (!skippedFirst) {
          skippedFirst = true;
          continue;
        }
        processJsonlLine(rawLine, fallbackModel, defaultChainKey, forceSidechain, state);
      }
    }
    const tail = carry + decoder.end();
    const trimmedTail = tail.trim();
    if (skippedFirst && trimmedTail.startsWith("{") && trimmedTail.endsWith("}")) {
      processJsonlLine(trimmedTail, fallbackModel, defaultChainKey, forceSidechain, state);
      consumedBytes = pos;
    } else if (trimmedTail.length === 0) {
      consumedBytes = pos;
    } else {
      consumedBytes = lastSafeByteOffset;
    }
  } finally {
    fs.closeSync(fd);
  }

  return Math.max(startOffset, consumedBytes);
}

function processJsonlLine(line, fallbackModel, defaultChainKey, forceSidechain, state) {
  if (!line || !line.includes('"usage"')) return;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  const usage = obj?.message?.usage;
  if (!usage || typeof usage !== "object") return;

  const inputTokens = Math.max(0, Number(usage.input_tokens ?? 0) || 0);
  const outputTokens = Math.max(0, Number(usage.output_tokens ?? 0) || 0);
  const cacheReadTokens = Math.max(
    0,
    Number(usage.cache_read_input_tokens ?? 0) || 0,
  );
  const cacheCreationTokens = Math.max(
    0,
    Number(usage.cache_creation_input_tokens ?? 0) || 0,
  );
  const eph5m = Math.max(
    0,
    Number(usage.cache_creation?.ephemeral_5m_input_tokens ?? 0) || 0,
  );
  const eph1h = Math.max(
    0,
    Number(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0) || 0,
  );

  const weight =
    inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
  if (weight === 0) return;

  const isSidechain = forceSidechain || Boolean(obj.isSidechain);
  const rawAgentId =
    typeof obj.agentId === "string" && obj.agentId.trim()
      ? obj.agentId.trim()
      : typeof obj.agent_id === "string" && obj.agent_id.trim()
        ? obj.agent_id.trim()
        : "";
  const chainKey = forceSidechain
    ? defaultChainKey
    : isSidechain
      ? rawAgentId
        ? `sub:agent:${shortHash(rawAgentId)}`
        : "sub:inline"
      : "main";
  const tsMs = parseTimestampMs(obj.timestamp, 0);
  const msgKey = obj.message?.id
    ? `m:${obj.message.id}`
    : obj.uuid
      ? `u:${obj.uuid}`
      : null;

  ingestUsageRecord(state, chainKey, isSidechain, {
    msgKey,
    tsMs,
    model: String(obj.message?.model ?? fallbackModel ?? "claude-sonnet-5-5"),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    eph5m,
    eph1h,
    weight,
  });
}

function collectSiblingSubagentFiles(transcriptPath, sessionId) {
  if (!transcriptPath) return [];
  const dir = path.dirname(transcriptPath);
  const candidates = [];
  const fileBase = path.basename(transcriptPath, ".jsonl");
  if (sessionId) candidates.push(sessionId);
  if (fileBase && fileBase !== sessionId) candidates.push(fileBase);

  const found = new Set();
  for (const baseSession of candidates) {
    const subDir = path.join(dir, baseSession, "subagents");
    if (!fs.existsSync(subDir)) continue;
    try {
      for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (ent.isFile() && ent.name.endsWith(".jsonl")) {
          found.add(path.join(subDir, ent.name));
        }
      }
    } catch {
      // ignore unreadable subagents dir
    }
  }
  return Array.from(found);
}

function loadCachedState(cachePath) {
  try {
    const raw = fs.readFileSync(cachePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.v === 2 && parsed.main && parsed.subInline) {
      return parsed;
    }
  } catch {
    // ignore missing or corrupt cache
  }
  return null;
}

function saveCachedState(cachePath, state) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(cachePath, JSON.stringify(state), { mode: 0o600 });
  } catch {
    // ignore cache write failure
  }
}

/**
 * Compute remaining cache TTL, prioritizing official stdin `prompt_cache.expires_at` over transcript fallback.
 */
export function computeTtlState({
  lastCacheTsMs,
  activeTtlSec,
  promptCache,
  nowMs,
  lang = "ko",
}) {
  let expiresAtMs = 0;
  let ttlSec = activeTtlSec || 300;
  let source = "none";

  if (promptCache && typeof promptCache === "object") {
    if (promptCache.ttl === "1h") ttlSec = 3600;
    else if (promptCache.ttl === "5m") ttlSec = 300;

    if (
      typeof promptCache.expires_at === "number" &&
      Number.isFinite(promptCache.expires_at) &&
      promptCache.expires_at > 0
    ) {
      expiresAtMs = promptCache.expires_at * 1000;
      source = "stdin_prompt_cache";
    }
  }

  if (expiresAtMs === 0 && lastCacheTsMs > 0) {
    expiresAtMs = lastCacheTsMs + ttlSec * 1000;
    source = "transcript";
  }

  if (expiresAtMs === 0) {
    return {
      state: "none",
      ttlSec,
      remainingSec: null,
      label: "--",
      source: "none",
    };
  }

  const remainingSec = Math.floor((expiresAtMs - nowMs) / 1000);
  if (remainingSec <= 0) {
    return {
      state: "expired",
      ttlSec,
      remainingSec: 0,
      label: lang === "en" ? "expired" : "만료",
      source,
    };
  }

  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  let label;
  if (mins > 60) {
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    label = `${hours}h${String(remMins).padStart(2, "0")}m`;
  } else {
    label = `${mins}:${String(secs).padStart(2, "0")}`;
  }
  return {
    state: "active",
    ttlSec,
    remainingSec,
    label,
    source,
  };
}

/**
 * Analyze current session transcript incrementally using a byte-offset cache in the leakmeter cache dir.
 * Reads ONLY numeric usage metadata and timestamps — 0 prompt bytes stored or emitted.
 */
export function analyzeTranscriptForStatusline(options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const coldTailBytes = options.coldTailBytes ?? DEFAULT_COLD_TAIL_BYTES;
  const subTailBytes = options.subTailBytes ?? DEFAULT_SUB_TAIL_BYTES;
  const cacheDir = options.cacheDir ?? defaultStatuslineCacheDir();
  const lang = options.lang === "en" ? "en" : "ko";
  const transcriptPath = options.transcriptPath || null;
  const fallbackModel = options.modelId || "claude-sonnet-5-5";
  const promptCache =
    options.promptCache && typeof options.promptCache === "object"
      ? parsePromptCache(options.promptCache)
      : null;
  let rateLimits =
    options.rateLimits && typeof options.rateLimits === "object"
      ? options.rateLimits
      : null;
  if (!rateLimits && options.useT3Fallback === true) {
    const t3 = readT3ClaudeUsageLimits({
      homeDir: options.homeDir,
      t3ClaudeCachePath: options.t3ClaudeCachePath,
    });
    if (t3 && (t3.fiveHour || t3.sevenDay)) {
      rateLimits = {
        fiveHour: t3.fiveHour,
        sevenDay: t3.sevenDay,
      };
    }
  }

  let state = null;
  let cachePath = null;
  let usedCache = false;
  let bytesReadThisCall = 0;

  if (transcriptPath && fs.existsSync(transcriptPath)) {
    const absTranscript = path.resolve(transcriptPath);
    cachePath = path.join(cacheDir, `${shortHash(absTranscript)}.json`);
    const stat = fs.statSync(absTranscript);
    const cached = loadCachedState(cachePath);

    if (cached && cached.ino === stat.ino && stat.size >= cached.offset) {
      state = cached;
      usedCache = true;
      if (stat.size > state.offset) {
        const prevOffset = state.offset;
        state.offset = readRangeLines(
          absTranscript,
          state.offset,
          stat.size,
          false,
          fallbackModel,
          "main",
          false,
          state,
        );
        bytesReadThisCall += Math.max(0, state.offset - prevOffset);
      }
    } else {
      const startOffset =
        stat.size > coldTailBytes ? stat.size - coldTailBytes : 0;
      state = createEmptyCacheState(stat.ino, startOffset);
      state.offset = readRangeLines(
        absTranscript,
        startOffset,
        stat.size,
        startOffset > 0,
        fallbackModel,
        "main",
        false,
        state,
      );
      bytesReadThisCall += Math.max(0, state.offset - startOffset);
    }

    const subFiles = collectSiblingSubagentFiles(absTranscript, options.sessionId);
    for (const subPath of subFiles) {
      try {
        const subStat = fs.statSync(subPath);
        const subKey = `sub:${shortHash(subPath)}`;
        const prevMeta = state.subFiles[subKey];
        if (prevMeta && prevMeta.ino === subStat.ino && subStat.size >= prevMeta.offset) {
          if (subStat.size > prevMeta.offset) {
            const newOffset = readRangeLines(
              subPath,
              prevMeta.offset,
              subStat.size,
              false,
              fallbackModel,
              subKey,
              true,
              state,
            );
            bytesReadThisCall += Math.max(0, newOffset - prevMeta.offset);
            state.subFiles[subKey] = { ino: subStat.ino, offset: newOffset };
          }
        } else {
          // Reset chain counters if subagent file was replaced/rotated
          state.subChains[subKey] = createEmptyChainState(true);
          const subStart =
            subStat.size > subTailBytes ? subStat.size - subTailBytes : 0;
          const newOffset = readRangeLines(
            subPath,
            subStart,
            subStat.size,
            subStart > 0,
            fallbackModel,
            subKey,
            true,
            state,
          );
          bytesReadThisCall += Math.max(0, newOffset - subStart);
          state.subFiles[subKey] = { ino: subStat.ino, offset: newOffset };
        }
      } catch {
        // skip unreadable subagent file
      }
    }

    saveCachedState(cachePath, state);
  }

  let mainTurns = state ? state.main.turnsCount : 0;
  let mainWarmTurns = state ? state.main.warmTurnsCount : 0;
  let mainPromptTotal = state ? state.main.promptTotal : 0;
  let mainCacheRead = state ? state.main.cacheRead : 0;
  let mainWarmPromptTotal = state ? state.main.warmPromptTotal : 0;
  let mainWarmCacheRead = state ? state.main.warmCacheRead : 0;
  let mainColdWriteTokens = state ? state.main.coldWriteTokens : 0;
  let mainBustExtraUsd = state ? state.main.leakExtraUsd : 0;

  let subTurns = state ? state.subInline.turnsCount : 0;
  let subWarmTurns = state ? state.subInline.warmTurnsCount : 0;
  let subPromptTotal = state ? state.subInline.promptTotal : 0;
  let subCacheRead = state ? state.subInline.cacheRead : 0;
  let subWarmPromptTotal = state ? state.subInline.warmPromptTotal : 0;
  let subWarmCacheRead = state ? state.subInline.warmCacheRead : 0;
  let subColdWriteTokens = state ? state.subInline.coldWriteTokens : 0;
  let subLeakExtraUsd = state ? state.subInline.leakExtraUsd : 0;
  let subChainsCount = state && state.subInline.turnsCount > 0 ? 1 : 0;
  let subSingleTurnChains = state && state.subInline.turnsCount === 1 ? 1 : 0;

  if (state) {
    for (const sc of Object.values(state.subChains)) {
      if (sc.turnsCount > 0) {
        subChainsCount += 1;
        if (sc.turnsCount === 1) subSingleTurnChains += 1;
      }
      subTurns += sc.turnsCount;
      subWarmTurns += sc.warmTurnsCount;
      subPromptTotal += sc.promptTotal;
      subCacheRead += sc.cacheRead;
      subWarmPromptTotal += sc.warmPromptTotal;
      subWarmCacheRead += sc.warmCacheRead;
      subColdWriteTokens += sc.coldWriteTokens;
      subLeakExtraUsd += sc.leakExtraUsd;
    }
  }

  // 1st priority: official stdin prompt_cache.hit_ratio (main conversation).
  // Fallback: incremental transcript parsing (excl. Turn-1 cold start), then context_window.current_usage.
  let mainHitPct = null;
  let mainHitSource = "none";

  if (promptCache?.hit_ratio != null && Number.isFinite(Number(promptCache.hit_ratio))) {
    const ratio = Number(promptCache.hit_ratio);
    mainHitPct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    mainHitSource = "stdin_prompt_cache";
  } else if (mainWarmPromptTotal > 0) {
    mainHitPct = Math.round((mainWarmCacheRead / mainWarmPromptTotal) * 100);
    mainHitSource = "transcript";
  } else if (options.currentUsage) {
    const u = options.currentUsage;
    const inp = Math.max(0, Number(u.input_tokens ?? 0) || 0);
    const cr = Math.max(0, Number(u.cache_read_input_tokens ?? 0) || 0);
    const cc = Math.max(0, Number(u.cache_creation_input_tokens ?? 0) || 0);
    const total = inp + cr + cc;
    if (total > 0) {
      mainHitPct = Math.round((cr / total) * 100);
      mainHitSource = "current_usage";
    }
  }

  const mainHitInclColdPct =
    mainPromptTotal > 0
      ? Math.round((mainCacheRead / mainPromptTotal) * 100)
      : null;

  // Subagent hit ratio is NOT in official statusLine JSON — always read from transcript/sidechain.
  // Primary value excludes each chain's Turn-1 cold start for fair comparison with main.
  const subHitPct =
    subWarmPromptTotal > 0
      ? Math.round((subWarmCacheRead / subWarmPromptTotal) * 100)
      : null;
  const subHitInclColdPct =
    subPromptTotal > 0
      ? Math.round((subCacheRead / subPromptTotal) * 100)
      : null;

  const ttl = computeTtlState({
    lastCacheTsMs: state?.lastCacheTsMs ?? 0,
    activeTtlSec: state?.activeTtlSec ?? 300,
    promptCache,
    nowMs,
    lang,
  });

  const sessionLeakUsd = roundUsd(mainBustExtraUsd + subLeakExtraUsd);

  const misses =
    promptCache?.misses !== undefined && promptCache?.misses !== null
      ? promptCache.misses
      : null;
  const missRecacheTokens =
    promptCache?.miss_recache_tokens !== undefined &&
    promptCache?.miss_recache_tokens !== null
      ? promptCache.miss_recache_tokens
      : null;
  const lastMissCause = promptCache?.last_miss_cause ?? null;
  const missCauses = promptCache?.miss_causes ?? null;

  const hasRateLimits = Boolean(
    rateLimits?.fiveHour?.usedPct != null || rateLimits?.sevenDay?.usedPct != null,
  );
  const mode = hasRateLimits ? "subscriber" : "api";

  let newMiss = false;
  if (
    options.recordObservation !== false &&
    (hasRateLimits || promptCache !== null)
  ) {
    const obs = recordLimitObservation({
      cacheDir,
      nowMs,
      sessionId: options.sessionId ?? null,
      rateLimits,
      promptCache: {
        misses,
        missRecacheTokens,
        missCauses,
      },
    });
    newMiss = obs.newMiss;
  } else if (misses !== null && misses > 0) {
    newMiss = true;
  }

  return {
    mode,
    mainHitSource,
    mainTurns,
    mainWarmTurns,
    mainColdWriteTokens,
    subTurns,
    subWarmTurns,
    subChainsCount,
    subSingleTurnChains,
    subColdWriteTokens,
    mainHitPct,
    mainHitInclColdPct,
    subHitPct,
    subHitInclColdPct,
    ttl,
    sessionLeakUsd,
    rateLimits,
    misses,
    missRecacheTokens,
    lastMissCause,
    missCauses,
    newMiss,
    nowMs,
    usedCache,
    bytesReadThisCall,
  };
}

function charCols(cp) {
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
    return 2;
  }
  return 1;
}

function visibleLength(str) {
  const clean = str.replace(/\x1b\[[0-9;]*m/g, "");
  let w = 0;
  for (const ch of clean) {
    w += charCols(ch.codePointAt(0));
  }
  return w;
}

function truncateToCols(str, maxCols) {
  let w = 0;
  let out = "";
  for (const ch of str) {
    const cw = charCols(ch.codePointAt(0));
    if (w + cw > maxCols) break;
    out += ch;
    w += cw;
  }
  return out;
}

const MISS_CAUSE_LABELS = {
  ko: {
    tools_changed: "도구변경",
    system_prompt_changed: "시스템변경",
    system_changed: "시스템변경",
    messages_changed: "메시지변경",
    model_changed: "모델변경",
    ttl_expired_5m: "5m만료",
    ttl_expired_1h: "1h만료",
    likely_server_side: "서버측추정",
  },
  en: {
    tools_changed: "tools",
    system_prompt_changed: "sys",
    system_changed: "sys",
    messages_changed: "messages",
    model_changed: "model",
    ttl_expired_5m: "5m-exp",
    ttl_expired_1h: "1h-exp",
    likely_server_side: "server",
  },
};

export function formatMissCauseLabel(cause, lang = "ko") {
  if (!cause || typeof cause !== "string") return "";
  const table = lang === "en" ? MISS_CAUSE_LABELS.en : MISS_CAUSE_LABELS.ko;
  if (table[cause]) return table[cause];
  const safe = cause.replace(/[^a-z0-9_-]/gi, "").slice(0, 12);
  return safe;
}

export function formatResetCountdown(resetsAtEpochSec, nowMs = Date.now()) {
  if (typeof resetsAtEpochSec !== "number" || !Number.isFinite(resetsAtEpochSec) || resetsAtEpochSec <= 0) {
    return "";
  }
  const diffSec = Math.floor(resetsAtEpochSec - nowMs / 1000);
  if (diffSec <= 0) return "";
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return `${days}d${remH}h`;
  }
  return `${hours}:${String(mins).padStart(2, "0")}`;
}

/**
 * Format a compact single-line Claude Code statusline string strictly within 80 columns (or `options.columns`).
 * Subscriber mode (when `rate_limits` present): shows 5h limit %, cache, subagent, misses/cause, TTL (no $ by default).
 * API mode (no `rate_limits`): shows cache, subagent, misses/cause, TTL, avoidable session leak $.
 */
export function formatStatusline(metrics, options = {}) {
  const lang = options.lang === "en" ? "en" : "ko";
  const color = Boolean(options.color);
  const maxWidth =
    typeof options.columns === "number" && options.columns > 0
      ? Math.max(20, options.columns)
      : 80;
  const nowMs = options.nowMs ?? metrics.nowMs ?? Date.now();

  const c = {
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    red: (s) => (color ? `\x1b[31m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const fiveHour = metrics.rateLimits?.fiveHour ?? null;
  const sevenDay = metrics.rateLimits?.sevenDay ?? null;
  const isSubscriber =
    metrics.mode === "subscriber" ||
    fiveHour?.usedPct != null ||
    sevenDay?.usedPct != null;

  const primaryCauseRaw =
    Array.isArray(metrics.lastMissCause?.causes) && metrics.lastMissCause.causes.length > 0
      ? metrics.lastMissCause.causes[0]
      : null;
  const causeLabel = primaryCauseRaw ? formatMissCauseLabel(primaryCauseRaw, lang) : "";
  const missCount =
    typeof metrics.misses === "number" && metrics.misses > 0 ? metrics.misses : 0;

  const buildParts = ({
    compact = false,
    includeReset = true,
    includeCause = true,
    includeTtl = true,
    useColor = color,
    hintMode = "full", // "full" | "short" | "none"
  } = {}) => {
    const paint = (fn, s) => (useColor ? fn(s) : s);
    const out = [];

    // 1. Subscriber rate limits (5h preferred; 7d fallback if 5h missing)
    if (isSubscriber) {
      if (fiveHour?.usedPct != null) {
        const pct = Math.round(fiveHour.usedPct);
        const rst = includeReset ? formatResetCountdown(fiveHour.resetsAt, nowMs) : "";
        const raw = rst ? `5h ${pct}% ↺${rst}` : `5h ${pct}%`;
        out.push(
          pct >= 80 ? paint(c.red, raw) : pct >= 50 ? paint(c.yellow, raw) : raw,
        );
      } else if (sevenDay?.usedPct != null) {
        const pct = Math.round(sevenDay.usedPct);
        const rst = includeReset ? formatResetCountdown(sevenDay.resetsAt, nowMs) : "";
        const raw = rst ? `7d ${pct}% ↺${rst}` : `7d ${pct}%`;
        out.push(
          pct >= 80 ? paint(c.red, raw) : pct >= 50 ? paint(c.yellow, raw) : raw,
        );
      }
    }

    // 2. Main cache hit %
    const cacheVal =
      metrics.mainHitPct === null ? "--" : `${metrics.mainHitPct}%`;
    const cacheLabel = lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`;
    if (metrics.mainHitPct !== null || !isSubscriber) {
      out.push(
        metrics.mainHitPct === null
          ? paint(c.dim, cacheLabel)
          : metrics.mainHitPct >= 90
            ? paint(c.green, cacheLabel)
            : metrics.mainHitPct >= 70
              ? paint(c.yellow, cacheLabel)
              : paint(c.red, cacheLabel),
      );
    }

    // 3. Subagent hit % excl. Turn-1 cold start (only when subagent turns exist — official statusLine lacks this)
    const hasSubData = (metrics.subTurns ?? 0) > 0 || metrics.subHitPct !== null;
    if (hasSubData) {
      const subSampleN =
        typeof metrics.subWarmTurns === "number"
          ? metrics.subWarmTurns
          : metrics.subHitPct !== null
            ? MIN_SUB_SAMPLE_TURNS
            : 0;
      if (subSampleN < MIN_SUB_SAMPLE_TURNS || metrics.subHitPct === null) {
        const nSuffix = !compact ? ` (n=${subSampleN})` : "";
        const subPlaceholder =
          lang === "en" ? `Sub --${nSuffix}` : `서브 --${nSuffix}`;
        out.push(paint(c.dim, subPlaceholder));
      } else {
        const subLow =
          metrics.subHitPct < 50 ||
          (metrics.mainHitPct !== null && metrics.mainHitPct - metrics.subHitPct >= 25);
        const warn = subLow && !compact ? " ⚠" : "";
        const nSuffix = !compact ? ` (n=${subSampleN})` : "";
        const subBase =
          lang === "en"
            ? `Sub ${metrics.subHitPct}%${nSuffix}${warn}`
            : `서브 ${metrics.subHitPct}%${nSuffix}${warn}`;
        out.push(subLow ? paint(c.yellow, subBase) : paint(c.cyan, subBase));
      }
    }

    // 4. Miss count + cause (only when misses > 0)
    if (missCount > 0) {
      const base =
        lang === "en" ? `Miss ${missCount}` : `미스 ${missCount}`;
      const withCause = includeCause && causeLabel ? `${base} ${causeLabel}` : base;
      out.push(paint(c.yellow, withCause));
    }

    // 5. TTL countdown (omit if none in subscriber mode)
    if (includeTtl && (metrics.ttl.state !== "none" || !isSubscriber)) {
      const ttlBase = `TTL ${metrics.ttl.label}`;
      out.push(
        metrics.ttl.state === "expired"
          ? paint(c.red, ttlBase)
          : metrics.ttl.state === "active" &&
              metrics.ttl.remainingSec !== null &&
              metrics.ttl.remainingSec <= 60
            ? paint(c.yellow, ttlBase)
            : metrics.ttl.state === "none"
              ? paint(c.dim, ttlBase)
              : ttlBase,
      );
    }

    // 6. Leak $ ONLY for API users (no rate_limits)
    if (!isSubscriber) {
      const leakBase = compact
        ? `$${metrics.sessionLeakUsd.toFixed(2)}`
        : lang === "en"
          ? `Leak $${metrics.sessionLeakUsd.toFixed(2)}`
          : `세션 누수 $${metrics.sessionLeakUsd.toFixed(2)}`;
      out.push(
        metrics.sessionLeakUsd >= 1
          ? paint(c.red, leakBase)
          : metrics.sessionLeakUsd > 0
            ? paint(c.yellow, leakBase)
            : paint(c.dim, leakBase),
      );
    }

    let line = out.join(" · ");
    if (metrics.newMiss && hintMode !== "none") {
      const hint = hintMode === "short" ? "→ fix" : "→ leakmeter fix";
      line = line ? `${line} ${paint(c.cyan, hint)}` : hint;
    }
    return line;
  };

  const candidates = [
    { compact: false, includeReset: true, includeCause: true, includeTtl: true, useColor: color, hintMode: "full" },
    { compact: false, includeReset: true, includeCause: true, includeTtl: true, useColor: color, hintMode: "short" },
    { compact: false, includeReset: true, includeCause: true, includeTtl: true, useColor: color, hintMode: "none" },
    { compact: false, includeReset: true, includeCause: false, includeTtl: true, useColor: color, hintMode: "none" },
    { compact: true, includeReset: false, includeCause: false, includeTtl: true, useColor: false, hintMode: "none" },
    { compact: true, includeReset: false, includeCause: false, includeTtl: false, useColor: false, hintMode: "none" },
  ];

  for (const opts of candidates) {
    const line = buildParts(opts).replace(/[\r\n]+/g, " ");
    if (visibleLength(line) <= maxWidth) return line;
  }

  const smallest = buildParts(candidates[candidates.length - 1]).replace(/[\r\n]+/g, " ");
  return truncateToCols(smallest, maxWidth);
}

function defaultBinPath() {
  const candidate = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../bin/leakmeter.mjs",
  );
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

const EPHEMERAL_NPX_PATH_RE = /(?:^|[\\/])(?:_npx|npm-cache[\\/]_npx|npx[\\/]|pnpm-dlx|yarn[\\/]dlx)(?:[\\/]|$)/i;

export function isEphemeralBinPath(binPath) {
  return typeof binPath === "string" && EPHEMERAL_NPX_PATH_RE.test(binPath);
}

const OWN_STATUSLINE_RE =
  /(?:^|[\s/\\"'])(?<pkg>leakmeter|contextdiet)(?:\.mjs)?(?:\s|["'])[\s\S]*\bstatusline\b/i;

/**
 * Identify whether a Claude Code statusLine entry belongs to Leakmeter (or legacy ContextDiet).
 */
export function classifyExistingStatusline(statusLine) {
  const cmd =
    statusLine && typeof statusLine === "object" && typeof statusLine.command === "string"
      ? statusLine.command
      : "";
  const match = cmd.match(OWN_STATUSLINE_RE);
  if (!match?.groups?.pkg) {
    return { isOwn: false, isLegacy: false };
  }
  return {
    isOwn: true,
    isLegacy: match.groups.pkg.toLowerCase() === "contextdiet",
  };
}

function backupTimestamp(nowMs) {
  return new Date(nowMs).toISOString().replace(/[:.]/g, "-");
}

/**
 * Safely configure `statusLine` in `<homeDir>/.claude/settings.json`.
 * Registers direct `node "<abs>/bin/leakmeter.mjs" statusline` by default to avoid npx startup latency.
 * Never overwrites an existing `statusLine` entry; skips backup & manual guide when already installed.
 */
export function installStatusline(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const nowMs = options.nowMs ?? Date.now();
  const claudeDir = path.join(homeDir, ".claude");
  const settingsPath = path.join(claudeDir, "settings.json");
  const resolvedBinPath = options.binPath
    ? path.resolve(options.binPath)
    : defaultBinPath();
  const ephemeralPath = !options.command && isEphemeralBinPath(resolvedBinPath);
  const command =
    options.command ?? `node ${JSON.stringify(resolvedBinPath)} statusline`;

  const statusLineConfig = {
    type: "command",
    command,
    padding: 0,
  };

  fs.mkdirSync(claudeDir, { recursive: true });

  if (!fs.existsSync(settingsPath)) {
    const nextSettings = { statusLine: statusLineConfig };
    fs.writeFileSync(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`, "utf8");
    return {
      status: "installed",
      settingsPath,
      backupPath: null,
      statusLine: statusLineConfig,
      binPath: resolvedBinPath,
      ephemeralPath,
    };
  }

  const rawExisting = fs.readFileSync(settingsPath, "utf8");
  let parsed;
  try {
    parsed = rawExisting.trim() ? JSON.parse(rawExisting) : {};
  } catch (err) {
    const backupPath = path.join(
      claudeDir,
      `settings.json.leakmeter-backup-${backupTimestamp(nowMs)}.json`,
    );
    fs.writeFileSync(backupPath, rawExisting, "utf8");
    return {
      status: "invalid_json",
      settingsPath,
      backupPath,
      error: err instanceof Error ? err.message : "Invalid JSON",
      suggestedStatusLine: statusLineConfig,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const backupPath = path.join(
      claudeDir,
      `settings.json.leakmeter-backup-${backupTimestamp(nowMs)}.json`,
    );
    fs.writeFileSync(backupPath, rawExisting, "utf8");
    return {
      status: "invalid_json",
      settingsPath,
      backupPath,
      error: "settings.json root is not a JSON object",
      suggestedStatusLine: statusLineConfig,
    };
  }

  if (parsed.statusLine !== undefined && parsed.statusLine !== null) {
    const ownership = classifyExistingStatusline(parsed.statusLine);
    if (ownership.isOwn && !ownership.isLegacy) {
      return {
        status: "already_installed",
        isExistingOurs: true,
        isLegacy: false,
        settingsPath,
        backupPath: null,
        existingStatusLine: parsed.statusLine,
        statusLine: parsed.statusLine,
        binPath: resolvedBinPath,
        ephemeralPath,
      };
    }

    const backupPath = path.join(
      claudeDir,
      `settings.json.leakmeter-backup-${backupTimestamp(nowMs)}.json`,
    );
    fs.writeFileSync(backupPath, rawExisting, "utf8");
    return {
      status: "existing_preserved",
      isExistingOurs: ownership.isOwn,
      isLegacy: ownership.isLegacy,
      settingsPath,
      backupPath,
      existingStatusLine: parsed.statusLine,
      suggestedStatusLine: statusLineConfig,
      binPath: resolvedBinPath,
      ephemeralPath,
    };
  }

  const backupPath = path.join(
    claudeDir,
    `settings.json.leakmeter-backup-${backupTimestamp(nowMs)}.json`,
  );
  fs.writeFileSync(backupPath, rawExisting, "utf8");

  const nextSettings = {
    ...parsed,
    statusLine: statusLineConfig,
  };
  writeFileAtomic(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`);
  return {
    status: "installed",
    settingsPath,
    backupPath,
    statusLine: statusLineConfig,
    binPath: resolvedBinPath,
    ephemeralPath,
  };
}
