import type {
  AuditReport,
  AuditRuleId,
  BustCauseBucket,
  CacheRecoveryPrescription,
  DailyCacheTrendPoint,
  DietSimulationResult,
  Grade,
  HashReportPayload,
  ModelUsageSummary,
  SessionCacheTelemetry,
  TargetAgentId,
  WorstCacheSessionSummary,
} from "./types";

const VALID_GRADES = new Set<Grade>(["S", "A", "B", "C", "D", "F"]);
const VALID_AGENTS = new Set<TargetAgentId>([
  "claude-code-tool-search",
  "claude-code-legacy",
  "cursor",
  "codex",
  "claude-desktop",
]);
const VALID_RULES = new Set<AuditRuleId>([
  "MCP_TOKEN_OVERLOAD",
  "MCP_SERVER_COUNT",
  "MCP_HEAVY_OUTLIER",
  "CLAUDE_MD_BLOAT",
  "APPEND_ONLY_LOG_DRIFT",
  "DUPLICATE_RULES",
  "VERBOSE_EXAMPLES_INLINE",
  "SKILL_ALWAYS_LOADED",
  "SECRET_EXPOSURE_RISK",
  "MISSING_MODULAR_POINTERS",
  "PROMPT_CACHE_BREAKER",
  "MEMORY_TRUNCATION_RISK",
]);
const MAX_HASH_BYTES = 16_384;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded =
    b64Url.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (b64Url.length % 4)) % 4);
  if (typeof atob === "function") {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function compactTelemetryForHash(
  t: SessionCacheTelemetry,
): SessionCacheTelemetry {
  return {
    ...t,
    dailyTrend: t.dailyTrend.slice(-14),
    modelBreakdown: t.modelBreakdown.slice(0, 6),
    worstSessions: t.worstSessions.slice(0, 5),
    prescriptions: t.prescriptions.slice(0, 5),
  };
}

export function buildHashReportPayload(
  report: AuditReport,
  sim?: DietSimulationResult,
  source: "cli" | "web" | "context_cmd" | "jsonl_xray" = "web",
): HashReportPayload {
  return {
    v: 1,
    createdAt: report.createdAt,
    source,
    targetAgent: report.targetAgent,
    isVerifiedGroundTruth: report.isVerifiedGroundTruth,
    startupTokens: report.startupTokens,
    instructionTokens: report.instructionTokens,
    onDemandTokens: report.onDemandTokens,
    mcpTokens: report.mcpTokens,
    systemBaselineTokens: report.systemBaselineTokens,
    grade: report.grade,
    healthScore: report.healthScore,
    fileCount: report.files.length,
    mcpCount: report.mcpServers.length,
    secretCount: report.secrets.length,
    topCulprits: report.topCulprits.slice(0, 8),
    findings: report.findings.slice(0, 12).map((f) => ({
      ruleId: f.ruleId,
      severity: f.severity,
      saveableTokens: f.saveableTokens,
      affected: f.affected.slice(0, 5),
    })),
    ...(sim
      ? {
          afterTokens: sim.afterTokens,
          afterGrade: sim.afterGrade,
        }
      : {}),
    ...(report.sessionTelemetry
      ? { sessionTelemetry: compactTelemetryForHash(report.sessionTelemetry) }
      : {}),
  };
}

export function encodeHashReport(
  report: AuditReport,
  sim?: DietSimulationResult,
  source: "cli" | "web" | "context_cmd" | "jsonl_xray" = "web",
): string {
  const payload = buildHashReportPayload(report, sim, source);
  let json = JSON.stringify(payload);
  let bytes = new TextEncoder().encode(json);
  if (bytes.length > MAX_HASH_BYTES - 128 && payload.sessionTelemetry) {
    payload.sessionTelemetry = {
      ...payload.sessionTelemetry,
      prescriptions: payload.sessionTelemetry.prescriptions.slice(0, 2),
      worstSessions: payload.sessionTelemetry.worstSessions.slice(0, 3),
    };
    json = JSON.stringify(payload);
    bytes = new TextEncoder().encode(json);
  }
  return `report=${bytesToBase64Url(bytes)}`;
}

function posNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0;
}

function sanitizeBucket(raw: unknown): BustCauseBucket {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { events: 0, tokens: 0, extraUsd: 0 };
  }
  const b = raw as Record<string, unknown>;
  return {
    events: Math.round(posNum(b.events)),
    tokens: Math.round(posNum(b.tokens)),
    extraUsd: Number(posNum(b.extraUsd).toFixed(2)),
  };
}

function sanitizeSessionTelemetry(raw: unknown): SessionCacheTelemetry | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  if (typeof s.turnsCount !== "number" || typeof s.cacheHitRatePct !== "number") {
    return undefined;
  }

  const rawReasons =
    s.bustByReason && typeof s.bustByReason === "object" && !Array.isArray(s.bustByReason)
      ? (s.bustByReason as Record<string, unknown>)
      : {};

  const dailyTrend: DailyCacheTrendPoint[] = Array.isArray(s.dailyTrend)
    ? s.dailyTrend.slice(-14).map((item: unknown) => {
        const d =
          item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        return {
          date: String(d.date ?? "").slice(0, 16),
          turns: Math.round(posNum(d.turns)),
          cacheHitRatePct: Number(Math.min(100, posNum(d.cacheHitRatePct)).toFixed(1)),
          bustEvents: Math.round(posNum(d.bustEvents)),
          actualCostUsd: Number(posNum(d.actualCostUsd).toFixed(2)),
          bustExtraUsd: Number(posNum(d.bustExtraUsd).toFixed(2)),
        };
      })
    : [];

  const modelBreakdown: ModelUsageSummary[] = Array.isArray(s.modelBreakdown)
    ? s.modelBreakdown.slice(0, 6).map((item: unknown) => {
        const m =
          item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        return {
          model: String(m.model ?? "Claude").slice(0, 32),
          turns: Math.round(posNum(m.turns)),
          cacheHitRatePct: Number(Math.min(100, posNum(m.cacheHitRatePct)).toFixed(1)),
          estimatedCostUsd: Number(posNum(m.estimatedCostUsd).toFixed(2)),
          sharePct: Number(Math.min(100, posNum(m.sharePct)).toFixed(1)),
        };
      })
    : [];

  const worstSessions: WorstCacheSessionSummary[] = Array.isArray(s.worstSessions)
    ? s.worstSessions.slice(0, 5).map((item: unknown, idx: number) => {
        const w =
          item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const reason = w.dominantReason;
        return {
          label: `Session #${idx + 1}${w.isSidechain ? " (Subagent)" : ""}`,
          isSidechain: Boolean(w.isSidechain),
          turns: Math.round(posNum(w.turns)),
          cacheHitRatePct: Number(Math.min(100, posNum(w.cacheHitRatePct)).toFixed(1)),
          bustEvents: Math.round(posNum(w.bustEvents)),
          bustWriteTokens: Math.round(posNum(w.bustWriteTokens)),
          avoidableBustExtraUsd: Number(posNum(w.avoidableBustExtraUsd).toFixed(2)),
          dominantReason:
            reason === "ttl_expiry" ||
            reason === "prefix_mutation" ||
            reason === "model_switch" ||
            reason === "subagent_cold"
              ? reason
              : "ttl_expiry",
        };
      })
    : [];

  const prescriptions: CacheRecoveryPrescription[] = Array.isArray(s.prescriptions)
    ? s.prescriptions.slice(0, 5).map((item: unknown, idx: number) => {
        const p =
          item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        return {
          id: String(p.id ?? `rx-${idx}`).slice(0, 32),
          severity:
            p.severity === "critical" || p.severity === "warning" ? p.severity : "info",
          titleEn: String(p.titleEn ?? "").slice(0, 120),
          titleKo: String(p.titleKo ?? "").slice(0, 120),
          detailEn: String(p.detailEn ?? "").slice(0, 240),
          detailKo: String(p.detailKo ?? "").slice(0, 240),
          impactUsd: Number(posNum(p.impactUsd).toFixed(2)),
        };
      })
    : [];

  const coldStartExtraUsd = Number(posNum(s.coldStartExtraUsd).toFixed(2));
  const incrementalExtraUsd = Number(posNum(s.incrementalExtraUsd).toFixed(2));
  const avoidableBustExtraUsd = Number(
    posNum(s.avoidableBustExtraUsd ?? s.estimatedCacheMissExtraUsd).toFixed(2),
  );

  return {
    days: posNum(s.days) || 7,
    isDemoSample: Boolean(s.isDemoSample),
    filesScanned: Math.round(posNum(s.filesScanned)),
    totalBytesScanned: Math.round(posNum(s.totalBytesScanned)),
    parseDurationMs: Math.round(posNum(s.parseDurationMs)),
    sessionsCount: Math.round(posNum(s.sessionsCount)),
    turnsCount: Math.round(posNum(s.turnsCount)),
    mainTurns: Math.round(posNum(s.mainTurns)),
    subagentTurns: Math.round(posNum(s.subagentTurns)),
    ...(s.mainWarmTurns !== undefined
      ? { mainWarmTurns: Math.round(posNum(s.mainWarmTurns)) }
      : {}),
    ...(s.subagentWarmTurns !== undefined
      ? { subagentWarmTurns: Math.round(posNum(s.subagentWarmTurns)) }
      : {}),
    ...(s.mainChainsCount !== undefined
      ? { mainChainsCount: Math.round(posNum(s.mainChainsCount)) }
      : {}),
    ...(s.subagentChainsCount !== undefined
      ? { subagentChainsCount: Math.round(posNum(s.subagentChainsCount)) }
      : {}),
    ...(s.singleTurnMainChains !== undefined
      ? { singleTurnMainChains: Math.round(posNum(s.singleTurnMainChains)) }
      : {}),
    ...(s.singleTurnSubagentChains !== undefined
      ? { singleTurnSubagentChains: Math.round(posNum(s.singleTurnSubagentChains)) }
      : {}),
    inputTokens: Math.round(posNum(s.inputTokens)),
    outputTokens: Math.round(posNum(s.outputTokens)),
    cacheReadTokens: Math.round(posNum(s.cacheReadTokens)),
    cacheCreationTokens: Math.round(posNum(s.cacheCreationTokens)),
    ephemeral5mTokens: Math.round(posNum(s.ephemeral5mTokens)),
    ephemeral1hTokens: Math.round(posNum(s.ephemeral1hTokens)),
    cacheHitRatePct: Number(Math.min(100, posNum(s.cacheHitRatePct)).toFixed(1)),
    subagentCacheHitRatePct:
      typeof s.subagentCacheHitRatePct === "number"
        ? Number(Math.min(100, Math.max(0, s.subagentCacheHitRatePct)).toFixed(1))
        : null,
    mainCacheHitRatePct:
      typeof s.mainCacheHitRatePct === "number"
        ? Number(Math.min(100, Math.max(0, s.mainCacheHitRatePct)).toFixed(1))
        : null,
    ...(typeof s.subagentCacheHitRateInclColdPct === "number" ||
    s.subagentCacheHitRateInclColdPct === null
      ? {
          subagentCacheHitRateInclColdPct:
            typeof s.subagentCacheHitRateInclColdPct === "number"
              ? Number(
                  Math.min(
                    100,
                    Math.max(0, s.subagentCacheHitRateInclColdPct),
                  ).toFixed(1),
                )
              : null,
        }
      : {}),
    ...(typeof s.mainCacheHitRateInclColdPct === "number" ||
    s.mainCacheHitRateInclColdPct === null
      ? {
          mainCacheHitRateInclColdPct:
            typeof s.mainCacheHitRateInclColdPct === "number"
              ? Number(
                  Math.min(
                    100,
                    Math.max(0, s.mainCacheHitRateInclColdPct),
                  ).toFixed(1),
                )
              : null,
        }
      : {}),
    ...(s.mainColdStartWriteTokens !== undefined
      ? { mainColdStartWriteTokens: Math.round(posNum(s.mainColdStartWriteTokens)) }
      : {}),
    ...(s.subagentColdStartWriteTokens !== undefined
      ? {
          subagentColdStartWriteTokens: Math.round(
            posNum(s.subagentColdStartWriteTokens),
          ),
        }
      : {}),
    estimatedActualCostUsd: Number(posNum(s.estimatedActualCostUsd).toFixed(2)),
    estimatedCacheMissExtraUsd: Number(
      posNum(s.estimatedCacheMissExtraUsd).toFixed(2),
    ),
    coldStartWriteTokens: Math.round(posNum(s.coldStartWriteTokens)),
    coldStartExtraUsd,
    incrementalWriteTokens: Math.round(posNum(s.incrementalWriteTokens)),
    incrementalExtraUsd,
    cacheBustWriteTokens: Math.round(posNum(s.cacheBustWriteTokens)),
    cacheBustEvents: Math.round(posNum(s.cacheBustEvents)),
    avoidableBustExtraUsd,
    totalCacheWriteSurchargeUsd: Number(
      posNum(
        s.totalCacheWriteSurchargeUsd ??
          coldStartExtraUsd + incrementalExtraUsd + avoidableBustExtraUsd,
      ).toFixed(2),
    ),
    bustByReason: {
      ttlExpiry: sanitizeBucket(rawReasons.ttlExpiry),
      prefixMutation: sanitizeBucket(rawReasons.prefixMutation),
      modelSwitch: sanitizeBucket(rawReasons.modelSwitch),
    },
    dailyTrend,
    modelBreakdown,
    worstSessions,
    prescriptions,
  };
}

export function decodeHashReport(hashString: string): HashReportPayload | null {
  try {
    const raw = hashString.replace(/^#/, "");
    const match = raw.match(/(?:^|&)report=([A-Za-z0-9_-]+)/);
    if (!match) return null;

    const bytes = base64UrlToBytes(match[1]);
    if (bytes.length > MAX_HASH_BYTES) return null;

    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }

    const p = parsed as Record<string, unknown>;
    if (p.v !== 1) return null;
    if (typeof p.grade !== "string" || !VALID_GRADES.has(p.grade as Grade)) {
      return null;
    }
    if (
      typeof p.startupTokens !== "number" ||
      !Number.isFinite(p.startupTokens) ||
      p.startupTokens < 0
    ) {
      return null;
    }
    if (
      typeof p.instructionTokens !== "number" ||
      typeof p.mcpTokens !== "number" ||
      typeof p.systemBaselineTokens !== "number" ||
      typeof p.healthScore !== "number"
    ) {
      return null;
    }
    if (!Array.isArray(p.topCulprits) || !Array.isArray(p.findings)) {
      return null;
    }

    return {
      v: 1,
      createdAt:
        typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
      source:
        p.source === "cli"
          ? "cli"
          : p.source === "context_cmd"
            ? "context_cmd"
            : p.source === "jsonl_xray"
              ? "jsonl_xray"
              : "web",
      targetAgent:
        typeof p.targetAgent === "string" &&
        VALID_AGENTS.has(p.targetAgent as TargetAgentId)
          ? (p.targetAgent as TargetAgentId)
          : undefined,
      isVerifiedGroundTruth: Boolean(p.isVerifiedGroundTruth),
      startupTokens: Math.round(p.startupTokens),
      instructionTokens: Math.max(0, Math.round(p.instructionTokens)),
      onDemandTokens:
        typeof p.onDemandTokens === "number"
          ? Math.max(0, Math.round(p.onDemandTokens))
          : 0,
      mcpTokens: Math.max(0, Math.round(p.mcpTokens)),
      systemBaselineTokens: Math.max(0, Math.round(p.systemBaselineTokens)),
      grade: p.grade as Grade,
      healthScore: Math.max(0, Math.min(100, Math.round(p.healthScore))),
      fileCount: typeof p.fileCount === "number" ? Math.max(0, p.fileCount) : 0,
      mcpCount: typeof p.mcpCount === "number" ? Math.max(0, p.mcpCount) : 0,
      secretCount:
        typeof p.secretCount === "number" ? Math.max(0, p.secretCount) : 0,
      topCulprits: p.topCulprits.slice(0, 8).map((item: unknown) => {
        const c =
          item && typeof item === "object"
            ? (item as Record<string, unknown>)
            : {};
        return {
          id: String(c.id ?? "item"),
          label: String(c.label ?? "Unknown").slice(0, 80),
          kind:
            c.kind === "mcp" || c.kind === "baseline"
              ? c.kind
              : ("file" as const),
          tokens:
            typeof c.tokens === "number" ? Math.max(0, Math.round(c.tokens)) : 0,
          sharePct:
            typeof c.sharePct === "number"
              ? Math.max(0, Math.min(100, c.sharePct))
              : 0,
          isEstimate: Boolean(c.isEstimate),
        };
      }),
      findings: p.findings.slice(0, 12).map((item: unknown) => {
        const f =
          item && typeof item === "object"
            ? (item as Record<string, unknown>)
            : {};
        const ruleId =
          typeof f.ruleId === "string" && VALID_RULES.has(f.ruleId as AuditRuleId)
            ? (f.ruleId as AuditRuleId)
            : "CLAUDE_MD_BLOAT";
        return {
          ruleId,
          severity:
            f.severity === "critical" || f.severity === "info"
              ? f.severity
              : "warning",
          saveableTokens:
            typeof f.saveableTokens === "number"
              ? Math.max(0, Math.round(f.saveableTokens))
              : 0,
          affected: Array.isArray(f.affected)
            ? f.affected.slice(0, 5).map((a) => String(a).slice(0, 80))
            : [],
        };
      }),
      afterTokens:
        typeof p.afterTokens === "number"
          ? Math.max(0, Math.round(p.afterTokens))
          : undefined,
      afterGrade:
        typeof p.afterGrade === "string" && VALID_GRADES.has(p.afterGrade as Grade)
          ? (p.afterGrade as Grade)
          : undefined,
      sessionTelemetry: sanitizeSessionTelemetry(p.sessionTelemetry),
    };
  } catch {
    return null;
  }
}
