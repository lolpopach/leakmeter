import type { CostEstimate, ModelPricing, TargetAgentId } from "./types";

export const CONTEXT_WINDOW_200K = 200_000;
export const CONTEXT_WINDOW_1M = 1_000_000;
export const CONTEXT_WINDOW_BASELINE = CONTEXT_WINDOW_1M;
export const SYSTEM_BASELINE_TOKENS = 3_500;
export const DEFAULT_TURNS_PER_DAY = 80;
export const DEFAULT_MODEL_ID = "claude-sonnet-5.5";
export const DEFAULT_TARGET_AGENT: TargetAgentId = "claude-code-tool-search";

export interface TargetAgentProfile {
  id: TargetAgentId;
  labelEn: string;
  labelKo: string;
  shortLabel: string;
  mcpStartupMultiplier: number;
  defaultWindowTokens: 200_000 | 1_000_000;
  descriptionEn: string;
  descriptionKo: string;
}

export const TARGET_AGENTS: TargetAgentProfile[] = [
  {
    id: "claude-code-tool-search",
    labelEn: "Claude Code (Tool Search ON · Dec 2026 default)",
    labelKo: "Claude Code (Tool Search ON · 2026.12 기본값)",
    shortLabel: "Claude Code (Tool Search ON)",
    mcpStartupMultiplier: 0.15,
    defaultWindowTokens: 1_000_000,
    descriptionEn:
      "Defers ~85% of MCP tool schemas via Tool Search; SKILL.md loads frontmatter only at startup.",
    descriptionKo:
      "Tool Search가 MCP 스키마 ~85%를 지연 로드하며, SKILL.md는 프론트매터만 시작 시 로드합니다.",
  },
  {
    id: "claude-code-legacy",
    labelEn: "Claude Code (Tool Search OFF)",
    labelKo: "Claude Code (Tool Search OFF)",
    shortLabel: "Claude Code (Tool Search OFF)",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 1_000_000,
    descriptionEn:
      "Pre-loads 100% of active MCP schemas at session startup.",
    descriptionKo:
      "연결된 MCP 도구 스키마 100%를 세션 시작과 동시에 컨텍스트에 주입합니다.",
  },
  {
    id: "cursor",
    labelEn: "Cursor (.mdc + Full MCP)",
    labelKo: "Cursor (.mdc + 풀 MCP 스키마)",
    shortLabel: "Cursor",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200_000,
    descriptionEn:
      "Loads alwaysApply .mdc rules + full active MCP schemas; glob rules load on file match.",
    descriptionKo:
      "alwaysApply .mdc 규칙과 활성 MCP 전체 스키마를 시작 시 로드합니다.",
  },
  {
    id: "codex",
    labelEn: "Codex CLI (AGENTS.md + MCP)",
    labelKo: "Codex CLI (AGENTS.md + MCP)",
    shortLabel: "Codex CLI",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200_000,
    descriptionEn:
      "Loads AGENTS.md hierarchy and configured MCP tool definitions.",
    descriptionKo:
      "AGENTS.md 계층 문서와 설정된 MCP 도구 정의를 시작 시 로드합니다.",
  },
  {
    id: "claude-desktop",
    labelEn: "Claude Desktop (Full MCP Connectors)",
    labelKo: "Claude Desktop (풀 MCP 커넥터)",
    shortLabel: "Claude Desktop",
    mcpStartupMultiplier: 1.0,
    defaultWindowTokens: 200_000,
    descriptionEn:
      "Loads full JSON schemas for every connected desktop MCP server.",
    descriptionKo:
      "연결된 모든 데스크탑 MCP 서버의 전체 스키마를 시작 시 로드합니다.",
  },
];

export function getTargetAgent(agentId?: TargetAgentId): TargetAgentProfile {
  return (
    TARGET_AGENTS.find((a) => a.id === agentId) ?? TARGET_AGENTS[0]
  );
}

/**
 * Official Anthropic API pricing & prompt caching source URLs (verified live 2026-12-18):
 * - https://platform.claude.com/docs/en/about-claude/pricing (canonical for https://docs.claude.com/en/docs/about-claude/pricing)
 * - https://www.anthropic.com/pricing (consumer Free $0 / Pro $17-$20 / Max $100 / Ultra $200; links to Platform Docs for API per-MTok rates)
 * - https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 *
 * Verified Anthropic cache write multipliers (all Claude models):
 * - 5-minute TTL cache write: 1.25x base input price
 * - 1-hour TTL cache write: 2.0x base input price
 * Verified Anthropic cache read (hit & refresh) multipliers:
 * - 0.05x: Claude Opus 5.5 ($0.20/MTok), Claude Sonnet 5.5 ($0.10/MTok) only
 * - 0.025x: Claude Fable 5.2/5.1, Claude Mythos 5.2/5.1
 * - 0.10x: All other Anthropic Claude models (including Haiku 5.5, Opus 5, Sonnet 5, 4.x)
 */
export const ANTHROPIC_PRICING_SOURCE_URL =
  "https://platform.claude.com/docs/en/about-claude/pricing";
export const PROMPT_CACHING_SOURCE_URL =
  "https://platform.claude.com/docs/en/build-with-claude/prompt-caching";
export const CACHE_WRITE_5M_MULTIPLIER = 1.25;
export const CACHE_WRITE_1H_MULTIPLIER = 2.0;

export const MODEL_PRICINGS: ModelPricing[] = [
  {
    id: "claude-sonnet-5.5",
    label: "Claude Sonnet 5.5 (1M · $2/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 2.0,
    cachedReadMultiplier: 0.05,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-opus-5.5",
    label: "Claude Opus 5.5 (1M · $4/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 4.0,
    cachedReadMultiplier: 0.05,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-haiku-5.5",
    label: "Claude Haiku 5.5 ($0.10/M ≤100K → $0.50/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 0.1,
    longContextThresholdTokens: 100_000,
    longContextInputPerMillionUsd: 0.5,
    // Official pricing footnote 2: Haiku 5.5 uses standard 0.10x ($0.01/M <=100K, $0.05/M >100K), NOT 0.05x.
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 100_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-opus-5",
    label: "Claude Opus 5 (1M · $5/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 5.0,
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5 (1M · $2/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 2.0,
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-opus-4.6",
    label: "Claude Opus 4.6 (1M · $5/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 5.0,
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-sonnet-4.6",
    label: "Claude Sonnet 4.6 (1M · $3/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 3.0,
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    id: "claude-haiku-4.5",
    label: "Claude Haiku 4.5 ($1/M)",
    provider: "Anthropic",
    inputPerMillionUsd: 1.0,
    cachedReadMultiplier: 0.1,
    cacheWriteMultiplier: CACHE_WRITE_5M_MULTIPLIER,
    contextWindowTokens: 200_000,
    rotThresholdTokens: 120_000,
    verified: true,
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
  },
  {
    // 미확인: Anthropic 공식 문서 범위 외 · OpenAI Codex / GPT-5 클래스 일반 추정치 (미확인)
    id: "gpt-5-codex",
    label: "Codex / GPT-5 class ($2.50/M · 미확인)",
    provider: "OpenAI",
    inputPerMillionUsd: 2.5,
    cachedReadMultiplier: 0.25,
    cacheWriteMultiplier: 1.0,
    contextWindowTokens: 400_000,
    rotThresholdTokens: 160_000,
    verified: false,
    sourceUrl: null,
  },
  {
    // 미확인: Anthropic 공식 문서 범위 외 · Gemini Pro 클래스 일반 추정치 (미확인)
    id: "gemini-pro",
    label: "Gemini Pro (1M · $1.25/M · 미확인)",
    provider: "Google",
    inputPerMillionUsd: 1.25,
    cachedReadMultiplier: 0.25,
    cacheWriteMultiplier: 1.0,
    contextWindowTokens: 1_000_000,
    rotThresholdTokens: 180_000,
    verified: false,
    sourceUrl: null,
  },
];

export function getModelPricing(modelId: string): ModelPricing {
  return MODEL_PRICINGS.find((m) => m.id === modelId) ?? MODEL_PRICINGS[0];
}

export function calculateMonthlyCost(
  tokens: number,
  turnsPerDay: number,
  modelId: string,
  workingDaysPerMonth = 22,
  windowOverride?: number,
): CostEstimate {
  const pricing = getModelPricing(modelId);
  const clampedTurns = Math.max(1, Math.min(500, Math.round(turnsPerDay)));
  const monthlyTurns = clampedTurns * workingDaysPerMonth;
  const totalTokensMillions = (tokens * monthlyTurns) / 1_000_000;

  const haikuCliffTriggered = Boolean(
    pricing.longContextThresholdTokens &&
      pricing.longContextInputPerMillionUsd &&
      tokens > pricing.longContextThresholdTokens,
  );
  const effectiveBaseRate =
    haikuCliffTriggered && pricing.longContextInputPerMillionUsd
      ? pricing.longContextInputPerMillionUsd
      : pricing.inputPerMillionUsd;

  const uncachedMonthlyUsd = Number(
    (totalTokensMillions * effectiveBaseRate).toFixed(2),
  );

  // Healthy session: ~85% cache reads (0.05x) + ~15% cache writes (1.25x)
  const healthyMultiplier =
    0.85 * pricing.cachedReadMultiplier + 0.15 * pricing.cacheWriteMultiplier;
  const cachedMonthlyUsd = Number(
    (uncachedMonthlyUsd * healthyMultiplier).toFixed(2),
  );

  // Subagent 5-min TTL / unstable prefix: ~60% turns force cache re-writes (1.25x)
  const subagentMissMultiplier =
    0.4 * pricing.cachedReadMultiplier + 0.6 * pricing.cacheWriteMultiplier;
  const subagentCacheMissMonthlyUsd = Number(
    (uncachedMonthlyUsd * subagentMissMultiplier).toFixed(2),
  );

  const contextWindowTokens = windowOverride ?? pricing.contextWindowTokens;
  const contextWindowPct = Number(
    Math.min(100, (tokens / contextWindowTokens) * 100).toFixed(1),
  );
  const rotWindowPct = Number(
    Math.min(100, (tokens / pricing.rotThresholdTokens) * 100).toFixed(1),
  );

  return {
    modelId: pricing.id,
    turnsPerDay: clampedTurns,
    workingDaysPerMonth,
    uncachedMonthlyUsd,
    cachedMonthlyUsd,
    subagentCacheMissMonthlyUsd,
    contextWindowTokens,
    contextWindowPct,
    rotWindowPct,
    haikuCliffTriggered,
  };
}
