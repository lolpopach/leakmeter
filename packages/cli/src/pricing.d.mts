export const ANTHROPIC_PRICING_SOURCE_URL: string;
export const PROMPT_CACHING_SOURCE_URL: string;
export const CACHE_WRITE_5M_MULT: number;
export const CACHE_WRITE_1H_MULT: number;

export interface CliModelRate {
  label: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadMult: number;
  verified: boolean;
  sourceUrl: string | null;
}

export interface TurnUsageInput {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  eph5m: number;
  eph1h: number;
}

export function resolveModelRate(
  modelName: string,
  totalTurnInputTokens?: number,
): CliModelRate;

export function computeTurnActualCostUsd(
  t: TurnUsageInput,
  rate: CliModelRate,
): number;

export function computeCacheWriteSurchargeUsd(
  t: TurnUsageInput,
  rate: CliModelRate,
): number;
