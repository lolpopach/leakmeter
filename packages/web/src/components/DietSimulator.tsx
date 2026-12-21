"use client";

import { ArrowRight, RotateCcw, Shield, Sliders, Sparkles } from "lucide-react";
import { getTargetAgent } from "@/lib/engine/pricing";
import type {
  AuditReport,
  DietSimulationResult,
  DietSimulationState,
} from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";
import { gradeBadgeClasses } from "./ReportOverview";

interface DietSimulatorProps {
  lang: Lang;
  report: AuditReport;
  sim: DietSimulationResult;
  simState: DietSimulationState;
  onToggleMcp: (mcpId: string) => void;
  onToggleSection: (sectionId: string) => void;
  onUpdateSimState: (patch: Partial<DietSimulationState>) => void;
  onApplyRecommended: () => void;
  onResetOriginal: () => void;
}

export function DietSimulator({
  lang,
  report,
  sim,
  simState,
  onToggleMcp,
  onToggleSection,
  onUpdateSimState,
  onApplyRecommended,
  onResetOriginal,
}: DietSimulatorProps) {
  const t = DICT[lang];
  const agent = getTargetAgent(simState.targetAgent);
  const disabledMcpSet = new Set(simState.disabledMcpIds);
  const offloadedSet = new Set(simState.offloadedSectionIds);

  const sections = report.files
    .filter((f) => f.kind !== "mcp_config" && f.loadMode === "always")
    .flatMap((f) => f.sections);

  const monthlySavedMissUsd = Math.max(
    0,
    sim.beforeCost.subagentCacheMissMonthlyUsd -
      sim.afterCost.subagentCacheMissMonthlyUsd,
  ).toFixed(2);

  return (
    <section className="space-y-4 border-t border-[var(--rule-strong)] pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-serif text-2xl tracking-tight text-[var(--ink)]">
            <Sliders className="h-5 w-5 text-[var(--ink)]" />
            {t.simulatorTitle}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            {t.simulatorSub}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onResetOriginal}
            className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-3 font-mono text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t.resetOriginal}
          </button>
          <button
            type="button"
            onClick={onApplyRecommended}
            className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-3 font-mono text-xs font-semibold text-[var(--paper)] transition hover:opacity-90"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t.applyRecommended}
          </button>
        </div>
      </div>

      {/* Live Before -> After Scoreboard */}
      <div className="draft-plate grid items-center gap-4 rounded-[2px] bg-[var(--paper-elevated)] p-5 sm:grid-cols-3">
        <div className="flex items-center justify-between rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-3.5">
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              {t.beforeLabel}
            </p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[var(--ink)] tabular-nums">
              {sim.beforeTokens.toLocaleString()}t
            </p>
          </div>
          <span
            className={`flex h-10 w-10 items-center justify-center rounded-[2px] border font-mono text-base font-bold ${gradeBadgeClasses(sim.beforeGrade)}`}
          >
            {sim.beforeGrade}
          </span>
        </div>

        <div className="flex flex-col items-center justify-center text-center">
          <div className="inline-flex items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-3.5 py-1 font-mono text-sm font-bold text-[var(--ink)] tabular-nums">
            <span>-{sim.savedPct}%</span>
            <ArrowRight className="h-4 w-4" />
            <span>-{sim.savedTokens.toLocaleString()}t</span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
            {lang === "ko"
              ? `5분 TTL 캐시미스 시 월 ~$${monthlySavedMissUsd} 절감`
              : `~$${monthlySavedMissUsd}/mo saved on 5m TTL misses`}
          </p>
        </div>

        <div className="flex items-center justify-between rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] p-3.5">
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink)]">
              {t.afterLabel}
            </p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[var(--ink)] tabular-nums">
              {sim.afterTokens.toLocaleString()}t
            </p>
            {sim.afterGradeCapReasonEn && (
              <p className="mt-0.5 text-[10px] font-medium text-[var(--leak-text)]">
                {lang === "ko"
                  ? sim.afterGradeCapReasonKo
                  : sim.afterGradeCapReasonEn}
              </p>
            )}
          </div>
          <span
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border font-mono text-base font-bold ${gradeBadgeClasses(sim.afterGrade)}`}
          >
            {sim.afterGrade}
          </span>
        </div>
      </div>

      {/* Interactive Toggles Grid */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-4">
          <h3 className="mb-3 font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
            {t.mcpScopeTitle}
          </h3>
          {report.mcpServers.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">
              {t.noMcpsDetected}
            </p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {report.mcpServers.map((srv) => {
                const isScopedOut = disabledMcpSet.has(srv.id);
                const effTokens = Math.round(
                  srv.estimatedTokens * agent.mcpStartupMultiplier,
                );
                return (
                  <label
                    key={srv.id}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-[2px] border px-3 py-2.5 transition ${
                      isScopedOut
                        ? "border-[var(--rule-strong)] bg-[var(--paper-recessed)]"
                        : "border-[var(--rule)] bg-[var(--paper)] hover:border-[var(--rule-strong)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={!isScopedOut}
                        onChange={() => onToggleMcp(srv.id)}
                        className="h-4 w-4 shrink-0 accent-[var(--ink)]"
                      />
                      <div className="min-w-0">
                        <p
                          className={`truncate font-mono text-xs font-semibold ${
                            isScopedOut
                              ? "text-[var(--ink-muted)] line-through"
                              : "text-[var(--ink)]"
                          }`}
                        >
                          {srv.name}
                        </p>
                        <p className="truncate text-[11px] text-[var(--ink-secondary)]">
                          {isScopedOut
                            ? `→ ${srv.recommendedProfile}-mcp.json`
                            : `${srv.estimatedTools} tools · ${srv.recommendedProfile} (full ~${srv.estimatedTokens.toLocaleString()}t)`}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                        isScopedOut
                          ? "text-[var(--ink)]"
                          : "text-[var(--leak-text)]"
                      }`}
                    >
                      {isScopedOut
                        ? `-${effTokens.toLocaleString()}t`
                        : `~${effTokens.toLocaleString()}t`}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-4">
          <div>
            <h3 className="mb-3 font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
              {t.sectionOffloadTitle}
            </h3>
            {sections.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">
                {t.noSectionsDetected}
              </p>
            ) : (
              <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                {sections.map((sec) => {
                  const isOffloaded = offloadedSet.has(sec.id);
                  return (
                    <label
                      key={sec.id}
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-[2px] border px-3 py-2 transition ${
                        isOffloaded
                          ? "border-[var(--rule-strong)] bg-[var(--paper-recessed)]"
                          : "border-[var(--rule)] bg-[var(--paper)] hover:border-[var(--rule-strong)]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={isOffloaded}
                          onChange={() => onToggleSection(sec.id)}
                          className="h-4 w-4 shrink-0 accent-[var(--ink)]"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-[var(--ink)]">
                              {sec.heading}
                            </span>
                            {sec.isProtectedCore && (
                              <span className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-1.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                                <Shield className="h-2.5 w-2.5" />
                                {t.protectedCoreBadge}
                              </span>
                            )}
                            {sec.looksLikeChangelog && (
                              <span className="rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-1.5 font-mono text-[10px] font-semibold text-[var(--leak-text)]">
                                {t.changelogBadge}
                              </span>
                            )}
                            {sec.hasLargeCodeBlock && (
                              <span className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-recessed)] px-1.5 font-mono text-[10px] font-semibold text-[var(--ink-secondary)]">
                                {t.largeCodeBadge}
                              </span>
                            )}
                          </div>
                          <p className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                            {sec.fileName} · {sec.lines} lines
                          </p>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                          isOffloaded
                            ? "text-[var(--ink)]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {isOffloaded
                          ? `${t.offloadedBadge} (-${Math.max(0, sec.tokens - 25)}t)`
                          : `${sec.tokens}t`}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <label className="mt-3 flex cursor-pointer items-center gap-2.5 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5 text-xs font-medium text-[var(--ink)]">
            <input
              type="checkbox"
              checked={simState.dedupAndTrimEnabled}
              onChange={(e) =>
                onUpdateSimState({ dedupAndTrimEnabled: e.target.checked })
              }
              className="h-4 w-4 accent-[var(--ink)]"
            />
            <span>{t.dedupToggleLabel}</span>
          </label>
        </div>
      </div>
    </section>
  );
}
