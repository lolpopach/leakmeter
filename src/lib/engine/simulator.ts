import {
  SYSTEM_BASELINE_TOKENS,
  calculateMonthlyCost,
  getTargetAgent,
} from "./pricing";
import { evaluateAuditRules } from "./rules";
import { computeScoreAndGrade, estimatePercentile } from "./scorer";
import type {
  AuditReport,
  DietSimulationResult,
  DietSimulationState,
} from "./types";

export function createBaselineSimulation(report: AuditReport): DietSimulationState {
  return {
    disabledMcpIds: [],
    offloadedSectionIds: [],
    dedupAndTrimEnabled: false,
    includeSystemBaseline: report.includeSystemBaseline,
    targetAgent: report.targetAgent,
    contextWindowTokens:
      report.contextWindowTokens === 200_000 ? 200_000 : 1_000_000,
    modelId: report.costEstimate.modelId,
    turnsPerDay: report.costEstimate.turnsPerDay,
  };
}

export function createRecommendedSimulation(
  report: AuditReport,
): DietSimulationState {
  const disabledMcpIds = report.mcpServers
    .filter(
      (s) =>
        s.recommendedProfile !== "coding" ||
        s.estimatedTokens >= 4_000,
    )
    .map((s) => s.id);

  // Never auto-offload sections marked as protected core invariants
  const offloadedSectionIds = report.files
    .filter((f) => f.kind !== "mcp_config" && f.loadMode === "always")
    .flatMap((f) => f.sections)
    .filter(
      (sec) =>
        !sec.isProtectedCore &&
        (sec.looksLikeChangelog ||
          sec.hasLargeCodeBlock ||
          sec.tokens >= 500),
    )
    .map((sec) => sec.id);

  return {
    disabledMcpIds,
    offloadedSectionIds,
    dedupAndTrimEnabled: true,
    includeSystemBaseline: report.includeSystemBaseline,
    targetAgent: report.targetAgent,
    contextWindowTokens:
      report.contextWindowTokens === 200_000 ? 200_000 : 1_000_000,
    modelId: report.costEstimate.modelId,
    turnsPerDay: report.costEstimate.turnsPerDay,
  };
}

export function simulateDiet(
  report: AuditReport,
  state: DietSimulationState,
): DietSimulationResult {
  const disabledSet = new Set(state.disabledMcpIds);
  const offloadedSet = new Set(state.offloadedSectionIds);
  const agent = getTargetAgent(state.targetAgent);

  const systemBaseline = state.includeSystemBaseline ? SYSTEM_BASELINE_TOKENS : 0;

  const beforeMcpTokens =
    report.source === "context_cmd"
      ? report.mcpTokens
      : Math.round(report.mcpFullSchemaTokens * agent.mcpStartupMultiplier);
  const beforeTokens =
    report.instructionTokens + beforeMcpTokens + systemBaseline;
  const beforeUserTokens = report.instructionTokens + beforeMcpTokens;
  const beforeScoreAndGrade = computeScoreAndGrade({
    userTokens: beforeUserTokens,
    findings: report.findings,
  });

  const remainingMcps = report.mcpServers.filter((s) => !disabledSet.has(s.id));
  const afterMcpTokens =
    report.source === "context_cmd"
      ? report.mcpTokens
      : Math.round(
          remainingMcps.reduce((sum, s) => sum + s.estimatedTokens, 0) *
            agent.mcpStartupMultiplier,
        );

  const simulatedFiles = report.files
    .filter((f) => f.kind !== "mcp_config")
    .map((file) => {
      if (file.loadMode !== "always") {
        return file;
      }

      const remainingSections = file.sections.filter(
        (sec) => !offloadedSet.has(sec.id),
      );
      const offloadedCount = file.sections.length - remainingSections.length;

      if (offloadedCount === 0 && !state.dedupAndTrimEnabled) {
        return file;
      }

      let fileTokens = remainingSections.reduce((sum, s) => sum + s.tokens, 0);
      fileTokens += offloadedCount * 25;

      if (state.dedupAndTrimEnabled) {
        const verboseReduction = remainingSections
          .filter((s) => s.hasLargeCodeBlock)
          .reduce((sum, s) => sum + Math.round(s.tokens * 0.45), 0);
        fileTokens = Math.max(
          offloadedCount * 25 + 40,
          fileTokens - verboseReduction,
        );
      }

      fileTokens =
        file.startupTokens > 0 ? Math.min(file.startupTokens, fileTokens) : 0;

      const newLines = Math.max(
        10,
        remainingSections.reduce((s, sec) => s + sec.lines, 0) +
          offloadedCount * 2,
      );

      return {
        ...file,
        tokens: fileTokens,
        startupTokens: fileTokens,
        lines: newLines,
        truncatedLines:
          file.kind === "memory_md" ? Math.max(0, newLines - 200) : 0,
        sections: remainingSections,
        hasModularPointers: file.hasModularPointers || offloadedCount > 0,
      };
    });

  let afterInstructionTokens =
    report.source === "context_cmd"
      ? report.instructionTokens
      : simulatedFiles.reduce((sum, f) => sum + f.startupTokens, 0);

  if (state.dedupAndTrimEnabled && report.source !== "context_cmd") {
    const dupFinding = report.findings.find(
      (f) => f.ruleId === "DUPLICATE_RULES",
    );
    if (dupFinding && dupFinding.saveableTokens > 0) {
      afterInstructionTokens = Math.max(
        0,
        afterInstructionTokens - dupFinding.saveableTokens,
      );
    }
  }

  const afterFindings =
    report.source === "context_cmd"
      ? report.findings
      : evaluateAuditRules({
          files: simulatedFiles,
          mcpServers: remainingMcps,
          secrets: report.secrets,
          targetAgent: state.targetAgent,
        });

  const afterUserTokens = afterInstructionTokens + afterMcpTokens;
  const afterTokens = afterUserTokens + systemBaseline;
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const savedPct =
    beforeTokens > 0
      ? Number(((savedTokens / beforeTokens) * 100).toFixed(1))
      : 0;

  const afterScoreAndGrade = computeScoreAndGrade({
    userTokens: afterUserTokens,
    findings: afterFindings,
  });

  const beforeCost = calculateMonthlyCost(
    beforeTokens,
    state.turnsPerDay,
    state.modelId,
    22,
    state.contextWindowTokens,
  );
  const afterCost = calculateMonthlyCost(
    afterTokens,
    state.turnsPerDay,
    state.modelId,
    22,
    state.contextWindowTokens,
  );

  return {
    beforeTokens,
    afterTokens,
    savedTokens,
    savedPct,
    beforeGrade: beforeScoreAndGrade.grade,
    afterGrade: afterScoreAndGrade.grade,
    afterGradeCapReasonEn: afterScoreAndGrade.gradeCapReasonEn,
    afterGradeCapReasonKo: afterScoreAndGrade.gradeCapReasonKo,
    beforeScore: beforeScoreAndGrade.healthScore,
    afterScore: afterScoreAndGrade.healthScore,
    beforeCost,
    afterCost,
    afterInstructionTokens,
    afterMcpTokens,
    afterSystemBaselineTokens: systemBaseline,
    afterContextWindowPct: afterCost.contextWindowPct,
    afterRotWindowPct: afterCost.rotWindowPct,
    afterPercentileLighterThan: estimatePercentile(afterTokens),
  };
}
