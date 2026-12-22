import os from "node:os";
import path from "node:path";
import {
  defaultStatuslineCacheDir,
  mergeLimitSummaryWithT3Fallback,
  readLimitObservations,
  readT3ClaudeUsageLimits,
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
    ...(a.serverCacheDiagnostics &&
    (a.serverCacheDiagnostics.totalEvents > 0 ||
      a.serverCacheDiagnostics.coldOrNotFoundEvents > 0)
      ? { serverCacheDiagnostics: a.serverCacheDiagnostics }
      : {}),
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
    parseCacheDir: options.cacheDir,
  });

  const observations =
    options.observations ??
    (sessionAgent === "all" || sessionAgent === "claude"
      ? readLimitObservations({ cacheDir, days, nowMs })
      : []);
  let limitSummary = summarizeLimitObservations(observations, { nowMs, days });
  if (
    options.observations === undefined &&
    (sessionAgent === "all" || sessionAgent === "claude")
  ) {
    const t3Limits = readT3ClaudeUsageLimits({
      homeDir,
      t3ClaudeCachePath: options.t3ClaudeCachePath,
    });
    limitSummary = mergeLimitSummaryWithT3Fallback(limitSummary, t3Limits, {
      nowMs,
      days,
      cacheDir,
      homeDir,
      t3ClaudeCachePath: options.t3ClaudeCachePath,
      recordObservation: options.recordObservation !== false,
    });
  }
  const hasRateLimits = Boolean(
    limitSummary.latestFiveHour || limitSummary.latestSevenDay,
  );
  const claudeAuth = multiAudit.byAgent?.claude?.authSummary;
  const hasLoginAuth = Boolean(
    claudeAuth?.hasLoginAuth && !claudeAuth?.hasApiKeyAuth,
  );
  const mode =
    options.mode === "api"
      ? "api"
      : options.mode === "subscriber"
        ? "subscriber"
        : hasRateLimits || hasLoginAuth
          ? "subscriber"
          : "api";
  const isSubscriber = mode === "subscriber";

  const activeIds = (multiAudit.activeAgents ?? []).filter(
    (id) => multiAudit.byAgent?.[id],
  );
  const agents = activeIds.map((id) =>
    serializeAgentMetrics(id, multiAudit.byAgent[id], { isSubscriber }),
  );

  const worktrees = (multiAudit.worktrees ?? []).map((wt, i) => {
    const wtAgents = {};
    for (const [id, metrics] of Object.entries(wt.byAgent ?? {})) {
      wtAgents[id] = serializeAgentMetrics(id, metrics, { isSubscriber });
    }
    return {
      label: options.hidePaths ? `project ${i + 1}` : wt.label,
      path: options.hidePaths ? `project ${i + 1}` : wt.path,
      isCurrent: Boolean(wt.isCurrent),
      latestTs: wt.latestTs ?? null,
      totalTurns: wt.totalTurns ?? 0,
      agents: wtAgents,
    };
  });

  const anonymizedFilterCwd = !filterCwdRaw
    ? null
    : options.hidePaths
      ? "(hidden)"
      : anonymizePath(path.resolve(filterCwdRaw), homeDir);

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
      limitSource: limitSummary.limitSource ?? "none",
      missWindowDeltaPct: limitSummary.missWindowDeltaPct ?? 0,
      missEvents: limitSummary.missEvents ?? 0,
      missCauses: limitSummary.missCauses ?? {},
    },
    agents,
    worktrees,
  };
}

export function formatLeakmeterReportText(report, options = {}) {
  const lang = options.lang === "ko" ? "ko" : "en";
  const isSubscriber = report.mode === "subscriber";
  const lines = [];
  const cwdTag = report.filter?.cwd ? ` · cwd ${report.filter.cwd}` : "";
  lines.push(
    `Leakmeter Report (${report.days}d · ${report.mode}${cwdTag} · Turn-1 excluded)`,
  );
  lines.push("─".repeat(72));

  if (report.limitSummary?.latestFiveHour || report.limitSummary?.latestSevenDay) {
    const lParts = [];
    if (report.limitSummary.latestFiveHour) {
      lParts.push(`5h ${Math.round(report.limitSummary.latestFiveHour.usedPct)}%`);
    }
    if (report.limitSummary.latestSevenDay) {
      lParts.push(`7d ${Math.round(report.limitSummary.latestSevenDay.usedPct)}%`);
    }
    const srcTag =
      report.limitSummary.limitSource === "t3-cache"
        ? lang === "ko"
          ? " (T3 캐시)"
          : " (T3 cache)"
        : "";
    lines.push(
      `${lang === "ko" ? "한도" : "Limits"}: ${lParts.join(" · ")}${srcTag}`,
    );
  }

  if (report.agents.length === 0) {
    lines.push(
      lang === "ko"
        ? "해당 기간/필터에 해당하는 에이전트 로그가 없습니다."
        : "No recent agent telemetry found for this window/filter.",
    );
    return `${lines.join("\n")}\n`;
  }

  for (const a of report.agents) {
    if (a.turnsCount === 0 && (a.statusMessageEn || a.statusMessageKo)) {
      lines.push(
        `• ${a.label}: ${lang === "ko" ? (a.statusMessageKo ?? a.statusMessageEn) : (a.statusMessageEn ?? a.statusMessageKo)}`,
      );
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
        : `${a.missedSavingsTokens.toLocaleString()}t(${lang === "ko" ? "미확인" : "unverified"})`;
    const writeLabel =
      lang === "ko"
        ? (a.writeSurchargeLabelKo ?? a.writeSurchargeLabelEn)
        : (a.writeSurchargeLabelEn ?? a.writeSurchargeLabelKo);
    lines.push(
      lang === "ko"
        ? `• ${a.label}: 메인 ${mStr}(n=${a.mainWarmTurns}) | 서브 ${sStr} | 놓친 할인 ${missedStr} | 쓰기 ${writeLabel}`
        : `• ${a.label}: main ${mStr}(n=${a.mainWarmTurns}) | sub ${sStr} | missed ${missedStr} | writes ${writeLabel}`,
    );
  }

  if (report.worktrees.length > 0) {
    lines.push("");
    lines.push(`Worktrees (${report.worktrees.length}):`);
    for (const wt of report.worktrees) {
      const cells = Object.entries(wt.agents).map(([id, a]) => {
        const m = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
        const s =
          a.subagentWarmTurns < report.minSubSampleTurns || a.subagentCacheHitRatePct === null
            ? `--(n=${a.subagentWarmTurns})`
            : `${a.subagentCacheHitRatePct}%`;
        return lang === "ko"
          ? `${id}: 메인 ${m} / 서브 ${s}`
          : `${id}: main ${m} / sub ${s}`;
      });
      lines.push(`  ${wt.isCurrent ? "*" : "-"} ${wt.path} (${cells.join(" | ")})`);
    }
  }

  return `${lines.join("\n")}\n`;
}
