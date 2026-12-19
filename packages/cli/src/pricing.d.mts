export const ANTHROPIC_PRICING_SOURCE_URL: string;
export const PROMPT_CACHING_SOURCE_URL: string;
export const OPENAI_PRICING_SOURCE_URL: string;
export const OPENAI_CACHING_SOURCE_URL: string;
export const GEMINI_PRICING_SOURCE_URL: string;
export const GEMINI_CACHING_SOURCE_URL: string;
export const XAI_PRICING_SOURCE_URL: string;
export const CACHE_WRITE_5M_MULT: number;
export const CACHE_WRITE_1H_MULT: number;
export const OPENAI_CACHE_WRITE_30M_MULT: number;
export const OPENAI_CACHE_WRITE_12H_MULT: number;
export const GEMINI_4_CACHE_WRITE_MULT: number;
export const GEMINI_4_WRITE_SURCHARGE_START_MS: number;

export type WriteSurchargeMode = "surcharge" | "none" | "unknown";
export type CacheTtlMode = "guaranteed" | "best-effort" | "unknown";

export interface ProviderBillingProfile {
  provider: string;
  writeSurchargeMode: WriteSurchargeMode;
  cacheTtlMode: CacheTtlMode;
  defaultWriteMult: number | null;
  longWriteMult: number | null;
  defaultTtlLabel: string | null;
  longTtlLabel: string | null;
  sourceUrl: string | null;
  noteKo: string;
  noteEn: string;
}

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

export function normalizeProviderName(
  provider?: string,
  modelName?: string,
): string;

export function resolveProviderBillingProfile(
  provider?: string,
  modelName?: string,
  options?: { nowMs?: number },
): ProviderBillingProfile;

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

export function computeMissedSavingsUsd(
  missedTokens: number,
  rate: CliModelRate,
): number | null;

export function computeLayerWriteSurchargeUsd(
  turn: {
    cacheWrite?: number;
    cacheCreationTokens?: number;
    eph5m?: number;
    eph1h?: number;
    cacheWriteTtl?: string | null;
  },
  rate: CliModelRate,
  billing: ProviderBillingProfile,
): { status: "surcharge" | "na" | "unknown"; usd: number | null };
