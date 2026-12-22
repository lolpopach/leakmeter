import type {
  BustCauseBucket,
  CacheBustDominantReason,
  CacheRecoveryPrescription,
  DailyCacheTrendPoint,
  JsonlStreamProgress,
  ModelUsageSummary,
  SessionCacheTelemetry,
  WorstCacheSessionSummary,
} from "./types";

const CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
const BUST_PREFIX_MIN_TOKENS = 5_000;

interface TurnRecord {
  sessionId: string;
  isSidechain: boolean;
  subChainId: string;
  ts: number;
  dayKey: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  eph5m: number;
  eph1h: number;
  weight: number;
}

interface ModelRate {
  label: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadMult: number;
  verified: boolean;
  sourceUrl: string | null;
}

// Official Anthropic pricing & prompt caching sources:
// - https://platform.claude.com/docs/en/about-claude/pricing
// - https://platform.claude.com/docs/en/build-with-claude/prompt-caching
const ANTHROPIC_PRICING_SOURCE_URL =
  "https://platform.claude.com/docs/en/about-claude/pricing";

export function resolveJsonlModelRate(
  modelName: string,
  totalTurnInputTokens: number,
): ModelRate {
  const lower = String(modelName || "sonnet").toLowerCase();
  if (lower.includes("fable") || lower.includes("mythos")) {
    const family = lower.includes("mythos") ? "Mythos" : "Fable";
    if (/5[._-]2/.test(lower)) {
      return {
        label: `Claude ${family} 5.2`,
        inputPerM: 8.0,
        outputPerM: 40.0,
        cacheReadMult: 0.025,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/5[._-]1/.test(lower)) {
      return {
        label: `Claude ${family} 5.1`,
        inputPerM: 10.0,
        outputPerM: 50.0,
        cacheReadMult: 0.025,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    return {
      label: `Claude ${family} 5`,
      inputPerM: 10.0,
      outputPerM: 50.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (lower.includes("opus")) {
    if (/opus[-_.\s]?5[._-][56]/.test(lower)) {
      return {
        label: /5[._-]6/.test(lower) ? "Claude Opus 5.6" : "Claude Opus 5.5",
        inputPerM: 4.0,
        outputPerM: 20.0,
        cacheReadMult: 0.05,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?5(?![._-][56])/.test(lower)) {
      return {
        label: "Claude Opus 5",
        inputPerM: 5.0,
        outputPerM: 25.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?4[._-][5-8]\b/.test(lower)) {
      return {
        label: "Claude Opus 4.5-4.8",
        inputPerM: 5.0,
        outputPerM: 25.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?4(?:[._-]1)?(?=$|[^0-9]|[._-]\d{8})/.test(lower)) {
      return {
        label: "Claude Opus 4/4.1",
        inputPerM: 15.0,
        outputPerM: 75.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/opus[-_.\s]?3/.test(lower)) {
      return {
        label: "Claude 3.x (미확인)",
        inputPerM: 15.0,
        outputPerM: 75.0,
        cacheReadMult: 0.1,
        verified: false,
        sourceUrl: null,
      };
    }
    return {
      label: "Claude Opus (버전 미지정 · 미확인)",
      inputPerM: 4.0,
      outputPerM: 20.0,
      cacheReadMult: 0.05,
      verified: false,
      sourceUrl: null,
    };
  }
  if (lower.includes("haiku")) {
    const isV4 = /\bhaiku[-_.\s]?4/.test(lower);
    if (isV4) {
      return {
        label: "Claude Haiku 4.5",
        inputPerM: 1.0,
        outputPerM: 5.0,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/haiku[-_.\s]?5[._-]5/.test(lower)) {
      const cliff = totalTurnInputTokens > 100_000;
      // Footnote 2 in Anthropic official pricing: only Opus 5.5 & Sonnet 5.5 use 0.05x; Haiku 5.5 uses 0.1x.
      return {
        label: "Claude Haiku 5.5",
        inputPerM: cliff ? 0.5 : 0.1,
        outputPerM: cliff ? 2.5 : 0.5,
        cacheReadMult: 0.1,
        verified: true,
        sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
      };
    }
    if (/haiku[-_.\s]?3/.test(lower)) {
      return {
        label: "Claude 3.x (미확인)",
        inputPerM: 0.8,
        outputPerM: 4.0,
        cacheReadMult: 0.1,
        verified: false,
        sourceUrl: null,
      };
    }
    return {
      label: "Claude Haiku (버전 미지정 · 미확인)",
      inputPerM: 0.1,
      outputPerM: 0.5,
      cacheReadMult: 0.1,
      verified: false,
      sourceUrl: null,
    };
  }
  if (lower.includes("gpt") || lower.includes("codex")) {
    // 미확인: Anthropic 공식 문서 범위 외 (추정치, 미확인)
    return {
      label: "Codex / GPT-5 (미확인)",
      inputPerM: 2.5,
      outputPerM: 12.5,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }
  if (lower.includes("gemini")) {
    // 미확인: Anthropic 공식 문서 범위 외 (추정치, 미확인)
    return {
      label: "Gemini (미확인)",
      inputPerM: 1.25,
      outputPerM: 10.0,
      cacheReadMult: 0.25,
      verified: false,
      sourceUrl: null,
    };
  }
  if (/claude[-_.\s]?3(?:[._-][57])?/.test(lower) || /\b3[._-][57]\b/.test(lower)) {
    return {
      label: "Claude 3.x (미확인)",
      inputPerM: 3.0,
      outputPerM: 15.0,
      cacheReadMult: 0.1,
      verified: false,
      sourceUrl: null,
    };
  }
  if (/sonnet[-_.\s]?5[._-][56]/.test(lower)) {
    return {
      label: /5[._-]6/.test(lower) ? "Claude Sonnet 5.6" : "Claude Sonnet 5.5",
      inputPerM: 2.0,
      outputPerM: 10.0,
      cacheReadMult: 0.05,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (/sonnet[-_.\s]?5(?![._-][56])/.test(lower)) {
    return {
      label: "Claude Sonnet 5",
      inputPerM: 2.0,
      outputPerM: 10.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  if (/\bsonnet[-_.\s]?4/.test(lower)) {
    return {
      label: "Claude Sonnet 4.x",
      inputPerM: 3.0,
      outputPerM: 15.0,
      cacheReadMult: 0.1,
      verified: true,
      sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    };
  }
  return {
    label: modelName
      ? `${modelName} (미확인 · Sonnet 5.5 기준 추정)`
      : "미확인 모델 (Sonnet 5.5 기준 추정)",
    inputPerM: 2.0,
    outputPerM: 10.0,
    cacheReadMult: 0.05,
    verified: false,
    sourceUrl: null,
  };
}

function normalizeModelFamily(modelName: string): string {
  return resolveJsonlModelRate(modelName, 0).label;
}

function computeCacheWriteSurchargeUsd(t: TurnRecord, rate: ModelRate): number {
  const accounted = t.eph5m + t.eph1h;
  const fallback5m = Math.max(0, t.cacheCreationTokens - accounted);
  const tokens5m = t.eph5m + fallback5m;
  const tokens1h = t.eph1h;
  const surcharge5m =
    (tokens5m * rate.inputPerM * (1.25 - rate.cacheReadMult)) / 1_000_000;
  const surcharge1h =
    (tokens1h * rate.inputPerM * (2.0 - rate.cacheReadMult)) / 1_000_000;
  return surcharge5m + surcharge1h;
}

function computeTurnActualCostUsd(t: TurnRecord, rate: ModelRate): number {
  const accounted = t.eph5m + t.eph1h;
  const fallback5m = Math.max(0, t.cacheCreationTokens - accounted);
  const tokens5m = t.eph5m + fallback5m;
  const writeCost =
    (tokens5m * rate.inputPerM * 1.25 + t.eph1h * rate.inputPerM * 2.0) /
    1_000_000;
  const regularCost =
    (t.inputTokens * rate.inputPerM +
      t.cacheReadTokens * rate.inputPerM * rate.cacheReadMult +
      t.outputTokens * rate.outputPerM) /
    1_000_000;
  return regularCost + writeCost;
}

function emptyBucket(): BustCauseBucket {
  return { events: 0, tokens: 0, extraUsd: 0 };
}

function roundUsd(val: number): number {
  return Number(val.toFixed(2));
}

function formatDayKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export class JsonlTurnAccumulator {
  private readonly cutoffMs: number;
  private readonly turnMap = new Map<string, TurnRecord>();
  private anonIdx = 0;

  constructor(days: number, nowMs: number) {
    this.cutoffMs = nowMs - days * 86_400_000;
  }

  ingestLine(line: string, fallbackSession: string, fileKey?: string): void {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('"usage"')) return;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const msg = obj.message as Record<string, unknown> | undefined;
    const usage = msg?.usage as Record<string, unknown> | undefined;
    if (!usage || typeof usage !== "object") return;

    let tsMs = 0;
    if (typeof obj.timestamp === "string" || typeof obj.timestamp === "number") {
      const parsedTs =
        typeof obj.timestamp === "number"
          ? obj.timestamp
          : Date.parse(obj.timestamp);
      if (Number.isFinite(parsedTs)) {
        if (parsedTs < this.cutoffMs) return;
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

    const cacheCreationObj = usage.cache_creation as
      | Record<string, unknown>
      | undefined;
    const eph5m = Math.max(
      0,
      Number(cacheCreationObj?.ephemeral_5m_input_tokens ?? 0) || 0,
    );
    const eph1h = Math.max(
      0,
      Number(cacheCreationObj?.ephemeral_1h_input_tokens ?? 0) || 0,
    );

    const weight =
      inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
    if (weight === 0) return;

    const msgId = typeof msg?.id === "string" ? msg.id : "";
    const uuid = typeof obj.uuid === "string" ? obj.uuid : "";
    const key = msgId
      ? `msg:${msgId}`
      : uuid
        ? `uuid:${uuid}`
        : `anon:${this.anonIdx++}`;

    const rawAgentId =
      typeof obj.agentId === "string" && obj.agentId.trim()
        ? obj.agentId.trim()
        : typeof obj.agent_id === "string" && obj.agent_id.trim()
          ? obj.agent_id.trim()
          : "";
    const subChainId = rawAgentId
      ? `agent:${rawAgentId}`
      : `file:${fileKey ?? fallbackSession}`;

    const candidate: TurnRecord = {
      sessionId: String(obj.sessionId ?? obj.session_id ?? fallbackSession),
      isSidechain: Boolean(obj.isSidechain),
      subChainId,
      ts: tsMs,
      dayKey: tsMs > 0 ? formatDayKey(tsMs) : formatDayKey(Date.now()),
      model: String(msg?.model ?? "claude-sonnet-5-5"),
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      eph5m,
      eph1h,
      weight,
    };

    const existing = this.turnMap.get(key);
    if (!existing || candidate.weight >= existing.weight) {
      this.turnMap.set(key, candidate);
    }
  }

  get turnCount(): number {
    return this.turnMap.size;
  }

  finalize(meta: {
    days: number;
    filesScanned: number;
    totalBytesScanned: number;
    parseDurationMs: number;
    isDemoSample?: boolean;
  }): SessionCacheTelemetry {
    const uniqueSessions = new Set<string>();
    const chainGroups = new Map<string, TurnRecord[]>();

    let mainTurns = 0;
    let subagentTurns = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheCreationTokens = 0;
    let ephemeral5mTokens = 0;
    let ephemeral1hTokens = 0;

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
      ttlExpiry: emptyBucket(),
      prefixMutation: emptyBucket(),
      modelSwitch: emptyBucket(),
    };

    const dailyMap = new Map<
      string,
      {
        turns: number;
        cacheRead: number;
        promptTotal: number;
        bustEvents: number;
        actualCostUsd: number;
        bustExtraUsd: number;
      }
    >();

    const modelMap = new Map<
      string,
      {
        turns: number;
        cacheRead: number;
        promptTotal: number;
        estimatedCostUsd: number;
      }
    >();

    for (const t of this.turnMap.values()) {
      uniqueSessions.add(t.sessionId);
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

    const sessionSummaries: Array<{
      isSidechain: boolean;
      turns: number;
      cacheRead: number;
      promptTotal: number;
      bustEvents: number;
      bustWriteTokens: number;
      avoidableBustExtraUsd: number;
      reasonCounts: Record<CacheBustDominantReason, number>;
    }> = [];

    for (const [, turns] of chainGroups.entries()) {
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
      const reasonCounts: Record<CacheBustDominantReason, number> = {
        ttl_expiry: 0,
        prefix_mutation: 0,
        model_switch: 0,
        subagent_cold: 0,
      };

      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        const promptSum =
          t.inputTokens + t.cacheReadTokens + t.cacheCreationTokens;
        const rate = resolveJsonlModelRate(t.model, promptSum);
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

        const mFamily = normalizeModelFamily(t.model);
        const mEntry = modelMap.get(mFamily) ?? {
          turns: 0,
          cacheRead: 0,
          promptTotal: 0,
          estimatedCostUsd: 0,
        };
        mEntry.turns++;
        mEntry.cacheRead += t.cacheReadTokens;
        mEntry.promptTotal += promptSum;
        mEntry.estimatedCostUsd += turnCost;
        modelMap.set(mFamily, mEntry);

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

            if (normalizeModelFamily(prev.model) !== mFamily) {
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

    const dailyTrend: DailyCacheTrendPoint[] = Array.from(dailyMap.entries())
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

    const modelBreakdown: ModelUsageSummary[] = Array.from(modelMap.entries())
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
            ? Number(
                ((m.estimatedCostUsd / estimatedActualCostUsd) * 100).toFixed(
                  1,
                ),
              )
            : 0,
      }));

    const pickDominantReason = (
      counts: Record<CacheBustDominantReason, number>,
      isSub: boolean,
    ): CacheBustDominantReason => {
      const entries = Object.entries(counts) as Array<
        [CacheBustDominantReason, number]
      >;
      entries.sort((a, b) => b[1] - a[1]);
      if (entries[0][1] > 0) return entries[0][0];
      return isSub ? "subagent_cold" : "ttl_expiry";
    };

    const worstSessions: WorstCacheSessionSummary[] = sessionSummaries
      .sort((a, b) => b.avoidableBustExtraUsd - a.avoidableBustExtraUsd)
      .slice(0, 5)
      .map((s, idx) => ({
        label: s.isSidechain
          ? `Session #${idx + 1} (Subagent)`
          : `Session #${idx + 1}`,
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

    // Honest avoidable total: mid-session cache busts only (Turn-1 cold starts excluded for both main and subagents)
    const avoidableTotalUsd = roundUsd(avoidableBustExtraUsd);

    const prescriptions = buildCachePrescriptions({
      cacheBustEvents,
      avoidableBustExtraUsd: roundUsd(avoidableBustExtraUsd),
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
      mainCacheHitRatePct,
      subagentCacheHitRatePct,
      subagentWarmTurns,
      subagentChainsCount,
      subagentMissExtraUsd: roundUsd(subagentMissExtraUsd),
    });

    const subagentTotalBusts = subagentOver5mBusts + subagentShortBusts;
    const subagentOver5mSharePct =
      subagentTotalBusts > 0
        ? Math.round((subagentOver5mBusts / subagentTotalBusts) * 100)
        : subagentGapPairs > 0
          ? Math.round((subagentOver5mPairs / subagentGapPairs) * 100)
          : null;

    return {
      days: meta.days,
      isDemoSample: meta.isDemoSample ?? false,
      filesScanned: meta.filesScanned,
      totalBytesScanned: meta.totalBytesScanned,
      parseDurationMs: Math.round(meta.parseDurationMs),
      sessionsCount: uniqueSessions.size,
      turnsCount: this.turnMap.size,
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
      prescriptions,
      subagentGapStats: {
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
      },
    };
  }
}

function buildCachePrescriptions(params: {
  cacheBustEvents: number;
  avoidableBustExtraUsd: number;
  bustByReason: SessionCacheTelemetry["bustByReason"];
  mainCacheHitRatePct: number | null;
  subagentCacheHitRatePct: number | null;
  subagentWarmTurns: number;
  subagentChainsCount: number;
  subagentMissExtraUsd: number;
}): CacheRecoveryPrescription[] {
  const out: CacheRecoveryPrescription[] = [];

  if (params.bustByReason.prefixMutation.events > 0) {
    out.push({
      id: "stabilize-prefix",
      severity:
        params.bustByReason.prefixMutation.extraUsd >= 10 ? "critical" : "warning",
      titleEn: `Freeze static CLAUDE.md prefix (${params.bustByReason.prefixMutation.events} mid-session busts)`,
      titleKo: `CLAUDE.md 상단 프리픽스 고정 (중도 캐시 붕괴 ${params.bustByReason.prefixMutation.events}회)`,
      detailEn:
        "Prefix mutations or mid-session tool changes invalidated active caches within TTL windows. Keep timestamps/logs out of top instructions and use --strict-mcp-config.",
      detailKo:
        "TTL 이내에 지침 상단이나 MCP 도구 목록이 바뀌어 캐시가 깨졌습니다. 변동 날짜/로그를 지침 상단에서 제거하고 MCP 프로필을 고정하세요.",
      impactUsd: params.bustByReason.prefixMutation.extraUsd,
    });
  }

  if (params.bustByReason.ttlExpiry.events > 0) {
    out.push({
      id: "ttl-idle-gaps",
      severity: params.bustByReason.ttlExpiry.extraUsd >= 10 ? "warning" : "info",
      titleEn: `Consolidate idle gaps >5m/1h or start fresh /clear (${params.bustByReason.ttlExpiry.events} TTL expirations)`,
      titleKo: `장시간 유휴 후 작업 전 /clear 권장 (TTL 만료 ${params.bustByReason.ttlExpiry.events}회)`,
      detailEn:
        "Resuming giant stale threads after TTL expiry forces rewriting the full history at 1.25x–2.0x. Run `/clear` with a slim summary between distinct tasks.",
      detailKo:
        "캐시 TTL 만료 후 큰 스레드를 그대로 이어가면 전체 컨텍스트를 1.25배~2배 단가로 다시 씁니다. 작업 단위가 바뀔 때 `/clear`로 초기화하세요.",
      impactUsd: params.bustByReason.ttlExpiry.extraUsd,
    });
  }

  if (
    params.subagentWarmTurns > 0 &&
    params.subagentCacheHitRatePct !== null &&
    params.mainCacheHitRatePct !== null &&
    params.mainCacheHitRatePct - params.subagentCacheHitRatePct >= 25
  ) {
    const chainNoteEn =
      params.subagentChainsCount > 0 ? `/${params.subagentChainsCount} chains` : "";
    const chainNoteKo =
      params.subagentChainsCount > 0 ? `/${params.subagentChainsCount}체인` : "";
    out.push({
      id: "subagent-ttl-gap",
      severity: params.subagentWarmTurns >= 5 ? "warning" : "info",
      titleEn: `Scope down MCP & CLAUDE.md before launching subagents (${params.mainCacheHitRatePct}% main vs ${params.subagentCacheHitRatePct}% sub, excl. Turn 1, n=${params.subagentWarmTurns}${chainNoteEn})`,
      titleKo: `서브에이전트 호출 전 시작 컨텍스트 최소화 (메인 ${params.mainCacheHitRatePct}% vs 서브 ${params.subagentCacheHitRatePct}%, 첫 턴 제외 n=${params.subagentWarmTurns}${chainNoteKo})`,
      detailEn:
        "Calculated excluding each chain's Turn-1 cold start (1-turn chains excluded from denominator). Check prefix stability or startup context size before changing TTL.",
      detailKo:
        "체인별 첫 턴(콜드스타트)을 제외한 기준입니다(첫 턴만 있는 체인은 분모 제외). TTL 변경 전 프리픽스 안정성과 시작 컨텍스트 크기를 먼저 점검하세요.",
      impactUsd: params.subagentMissExtraUsd,
    });
  }

  if (params.bustByReason.modelSwitch.events > 0) {
    out.push({
      id: "avoid-model-flip",
      severity: "info",
      titleEn: `Avoid mid-thread model switches (${params.bustByReason.modelSwitch.events} events)`,
      titleKo: `동일 세션 내 잦은 모델 전환 줄이기 (${params.bustByReason.modelSwitch.events}회 감지)`,
      detailEn:
        "Switching models inside a live thread cannot reuse the previous model's KV prefix cache. Start complex reasoning fresh on the target model.",
      detailKo:
        "진행 중인 스레드에서 모델을 바꾸면 이전 모델의 프리픽스 캐시를 재사용하지 못합니다. 모델 전환 시 새 세션으로 시작하세요.",
      impactUsd: params.bustByReason.modelSwitch.extraUsd,
    });
  }

  return out.slice(0, 5);
}

/**
 * Browser-safe OOM-proof 4MB streaming JSONL parser.
 * Reads ONLY numeric usage metadata and booleans — 0 bytes of prompt/code text are ever stored or emitted.
 */
export async function auditJsonlFilesStreaming(
  rawFiles: File[],
  options: {
    days?: number;
    nowMs?: number;
    onProgress?: (p: JsonlStreamProgress) => void;
  } = {},
): Promise<SessionCacheTelemetry> {
  const days = Math.max(1, Math.min(90, Math.round(options.days ?? 7)));
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - days * 86_400_000;
  const startedAt = performance.now();

  const jsonlFiles = rawFiles.filter((f) => {
    if (!f.name.toLowerCase().endsWith(".jsonl")) return false;
    if (f.lastModified > 0 && f.lastModified < cutoffMs - 86_400_000) {
      return false;
    }
    return true;
  });

  const acc = new JsonlTurnAccumulator(days, nowMs);
  const bytesTotal = jsonlFiles.reduce((sum, f) => sum + f.size, 0);
  let bytesProcessed = 0;

  for (let fi = 0; fi < jsonlFiles.length; fi++) {
    const file = jsonlFiles[fi];
    const fallbackSession = file.name.replace(/\.jsonl$/i, "");
    const fileKey = `${(file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name}#${fi}`;
    let offset = 0;
    let carry = "";

    while (offset < file.size) {
      const end = Math.min(file.size, offset + CHUNK_SIZE_BYTES);
      const chunkText = await file.slice(offset, end).text();
      const combined = carry + chunkText;
      const lines = combined.split(/\r?\n/);
      carry = end < file.size ? (lines.pop() ?? "") : "";

      for (const line of lines) {
        acc.ingestLine(line, fallbackSession, fileKey);
      }

      bytesProcessed += end - offset;
      offset = end;

      options.onProgress?.({
        filesTotal: jsonlFiles.length,
        filesProcessed: fi + (offset >= file.size ? 1 : 0),
        bytesProcessed,
        bytesTotal,
        turnsParsed: acc.turnCount,
      });
    }

    if (carry.trim()) {
      acc.ingestLine(carry, fallbackSession, fileKey);
    }

    if (file.size === 0) {
      options.onProgress?.({
        filesTotal: jsonlFiles.length,
        filesProcessed: fi + 1,
        bytesProcessed,
        bytesTotal,
        turnsParsed: acc.turnCount,
      });
    }
  }

  return acc.finalize({
    days,
    filesScanned: jsonlFiles.length,
    totalBytesScanned: bytesTotal,
    parseDurationMs: Math.max(1, performance.now() - startedAt),
    isDemoSample: false,
  });
}

export function auditJsonlText(
  rawText: string,
  options: { days?: number; nowMs?: number } = {},
): SessionCacheTelemetry {
  const days = Math.max(1, Math.min(90, Math.round(options.days ?? 7)));
  const nowMs = options.nowMs ?? Date.now();
  const startedAt = performance.now();
  const acc = new JsonlTurnAccumulator(days, nowMs);

  for (const line of rawText.split(/\r?\n/)) {
    acc.ingestLine(line, "pasted-session");
  }

  return acc.finalize({
    days,
    filesScanned: 1,
    totalBytesScanned: new TextEncoder().encode(rawText).length,
    parseDurationMs: Math.max(1, performance.now() - startedAt),
    isDemoSample: false,
  });
}
