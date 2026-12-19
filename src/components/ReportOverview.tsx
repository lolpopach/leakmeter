"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  DollarSign,
  FileText,
  Gauge,
  Info,
  Layers,
} from "lucide-react";
import {
  MODEL_PRICINGS,
  getModelPricing,
  getTargetAgent,
} from "@/lib/engine/pricing";
import type {
  AuditReport,
  DietSimulationResult,
  DietSimulationState,
  Grade,
} from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";

interface ReportOverviewProps {
  lang: Lang;
  report: AuditReport;
  sim: DietSimulationResult;
  simState: DietSimulationState;
  onUpdateSimState: (patch: Partial<DietSimulationState>) => void;
}

export function gradeBadgeClasses(grade: Grade): string {
  switch (grade) {
    case "S":
    case "A":
    case "B":
      return "bg-[var(--paper)] text-[var(--ink)] border-[var(--rule-strong)]";
    case "C":
    case "D":
    case "F":
      return "bg-[var(--leak-wash)] text-[var(--leak-text)] border-[var(--leak)]";
  }
}

export function ReportOverview({
  lang,
  report,
  sim,
  simState,
  onUpdateSimState,
}: ReportOverviewProps) {
  const t = DICT[lang];
  const agent = getTargetAgent(simState.targetAgent);
  const activePricing = getModelPricing(simState.modelId);
  const readMultLabel = `${activePricing.cachedReadMultiplier}x`;
  const writeMultLabel = `${activePricing.cacheWriteMultiplier}x`;

  const systemTokens = simState.includeSystemBaseline
    ? report.systemBaselineTokens || 3500
    : 0;
  const totalDisplayed = sim.beforeTokens;
  const windowSize = simState.contextWindowTokens;
  const winLabel = windowSize >= 1_000_000 ? "1M" : "200K";

  const instPct = Math.min(100, (report.instructionTokens / windowSize) * 100);
  const mcpPct = Math.min(
    100 - instPct,
    (report.mcpTokens / windowSize) * 100,
  );
  const sysPct = Math.min(
    100 - instPct - mcpPct,
    (systemTokens / windowSize) * 100,
  );

  const culprits = report.topCulprits.filter((c) =>
    simState.includeSystemBaseline ? true : c.kind !== "baseline",
  );
  const maxCulprit = Math.max(1, culprits[0]?.tokens ?? 1);

  return (
    <section className="space-y-4 border-t border-[var(--rule-strong)] pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)]">
            {t.overviewTitle}
          </h2>
          {report.isVerifiedGroundTruth && (
            <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ink)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t.verifiedBadge}
            </span>
          )}
          <span className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-recessed)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink-secondary)]">
            {agent.shortLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 200K vs 1M Context Window Switcher */}
          <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
            {([1_000_000, 200_000] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => onUpdateSimState({ contextWindowTokens: w })}
                className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                  simState.contextWindowTokens === w
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink-secondary)]"
                }`}
              >
                {w >= 1_000_000 ? "1M" : "200K"}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-3 py-1.5 font-mono text-xs font-medium text-[var(--ink)]">
            <input
              type="checkbox"
              checked={simState.includeSystemBaseline}
              onChange={(e) =>
                onUpdateSimState({ includeSystemBaseline: e.target.checked })
              }
              className="h-3.5 w-3.5 accent-[var(--ink)]"
            />
            <span>{t.baselineToggle}</span>
          </label>
        </div>
      </div>

      {/* Top Hero Cards */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Startup Tax + Grade + Progressive Disclosure + Rot Threshold */}
        <div className="draft-plate flex flex-col justify-between rounded-[2px] bg-[var(--paper-elevated)] p-5 lg:col-span-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                {t.startupTokensLabel}
              </p>
              <div className="mt-1 flex items-baseline gap-2.5">
                <span className="font-mono text-4xl font-bold tracking-tight text-[var(--ink)] tabular-nums sm:text-5xl">
                  {totalDisplayed.toLocaleString()}
                </span>
                <span className="font-mono text-sm font-medium text-[var(--ink-secondary)]">
                  tokens / turn
                </span>
              </div>
              <p className="mt-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
                <span className="font-semibold text-[var(--ink)]">
                  {sim.beforeCost.contextWindowPct}%
                </span>{" "}
                {t.windowOccupiedLabel} ({winLabel}) ·{" "}
                <span className="font-semibold text-[var(--leak-text)]">
                  {sim.beforeCost.rotWindowPct}%
                </span>{" "}
                {t.rotZoneLabel} ·{" "}
                <span className="text-[var(--ink-muted)]">
                  {t.lighterThanPrefix}{" "}
                  <strong className="text-[var(--ink)]">
                    {report.percentileLighterThan}%
                  </strong>{" "}
                  {t.lighterThanSuffix}
                </span>
              </p>

              {report.onDemandTokens > 0 && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                  <Layers className="h-3.5 w-3.5 text-[var(--ink)]" />
                  {t.onDemandTokensLabel}:{" "}
                  <strong className="font-mono text-[var(--ink)]">
                    {report.onDemandTokens.toLocaleString()}t
                  </strong>{" "}
                  (0t at startup)
                </p>
              )}
            </div>

            <div className="flex flex-col items-center text-center">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                {t.gradeLabel}
              </span>
              <div
                className={`mt-1 flex h-14 w-14 items-center justify-center rounded-[2px] border font-mono text-2xl font-bold ${gradeBadgeClasses(report.grade)}`}
              >
                {report.grade}
              </div>
              <span className="mt-1 font-mono text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">
                {report.healthScore}/100
              </span>
              {report.gradeCapReasonEn && (
                <span className="mt-1 max-w-[140px] text-[10px] font-medium leading-tight text-[var(--leak-text)]">
                  {lang === "ko"
                    ? report.gradeCapReasonKo
                    : report.gradeCapReasonEn}
                </span>
              )}
            </div>
          </div>

          {/* Context Window Stacked Progress Bar */}
          <div className="mt-5 space-y-2">
            <div className="flex h-3 w-full overflow-hidden border border-[var(--rule-strong)] bg-[var(--paper-recessed)]">
              <div
                style={{ width: `${instPct}%` }}
                className="bg-[var(--ink)] transition-all"
                title={t.instructionBreakdown}
              />
              <div
                style={{ width: `${mcpPct}%` }}
                className="bg-[var(--leak)] transition-all"
                title={t.mcpBreakdown}
              />
              <div
                style={{ width: `${sysPct}%` }}
                className="bg-[var(--ink-muted)] transition-all"
                title={t.systemBreakdown}
              />
            </div>

            <div className="grid grid-cols-1 gap-2 pt-1 text-xs sm:grid-cols-3">
              <div className="flex items-center justify-between rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-2.5 py-1.5">
                <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                  <span className="h-2.5 w-2.5 bg-[var(--ink)]" />
                  {t.instructionBreakdown}
                </span>
                <span className="font-mono font-bold text-[var(--ink)] tabular-nums">
                  {report.instructionTokens.toLocaleString()}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-2.5 py-1.5">
                <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                  <span className="h-2.5 w-2.5 bg-[var(--leak)]" />
                  {t.mcpBreakdown}
                </span>
                <span
                  className="font-mono font-bold text-[var(--ink)] tabular-nums"
                  title={
                    report.mcpServers.length > 0
                      ? `Full schemas: ~${report.mcpFullSchemaTokens.toLocaleString()}t`
                      : undefined
                  }
                >
                  {report.isVerifiedGroundTruth ? "" : "~"}
                  {sim.beforeTokens - report.instructionTokens - systemTokens}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-2.5 py-1.5">
                <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                  <span className="h-2.5 w-2.5 bg-[var(--ink-muted)]" />
                  {t.systemBreakdown}
                </span>
                <span className="font-mono font-bold text-[var(--ink)] tabular-nums">
                  {systemTokens > 0
                    ? `${report.isVerifiedGroundTruth ? "" : "~"}${systemTokens.toLocaleString()}`
                    : "0"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* 2026.12 Monthly Context Rent & Cache Reality */}
        <div className="draft-plate flex flex-col justify-between rounded-[2px] bg-[var(--paper-elevated)] p-5 lg:col-span-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <DollarSign className="h-4 w-4 text-[var(--ink)]" />
                {t.costTitle}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-2.5">
                <p className="font-mono text-[10px] font-semibold text-[var(--ink-secondary)]">
                  {t.cachedLabel} ({readMultLabel})
                </p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[var(--ink)] tabular-nums">
                  ${sim.beforeCost.cachedMonthlyUsd.toFixed(2)}
                </p>
              </div>
              <div className="rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] p-2.5">
                <p className="font-mono text-[10px] font-semibold text-[var(--leak-text)]">
                  {t.subagentMissLabel} ({writeMultLabel})
                </p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[var(--leak-text)] tabular-nums">
                  ${sim.beforeCost.subagentCacheMissMonthlyUsd.toFixed(2)}
                </p>
              </div>
              <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-2.5">
                <p className="font-mono text-[10px] font-medium text-[var(--ink-muted)]">
                  {t.uncachedLabel}
                </p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[var(--ink)] tabular-nums">
                  ${sim.beforeCost.uncachedMonthlyUsd.toFixed(2)}
                </p>
              </div>
            </div>

            {sim.beforeCost.haikuCliffTriggered && (
              <div className="flex items-center gap-1.5 rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--leak-text)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {t.haikuCliffWarning}
              </div>
            )}

            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="font-medium text-[var(--ink-secondary)]">
                  {t.modelLabel}
                </label>
                <select
                  value={simState.modelId}
                  onChange={(e) =>
                    onUpdateSimState({ modelId: e.target.value })
                  }
                  className="h-8 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2 font-mono text-xs font-medium text-[var(--ink)]"
                >
                  {MODEL_PRICINGS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[var(--ink-secondary)]">
                    {t.turnsPerDayLabel}
                  </span>
                  <span className="font-mono font-bold text-[var(--ink)] tabular-nums">
                    {simState.turnsPerDay} turns/day
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={250}
                  step={10}
                  value={simState.turnsPerDay}
                  onChange={(e) =>
                    onUpdateSimState({ turnsPerDay: Number(e.target.value) })
                  }
                  className="w-full accent-[var(--ink)]"
                />
              </div>
            </div>
          </div>

          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-snug text-[var(--ink-muted)]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t.costDisclaimer}</span>
          </p>
        </div>
      </div>

      {/* Unresolved @imports notice */}
      {report.unresolvedImports.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-4 py-2.5 text-xs text-[var(--ink)]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--leak)]" />
          <span className="font-semibold">{t.unresolvedImportsPrefix}</span>
          {report.unresolvedImports.map((imp) => (
            <code
              key={imp}
              className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 font-mono text-[11px]"
            >
              @{imp}
            </code>
          ))}
        </div>
      )}

      {/* Horizontal Token Distribution Chart */}
      {culprits.length > 0 && (
        <div className="draft-plate rounded-[2px] bg-[var(--paper-elevated)] p-5">
          <div className="mb-3 flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
            <Gauge className="h-4 w-4 text-[var(--ink)]" />
            {t.culpritsTitle}
          </div>

          <div className="space-y-2.5">
            {culprits.slice(0, 12).map((item) => {
              const widthPct = Math.max(
                3,
                Math.round((item.tokens / maxCulprit) * 100),
              );
              const share =
                totalDisplayed > 0
                  ? ((item.tokens / totalDisplayed) * 100).toFixed(1)
                  : "0.0";

              return (
                <div key={item.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--ink)]">
                      {item.kind === "mcp" ? (
                        <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--leak)]" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                      )}
                      <span className="truncate font-mono">{item.label}</span>
                      {item.isEstimate && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-1.5 font-mono text-[10px] font-semibold text-[var(--ink-muted)]">
                          {t.estimateTag}
                          {item.range
                            ? ` ${(item.range[0] / 1000).toFixed(1)}k–${(item.range[1] / 1000).toFixed(1)}k`
                            : ""}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 font-mono font-bold text-[var(--ink)] tabular-nums">
                      {item.isEstimate ? "~" : ""}
                      {item.tokens.toLocaleString()}t{" "}
                      <span className="font-normal text-[var(--ink-muted)]">
                        ({share}%)
                      </span>
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden bg-[var(--paper-recessed)]">
                    <div
                      style={{ width: `${widthPct}%` }}
                      className={`h-full transition-all ${
                        item.kind === "mcp"
                          ? "bg-[var(--leak)]"
                          : item.kind === "baseline"
                            ? "bg-[var(--ink-muted)]"
                            : "bg-[var(--ink)]"
                      }`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
