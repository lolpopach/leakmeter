import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  computeCacheWriteSurchargeUsd,
  computeTurnActualCostUsd,
  resolveModelRate,
} from "./pricing.mjs";

const READ_CHUNK_BYTES = 2 * 1024 * 1024;
const BUST_PREFIX_MIN_TOKENS = 5_000;

function roundUsd(v) {
  return Number(v.toFixed(2));
}

function formatDayKey(tsMs) {
  const d = new Date(tsMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function collectJsonlFiles(rootDir, depth = 0, out = []) {
  if (depth > 3 || !fs.existsSync(rootDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) {
      collectJsonlFiles(full, depth + 1, out);
    } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

function streamLinesSync(filePath, onLine) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const decoder = new StringDecoder("utf8");
  let carry = "";

  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, READ_CHUNK_BYTES, null)) > 0) {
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

function buildPrescriptions({
  bustByReason,
  mainCacheHitRatePct,
  subagentCacheHitRatePct,
  subagentWarmTurns,
  subagentChainsCount,
  subagentMissExtraUsd,
}) {
  const out = [];
  if (bustByReason.prefixMutation.events > 0) {
    out.push({
      id: "stabilize-prefix",
      severity: bustByReason.prefixMutation.extraUsd >= 10 ? "critical" : "warning",
      titleEn: `Freeze static CLAUDE.md prefix (${bustByReason.prefixMutation.events} mid-session busts)`,
      titleKo: `CLAUDE.md 상단 프리픽스 고정 (중도 캐시 붕괴 ${bustByReason.prefixMutation.events}회)`,
      detailEn:
        "Prefix mutations or mid-session tool changes invalidated active caches within TTL windows. Keep timestamps/logs out of top instructions and use --strict-mcp-config.",
      detailKo:
        "TTL 이내에 지침 상단이나 MCP 도구 목록이 바뀌어 캐시가 깨졌습니다. 변동 날짜/로그를 지침 상단에서 제거하고 MCP 프로필을 고정하세요.",
      impactUsd: roundUsd(bustByReason.prefixMutation.extraUsd),
    });
  }
  if (bustByReason.ttlExpiry.events > 0) {
    out.push({
      id: "ttl-idle-gaps",
      severity: bustByReason.ttlExpiry.extraUsd >= 10 ? "warning" : "info",
      titleEn: `Consolidate idle gaps >5m/1h or start fresh /clear (${bustByReason.ttlExpiry.events} TTL expirations)`,
      titleKo: `장시간 유휴 후 작업 전 /clear 권장 (TTL 만료 ${bustByReason.ttlExpiry.events}회)`,
      detailEn:
        "Resuming giant stale threads after TTL expiry forces rewriting the full history at 1.25x–2.0x. Run `/clear` with a slim summary between distinct tasks.",
      detailKo:
        "캐시 TTL 만료 후 큰 스레드를 그대로 이어가면 전체 컨텍스트를 1.25배~2배 단가로 다시 씁니다. 작업 단위가 바뀔 때 `/clear`로 초기화하세요.",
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
      titleEn: `Scope down MCP & CLAUDE.md before launching subagents (${mainCacheHitRatePct}% main vs ${subagentCacheHitRatePct}% sub, excl. Turn 1, n=${subagentWarmTurns}${chainNoteEn})`,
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
 * Constant-memory streaming JSONL usage aggregator.
 * Reads ONLY numeric usage metadata and booleans — 0 bytes of prompt text are ever retained or emitted.
 */
export function auditClaudeSessions(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();
  const claudeProjectsDir =
    options.claudeProjectsDir ?? path.join(os.homedir(), ".claude/projects");

  const jsonlFiles = collectJsonlFiles(claudeProjectsDir);
  const turnMap = new Map();
  let anonIdx = 0;
  let filesScanned = 0;
  let totalBytesScanned = 0;

  for (const filePath of jsonlFiles) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs < cutoffMs - 86_400_000) continue;
      filesScanned++;
      totalBytesScanned += stat.size;
      const fallbackSession = path.basename(filePath, ".jsonl");
      const fileKey = path.relative(claudeProjectsDir, filePath) || path.basename(filePath);

      streamLinesSync(filePath, (line) => {
        if (!line || !line.includes('"usage"')) return;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          return;
        }
        const usage = obj?.message?.usage;
        if (!usage || typeof usage !== "object") return;

        let tsMs = 0;
        if (obj.timestamp !== undefined) {
          const parsedTs =
            typeof obj.timestamp === "number"
              ? obj.timestamp
              : Date.parse(obj.timestamp);
          if (Number.isFinite(parsedTs)) {
            if (parsedTs < cutoffMs) return;
            tsMs = parsedTs;
          }
        }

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

        const key = obj.message?.id
          ? `msg:${obj.message.id}`
          : obj.uuid
            ? `uuid:${obj.uuid}`
            : `anon:${anonIdx++}`;

        const rawAgentId =
          typeof obj.agentId === "string" && obj.agentId.trim()
            ? obj.agentId.trim()
            : typeof obj.agent_id === "string" && obj.agent_id.trim()
              ? obj.agent_id.trim()
              : "";
        const subChainId = rawAgentId ? `agent:${rawAgentId}` : `file:${fileKey}`;

        const candidate = {
          sessionId: String(obj.sessionId ?? obj.session_id ?? fallbackSession),
          isSidechain: Boolean(obj.isSidechain),
          subChainId,
          ts: tsMs,
          dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(nowMs),
          model: String(obj.message?.model ?? "claude-sonnet-5-5"),
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreationTokens,
          eph5m,
          eph1h,
          weight,
        };

        const existing = turnMap.get(key);
        if (!existing || candidate.weight >= existing.weight) {
          turnMap.set(key, candidate);
        }
      });
    } catch {
      // skip unreadable file
    }
  }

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

  for (const t of turnMap.values()) {
    sessions.add(t.sessionId);
    inputTokens += t.inputTokens;
    outputTokens += t.outputTokens;
    cacheReadTokens += t.cacheReadTokens;
    cacheCreationTokens += t.cacheCreationTokens;
    ephemeral5mTokens += t.eph5m;
    ephemeral1hTokens += t.eph1h;

    const chainKey = t.isSidechain
      ? `${t.sessionId}:sub:${t.subChainId}`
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

  const bustByReason = {
    ttlExpiry: { events: 0, tokens: 0, extraUsd: 0 },
    prefixMutation: { events: 0, tokens: 0, extraUsd: 0 },
    modelSwitch: { events: 0, tokens: 0, extraUsd: 0 },
  };
  const dailyMap = new Map();
  const modelMap = new Map();
  const sessionSummaries = [];

  for (const turns of chainGroups.values()) {
    turns.sort((a, b) => a.ts - b.ts);
    const isSidechain = turns[0].isSidechain;
    if (isSidechain) {
      subagentChainsCount++;
      if (turns.length === 1) singleTurnSubagentChains++;
    } else {
      mainChainsCount++;
      if (turns.length === 1) singleTurnMainChains++;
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

    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      const promptSum = t.inputTokens + t.cacheReadTokens + t.cacheCreationTokens;
      const rate = resolveModelRate(t.model, promptSum);
      const turnCost = computeTurnActualCostUsd(t, rate);
      const surcharge = computeCacheWriteSurchargeUsd(t, rate);

      estimatedActualCostUsd += turnCost;
      totalCacheWriteSurchargeUsd += surcharge;

      if (isSidechain) {
        subagentTurns++;
        subCacheRead += t.cacheReadTokens;
        subPromptTotal += promptSum;
        const accounted = t.eph5m + t.eph1h;
        subagent5mWriteTokens += t.eph5m + Math.max(0, t.cacheCreationTokens - accounted);
      } else {
        mainTurns++;
        mainCacheRead += t.cacheReadTokens;
        mainPromptTotal += promptSum;
      }

      sCacheRead += t.cacheReadTokens;
      sPromptTotal += promptSum;

      const mEntry = modelMap.get(rate.label) ?? {
        turns: 0,
        cacheRead: 0,
        promptTotal: 0,
        estimatedCostUsd: 0,
      };
      mEntry.turns++;
      mEntry.cacheRead += t.cacheReadTokens;
      mEntry.promptTotal += promptSum;
      mEntry.estimatedCostUsd += turnCost;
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
      dEntry.cacheRead += t.cacheReadTokens;
      dEntry.promptTotal += promptSum;
      dEntry.actualCostUsd += turnCost;

      if (i === 0) {
        coldStartWriteTokens += t.cacheCreationTokens;
        coldStartExtraUsd += surcharge;
        if (isSidechain) {
          subagentColdStartWriteTokens += t.cacheCreationTokens;
          if (t.cacheCreationTokens >= BUST_PREFIX_MIN_TOKENS) {
            reasonCounts.subagent_cold++;
          }
        } else {
          mainColdStartWriteTokens += t.cacheCreationTokens;
        }
      } else {
        if (isSidechain) {
          subagentWarmTurns++;
          subWarmCacheRead += t.cacheReadTokens;
          subWarmPromptTotal += promptSum;
        } else {
          mainWarmTurns++;
          mainWarmCacheRead += t.cacheReadTokens;
          mainWarmPromptTotal += promptSum;
        }
        const prev = turns[i - 1];
        const gapSecAll =
          prev.ts > 0 && t.ts > prev.ts ? (t.ts - prev.ts) / 1000 : null;
        if (isSidechain && gapSecAll !== null) {
          subagentGapPairs++;
          if (gapSecAll > 300) subagentOver5mPairs++;
        }
        const prevCtx = prev.cacheReadTokens + prev.cacheCreationTokens;
        const isMidSessionBust =
          prevCtx >= BUST_PREFIX_MIN_TOKENS &&
          t.cacheCreationTokens >= BUST_PREFIX_MIN_TOKENS &&
          t.cacheReadTokens < prevCtx * 0.5;

        if (isMidSessionBust) {
          cacheBustWriteTokens += t.cacheCreationTokens;
          cacheBustEvents++;
          avoidableBustExtraUsd += surcharge;
          sBustEvents++;
          sBustTokens += t.cacheCreationTokens;
          sBustUsd += surcharge;
          dEntry.bustEvents++;
          dEntry.bustExtraUsd += surcharge;
          if (isSidechain) subagentMissExtraUsd += surcharge;

          const prevUsed1h = prev.eph1h > prev.eph5m;
          const ttlThresholdSec = prevUsed1h ? 3600 : 300;
          const gapSec = gapSecAll ?? 0;

          if (resolveModelRate(prev.model, 0).label !== rate.label) {
            bustByReason.modelSwitch.events++;
            bustByReason.modelSwitch.tokens += t.cacheCreationTokens;
            bustByReason.modelSwitch.extraUsd += surcharge;
            reasonCounts.model_switch++;
            if (isSidechain) subagentModelSwitchBusts++;
          } else if (gapSec > ttlThresholdSec) {
            bustByReason.ttlExpiry.events++;
            bustByReason.ttlExpiry.tokens += t.cacheCreationTokens;
            bustByReason.ttlExpiry.extraUsd += surcharge;
            reasonCounts.ttl_expiry++;
            if (isSidechain) {
              subagentOver5mBusts++;
              subagentOver5mRecacheTokens += t.cacheCreationTokens;
            }
          } else {
            bustByReason.prefixMutation.events++;
            bustByReason.prefixMutation.tokens += t.cacheCreationTokens;
            bustByReason.prefixMutation.extraUsd += surcharge;
            reasonCounts.prefix_mutation++;
            if (isSidechain) subagentShortBusts++;
          }
        } else {
          incrementalWriteTokens += t.cacheCreationTokens;
          incrementalExtraUsd += surcharge;
        }
      }

      dailyMap.set(t.dayKey, dEntry);
    }

    if (sBustUsd > 0) {
      sessionSummaries.push({
        isSidechain,
        turns: turns.length,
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
    .sort((a, b) => b[1].estimatedCostUsd - a[1].estimatedCostUsd)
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
    .sort((a, b) => b.avoidableBustExtraUsd - a.avoidableBustExtraUsd)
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

  return {
    days,
    isDemoSample: false,
    filesScanned,
    totalBytesScanned,
    parseDurationMs: Math.round(performance.now() - startedAt),
    sessionsCount: sessions.size,
    turnsCount: turnMap.size,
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
      bustByReason,
      mainCacheHitRatePct,
      subagentCacheHitRatePct,
      subagentWarmTurns,
      subagentChainsCount,
      subagentMissExtraUsd,
    }),
    subagentGapStats,
  };
}
