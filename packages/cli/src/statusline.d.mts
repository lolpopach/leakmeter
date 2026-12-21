export interface RateLimitWindow {
  usedPct: number | null;
  resetsAt: number | null;
}

export interface RateLimitsData {
  fiveHour: RateLimitWindow | null;
  sevenDay: RateLimitWindow | null;
}

export interface PromptCacheMissCause {
  causes: string[];
  toolsAdded?: string[] | number | null;
  toolsRemoved?: string[] | number | null;
  systemCharDelta?: number | null;
}

export interface PromptCacheData {
  warm?: boolean | null;
  caching_observed?: boolean | null;
  ttl?: "5m" | "1h" | null;
  expires_at?: number | null;
  requests?: number | null;
  misses?: number | null;
  expected_rebuilds?: number | null;
  hit_ratio?: number | null;
  cache_write_tokens?: number | null;
  miss_recache_tokens?: number | null;
  last_miss_at?: number | null;
  last_miss_cause?: PromptCacheMissCause | null;
  miss_causes?: Record<string, number> | null;
  recache_tokens_if_cold?: number | null;
  [key: string]: unknown;
}

export interface StatuslineStdinData {
  transcriptPath?: string | null;
  sessionId?: string | null;
  modelId?: string | null;
  modelDisplayName?: string | null;
  costTotalUsd?: number | null;
  currentUsage?: Record<string, unknown> | null;
  promptCache?: PromptCacheData | null;
  rateLimits?: RateLimitsData | null;
}

export interface StatuslineTtlState {
  state: "none" | "active" | "expired";
  ttlSec: number;
  remainingSec: number | null;
  label: string;
  source?: "none" | "stdin_prompt_cache" | "transcript";
}

export const MIN_SUB_SAMPLE_TURNS: number;

export interface StatuslineMetrics {
  mode: "subscriber" | "api";
  mainHitSource: "none" | "stdin_prompt_cache" | "transcript" | "current_usage";
  mainTurns: number;
  mainWarmTurns?: number;
  mainColdWriteTokens?: number;
  subTurns: number;
  subWarmTurns?: number;
  subChainsCount?: number;
  subSingleTurnChains?: number;
  subColdWriteTokens?: number;
  mainHitPct: number | null;
  mainHitInclColdPct?: number | null;
  subHitPct: number | null;
  subHitInclColdPct?: number | null;
  ttl: StatuslineTtlState;
  sessionLeakUsd: number;
  rateLimits: RateLimitsData | null;
  misses: number | null;
  missRecacheTokens: number | null;
  lastMissCause: PromptCacheMissCause | null;
  missCauses: Record<string, number> | null;
  newMiss: boolean;
  nowMs?: number;
  usedCache: boolean;
  bytesReadThisCall: number;
}

export function parseStatuslineInput(rawStdin: string): StatuslineStdinData;

export function computeTtlState(params: {
  lastCacheTsMs: number;
  activeTtlSec: number;
  promptCache?: Record<string, unknown> | null;
  nowMs: number;
  lang?: "ko" | "en";
}): StatuslineTtlState;

export function formatMissCauseLabel(cause: string, lang?: "ko" | "en"): string;
export function formatResetCountdown(resetsAtEpochSec: number | null | undefined, nowMs?: number): string;

export function analyzeTranscriptForStatusline(options?: {
  transcriptPath?: string | null;
  sessionId?: string | null;
  homeDir?: string;
  t3ClaudeCachePath?: string;
  useT3Fallback?: boolean;
  modelId?: string | null;
  promptCache?: Record<string, unknown> | null;
  rateLimits?: RateLimitsData | null;
  currentUsage?: Record<string, unknown> | null;
  recordObservation?: boolean;
  nowMs?: number;
  cacheDir?: string;
  coldTailBytes?: number;
  subTailBytes?: number;
  lang?: "ko" | "en";
}): StatuslineMetrics;

export function formatStatusline(
  metrics: StatuslineMetrics,
  options?: {
    lang?: "ko" | "en";
    color?: boolean;
    columns?: number;
    nowMs?: number;
  },
): string;

export function classifyExistingStatusline(statusLine: unknown): {
  isOwn: boolean;
  isLegacy: boolean;
};

export function isEphemeralBinPath(binPath: string): boolean;

export function installStatusline(options?: {
  homeDir?: string;
  command?: string;
  binPath?: string;
  nowMs?: number;
}): {
  status: "installed" | "already_installed" | "existing_preserved" | "invalid_json";
  isExistingOurs?: boolean;
  isLegacy?: boolean;
  settingsPath: string;
  backupPath: string | null;
  statusLine?: { type: "command"; command: string; padding: number };
  existingStatusLine?: unknown;
  suggestedStatusLine?: { type: "command"; command: string; padding: number };
  binPath?: string;
  ephemeralPath?: boolean;
  error?: string;
};
