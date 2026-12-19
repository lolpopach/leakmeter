import type { ConfigFileInput, SessionCacheTelemetry } from "./types";

export interface DemoPreset {
  id: "bloated" | "vibe-coder" | "slim" | "cache-xray-demo";
  labelEn: string;
  labelKo: string;
  summaryEn: string;
  summaryKo: string;
  files: ConfigFileInput[];
  sessionTelemetry?: SessionCacheTelemetry;
}

const BLOATED_MEMORY_LINES = [
  "# Project Memory",
  "updated: 2026-12-18",
  "",
  ...Array.from(
    { length: 215 },
    (_, i) =>
      `- Note ${i + 1}: remembered historical context for module-${(i % 9) + 1} across previous refactors and CI runs.`,
  ),
].join("\n");

export const DEMO_PRESETS: DemoPreset[] = [
  {
    id: "bloated",
    labelEn: "Bloated Power-User Setup",
    labelKo: "과비대 파워유저 설정",
    summaryEn: "8 MCPs + bloated CLAUDE.md + 218-line MEMORY.md + SKILL.md",
    summaryKo: "MCP 8개 + 비대 CLAUDE.md + 218줄 MEMORY.md + SKILL.md",
    files: [
      {
        name: ".mcp.json",
        source: "preset",
        content: JSON.stringify(
          {
            mcpServers: {
              github: {
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-github"],
                env: {
                  GITHUB_PERSONAL_ACCESS_TOKEN:
                    "ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ",
                },
              },
              playwright: {
                command: "npx",
                args: ["@playwright/mcp@latest"],
              },
              supabase: {
                command: "npx",
                args: ["-y", "@supabase/mcp-server-supabase@latest"],
              },
              notion: {
                command: "npx",
                args: ["-y", "@notionhq/notion-mcp-server"],
              },
              stripe: {
                command: "npx",
                args: ["-y", "@stripe/mcp"],
              },
              linear: {
                command: "npx",
                args: ["-y", "linear-mcp-server"],
              },
              slack: {
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-slack"],
              },
              filesystem: {
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
              },
            },
          },
          null,
          2,
        ),
      },
      {
        name: "CLAUDE.md",
        source: "preset",
        content: `# Engineering Operating Manual
updated: 2026-12-18

## Core Commands & Stack
- Always run TypeScript checks with \`npm run typecheck\` before declaring a task complete.
- Never commit API secrets or database credentials directly into source control.
- Use Tailwind CSS v4 utilities and avoid duplicating logic across shared components.
- Always run TypeScript checks with \`npm run typecheck\` before declaring a task complete.
- Never commit API secrets or database credentials directly into source control.

## API Route Pattern & Auth Boilerplate
Use this exact boilerplate whenever writing an endpoint:

\`\`\`typescript
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );
  const body = await req.json();
  if (!body || typeof body.projectId !== "string") {
    return NextResponse.json({ error: "Invalid projectId" }, { status: 400 });
  }
  const { data, error } = await supabase
    .from("projects")
    .select("*")
    .eq("id", body.projectId)
    .single();
  if (error || !data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, project: data });
}
\`\`\`

## Session Changelog & Progress History
- 2026-10-14: Migrated legacy Express server to Next.js App Router and tested staging deployment.
- 2026-10-19: Fixed Safari hydration mismatch on dashboard drawer and updated modal spacing.
- 2026-10-28: Added Stripe webhook signature verification and retried failed invoice sync jobs.
- 2026-11-04: Refactored database pooling settings for Cloudflare Workers compatibility.
- 2026-11-12: Tuned Supabase RLS policies on team_members and audited public storage buckets.
- 2026-11-23: Replaced polling loop with exponential backoff and added unit test coverage.
- 2026-12-03: Upgraded Playwright version and fixed flaky CI viewport screenshot assertions.
- 2026-12-11: Added Korean localization strings for onboarding cards and settings modal.
- 2026-12-16: Cleaned up legacy migration scripts and pinned exact Node engine version in CI.

## Deployment Checklist & Notes
- Verify Wrangler KV bindings in staging before deploying production workers.
- Verify Wrangler KV bindings in staging before deploying production workers.
- Confirm preview screenshots look aligned on 1280px and 390px viewports.
- Confirm no raw stack traces are returned to public HTTP error responses.
- Keep component props typed strictly without resorting to explicit \`any\` assertions.
`,
      },
      {
        name: "MEMORY.md",
        source: "preset",
        content: BLOATED_MEMORY_LINES,
      },
      {
        name: ".claude/skills/deploy/SKILL.md",
        source: "preset",
        content: `---
name: deploy-worker
description: Build static assets and deploy Cloudflare Worker safely. Use when user asks to deploy or preview.
---
# Deployment Procedure
${Array.from({ length: 45 }, (_, i) => `- Step ${i + 1}: verify staging bindings, check KV namespaces, and confirm asset upload parity.`).join("\n")}
`,
      },
      {
        name: "AGENTS.md",
        source: "preset",
        content: `# Agent Guidelines
- Always run TypeScript checks with \`npm run typecheck\` before declaring a task complete.
- Never commit API secrets or database credentials directly into source control.
- Keep component props typed strictly without resorting to explicit \`any\` assertions.
`,
      },
    ],
  },
  {
    id: "vibe-coder",
    labelEn: "Average Vibe-Coder Stack",
    labelKo: "평균 바이브 코더 설정",
    summaryEn: "Playwright + Supabase + Context7 + scoped .mdc rule",
    summaryKo: "Playwright + Supabase + Context7 + 경로별 .mdc 규칙",
    files: [
      {
        name: ".mcp.json",
        source: "preset",
        content: JSON.stringify(
          {
            mcpServers: {
              playwright: {
                command: "npx",
                args: ["@playwright/mcp"],
              },
              supabase: {
                command: "npx",
                args: ["@supabase/mcp-server-supabase"],
              },
              context7: {
                command: "npx",
                args: ["-y", "@upstash/context7-mcp"],
              },
              "brave-search": {
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-brave-search"],
              },
            },
          },
          null,
          2,
        ),
      },
      {
        name: "CLAUDE.md",
        source: "preset",
        content: `# Vibe App Rules
- Stack: Next.js + Tailwind + Supabase.
- Run \`npm run build\` after UI changes.
- Always check mobile responsiveness at 390px width.
- Never disable RLS on production tables.
`,
      },
      {
        name: ".cursor/rules/frontend.mdc",
        source: "preset",
        content: `---
description: Frontend UI rules
globs: src/components/**/*.tsx
alwaysApply: false
---
# UI Conventions
- Prefer clean light surfaces with 8px spacing multiples.
- Keep numbers formatted with tabular-nums for alignment.
- Avoid creating unnecessary wrapper components unless reused twice.
`,
      },
    ],
  },
  {
    id: "slim",
    labelEn: "Lean Dieted Setup",
    labelKo: "다이어트 완료 슬림 설정",
    summaryEn: "Context7 MCP + <60-line modular CLAUDE.md + .claude/rules",
    summaryKo: "Context7 MCP + 60줄 이하 모듈형 CLAUDE.md + .claude/rules",
    files: [
      {
        name: ".mcp.json",
        source: "preset",
        content: JSON.stringify(
          {
            mcpServers: {
              context7: {
                command: "npx",
                args: ["-y", "@upstash/context7-mcp"],
              },
            },
          },
          null,
          2,
        ),
      },
      {
        name: "CLAUDE.md",
        source: "preset",
        content: `# Project Contract

- Stack: Next.js static export + Cloudflare Workers + TypeScript.
- Verify every change: \`npm test && npm run typecheck && npm run build\`.
- Security: validate every input boundary and never ship secrets in client bundles.

## On-Demand Context
- Architecture & schema → \`@docs/architecture.md\`
- Deployment & KV setup → \`@docs/deploy.md\`
`,
      },
      {
        name: ".claude/rules/worker.md",
        source: "preset",
        content: `---
paths: worker/**/*.ts
---
# Edge Worker Rules
- Validate JSON bodies and return explicit 400/405 responses.
`,
      },
    ],
  },
];

export const FEATURED_XRAY_PRESET: DemoPreset = {
  id: "cache-xray-demo",
  labelEn: "Launch 7-Day Cache-Leak X-Ray Demo (Sample)",
  labelKo: "7일 캐시 누수 X-Ray 데모 바로 체험 (샘플 데이터)",
  summaryEn:
    "Demo: Main 94.2% vs Subagent 38.4% hit (excl. Turn 1, n=42/12ch) · 38 mid-session cache busts · $42.80 avoidable surcharge",
  summaryKo:
    "데모: 메인 94.2% vs 서브 38.4% 적중 (첫 턴 제외, n=42/12체인) · 중도 캐시 붕괴 38회 · 절감 가능 추가 지출 $42.80",
  files: [
    ...DEMO_PRESETS[0].files,
    {
      name: ".cursor/rules/core.mdc",
      source: "preset",
      content: `---
description: Frontend and package manager rules
alwaysApply: true
---
- Always use pnpm test before commits.
- Prefer dark mode by default across dashboards.
`,
    },
  ],
  sessionTelemetry: {
    days: 7,
    isDemoSample: true,
    filesScanned: 48,
    totalBytesScanned: 142_600_000,
    parseDurationMs: 680,
    sessionsCount: 74,
    turnsCount: 1_840,
    mainTurns: 1_786,
    subagentTurns: 54,
    mainWarmTurns: 1_712,
    subagentWarmTurns: 42,
    mainChainsCount: 74,
    subagentChainsCount: 12,
    singleTurnMainChains: 0,
    singleTurnSubagentChains: 2,
    inputTokens: 4_820,
    outputTokens: 1_042_000,
    cacheReadTokens: 289_400_000,
    cacheCreationTokens: 12_100_000,
    ephemeral5mTokens: 980_000,
    ephemeral1hTokens: 11_120_000,
    cacheHitRatePct: 96.0,
    mainCacheHitRatePct: 94.2,
    subagentCacheHitRatePct: 38.4,
    mainCacheHitRateInclColdPct: 92.8,
    subagentCacheHitRateInclColdPct: 26.5,
    mainColdStartWriteTokens: 3_180_000,
    subagentColdStartWriteTokens: 440_000,
    estimatedActualCostUsd: 164.2,
    estimatedCacheMissExtraUsd: 42.8,
    coldStartWriteTokens: 3_620_000,
    coldStartExtraUsd: 21.4,
    incrementalWriteTokens: 2_980_000,
    incrementalExtraUsd: 18.6,
    cacheBustWriteTokens: 5_500_000,
    cacheBustEvents: 38,
    avoidableBustExtraUsd: 42.8,
    totalCacheWriteSurchargeUsd: 82.8,
    bustByReason: {
      ttlExpiry: { events: 29, tokens: 4_320_000, extraUsd: 33.6 },
      prefixMutation: { events: 7, tokens: 910_000, extraUsd: 7.1 },
      modelSwitch: { events: 2, tokens: 270_000, extraUsd: 2.1 },
    },
    dailyTrend: [
      { date: "2026-12-12", turns: 165, cacheHitRatePct: 94.8, bustEvents: 4, actualCostUsd: 15.1, bustExtraUsd: 4.9 },
      { date: "2026-12-13", turns: 342, cacheHitRatePct: 96.9, bustEvents: 8, actualCostUsd: 31.4, bustExtraUsd: 9.2 },
      { date: "2026-12-14", turns: 410, cacheHitRatePct: 97.1, bustEvents: 9, actualCostUsd: 36.8, bustExtraUsd: 10.4 },
      { date: "2026-12-15", turns: 295, cacheHitRatePct: 95.3, bustEvents: 6, actualCostUsd: 27.9, bustExtraUsd: 6.8 },
      { date: "2026-12-16", turns: 280, cacheHitRatePct: 94.2, bustEvents: 7, actualCostUsd: 26.5, bustExtraUsd: 7.9 },
      { date: "2026-12-17", turns: 218, cacheHitRatePct: 96.4, bustEvents: 3, actualCostUsd: 16.9, bustExtraUsd: 2.6 },
      { date: "2026-12-18", turns: 130, cacheHitRatePct: 97.5, bustEvents: 1, actualCostUsd: 9.6, bustExtraUsd: 1.0 },
    ],
    modelBreakdown: [
      { model: "Claude Opus 5.5", turns: 1_490, cacheHitRatePct: 96.8, estimatedCostUsd: 147.8, sharePct: 90.0 },
      { model: "Claude Sonnet 5.5", turns: 296, cacheHitRatePct: 81.4, estimatedCostUsd: 16.1, sharePct: 9.8 },
      { model: "Claude Haiku 5.5", turns: 54, cacheHitRatePct: 38.4, estimatedCostUsd: 0.3, sharePct: 0.2 },
    ],
    worstSessions: [
      {
        label: "Session #1",
        isSidechain: false,
        turns: 312,
        cacheHitRatePct: 92.4,
        bustEvents: 14,
        bustWriteTokens: 1_940_000,
        avoidableBustExtraUsd: 15.1,
        dominantReason: "ttl_expiry",
      },
      {
        label: "Session #2",
        isSidechain: false,
        turns: 188,
        cacheHitRatePct: 91.1,
        bustEvents: 9,
        bustWriteTokens: 1_260_000,
        avoidableBustExtraUsd: 9.8,
        dominantReason: "prefix_mutation",
      },
      {
        label: "Session #3",
        isSidechain: false,
        turns: 245,
        cacheHitRatePct: 95.6,
        bustEvents: 8,
        bustWriteTokens: 1_180_000,
        avoidableBustExtraUsd: 9.2,
        dominantReason: "ttl_expiry",
      },
      {
        label: "Session #4 (Subagent)",
        isSidechain: true,
        turns: 34,
        cacheHitRatePct: 19.5,
        bustEvents: 4,
        bustWriteTokens: 610_000,
        avoidableBustExtraUsd: 4.8,
        dominantReason: "subagent_cold",
      },
      {
        label: "Session #5",
        isSidechain: false,
        turns: 120,
        cacheHitRatePct: 94.9,
        bustEvents: 3,
        bustWriteTokens: 510_000,
        avoidableBustExtraUsd: 3.9,
        dominantReason: "model_switch",
      },
    ],
    prescriptions: [
      {
        id: "ttl-idle-gaps",
        severity: "critical",
        titleEn: "Start a fresh /clear after >5m/1h idle breaks (29 TTL expirations)",
        titleKo: "장시간 유휴 후 이어달리기 대신 /clear 시작 (TTL 만료 29회)",
        detailEn:
          "Resuming multi-hundred-turn threads after cache expiration forces 1.25x–2.0x prefix rewrites. Summarize and run /clear between major phases.",
        detailKo:
          "캐시 TTL 만료 후 대형 스레드를 그대로 이어가면 전체 프리픽스를 1.25배~2배 단가로 다시 씁니다. 단계 전환 시 /clear로 새 세션을 여세요.",
        impactUsd: 33.6,
      },
      {
        id: "stabilize-prefix",
        severity: "warning",
        titleEn: "Freeze static CLAUDE.md prefix (7 mid-session prefix mutations)",
        titleKo: "CLAUDE.md 상단 프리픽스 고정 (중도 캐시 붕괴 7회)",
        detailEn:
          "Move changing dates and session logs out of CLAUDE.md into docs/CHANGELOG.md and pin MCP configs with --strict-mcp-config.",
        detailKo:
          "변동 날짜와 변경 로그를 docs/CHANGELOG.md로 분리하고 --strict-mcp-config로 도구 스키마 변경을 차단하세요.",
        impactUsd: 7.1,
      },
      {
        id: "subagent-ttl-gap",
        severity: "warning",
        titleEn: "Shrink startup tax before spawning subagents (94.2% main vs 38.4% sub, excl. Turn 1)",
        titleKo: "서브에이전트 호출 전 시작 컨텍스트 축소 (메인 94.2% vs 서브 38.4%, 첫 턴 제외)",
        detailEn:
          "Short-lived 5m-TTL subagents absorb cold cache-write overhead across every always-on MCP server and rule file.",
        detailKo:
          "수명이 짧은 서브에이전트는 상시 로드된 CLAUDE.md·MCP 스키마 전체를 매번 새로 쓰므로 시작 토큰 다이어트가 직접 비용 절감으로 이어집니다.",
        impactUsd: 4.8,
      },
    ],
    subscriberSummary: {
      hasRateLimits: true,
      observedMissLimitDeltaPct: 14,
      observedMissIntervals: 6,
      missCauses: {
        toolsChanged: 5,
        systemPromptChanged: 2,
        ttlExpired: 29,
        serverSide: 2,
      },
      topPrescriptionEn:
        "Run /compact before breaks · keep MCP tools fixed mid-session",
      topPrescriptionKo:
        "자리 비우기 전 /compact · 세션 중 MCP 연결 변경 피하기",
    },
  },
};
