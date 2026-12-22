export interface Lever {
  id: string;
  optional?: boolean;
  savedPct: number;
  window?: number;
  blocker?: string | null;
  [key: string]: unknown;
}
export interface Advice {
  status: "ok" | "not_enough_data";
  days: number;
  requests: number;
  sessions: number;
  startupTokens: number;
  agents: Array<{ agent: string; requests: number; sharePct: number }>;
  tooFew: Array<{ agent: string; requests: number }>;
  unpriced: number;
  levers: Lever[];
  /** Share of the whole cost, largest first; missing without enough data. */
  waste?: Array<{ reason: "break" | "model" | "changed"; times: number; pct: number }>;
  hidden?: string[];
  combinedPct?: number;
  highEffortSharePct?: number;
  beforeAfter?: {
    since: string;
    before: { requests: number; medianContext: number; usdPerRequest: number };
    after: { requests: number; medianContext: number; usdPerRequest: number };
    costChangePct: number | null;
  } | null;
}
export function prepareHistory(raw: Record<string, unknown>): Record<string, unknown> & { advisorUsd: number };
export function replay(history: Record<string, unknown>, options?: Record<string, unknown>): number;
export function autoCompactState(homeDir: string, env?: Record<string, string | undefined>): { current: number; blocker: string | null };
export function rankLevers(raw: Record<string, unknown>, options?: Record<string, unknown>): Advice;
export function readHidden(homeDir?: string): string[];
export function hideAdvice(names: string, homeDir?: string): void;
export function adviseFromLogs(options?: Record<string, unknown>): Advice;
export function compareWindowChange(turns: unknown[], homeDir: string, nowMs?: number): Advice["beforeAfter"];
export function formatAdvice(advice: Advice, options?: { lang?: "ko" | "en"; color?: boolean; max?: number }): string;
