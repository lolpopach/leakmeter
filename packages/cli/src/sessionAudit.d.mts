import type { SessionCacheTelemetry } from "../../web/src/lib/engine/types";

export type SessionAgentId = "claude" | "codex" | "opencode";
export type SessionAgentFilter = SessionAgentId | "all";

export interface NormalizedTurn {
  agent: SessionAgentId;
  sessionId: string;
  cwd?: string | null;
  isSidechain: boolean;
  chainId: string;
  ts: number;
  dayKey: string;
  model: string;
  provider: string;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteTtl: "5m" | "1h" | "30m" | "12h" | null;
  eph5m: number;
  eph1h: number;
  output: number;
  effort?: string | null;
  weight: number;
}

export interface BehaviorTelemetry {
  toolCounts: Record<string, number>;
  skillCounts: Record<string, number>;
  mcpServerCounts: Record<string, number>;
  editedExtensions: Record<string, number>;
  bashVerbs: Record<string, number>;
  subagentTypeCounts?: Record<string, number>;
  toolCallCount: number;
  toolResultCount: number;
  toolErrorCount: number;
  toolErrorRatePct: number;
}

export interface ClaudeAuthSummary {
  hasLoginAuth: boolean;
  hasApiKeyAuth: boolean;
  loginFilesCount: number;
  apiKeyFilesCount: number;
}

export interface ServerCacheDiagnostics {
  byReason: Record<
    string,
    { count: number; sidechainCount: number; missedTokens: number }
  >;
  totalEvents: number;
  totalMissedTokens: number;
  coldOrNotFoundEvents: number;
  unavailableEvents: number;
}

export interface AgentSessionTelemetry extends SessionCacheTelemetry {
  agent: SessionAgentId;
  dataStatus: "ok" | "no_data" | "no_cache_telemetry" | "sqlite_unavailable";
  statusMessageKo: string | null;
  statusMessageEn: string | null;
  missedSavingsTokens: number;
  missedSavingsUsd: number | null;
  missedSavingsVerified: boolean;
  unverifiedMissedTokens: number;
  writeSurchargeStatus: "surcharge" | "na" | "unknown";
  writeSurchargeUsd: number | null;
  writeSurchargeLabelKo: string;
  writeSurchargeLabelEn: string;
  ttlMode: "guaranteed" | "best-effort" | "mixed" | "unknown";
  evictionPossibleEvents: number;
  behaviorTelemetry?: BehaviorTelemetry;
  authSummary?: ClaudeAuthSummary;
  serverCacheDiagnostics?: ServerCacheDiagnostics;
  filesWithTokenCount?: number;
  filesWithoutTokenCount?: number;
  recentFilesWithoutTokenCount?: number;
  detectedCliVersions?: string[];
  scannedDirs?: string[];
  dbFound?: boolean;
  sqliteSkipped?: boolean;
}

export interface WorktreeSessionGroup {
  label: string;
  path: string;
  isCurrent: boolean;
  latestTs: number | null;
  totalTurns: number;
  byAgent: Partial<Record<SessionAgentId, AgentSessionTelemetry>>;
}

export interface MultiAgentSessionAudit {
  requestedAgent: SessionAgentFilter;
  days: number;
  parseDurationMs: number;
  byAgent: Partial<Record<SessionAgentId, AgentSessionTelemetry>>;
  activeAgents: SessionAgentId[];
  agentsWithTurns: SessionAgentId[];
  worktrees?: WorktreeSessionGroup[];
}

export interface SessionAuditOptions {
  days?: number;
  nowMs?: number;
  homeDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  agent?: string;
  cwd?: string;
  includeWorktrees?: boolean;
  maxWorktrees?: number;
  /** Directory for the Claude per-file parse cache (default: OS temp). */
  parseCacheDir?: string;
  /** Set false to bypass the parse cache. */
  parseCache?: boolean;
  /** Set false to skip aggregating behavior telemetry (faster watch frames). */
  includeBehavior?: boolean;
}

export const SUPPORTED_SESSION_AGENTS: readonly SessionAgentId[];
export const DEFAULT_ORCA_OPENCODE_ROOT: string;

export function encodeClaudeProjectDir(dirPath: string): string;

export function normalizeSessionAgent(agentArg?: string): SessionAgentFilter;

export function aggregateNormalizedTurns(
  turns: NormalizedTurn[],
  meta?: Record<string, unknown>,
): AgentSessionTelemetry;

export function auditClaudeSessions(options?: {
  days?: number;
  nowMs?: number;
  homeDir?: string;
  claudeProjectsDir?: string;
  cwd?: string;
  parseCacheDir?: string;
  parseCache?: boolean;
  includeBehavior?: boolean;
}): AgentSessionTelemetry;

export function auditCodexSessions(options?: {
  days?: number;
  nowMs?: number;
  homeDir?: string;
  codexSessionsDir?: string;
  cwd?: string;
}): AgentSessionTelemetry;

export function auditOpenCodeSessions(options?: {
  days?: number;
  nowMs?: number;
  homeDir?: string;
  opencodeDir?: string;
  cwd?: string;
}): AgentSessionTelemetry;

export function sessionLogSignature(options?: {
  homeDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
}): string;
export function auditSessionsByAgent(
  options?: SessionAuditOptions,
): MultiAgentSessionAudit;

export function readOtherAgentTurns(options?: Record<string, unknown>): NormalizedTurn[];
export function readClaudeHistory(options?: Record<string, unknown>): {
  turns: NormalizedTurn[];
  advisorCalls: Array<Record<string, number | string>>;
  compactions: Array<{ sessionId: string; ts: number }>;
  mcpServerCounts: Record<string, number>;
  authSummary: ClaudeAuthSummary;
};
