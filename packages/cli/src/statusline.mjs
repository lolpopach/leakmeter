import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import {
  computeCacheWriteSurchargeUsd,
  resolveModelRate,
} from "./pricing.mjs";

const DEFAULT_COLD_TAIL_BYTES = 2 * 1024 * 1024;
const DEFAULT_SUB_TAIL_BYTES = 512 * 1024;
const BUST_PREFIX_MIN_TOKENS = 5_000;
const RECENT_KEYS_LIMIT = 64;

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

  const promptCacheObj =
    obj.prompt_cache && typeof obj.prompt_cache === "object"
      ? obj.prompt_cache
      : null;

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
  };
}

function createEmptyChainState(isSidechain) {
  return {
    isSidechain,
    turnsCount: 0,
    promptTotal: 0,
    cacheRead: 0,
    leakExtraUsd: 0,
    tailTurn: null,
    prevBeforeTail: null,
  };
}

function createEmptyCacheState(ino, offset) {
  return {
    v: 1,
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

function computeTurnLeakUsd(chain, prevTurn, turn) {
  const promptTotal =
    turn.inputTokens + turn.cacheReadTokens + turn.cacheCreationTokens;
  const rate = resolveModelRate(turn.model, promptTotal);
  if (chain.isSidechain) {
    if (!prevTurn) {
      return turn.cacheCreationTokens >= BUST_PREFIX_MIN_TOKENS
        ? computeCacheWriteSurchargeUsd(turn, rate)
        : 0;
    }
    return isMidSessionBust(prevTurn, turn)
      ? computeCacheWriteSurchargeUsd(turn, rate)
      : 0;
  }
  return prevTurn && isMidSessionBust(prevTurn, turn)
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
  const chainKey = forceSidechain
    ? defaultChainKey
    : isSidechain
      ? "sub:inline"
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
  const baseSession = sessionId || path.basename(transcriptPath, ".jsonl");
  const subDir = path.join(dir, baseSession, "subagents");
  if (!fs.existsSync(subDir)) return [];
  try {
    return fs
      .readdirSync(subDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && ent.name.endsWith(".jsonl"))
      .map((ent) => path.join(subDir, ent.name));
  } catch {
    return [];
  }
}

function loadCachedState(cachePath) {
  try {
    const raw = fs.readFileSync(cachePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.v === 1 && parsed.main && parsed.subInline) {
      return parsed;
    }
  } catch {
    // ignore missing or corrupt cache
  }
  return null;
}

function saveCachedState(cachePath, state) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(state), { mode: 0o600 });
  } catch {
    // ignore cache write failure
  }
}

/**
 * Compute remaining cache TTL from last cache write/read timestamp or stdin prompt_cache.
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

  if (promptCache && typeof promptCache === "object") {
    if (promptCache.ttl === "1h") ttlSec = 3600;
    else if (promptCache.ttl === "5m") ttlSec = 300;

    if (
      typeof promptCache.expires_at === "number" &&
      Number.isFinite(promptCache.expires_at) &&
      promptCache.expires_at > 0
    ) {
      const stdinExpiresMs = promptCache.expires_at * 1000;
      const transcriptExpiresMs =
        lastCacheTsMs > 0 ? lastCacheTsMs + ttlSec * 1000 : 0;
      if (stdinExpiresMs >= transcriptExpiresMs) {
        expiresAtMs = stdinExpiresMs;
      }
    }
  }

  if (expiresAtMs === 0 && lastCacheTsMs > 0) {
    expiresAtMs = lastCacheTsMs + ttlSec * 1000;
  }

  if (expiresAtMs === 0) {
    return {
      state: "none",
      ttlSec,
      remainingSec: null,
      label: "--",
    };
  }

  const remainingSec = Math.floor((expiresAtMs - nowMs) / 1000);
  if (remainingSec <= 0) {
    return {
      state: "expired",
      ttlSec,
      remainingSec: 0,
      label: lang === "en" ? "expired" : "만료",
    };
  }

  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return {
    state: "active",
    ttlSec,
    remainingSec,
    label: `${mins}:${String(secs).padStart(2, "0")}`,
  };
}

/**
 * Analyze current session transcript incrementally using an os.tmpdir byte-offset cache.
 * Reads ONLY numeric usage metadata and timestamps — 0 prompt bytes stored or emitted.
 */
export function analyzeTranscriptForStatusline(options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const coldTailBytes = options.coldTailBytes ?? DEFAULT_COLD_TAIL_BYTES;
  const subTailBytes = options.subTailBytes ?? DEFAULT_SUB_TAIL_BYTES;
  const cacheDir =
    options.cacheDir ?? path.join(os.tmpdir(), "leakmeter-statusline-cache");
  const lang = options.lang === "en" ? "en" : "ko";
  const transcriptPath = options.transcriptPath || null;
  const fallbackModel = options.modelId || "claude-sonnet-5-5";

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
  let mainPromptTotal = state ? state.main.promptTotal : 0;
  let mainCacheRead = state ? state.main.cacheRead : 0;
  let mainBustExtraUsd = state ? state.main.leakExtraUsd : 0;

  let subTurns = state ? state.subInline.turnsCount : 0;
  let subPromptTotal = state ? state.subInline.promptTotal : 0;
  let subCacheRead = state ? state.subInline.cacheRead : 0;
  let subLeakExtraUsd = state ? state.subInline.leakExtraUsd : 0;

  if (state) {
    for (const sc of Object.values(state.subChains)) {
      subTurns += sc.turnsCount;
      subPromptTotal += sc.promptTotal;
      subCacheRead += sc.cacheRead;
      subLeakExtraUsd += sc.leakExtraUsd;
    }
  }

  let mainHitPct =
    mainPromptTotal > 0
      ? Math.round((mainCacheRead / mainPromptTotal) * 100)
      : null;

  if (mainHitPct === null && options.promptCache?.hit_ratio != null) {
    const ratio = Number(options.promptCache.hit_ratio);
    if (Number.isFinite(ratio)) {
      mainHitPct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    }
  } else if (mainHitPct === null && options.currentUsage) {
    const u = options.currentUsage;
    const inp = Math.max(0, Number(u.input_tokens ?? 0) || 0);
    const cr = Math.max(0, Number(u.cache_read_input_tokens ?? 0) || 0);
    const cc = Math.max(0, Number(u.cache_creation_input_tokens ?? 0) || 0);
    const total = inp + cr + cc;
    if (total > 0) {
      mainHitPct = Math.round((cr / total) * 100);
    }
  }

  const subHitPct =
    subPromptTotal > 0
      ? Math.round((subCacheRead / subPromptTotal) * 100)
      : null;

  const ttl = computeTtlState({
    lastCacheTsMs: state?.lastCacheTsMs ?? 0,
    activeTtlSec: state?.activeTtlSec ?? 300,
    promptCache: options.promptCache,
    nowMs,
    lang,
  });

  const sessionLeakUsd = roundUsd(mainBustExtraUsd + subLeakExtraUsd);

  return {
    mainTurns,
    subTurns,
    mainHitPct,
    subHitPct,
    ttl,
    sessionLeakUsd,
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

/**
 * Format a compact single-line Claude Code statusline string.
 */
export function formatStatusline(metrics, options = {}) {
  const lang = options.lang === "en" ? "en" : "ko";
  const color = Boolean(options.color);
  const maxWidth =
    typeof options.columns === "number" && options.columns > 20
      ? Math.max(20, options.columns - 4)
      : null;

  const c = {
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    red: (s) => (color ? `\x1b[31m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const cacheVal =
    metrics.mainHitPct === null ? "--" : `${metrics.mainHitPct}%`;
  const cacheStr =
    metrics.mainHitPct === null
      ? c.dim(lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`)
      : metrics.mainHitPct >= 90
        ? c.green(lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`)
        : metrics.mainHitPct >= 70
          ? c.yellow(lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`)
          : c.red(lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`);

  const parts = [cacheStr];

  if (metrics.subHitPct !== null) {
    const subLow =
      metrics.subHitPct < 50 ||
      (metrics.mainHitPct !== null && metrics.mainHitPct - metrics.subHitPct >= 25);
    const subBase =
      lang === "en"
        ? `Sub ${metrics.subHitPct}%${subLow ? " ⚠" : ""}`
        : `서브 ${metrics.subHitPct}%${subLow ? " ⚠" : ""}`;
    parts.push(subLow ? c.yellow(subBase) : c.cyan(subBase));
  }

  const ttlBase = `TTL ${metrics.ttl.label}`;
  const ttlStr =
    metrics.ttl.state === "expired"
      ? c.red(ttlBase)
      : metrics.ttl.state === "active" &&
          metrics.ttl.remainingSec !== null &&
          metrics.ttl.remainingSec <= 60
        ? c.yellow(ttlBase)
        : metrics.ttl.state === "none"
          ? c.dim(ttlBase)
          : ttlBase;
  parts.push(ttlStr);

  const leakBase =
    lang === "en"
      ? `Leak $${metrics.sessionLeakUsd.toFixed(2)}`
      : `세션 누수 $${metrics.sessionLeakUsd.toFixed(2)}`;
  const leakStr =
    metrics.sessionLeakUsd >= 1
      ? c.red(leakBase)
      : metrics.sessionLeakUsd > 0
        ? c.yellow(leakBase)
        : c.dim(leakBase);
  parts.push(leakStr);

  let line = parts.join(" · ");
  if (maxWidth !== null && visibleLength(line) > maxWidth) {
    // Drop ANSI and use compact ASCII labels if terminal is narrow
    const compact = [
      lang === "en" ? `Cache ${cacheVal}` : `캐시 ${cacheVal}`,
      ...(metrics.subHitPct !== null
        ? [lang === "en" ? `Sub ${metrics.subHitPct}%` : `서브 ${metrics.subHitPct}%`]
        : []),
      `TTL ${metrics.ttl.label}`,
      `$${metrics.sessionLeakUsd.toFixed(2)}`,
    ].join(" · ");
    line =
      visibleLength(compact) <= maxWidth
        ? compact
        : truncateToCols(compact, maxWidth);
  }
  return line.replace(/[\r\n]+/g, " ");
}

function defaultBinPath() {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../bin/leakmeter.mjs",
  );
}

const DEFAULT_STATUSLINE_COMMAND = "npx -y leakmeter statusline";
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
 * Never overwrites an existing `statusLine` entry; writes a backup and reports it instead.
 * Recognizes both `leakmeter` and legacy `contextdiet` commands as our own.
 */
export function installStatusline(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const nowMs = options.nowMs ?? Date.now();
  const claudeDir = path.join(homeDir, ".claude");
  const settingsPath = path.join(claudeDir, "settings.json");
  const command =
    options.command ??
    (options.binPath
      ? `node ${JSON.stringify(options.binPath)} statusline`
      : DEFAULT_STATUSLINE_COMMAND);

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
    };
  }

  const rawExisting = fs.readFileSync(settingsPath, "utf8");
  const backupPath = path.join(
    claudeDir,
    `settings.json.leakmeter-backup-${backupTimestamp(nowMs)}.json`,
  );
  fs.writeFileSync(backupPath, rawExisting, "utf8");

  let parsed;
  try {
    parsed = rawExisting.trim() ? JSON.parse(rawExisting) : {};
  } catch (err) {
    return {
      status: "invalid_json",
      settingsPath,
      backupPath,
      error: err instanceof Error ? err.message : "Invalid JSON",
      suggestedStatusLine: statusLineConfig,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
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
    return {
      status: "existing_preserved",
      isExistingOurs: ownership.isOwn,
      isLegacy: ownership.isLegacy,
      settingsPath,
      backupPath,
      existingStatusLine: parsed.statusLine,
      suggestedStatusLine: statusLineConfig,
    };
  }

  const nextSettings = {
    ...parsed,
    statusLine: statusLineConfig,
  };
  fs.writeFileSync(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`, "utf8");
  return {
    status: "installed",
    settingsPath,
    backupPath,
    statusLine: statusLineConfig,
  };
}
