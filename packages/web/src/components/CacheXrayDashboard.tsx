"use client";

import type { SessionCacheTelemetry } from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";

interface CacheXrayDashboardProps {
  lang: Lang;
  telemetry: SessionCacheTelemetry;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return tokens.toLocaleString();
}

function reasonBadge(
  reason: SessionCacheTelemetry["worstSessions"][number]["dominantReason"],
  lang: Lang,
): { label: string; isAlert: boolean } {
  switch (reason) {
    case "ttl_expiry":
      return {
        label: lang === "ko" ? "TTL 만료" : "TTL Expiry",
        isAlert: true,
      };
    case "prefix_mutation":
      return {
        label: lang === "ko" ? "프리픽스 붕괴" : "Prefix Drift",
        isAlert: true,
      };
    case "model_switch":
      return {
        label: lang === "ko" ? "모델 전환" : "Model Switch",
        isAlert: false,
      };
    case "subagent_cold":
      return {
        label: lang === "ko" ? "서브 콜드스타트" : "Subagent Cold",
        isAlert: true,
      };
  }
}

export function CacheXrayDashboard({
  lang,
  telemetry,
}: CacheXrayDashboardProps) {
  const t = DICT[lang];
  const isDemo = Boolean(telemetry.isDemoSample);

  const totalWrites = Math.max(1, telemetry.cacheCreationTokens);
  const coldPct = Number(
    ((telemetry.coldStartWriteTokens / totalWrites) * 100).toFixed(1),
  );
  const incrPct = Number(
    ((telemetry.incrementalWriteTokens / totalWrites) * 100).toFixed(1),
  );
  const bustPct = Number(
    Math.max(0, 100 - coldPct - incrPct).toFixed(1),
  );

  const mbScanned = (telemetry.totalBytesScanned / 1_000_000).toFixed(1);
  const daily = telemetry.dailyTrend;
  const maxBustUsd = Math.max(0.1, ...daily.map((d) => d.bustExtraUsd));

  return (
    <section
      aria-label={t.xrayTitle}
      className="draft-plate space-y-5 rounded-[2px] bg-[var(--paper-elevated)] p-5 sm:p-6"
    >
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule-strong)] pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)]">
              {t.xrayTitle} ({telemetry.days}d)
            </h2>
            <span
              className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-bold tracking-wide ${
                isDemo
                  ? "border-[var(--leak)] bg-[var(--leak-wash)] text-[var(--leak-text)]"
                  : "border-[var(--rule-strong)] bg-[var(--paper)] text-[var(--ink)]"
              }`}
            >
              {isDemo ? t.xrayDemoBadge : t.xrayVerifiedBadge}
            </span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
            {telemetry.sessionsCount.toLocaleString()} sessions ·{" "}
            {telemetry.turnsCount.toLocaleString()} turns (Main{" "}
            {telemetry.mainTurns.toLocaleString()} / Subagent{" "}
            {telemetry.subagentTurns.toLocaleString()}) ·{" "}
            {telemetry.filesScanned} files ({mbScanned} MB in{" "}
            {telemetry.parseDurationMs}ms)
          </p>
        </div>
      </div>

      {/* Top 4 KPI Readouts */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            {t.xrayOverallHit}
          </p>
          <p className="mt-1 font-mono text-3xl font-bold tracking-tight text-[var(--ink)] tabular-nums">
            {telemetry.cacheHitRatePct}%
          </p>
          <p className="mt-1 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
            {formatCompactTokens(telemetry.cacheReadTokens)} read ·{" "}
            {formatCompactTokens(telemetry.cacheCreationTokens)} written
          </p>
        </div>

        <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            {t.xrayMainVsSub}
          </p>
          <div className="mt-2 space-y-2">
            <div>
              <div className="flex items-center justify-between font-mono text-xs font-bold tabular-nums">
                <span className="text-[var(--ink)]">
                  Main{" "}
                  <span className="text-[10px] font-normal text-[var(--ink-muted)]">
                    (n={(telemetry.mainWarmTurns ?? telemetry.mainTurns).toLocaleString()})
                  </span>
                </span>
                <span className="text-[var(--ink)]">
                  {telemetry.mainCacheHitRatePct !== null
                    ? `${telemetry.mainCacheHitRatePct}%`
                    : "--"}
                </span>
              </div>
              <div className="mt-1 h-2 overflow-hidden bg-[var(--paper-recessed)]">
                <div
                  style={{ width: `${telemetry.mainCacheHitRatePct ?? 0}%` }}
                  className="h-full bg-[var(--ink)]"
                />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between font-mono text-xs font-bold tabular-nums">
                <span className="text-[var(--ink)]">
                  Subagent{" "}
                  <span className="text-[10px] font-normal text-[var(--ink-muted)]">
                    (n={(telemetry.subagentWarmTurns ?? telemetry.subagentTurns).toLocaleString()}
                    {telemetry.subagentChainsCount ?? telemetry.subagentGapStats?.chainsCount
                      ? `/${telemetry.subagentChainsCount ?? telemetry.subagentGapStats?.chainsCount}ch`
                      : ""}
                    )
                  </span>
                </span>
                <span
                  className={
                    telemetry.subagentCacheHitRatePct !== null &&
                    telemetry.subagentCacheHitRatePct < 50
                      ? "text-[var(--leak-text)]"
                      : "text-[var(--ink)]"
                  }
                >
                  {telemetry.subagentCacheHitRatePct !== null
                    ? `${telemetry.subagentCacheHitRatePct}%`
                    : "--"}
                </span>
              </div>
              <div className="mt-1 h-2 overflow-hidden bg-[var(--paper-recessed)]">
                <div
                  style={{ width: `${telemetry.subagentCacheHitRatePct ?? 0}%` }}
                  className={`h-full ${
                    telemetry.subagentCacheHitRatePct !== null &&
                    telemetry.subagentCacheHitRatePct < 50
                      ? "bg-[var(--leak)]"
                      : "bg-[var(--ink-secondary)]"
                  }`}
                />
              </div>
            </div>
            <p className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
              {lang === "ko"
                ? `첫 턴 제외 기준${
                    telemetry.subagentCacheHitRateInclColdPct != null
                      ? ` · 서브 포함 ${telemetry.subagentCacheHitRateInclColdPct}%`
                      : ""
                  }${
                    telemetry.subagentColdStartWriteTokens
                      ? ` · 콜드 ${formatCompactTokens(telemetry.subagentColdStartWriteTokens)}`
                      : ""
                  }${
                    telemetry.singleTurnSubagentChains
                      ? ` · 1턴 체인 ${telemetry.singleTurnSubagentChains} 제외`
                      : ""
                  }`
                : `Excl. Turn 1${
                    telemetry.subagentCacheHitRateInclColdPct != null
                      ? ` · Sub incl. ${telemetry.subagentCacheHitRateInclColdPct}%`
                      : ""
                  }${
                    telemetry.subagentColdStartWriteTokens
                      ? ` · cold ${formatCompactTokens(telemetry.subagentColdStartWriteTokens)}`
                      : ""
                  }${
                    telemetry.singleTurnSubagentChains
                      ? ` · ${telemetry.singleTurnSubagentChains} 1-turn excl.`
                      : ""
                  }`}
            </p>
          </div>
        </div>

        <div className="rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] p-4">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--leak-text)]">
            {t.xrayAvoidableBust}
          </p>
          <p className="mt-1 font-mono text-3xl font-bold tracking-tight text-[var(--leak-text)] tabular-nums">
            ${telemetry.avoidableBustExtraUsd.toFixed(2)}
          </p>
          <p className="mt-1 text-[11px] leading-snug text-[var(--ink)] tabular-nums">
            {telemetry.cacheBustEvents} busts · {t.xrayAvoidableSub}
          </p>
        </div>

        <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            {t.xrayTotalSpend}
          </p>
          <p className="mt-1 font-mono text-3xl font-bold tracking-tight text-[var(--ink)] tabular-nums">
            ${telemetry.estimatedActualCostUsd.toFixed(2)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
            5m: {formatCompactTokens(telemetry.ephemeral5mTokens)} · 1h:{" "}
            {formatCompactTokens(telemetry.ephemeral1hTokens)}
          </p>
        </div>
      </div>

      {/* Honest 3-Bucket Cache Anatomy + Root Causes */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-3 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
              01 / {t.xrayThreeBucketTitle}
            </h3>
            <span className="font-mono text-xs font-bold text-[var(--ink)] tabular-nums">
              Total Surcharge: ${telemetry.totalCacheWriteSurchargeUsd.toFixed(2)}
            </span>
          </div>

          <div className="flex h-3 w-full overflow-hidden border border-[var(--rule-strong)] bg-[var(--paper-recessed)]">
            <div
              style={{ width: `${coldPct}%` }}
              className="bg-[var(--ink-muted)]"
              title={`${t.xrayBucketCold}: ${coldPct}%`}
            />
            <div
              style={{ width: `${incrPct}%` }}
              className="bg-[var(--ink-secondary)]"
              title={`${t.xrayBucketIncr}: ${incrPct}%`}
            />
            <div
              style={{ width: `${bustPct}%` }}
              className="bg-[var(--leak)]"
              title={`${t.xrayBucketBust}: ${bustPct}%`}
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] p-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
                <span className="h-2.5 w-2.5 shrink-0 bg-[var(--ink-muted)]" />
                <span className="truncate">{t.xrayBucketCold}</span>
              </div>
              <p className="mt-1 font-mono text-sm font-bold text-[var(--ink)] tabular-nums">
                ${telemetry.coldStartExtraUsd.toFixed(2)}
              </p>
              <p className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                {formatCompactTokens(telemetry.coldStartWriteTokens)} ({coldPct}%)
              </p>
            </div>

            <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] p-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink)]">
                <span className="h-2.5 w-2.5 shrink-0 bg-[var(--ink-secondary)]" />
                <span className="truncate">{t.xrayBucketIncr}</span>
              </div>
              <p className="mt-1 font-mono text-sm font-bold text-[var(--ink)] tabular-nums">
                ${telemetry.incrementalExtraUsd.toFixed(2)}
              </p>
              <p className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                {formatCompactTokens(telemetry.incrementalWriteTokens)} ({incrPct}%)
              </p>
            </div>

            <div className="rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] p-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--leak-text)]">
                <span className="h-2.5 w-2.5 shrink-0 bg-[var(--leak)]" />
                <span className="truncate">{t.xrayBucketBust}</span>
              </div>
              <p className="mt-1 font-mono text-sm font-bold text-[var(--leak-text)] tabular-nums">
                ${telemetry.avoidableBustExtraUsd.toFixed(2)}
              </p>
              <p className="font-mono text-[10px] text-[var(--ink)] tabular-nums">
                {formatCompactTokens(telemetry.cacheBustWriteTokens)} ({bustPct}%)
              </p>
            </div>
          </div>
        </div>

        {/* Mid-Session Bust Root Causes */}
        <div className="space-y-3 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 lg:col-span-5">
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
            02 / {t.xrayCausesTitle}
          </h3>

          <div className="space-y-2">
            {(
              [
                {
                  key: "ttl",
                  label: t.xrayCauseTtl,
                  bucket: telemetry.bustByReason.ttlExpiry,
                  isLeak: true,
                },
                {
                  key: "prefix",
                  label: t.xrayCausePrefix,
                  bucket: telemetry.bustByReason.prefixMutation,
                  isLeak: true,
                },
                {
                  key: "model",
                  label: t.xrayCauseModel,
                  bucket: telemetry.bustByReason.modelSwitch,
                  isLeak: false,
                },
              ] as const
            ).map(({ key, label, bucket, isLeak }) => {
              const pct =
                telemetry.avoidableBustExtraUsd > 0
                  ? Math.round(
                      (bucket.extraUsd / telemetry.avoidableBustExtraUsd) * 100,
                    )
                  : 0;
              return (
                <div
                  key={key}
                  className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] px-3 py-2"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--ink)]">
                      {label}
                    </span>
                    <span className="font-mono font-bold text-[var(--ink)] tabular-nums">
                      {bucket.events}× · ${bucket.extraUsd.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden bg-[var(--paper-recessed)]">
                    <div
                      style={{ width: `${Math.max(bucket.events > 0 ? 4 : 0, pct)}%` }}
                      className={`h-full ${isLeak ? "bg-[var(--leak)]" : "bg-[var(--ink)]"}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Daily Trend SVG Chart + Model Breakdown */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
              03 / {t.xrayDailyTitle}
            </h3>
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
              {lang === "ko" ? "막대: 일별 캐시 붕괴비 ($)" : "Bars: Daily Bust Extra ($)"}
            </span>
          </div>

          {daily.length > 0 ? (
            <div className="space-y-2">
              <svg
                viewBox="0 0 560 150"
                className="h-36 w-full overflow-visible"
                role="img"
                aria-label={t.xrayDailyTitle}
              >
                {[0, 0.5, 1].map((tick) => {
                  const yPos = 114 - tick * 88;
                  return (
                    <line
                      key={tick}
                      x1={28}
                      x2={550}
                      y1={yPos}
                      y2={yPos}
                      stroke="var(--rule)"
                      strokeDasharray="3 3"
                    />
                  );
                })}
                {daily.map((d, idx) => {
                  const slotW = (550 - 34) / Math.max(1, daily.length);
                  const barW = Math.min(34, Math.max(12, slotW * 0.58));
                  const cx = 34 + idx * slotW + slotW / 2;
                  const barH = Math.max(
                    d.bustExtraUsd > 0 ? 4 : 2,
                    Math.round((d.bustExtraUsd / maxBustUsd) * 84),
                  );
                  const by = 114 - barH;
                  return (
                    <g key={d.date}>
                      <rect
                        x={cx - barW / 2}
                        y={by}
                        width={barW}
                        height={barH}
                        rx={1}
                        fill={d.bustExtraUsd > 0 ? "var(--leak)" : "var(--ink)"}
                      >
                        <title>
                          {`${d.date}: $${d.bustExtraUsd.toFixed(2)} bust extra (${d.bustEvents} events, ${d.cacheHitRatePct}% hit, ${d.turns} turns)`}
                        </title>
                      </rect>
                      <text
                        x={cx}
                        y={Math.max(14, by - 5)}
                        textAnchor="middle"
                        fill="var(--ink)"
                        className="font-mono text-[9px] font-bold"
                      >
                        $
                        {d.bustExtraUsd >= 10
                          ? d.bustExtraUsd.toFixed(0)
                          : d.bustExtraUsd.toFixed(1)}
                      </text>
                      <text
                        x={cx}
                        y={132}
                        textAnchor="middle"
                        fill="var(--ink-muted)"
                        className="font-mono text-[9px]"
                      >
                        {d.date.slice(5)}
                      </text>
                      <text
                        x={cx}
                        y={144}
                        textAnchor="middle"
                        fill="var(--ink-secondary)"
                        className="font-mono text-[8px] font-semibold"
                      >
                        {d.cacheHitRatePct}%
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">No daily data.</p>
          )}
        </div>

        <div className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 lg:col-span-5">
          <h3 className="mb-3 font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
            04 / {t.xrayModelsTitle}
          </h3>
          <div className="space-y-2.5">
            {telemetry.modelBreakdown.map((m) => (
              <div key={m.model} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-semibold text-[var(--ink)]">
                    {m.model}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-bold text-[var(--ink)] tabular-nums">
                    ${m.estimatedCostUsd.toFixed(2)} ({m.sharePct}%) ·{" "}
                    <span className="text-[var(--ink-secondary)]">
                      {m.cacheHitRatePct}% hit
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden bg-[var(--paper-recessed)]">
                  <div
                    style={{ width: `${Math.max(3, m.sharePct)}%` }}
                    className="h-full bg-[var(--ink)]"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Worst Sessions + Prescriptions */}
      <div className="grid gap-4 lg:grid-cols-12">
        {telemetry.worstSessions.length > 0 && (
          <div className="overflow-hidden rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 lg:col-span-7">
            <h3 className="mb-3 font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
              05 / {t.xrayWorstTitle}
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--rule-strong)] font-mono text-[11px] text-[var(--ink-muted)]">
                    <th className="pb-2 pr-2 font-semibold">Session</th>
                    <th className="px-2 pb-2 text-right font-semibold">Turns</th>
                    <th className="px-2 pb-2 text-right font-semibold">Hit %</th>
                    <th className="px-2 pb-2 text-right font-semibold">Busts</th>
                    <th className="px-2 pb-2 font-semibold">Top Cause</th>
                    <th className="pb-2 pl-2 text-right font-semibold">Bust Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {telemetry.worstSessions.map((ws) => {
                    const rb = reasonBadge(ws.dominantReason, lang);
                    return (
                      <tr key={ws.label}>
                        <td className="py-2 pr-2 font-mono font-semibold text-[var(--ink)]">
                          {ws.label}
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">
                          {ws.turns}
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-semibold text-[var(--ink)]">
                          {ws.cacheHitRatePct}%
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-[var(--ink)]">
                          {ws.bustEvents}
                        </td>
                        <td className="px-2 py-2">
                          <span
                            className={`inline-block whitespace-nowrap rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-bold ${
                              rb.isAlert
                                ? "border-[var(--leak)] bg-[var(--leak-wash)] text-[var(--leak-text)]"
                                : "border-[var(--rule)] bg-[var(--paper-recessed)] text-[var(--ink)]"
                            }`}
                          >
                            {rb.label}
                          </span>
                        </td>
                        <td className="py-2 pl-2 text-right font-mono font-bold text-[var(--leak-text)]">
                          ${ws.avoidableBustExtraUsd.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div
          className={`space-y-2.5 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-4 ${
            telemetry.worstSessions.length > 0 ? "lg:col-span-5" : "lg:col-span-12"
          }`}
        >
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--ink)]">
            06 / {t.xrayRxTitle}
          </h3>
          {telemetry.prescriptions.length === 0 ? (
            <div className="rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-3 font-mono text-xs font-medium text-[var(--ink)]">
              [OK]{" "}
              {lang === "ko"
                ? "주요 캐시 붕괴 패턴 없이 안정적으로 적중 중입니다."
                : "Clean cache hygiene! No major mid-session bust patterns detected."}
            </div>
          ) : (
            <div className="space-y-2">
              {telemetry.prescriptions.map((rx) => (
                <div
                  key={rx.id}
                  className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-bold text-[var(--ink)]">
                      {lang === "ko" ? rx.titleKo : rx.titleEn}
                    </p>
                    {rx.impactUsd >= 0.01 && (
                      <span className="shrink-0 rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--leak-text)] tabular-nums">
                        ${rx.impactUsd.toFixed(2)}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                    {lang === "ko" ? rx.detailKo : rx.detailEn}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
