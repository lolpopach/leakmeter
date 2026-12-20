import os from "node:os";
import path from "node:path";
import {
  defaultStatuslineCacheDir,
  readLimitObservations,
  summarizeLimitObservations,
} from "./limitLog.mjs";
import { anonymizePath } from "./scanner.mjs";
import {
  auditSessionsByAgent,
  normalizeSessionAgent,
} from "./sessionAudit.mjs";

const AGENT_LABELS = {
  claude: "Claude Code",
  codex: "Codex CLI",
  opencode: "OpenCode",
};

const MIN_SUB_SAMPLE_TURNS = 5;

function summarizeMissCauses(agentAudit) {
  const b = agentAudit?.bustByReason;
  return {
    ttlExpiry: b?.ttlExpiry?.events ?? 0,
    prefixMutation: b?.prefixMutation?.events ?? 0,
    modelSwitch: b?.modelSwitch?.events ?? 0,
    evictionPossible: agentAudit?.evictionPossibleEvents ?? 0,
  };
}

function serializeAgentMetrics(agentId, a, { isSubscriber }) {
  const subWarmTurns = a.subagentWarmTurns ?? 0;
  const smallSubSample = subWarmTurns < MIN_SUB_SAMPLE_TURNS;
  const writeSurchargeTokens =
    a.writeSurchargeStatus === "surcharge" ? a.cacheCreationTokens ?? 0 : 0;

  let writeSurchargeLabelKo = a.writeSurchargeLabelKo;
  let writeSurchargeLabelEn = a.writeSurchargeLabelEn;
  if (isSubscriber && a.writeSurchargeStatus === "surcharge") {
    const tokStr = `${writeSurchargeTokens.toLocaleString()}t`;
    writeSurchargeLabelKo = `${tokStr} 쓰기`;
    writeSurchargeLabelEn = `${tokStr} written`;
  }

  return {
    id: agentId,
    label: AGENT_LABELS[agentId] ?? agentId,
    dataStatus: a.dataStatus,
    statusMessageKo: a.statusMessageKo ?? null,
    statusMessageEn: a.statusMessageEn ?? null,
    sessionsCount: a.sessionsCount ?? 0,
    turnsCount: a.turnsCount ?? 0,
    mainWarmTurns: a.mainWarmTurns ?? 0,
    subagentWarmTurns: subWarmTurns,
    subagentChainsCount: a.subagentChainsCount ?? 0,
    singleTurnSubagentChains: a.singleTurnSubagentChains ?? 0,
    mainCacheHitRatePct: a.mainCacheHitRatePct ?? null,
    subagentCacheHitRatePct: a.subagentCacheHitRatePct ?? null,
    mainCacheHitRateInclColdPct: a.mainCacheHitRateInclColdPct ?? null,
    subagentCacheHitRateInclColdPct: a.subagentCacheHitRateInclColdPct ?? null,
    smallSubSample,
    missedSavingsTokens: a.missedSavingsTokens ?? 0,
    missedSavingsUsd: isSubscriber ? null : (a.missedSavingsUsd ?? null),
    missedSavingsVerified: Boolean(a.missedSavingsVerified),
    unverifiedMissedTokens: a.unverifiedMissedTokens ?? 0,
    writeSurchargeStatus: a.writeSurchargeStatus ?? "unknown",
    writeSurchargeUsd: isSubscriber ? null : (a.writeSurchargeUsd ?? null),
    writeSurchargeTokens,
    writeSurchargeLabelKo,
    writeSurchargeLabelEn,
    ttlMode: a.ttlMode ?? "unknown",
    evictionPossibleEvents: a.evictionPossibleEvents ?? 0,
    cacheBustEvents: a.cacheBustEvents ?? 0,
    cacheBustWriteTokens: a.cacheBustWriteTokens ?? 0,
    missCauses: summarizeMissCauses(a),
    ...(a.behaviorTelemetry
      ? {
          behaviorSummary: {
            toolCallCount: a.behaviorTelemetry.toolCallCount ?? 0,
            toolErrorCount: a.behaviorTelemetry.toolErrorCount ?? 0,
            toolErrorRatePct: a.behaviorTelemetry.toolErrorRatePct ?? 0,
            activeSkillsCount: Object.keys(a.behaviorTelemetry.skillCounts ?? {}).length,
            activeMcpsCount: Object.keys(a.behaviorTelemetry.mcpServerCounts ?? {}).length,
          },
        }
      : {}),
  };
}

/**
 * Build machine-readable, zero-raw-text report for `leakmeter report --json`.
 * - Numbers and labels only (no prompt text, no raw session IDs).
 * - Home paths anonymized to `~`.
 * - Subscriber mode (`rate_limits` observed) suppresses `$` fields (`null`).
 */
export function buildLeakmeterReport(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const homeDir = options.homeDir ?? os.homedir();
  const cacheDir = options.cacheDir ?? defaultStatuslineCacheDir();
  const sessionAgent = normalizeSessionAgent(options.agent ?? "all");
  const filterCwdRaw =
    typeof options.cwd === "string" && options.cwd.trim()
      ? options.cwd.trim()
      : null;

  const multiAudit = auditSessionsByAgent({
    agent: sessionAgent,
    days,
    nowMs,
    homeDir,
    claudeProjectsDir:
      options.claudeProjectsDir ?? path.join(homeDir, ".claude", "projects"),
    codexSessionsDir: options.codexSessionsDir,
    opencodeDir: options.opencodeDir,
    cwd: filterCwdRaw ?? undefined,
    includeWorktrees: true,
    maxWorktrees: options.maxWorktrees ?? 12,
  });

  const observations =
    options.observations ??
    (sessionAgent === "all" || sessionAgent === "claude"
      ? readLimitObservations({ cacheDir, days, nowMs })
      : []);
  const limitSummary = summarizeLimitObservations(observations, { nowMs, days });
  const hasRateLimits = Boolean(
    limitSummary.latestFiveHour || limitSummary.latestSevenDay,
  );
  const mode =
    options.mode === "api"
      ? "api"
      : options.mode === "subscriber"
        ? "subscriber"
        : hasRateLimits
          ? "subscriber"
          : "api";
  const isSubscriber = mode === "subscriber";

  const activeIds = (multiAudit.activeAgents ?? []).filter(
    (id) => multiAudit.byAgent?.[id],
  );
  const agents = activeIds.map((id) =>
    serializeAgentMetrics(id, multiAudit.byAgent[id], { isSubscriber }),
  );

  const worktrees = (multiAudit.worktrees ?? []).map((wt) => {
    const wtAgents = {};
    for (const [id, metrics] of Object.entries(wt.byAgent ?? {})) {
      wtAgents[id] = serializeAgentMetrics(id, metrics, { isSubscriber });
    }
    return {
      label: wt.label,
      path: wt.path,
      isCurrent: Boolean(wt.isCurrent),
      latestTs: wt.latestTs ?? null,
      totalTurns: wt.totalTurns ?? 0,
      agents: wtAgents,
    };
  });

  const anonymizedFilterCwd = filterCwdRaw
    ? anonymizePath(path.resolve(filterCwdRaw), homeDir)
    : null;

  return {
    schemaVersion: 1,
    generatedAt: new Date(nowMs).toISOString(),
    days,
    requestedAgent: sessionAgent,
    mode,
    hitRateBasis: "turn1_excluded",
    minSubSampleTurns: MIN_SUB_SAMPLE_TURNS,
    parseDurationMs: multiAudit.parseDurationMs,
    filter: {
      cwd: anonymizedFilterCwd,
    },
    observedDisclaimer: {
      ko: "한도 변화 수치는 관찰값이며 인과가 아닙니다(claude.ai·다른 기기 사용과 섞일 수 있음).",
      en: "Rate-limit deltas are observational, not causal (shared with claude.ai and other devices).",
    },
    limitSummary: {
      observed: Boolean(limitSummary.observed),
      causal: false,
      totalEntries: limitSummary.totalEntries ?? 0,
      latestFiveHour: limitSummary.latestFiveHour ?? null,
      latestSevenDay: limitSummary.latestSevenDay ?? null,
      missWindowDeltaPct: limitSummary.missWindowDeltaPct ?? 0,
      missEvents: limitSummary.missEvents ?? 0,
      missCauses: limitSummary.missCauses ?? {},
    },
    agents,
    worktrees,
  };
}

export function formatLeakmeterReportText(report) {
  const isSubscriber = report.mode === "subscriber";
  const lines = [];
  const cwdTag = report.filter?.cwd ? ` · cwd ${report.filter.cwd}` : "";
  lines.push(
    `Leakmeter Report (${report.days}d · ${report.mode}${cwdTag} · Turn-1 excluded)`,
  );
  lines.push("─".repeat(72));

  if (report.agents.length === 0) {
    lines.push("No recent agent telemetry found for this window/filter.");
    return `${lines.join("\n")}\n`;
  }

  for (const a of report.agents) {
    if (a.turnsCount === 0 && a.statusMessageKo) {
      lines.push(`• ${a.label}: ${a.statusMessageKo}`);
      continue;
    }
    const mStr = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
    const sStr =
      a.subagentWarmTurns < report.minSubSampleTurns || a.subagentCacheHitRatePct === null
        ? `--(n=${a.subagentWarmTurns})`
        : `${a.subagentCacheHitRatePct}%(n=${a.subagentWarmTurns})`;
    const missedStr = isSubscriber
      ? `${a.missedSavingsTokens.toLocaleString()}t`
      : a.missedSavingsUsd !== null
        ? `$${a.missedSavingsUsd.toFixed(2)}${a.unverifiedMissedTokens > 0 ? `+${a.unverifiedMissedTokens.toLocaleString()}t` : ""}`
        : `${a.missedSavingsTokens.toLocaleString()}t(미확인)`;
    lines.push(
      `• ${a.label}: 메인 ${mStr}(n=${a.mainWarmTurns}) | 서브 ${sStr} | 놓친 할인 ${missedStr} | 쓰기 ${a.writeSurchargeLabelKo}`,
    );
  }

  if (report.worktrees.length > 0) {
    lines.push("");
    lines.push(`Worktrees (${report.worktrees.length}):`);
    for (const wt of report.worktrees) {
      const cells = Object.entries(wt.agents).map(([id, a]) => {
        const s =
          a.subagentWarmTurns < report.minSubSampleTurns || a.subagentCacheHitRatePct === null
            ? `--(n=${a.subagentWarmTurns})`
            : `${a.subagentCacheHitRatePct}%`;
        return `${id}: 메인 ${a.mainCacheHitRatePct ?? "--"}% / 서브 ${s}`;
      });
      lines.push(`  ${wt.isCurrent ? "*" : "-"} ${wt.path} (${cells.join(" | ")})`);
    }
  }

  return `${lines.join("\n")}\n`;
}
