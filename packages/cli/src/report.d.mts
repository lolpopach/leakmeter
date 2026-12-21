import type { LimitObservationSummary } from "./limitLog.mjs";
import type { SessionAgentFilter, SessionAgentId } from "./sessionAudit.mjs";

export interface ReportAgentMetrics {
  id: SessionAgentId;
  label: string;
  dataStatus: "ok" | "no_data" | "no_cache_telemetry" | "sqlite_unavailable";
  statusMessageKo: string | null;
  statusMessageEn: string | null;
  sessionsCount: number;
  turnsCount: number;
  mainWarmTurns: number;
  subagentWarmTurns: number;
  subagentChainsCount: number;
  singleTurnSubagentChains: number;
  mainCacheHitRatePct: number | null;
  subagentCacheHitRatePct: number | null;
  mainCacheHitRateInclColdPct: number | null;
  subagentCacheHitRateInclColdPct: number | null;
  smallSubSample: boolean;
  missedSavingsTokens: number;
  missedSavingsUsd: number | null;
  missedSavingsVerified: boolean;
  unverifiedMissedTokens: number;
  writeSurchargeStatus: "surcharge" | "na" | "unknown";
  writeSurchargeUsd: number | null;
  writeSurchargeTokens: number;
  writeSurchargeLabelKo: string;
  writeSurchargeLabelEn: string;
  ttlMode: "guaranteed" | "best-effort" | "mixed" | "unknown";
  evictionPossibleEvents: number;
  cacheBustEvents: number;
  cacheBustWriteTokens: number;
  missCauses: {
    ttlExpiry: number;
    prefixMutation: number;
    modelSwitch: number;
    evictionPossible: number;
  };
  serverCacheDiagnostics?: {
    byReason: Record<
      string,
      { count: number; sidechainCount: number; missedTokens: number }
    >;
    totalEvents: number;
    totalMissedTokens: number;
    coldOrNotFoundEvents: number;
    unavailableEvents: number;
  };
}

export interface ReportWorktreeRow {
  label: string;
  path: string;
  isCurrent: boolean;
  latestTs: number | null;
  totalTurns: number;
  agents: Partial<Record<SessionAgentId, ReportAgentMetrics>>;
}

export interface LeakmeterReport {
  schemaVersion: 1;
  generatedAt: string;
  days: number;
  requestedAgent: SessionAgentFilter;
  mode: "subscriber" | "api";
  hitRateBasis: "turn1_excluded";
  minSubSampleTurns: number;
  parseDurationMs: number;
  filter: { cwd: string | null };
  observedDisclaimer: { ko: string; en: string };
  limitSummary: Pick<
    LimitObservationSummary,
    | "observed"
    | "causal"
    | "totalEntries"
    | "latestFiveHour"
    | "latestSevenDay"
    | "limitSource"
    | "missWindowDeltaPct"
    | "missEvents"
    | "missCauses"
  >;
  agents: ReportAgentMetrics[];
  worktrees: ReportWorktreeRow[];
}

export function buildLeakmeterReport(options?: {
  days?: number;
  nowMs?: number;
  agent?: string;
  cwd?: string;
  hidePaths?: boolean;
  mode?: "subscriber" | "api";
  homeDir?: string;
  t3ClaudeCachePath?: string;
  recordObservation?: boolean;
  cacheDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  maxWorktrees?: number;
  observations?: unknown[];
}): LeakmeterReport;

export function formatLeakmeterReportText(
  report: LeakmeterReport,
  options?: { lang?: "en" | "ko" },
): string;
