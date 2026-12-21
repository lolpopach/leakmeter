import type { SessionCacheTelemetry } from "../../web/src/lib/engine/types";
import type { FixReport } from "./fix.mjs";
import type { LimitObservationEntry, LimitObservationSummary } from "./limitLog.mjs";
import type { MultiAgentSessionAudit } from "./sessionAudit.mjs";

export interface WatchSnapshot {
  days: number;
  mode?: "subscriber" | "api";
  updatedAtMs: number;
  telemetry: SessionCacheTelemetry | null;
  sessionAudit?: MultiAgentSessionAudit;
  scan: {
    grade: string;
    healthScore: number;
    startupTokens: number;
    contextWindowTokens: number;
    contextWindowPct: number;
    mcpServers: Array<unknown>;
    secrets: Array<unknown>;
    findings: Array<{
      ruleId: string;
      severity: string;
      saveableTokens: number;
    }>;
  };
  limitSummary?: LimitObservationSummary;
  fixReport?: FixReport;
}

export function stripAnsi(str: string): string;
export function displayWidth(str: string): number;
export function fitLine(str: string, maxCols: number): string;

export function renderWatchFrame(
  snapshot: WatchSnapshot,
  options?: { width?: number; height?: number; color?: boolean; lang?: "ko" | "en"; mode?: "subscriber" | "api"; apiMode?: boolean; toast?: string | null },
): string;

export function renderWatchFixOverlay(
  plan: Record<string, unknown>,
  options?: { width?: number; height?: number; color?: boolean; lang?: "ko" | "en" },
): string;

export function renderWatchSkillsOverlay(
  report: Record<string, unknown>,
  options?: { width?: number; height?: number; color?: boolean; lang?: "ko" | "en" },
): string;

export function formatCompactTokens(n: number): string;

export function collectWatchSnapshot(options?: {
  days?: number;
  targetDir?: string;
  homeDir?: string;
  cacheDir?: string;
  t3ClaudeCachePath?: string;
  recordObservation?: boolean;
  mode?: "subscriber" | "api";
  apiMode?: boolean;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  projectOnly?: boolean;
  agent?: string;
  nowMs?: number;
  observations?: LimitObservationEntry[];
}): WatchSnapshot;

export function runWatchDashboard(options?: {
  days?: number;
  intervalMs?: number;
  once?: boolean;
  targetDir?: string;
  homeDir?: string;
  cacheDir?: string;
  t3ClaudeCachePath?: string;
  recordObservation?: boolean;
  mode?: "subscriber" | "api";
  apiMode?: boolean;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  projectOnly?: boolean;
  agent?: string;
  color?: boolean;
  lang?: "ko" | "en";
  stdout?: NodeJS.WriteStream;
  stdin?: NodeJS.ReadStream;
}): Promise<void>;
export function normalizeWatchKey(raw: string): string;
