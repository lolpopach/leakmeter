import { parseConfigFiles } from "./parser";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_TARGET_AGENT,
  DEFAULT_TURNS_PER_DAY,
  SYSTEM_BASELINE_TOKENS,
  calculateMonthlyCost,
  getModelPricing,
  getTargetAgent,
} from "./pricing";
import { evaluateAuditRules } from "./rules";
import type {
  AuditFinding,
  AuditReport,
  ConfigFileInput,
  Grade,
  TargetAgentId,
  TopCulprit,
} from "./types";

const GRADE_ORDER: Grade[] = ["S", "A", "B", "C", "D", "F"];

export function computeScoreAndGrade(params: {
  userTokens: number;
  findings: AuditFinding[];
}): {
  healthScore: number;
  grade: Grade;
  gradeCapReasonEn?: string;
  gradeCapReasonKo?: string;
} {
  const { userTokens, findings } = params;

  let baseScore: number;
  if (userTokens <= 2_500) {
    baseScore = 98 - Math.round((userTokens / 2_500) * 4);
  } else if (userTokens <= 6_500) {
    baseScore = 93 - Math.round(((userTokens - 2_500) / 4_000) * 11);
  } else if (userTokens <= 14_000) {
    baseScore = 81 - Math.round(((userTokens - 6_500) / 7_500) * 14);
  } else if (userTokens <= 24_000) {
    baseScore = 66 - Math.round(((userTokens - 14_000) / 10_000) * 17);
  } else if (userTokens <= 38_000) {
    baseScore = 48 - Math.round(((userTokens - 24_000) / 14_000) * 18);
  } else {
    baseScore = Math.max(
      5,
      29 - Math.round(((userTokens - 38_000) / 25_000) * 24),
    );
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const hasSecret = findings.some((f) => f.ruleId === "SECRET_EXPOSURE_RISK");

  const penalty = criticals * 6 + warnings * 2 + (hasSecret ? 12 : 0);
  const healthScore = Math.max(0, Math.min(100, baseScore - penalty));

  let grade: Grade;
  if (userTokens <= 2_500 && criticals === 0 && warnings === 0) {
    grade = "S";
  } else if (userTokens <= 6_500 && criticals === 0) {
    grade = "A";
  } else if (userTokens <= 14_000 && criticals <= 1) {
    grade = "B";
  } else if (userTokens <= 24_000) {
    grade = "C";
  } else if (userTokens <= 38_000) {
    grade = "D";
  } else {
    grade = "F";
  }

  let gradeCapReasonEn: string | undefined;
  let gradeCapReasonKo: string | undefined;

  if (criticals >= 3 && GRADE_ORDER.indexOf(grade) < GRADE_ORDER.indexOf("D")) {
    grade = "D";
    gradeCapReasonEn = `Capped at D due to ${criticals} critical diagnostics`;
    gradeCapReasonKo = `심각 진단 ${criticals}건으로 인해 최대 D등급으로 제한됨`;
  }
  if (hasSecret && GRADE_ORDER.indexOf(grade) < GRADE_ORDER.indexOf("C")) {
    grade = "C";
    gradeCapReasonEn = "Capped at C until detected secret is rotated/removed";
    gradeCapReasonKo = "비밀키 의심 문자열이 제거될 때까지 최대 C등급으로 제한됨";
  } else if (hasSecret && !gradeCapReasonEn) {
    gradeCapReasonEn = "Secret exposure detected (max grade C until resolved)";
    gradeCapReasonKo = "비밀키 노출 감지됨 (해결 전까지 최대 C등급)";
  }

  return { healthScore, grade, gradeCapReasonEn, gradeCapReasonKo };
}

export function estimatePercentile(startupTokens: number): number {
  const pct = Math.round(98 / (1 + Math.exp((startupTokens - 14_500) / 7_500)));
  return Math.max(1, Math.min(99, pct));
}

export interface AnalyzeOptions {
  includeSystemBaseline?: boolean;
  turnsPerDay?: number;
  modelId?: string;
  targetAgent?: TargetAgentId;
  contextWindowTokens?: number;
}

export function analyzeConfigs(
  inputs: ConfigFileInput[],
  options: AnalyzeOptions = {},
): AuditReport {
  const includeSystemBaseline = options.includeSystemBaseline ?? true;
  const turnsPerDay = options.turnsPerDay ?? DEFAULT_TURNS_PER_DAY;
  const modelId = options.modelId ?? DEFAULT_MODEL_ID;
  const targetAgent = options.targetAgent ?? DEFAULT_TARGET_AGENT;
  const agent = getTargetAgent(targetAgent);
  const pricing = getModelPricing(modelId);
  const contextWindowTokens =
    options.contextWindowTokens ?? agent.defaultWindowTokens ?? pricing.contextWindowTokens;

  const { files, mcpServers, secrets } = parseConfigFiles(inputs);
  const findings = evaluateAuditRules({
    files,
    mcpServers,
    secrets,
    targetAgent,
  });

  const instructionTokens = files
    .filter((f) => f.kind !== "mcp_config")
    .reduce((sum, f) => sum + f.startupTokens, 0);

  const onDemandTokens = files
    .filter((f) => f.kind !== "mcp_config")
    .reduce((sum, f) => sum + f.onDemandTokens, 0);

  const mcpFullSchemaTokens = mcpServers.reduce(
    (sum, s) => sum + s.estimatedTokens,
    0,
  );
  const mcpTokens = Math.round(mcpFullSchemaTokens * agent.mcpStartupMultiplier);
  const mcpMin = Math.round(
    mcpServers.reduce((sum, s) => sum + s.tokenRange[0], 0) *
      agent.mcpStartupMultiplier,
  );
  const mcpMax = Math.round(
    mcpServers.reduce((sum, s) => sum + s.tokenRange[1], 0) *
      agent.mcpStartupMultiplier,
  );

  const systemBaselineTokens = includeSystemBaseline ? SYSTEM_BASELINE_TOKENS : 0;
  const userTokens = instructionTokens + mcpTokens;
  const startupTokens = userTokens + systemBaselineTokens;

  const { healthScore, grade, gradeCapReasonEn, gradeCapReasonKo } =
    computeScoreAndGrade({
      userTokens,
      findings,
    });

  const costEstimate = calculateMonthlyCost(
    startupTokens,
    turnsPerDay,
    modelId,
    22,
    contextWindowTokens,
  );

  const rawCulprits: TopCulprit[] = [
    ...files
      .filter((f) => f.kind !== "mcp_config" && f.startupTokens > 0)
      .map((f) => ({
        id: f.id,
        label:
          f.loadMode === "frontmatter_only"
            ? `${f.name} (L1 frontmatter)`
            : f.name,
        kind: "file" as const,
        tokens: f.startupTokens,
        sharePct:
          startupTokens > 0
            ? Number(((f.startupTokens / startupTokens) * 100).toFixed(1))
            : 0,
        isEstimate: false,
      })),
    ...mcpServers.map((s) => {
      const effectiveTokens = Math.round(
        s.estimatedTokens * agent.mcpStartupMultiplier,
      );
      return {
        id: s.id,
        label:
          agent.mcpStartupMultiplier < 1
            ? `${s.name} (Tool Search)`
            : s.name,
        kind: "mcp" as const,
        tokens: effectiveTokens,
        sharePct:
          startupTokens > 0
            ? Number(((effectiveTokens / startupTokens) * 100).toFixed(1))
            : 0,
        isEstimate: true as const,
        range: [
          Math.round(s.tokenRange[0] * agent.mcpStartupMultiplier),
          Math.round(s.tokenRange[1] * agent.mcpStartupMultiplier),
        ] as [number, number],
      };
    }),
  ];

  if (includeSystemBaseline) {
    rawCulprits.push({
      id: "system-baseline",
      label: "Agent System Prompt Baseline (est.)",
      kind: "baseline",
      tokens: SYSTEM_BASELINE_TOKENS,
      sharePct:
        startupTokens > 0
          ? Number(((SYSTEM_BASELINE_TOKENS / startupTokens) * 100).toFixed(1))
          : 0,
      isEstimate: true,
    });
  }

  rawCulprits.sort((a, b) => b.tokens - a.tokens);

  const unresolvedImports = Array.from(
    new Set(files.flatMap((f) => f.unresolvedImports)),
  );

  const warnings: string[] = [];
  for (const f of files) {
    if (f.parseError) {
      warnings.push(`${f.name}: ${f.parseError}`);
    }
  }

  const source = inputs[0]?.source ?? "paste";

  return {
    id: `audit-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    source,
    targetAgent,
    isVerifiedGroundTruth: false,
    includeSystemBaseline,
    systemBaselineTokens,
    instructionTokens,
    onDemandTokens,
    mcpTokens,
    mcpFullSchemaTokens,
    mcpTokenRange: [mcpMin, mcpMax],
    startupTokens,
    contextWindowTokens,
    contextWindowPct: costEstimate.contextWindowPct,
    rotWindowPct: costEstimate.rotWindowPct,
    healthScore,
    grade,
    gradeCapReasonEn,
    gradeCapReasonKo,
    percentileLighterThan: estimatePercentile(startupTokens),
    unresolvedImports,
    files,
    mcpServers,
    secrets,
    findings,
    topCulprits: rawCulprits,
    costEstimate,
    warnings,
  };
}
