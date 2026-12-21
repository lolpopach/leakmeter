export interface LimitObservationEntry {
  ts: number;
  sid: string | null;
  h5Pct: number | null;
  h5ResetsAt: number | null;
  d7Pct: number | null;
  d7ResetsAt: number | null;
  misses: number | null;
  missRecacheTokens: number | null;
  missCauses: Record<string, number> | null;
}

export interface T3ClaudeUsageLimits {
  source: "t3-cache";
  isAuthenticated: boolean;
  checkedAtMs: number;
  fiveHour: { usedPct: number; resetsAt: number | null; ts: number } | null;
  sevenDay: { usedPct: number; resetsAt: number | null; ts: number } | null;
}

export interface LimitObservationSummary {
  observed: true;
  causal: false;
  days: number;
  totalEntries: number;
  latestTs: number | null;
  latestFiveHour: { usedPct: number; resetsAt: number | null; ts: number } | null;
  latestSevenDay: { usedPct: number; resetsAt: number | null; ts: number } | null;
  limitSource?: "statusline" | "t3-cache" | "none";
  missWindowDeltaPct: number;
  missEvents: number;
  missIntervals: number;
  missRecacheTokens: number;
  missCauses: Record<string, number>;
}

export function defaultStatuslineCacheDir(): string;
export function isPathInsideTmpDir(targetPath: string | undefined | null): boolean;
export function observationLogPath(cacheDir?: string): string;
export function readT3ClaudeUsageLimits(options?: {
  homeDir?: string;
  t3ClaudeCachePath?: string;
}): T3ClaudeUsageLimits | null;
export function mergeLimitSummaryWithT3Fallback(
  limitSummary: LimitObservationSummary,
  t3Limits: T3ClaudeUsageLimits | null,
  options?: {
    nowMs?: number;
    days?: number;
    cacheDir?: string;
    homeDir?: string;
    t3ClaudeCachePath?: string;
    recordObservation?: boolean;
  },
): LimitObservationSummary;
export function readLimitObservations(options?: {
  cacheDir?: string;
  days?: number;
  nowMs?: number;
}): LimitObservationEntry[];
export function recordLimitObservation(params: {
  cacheDir?: string;
  nowMs?: number;
  sessionId?: string | null;
  rateLimits?: {
    fiveHour?: { usedPct: number | null; resetsAt: number | null } | null;
    sevenDay?: { usedPct: number | null; resetsAt: number | null } | null;
  } | null;
  promptCache?: {
    misses?: number | null;
    missRecacheTokens?: number | null;
    missCauses?: Record<string, number> | null;
  } | null;
  maxBytes?: number;
  maxEntries?: number;
  retentionDays?: number;
}): {
  recorded: boolean;
  skippedDuplicate?: boolean;
  newMiss: boolean;
  prevMisses: number | null;
  entry?: LimitObservationEntry;
};
export function summarizeLimitObservations(
  entries: LimitObservationEntry[],
  options?: { nowMs?: number; days?: number },
): LimitObservationSummary;
