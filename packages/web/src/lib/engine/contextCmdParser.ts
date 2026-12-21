import {
  DEFAULT_MODEL_ID,
  DEFAULT_TURNS_PER_DAY,
  calculateMonthlyCost,
} from "./pricing";
import { computeScoreAndGrade, estimatePercentile } from "./scorer";
import type { AuditFinding, AuditReport, TopCulprit } from "./types";

export const SAMPLE_CONTEXT_OUTPUT = `Context Usage
claude-opus-5-5 · 86k/1000k tokens (9%)

Estimated usage by category:
⛁ System prompt: 3.2k tokens (0.3%)
⛁ System tools: 14.8k tokens (1.5%)
⛁ MCP tools: 6.4k tokens (0.6%)
⛁ Custom agents: 1.9k tokens (0.2%)
⛁ Memory files: 4.1k tokens (0.4%)
⛁ Skills: 0.4k tokens (0.0%)
⛁ Messages: 22.6k tokens (2.3%)
⛀ Free space: 914k (91.4%)
⛝ Autocompact buffer: 33.0k tokens (3.3%)

MCP tools:
  └ github (Tool Search deferred): 2.6k tokens
  └ playwright (Tool Search deferred): 2.2k tokens
  └ supabase (Tool Search deferred): 1.6k tokens

Memory files:
  └ CLAUDE.md: 2.9k tokens
  └ MEMORY.md: 1.2k tokens`;

function parseTokenQty(raw: string): number {
  const cleaned = raw.trim().toLowerCase().replace(/,/g, "");
  if (cleaned.endsWith("m")) {
    return Math.round(Number.parseFloat(cleaned.slice(0, -1)) * 1_000_000);
  }
  if (cleaned.endsWith("k")) {
    return Math.round(Number.parseFloat(cleaned.slice(0, -1)) * 1_000);
  }
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/**
 * Parses real Claude Code `/context` or `/context all` terminal output
 * into a Verified Ground-Truth AuditReport (no estimation needed for overhead).
 */
export function parseContextCommandOutput(
  raw: string,
  options: { modelId?: string; turnsPerDay?: number } = {},
): AuditReport | null {
  if (!raw || raw.trim().length < 15) return null;

  const text = raw.replace(/\r\n/g, "\n");
  let detectedWindow = 1_000_000;
  let detectedModel = options.modelId ?? DEFAULT_MODEL_ID;

  // Match header e.g. "claude-opus-5-5 · 86k/1000k tokens" or "200k tokens"
  const headerWin = text.match(/(\d+(?:\.\d+)?[km]?)\s*\/\s*(\d+(?:\.\d+)?[km]?)\s*tokens/i);
  if (headerWin?.[2]) {
    const w = parseTokenQty(headerWin[2]);
    if (w >= 100_000) {
      detectedWindow = w >= 800_000 ? 1_000_000 : 200_000;
    }
  }
  if (!options.modelId) {
    const lower = text.toLowerCase();
    if (lower.includes("opus-5") || lower.includes("opus 5")) {
      detectedModel = "claude-opus-5.5";
    } else if (lower.includes("sonnet-5") || lower.includes("sonnet 5")) {
      detectedModel = "claude-sonnet-5.5";
    } else if (lower.includes("haiku-5") || lower.includes("haiku 5")) {
      detectedModel = "claude-haiku-5.5";
    } else if (lower.includes("opus-4") || lower.includes("opus 4")) {
      detectedModel = "claude-opus-4.6";
    } else if (lower.includes("sonnet-4") || lower.includes("sonnet 4")) {
      detectedModel = "claude-sonnet-4.6";
    }
  }

  const categories = {
    systemPrompt: 0,
    systemTools: 0,
    mcpTools: 0,
    customAgents: 0,
    memoryFiles: 0,
    skills: 0,
  };

  const culprits: TopCulprit[] = [];
  let currentSubSection: "mcp" | "file" | null = null;
  let matchedAnyCategory = false;

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      currentSubSection = null;
      continue;
    }

    if (/^MCP tools\s*:/i.test(trimmed) && !/\btokens\b/i.test(trimmed)) {
      currentSubSection = "mcp";
      continue;
    }
    if (/^(?:Memory files|CLAUDE\.md|Skills)\s*:/i.test(trimmed) && !/\btokens\b/i.test(trimmed)) {
      currentSubSection = "file";
      continue;
    }

    // Sub-item line like "└ github: 2.6k tokens" or "- CLAUDE.md: 2,900 tokens"
    const subMatch = trimmed.match(/^(?:[└├│•*-]+\s*)([^:]+):\s*([\d.,]+[km]?)\s*tokens/i);
    if (subMatch && currentSubSection) {
      const label = subMatch[1].trim();
      const toks = parseTokenQty(subMatch[2]);
      if (toks > 0) {
        culprits.push({
          id: `ctx-sub-${culprits.length}`,
          label,
          kind: currentSubSection,
          tokens: toks,
          sharePct: 0,
          isEstimate: false,
        });
      }
      continue;
    }

    const catMatch = trimmed.match(
      /^(?:[^\wA-Za-z]*\s*)?(System prompt|System tools|MCP tools|Custom agents|Memory files|Skills|Messages|Autocompact buffer)\s*:\s*([\d.,]+[km]?)\s*tokens/i,
    );
    if (!catMatch) continue;

    matchedAnyCategory = true;
    const name = catMatch[1].toLowerCase();
    const toks = parseTokenQty(catMatch[2]);

    if (name === "system prompt") categories.systemPrompt = toks;
    else if (name === "system tools") categories.systemTools = toks;
    else if (name === "mcp tools") categories.mcpTools = toks;
    else if (name === "custom agents") categories.customAgents = toks;
    else if (name === "memory files") categories.memoryFiles = toks;
    else if (name === "skills") categories.skills = toks;
  }

  if (!matchedAnyCategory) return null;

  const instructionTokens =
    categories.memoryFiles + categories.skills + categories.customAgents;
  const mcpTokens = categories.mcpTools;
  const systemBaselineTokens = categories.systemPrompt + categories.systemTools;
  const userTokens = instructionTokens + mcpTokens;
  const startupTokens = userTokens + systemBaselineTokens;

  if (startupTokens <= 0) return null;

  const findings: AuditFinding[] = [];
  if (mcpTokens > 12_000) {
    findings.push({
      ruleId: "MCP_TOKEN_OVERLOAD",
      severity: mcpTokens > 25_000 ? "critical" : "warning",
      titleEn: `Verified /context shows ${mcpTokens.toLocaleString()} tokens in MCP tools`,
      titleKo: `/context 실측 결과 MCP 도구가 ${mcpTokens.toLocaleString()}토큰을 점유 중입니다`,
      detailEn:
        "Even with Tool Search or caching, active MCP definitions consume significant baseline context.",
      detailKo:
        "실측된 MCP 도구 스키마·인덱스가 시작 컨텍스트의 큰 비중을 차지하고 있습니다.",
      recommendationEn:
        "Disable unused MCP servers with `claude mcp disable` or split via --strict-mcp-config.",
      recommendationKo:
        "`claude mcp disable`로 안 쓰는 서버를 끄거나 --strict-mcp-config로 분리하세요.",
      affected: culprits
        .filter((c) => c.kind === "mcp")
        .map((c) => `${c.label} (${c.tokens.toLocaleString()}t)`),
      saveableTokens: Math.round(mcpTokens * 0.65),
    });
  }

  if (categories.memoryFiles > 2_000) {
    findings.push({
      ruleId: "CLAUDE_MD_BLOAT",
      severity: categories.memoryFiles > 4_000 ? "critical" : "warning",
      titleEn: `Verified /context shows ${categories.memoryFiles.toLocaleString()} tokens in Memory / CLAUDE.md files`,
      titleKo: `/context 실측 결과 Memory / CLAUDE.md 파일이 ${categories.memoryFiles.toLocaleString()}토큰입니다`,
      detailEn:
        "Always-loaded CLAUDE.md and MEMORY.md files are repeated on every turn.",
      detailKo:
        "상시 로드되는 CLAUDE.md·MEMORY.md 파일이 매 턴 반복 전송되고 있습니다.",
      recommendationEn:
        "Keep CLAUDE.md under 100 lines and move path-specific rules into .claude/rules/.",
      recommendationKo:
        "CLAUDE.md를 100줄 이하로 줄이고 경로별 규칙은 .claude/rules/로 분리하세요.",
      affected: culprits
        .filter((c) => c.kind === "file")
        .map((c) => `${c.label} (${c.tokens.toLocaleString()}t)`),
      saveableTokens: Math.max(0, categories.memoryFiles - 1_000),
    });
  }

  const { healthScore, grade, gradeCapReasonEn, gradeCapReasonKo } =
    computeScoreAndGrade({ userTokens, findings });

  const turnsPerDay = options.turnsPerDay ?? DEFAULT_TURNS_PER_DAY;
  const costEstimate = calculateMonthlyCost(
    startupTokens,
    turnsPerDay,
    detectedModel,
    22,
    detectedWindow,
  );

  // Build top culprits list from parsed categories + sub-items
  const categoryCulprits: TopCulprit[] = [
    ...(categories.systemTools > 0
      ? [
          {
            id: "ctx-system-tools",
            label: "System tools (built-in)",
            kind: "baseline" as const,
            tokens: categories.systemTools,
            sharePct: Number(
              ((categories.systemTools / startupTokens) * 100).toFixed(1),
            ),
            isEstimate: false,
          },
        ]
      : []),
    ...(categories.systemPrompt > 0
      ? [
          {
            id: "ctx-system-prompt",
            label: "System prompt",
            kind: "baseline" as const,
            tokens: categories.systemPrompt,
            sharePct: Number(
              ((categories.systemPrompt / startupTokens) * 100).toFixed(1),
            ),
            isEstimate: false,
          },
        ]
      : []),
  ];

  // If no sub-items were present for MCP or memory, add category rows directly
  if (!culprits.some((c) => c.kind === "mcp") && mcpTokens > 0) {
    categoryCulprits.push({
      id: "ctx-mcp-tools",
      label: "MCP tools (total)",
      kind: "mcp",
      tokens: mcpTokens,
      sharePct: Number(((mcpTokens / startupTokens) * 100).toFixed(1)),
      isEstimate: false,
    });
  }
  if (!culprits.some((c) => c.kind === "file") && instructionTokens > 0) {
    categoryCulprits.push({
      id: "ctx-memory-skills",
      label: "Memory files & Skills",
      kind: "file",
      tokens: instructionTokens,
      sharePct: Number(((instructionTokens / startupTokens) * 100).toFixed(1)),
      isEstimate: false,
    });
  }

  const allCulprits = [
    ...culprits.map((c) => ({
      ...c,
      sharePct: Number(((c.tokens / startupTokens) * 100).toFixed(1)),
    })),
    ...categoryCulprits,
  ].sort((a, b) => b.tokens - a.tokens);

  return {
    id: `ctx-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    source: "context_cmd",
    targetAgent: text.toLowerCase().includes("tool search")
      ? "claude-code-tool-search"
      : "claude-code-legacy",
    isVerifiedGroundTruth: true,
    includeSystemBaseline: systemBaselineTokens > 0,
    systemBaselineTokens,
    instructionTokens,
    onDemandTokens: 0,
    mcpTokens,
    mcpFullSchemaTokens: mcpTokens,
    mcpTokenRange: [mcpTokens, mcpTokens],
    startupTokens,
    contextWindowTokens: detectedWindow,
    contextWindowPct: costEstimate.contextWindowPct,
    rotWindowPct: costEstimate.rotWindowPct,
    healthScore,
    grade,
    gradeCapReasonEn,
    gradeCapReasonKo,
    percentileLighterThan: estimatePercentile(startupTokens),
    unresolvedImports: [],
    files: [],
    mcpServers: [],
    secrets: [],
    findings,
    topCulprits: allCulprits,
    costEstimate,
    warnings: [],
  };
}
