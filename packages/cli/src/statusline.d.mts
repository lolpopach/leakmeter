export interface StatuslineStdinData {
  transcriptPath?: string | null;
  sessionId?: string | null;
  modelId?: string | null;
  modelDisplayName?: string | null;
  costTotalUsd?: number | null;
  currentUsage?: Record<string, unknown> | null;
  promptCache?: Record<string, unknown> | null;
}

export interface StatuslineTtlState {
  state: "none" | "active" | "expired";
  ttlSec: number;
  remainingSec: number | null;
  label: string;
}

export interface StatuslineMetrics {
  mainTurns: number;
  subTurns: number;
  mainHitPct: number | null;
  subHitPct: number | null;
  ttl: StatuslineTtlState;
  sessionLeakUsd: number;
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

export function analyzeTranscriptForStatusline(options?: {
  transcriptPath?: string | null;
  sessionId?: string | null;
  modelId?: string | null;
  promptCache?: Record<string, unknown> | null;
  currentUsage?: Record<string, unknown> | null;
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
  },
): string;

export function classifyExistingStatusline(statusLine: unknown): {
  isOwn: boolean;
  isLegacy: boolean;
};

export function installStatusline(options?: {
  homeDir?: string;
  command?: string;
  binPath?: string;
  nowMs?: number;
}): {
  status: "installed" | "existing_preserved" | "invalid_json";
  isExistingOurs?: boolean;
  isLegacy?: boolean;
  settingsPath: string;
  backupPath: string | null;
  statusLine?: { type: "command"; command: string; padding: number };
  existingStatusLine?: unknown;
  suggestedStatusLine?: { type: "command"; command: string; padding: number };
  error?: string;
};
