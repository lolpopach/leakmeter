import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { buildFixReport } from "./fix.mjs";
import {
  defaultStatuslineCacheDir,
  readLimitObservations,
  summarizeLimitObservations,
} from "./limitLog.mjs";
import { scanProject } from "./scanner.mjs";
import {
  auditSessionsByAgent,
  normalizeSessionAgent,
} from "./sessionAudit.mjs";
import { formatMissCauseLabel, formatResetCountdown } from "./statusline.mjs";

export { renderWatchSkillsOverlay } from "./skills.mjs";

const ANSI_RE = /\x1b\[[0-9;]*m/g;

// Plain-language "what it is / what to do" per scanner rule; `a` = first affected item.
const FINDING_GUIDE = {
  CLAUDE_MD_BLOAT: (a) => [`매 세션 읽는 지침 파일이 큼 — ${a}`, "이력·기록은 다른 파일로 옮기고 '필요할 때 읽기' 링크만 남기기"],
  APPEND_ONLY_LOG_DRIFT: (a) => [`계속 덧붙는 기록 섹션 — ${a}`, "지난 기록은 지우거나 별도 파일로, 지금 상태만 남기기"],
  MCP_HEAVY_OUTLIER: (a) => [`도구 설명이 큰 MCP — ${a}`, "이 프로젝트에서 안 쓰면 끄기 (/mcp 에서 disable)"],
  MCP_SERVER_COUNT: () => ["MCP 서버가 많음", "안 쓰는 서버 끄기 (/mcp)"],
  MCP_TOKEN_OVERLOAD: () => ["MCP 도구 설명이 시작 토큰 대부분", "안 쓰는 서버 끄기 (/mcp)"],
  SECRET_EXPOSURE_RISK: (a, f) =>
    f?.scope === "global"
      ? [
          `PC 전역 설정에 평문 토큰 — ${a}`,
          "로컬 전용(Git 미포함) · 전환 시 `leakmeter fix --apply --global`",
        ]
      : [
          `설정 파일에 토큰 평문 — ${a}`,
          "토큰 재발급 후, MCP 헤더면 headersHelper(예: gh auth token)로 바꾸기",
        ],
  PROMPT_CACHE_BREAKER: (a) => [`캐시를 깨는 시각/날짜 값 — ${a}`, "날짜만이면 무시해도 됨, 시각이면 `leakmeter fix --apply`"],
  SKILL_ALWAYS_LOADED: (a) => [`항상 로드되는 스킬 — ${a}`, "필요할 때만 불러오도록 설명을 짧게"],
  VERBOSE_EXAMPLES_INLINE: (a) => [`지침에 긴 코드 예시 — ${a}`, "예시는 별도 파일로 옮기기 (`leakmeter fix --apply`)"],
  DUPLICATE_RULES: (a) => [`중복 규칙 — ${a}`, "한 곳에만 남기기 (`leakmeter fix --apply`)"],
  MEMORY_TRUNCATION_RISK: (a) => [`메모리 파일이 잘릴 수 있음 — ${a}`, "200줄 아래로 줄이기 (`leakmeter fix --apply`)"],
  MISSING_MODULAR_POINTERS: () => ["지침이 한 파일에 몰려 있음", "주제별 파일로 나누고 링크하기 (`leakmeter fix --apply`)"],
};

export function describeFinding(f) {
  const guide = FINDING_GUIDE[f.ruleId];
  const first = Array.isArray(f.affected) && f.affected.length > 0
    ? f.affected.slice(0, 2).join(", ") + (f.affected.length > 2 ? ` 외 ${f.affected.length - 2}` : "")
    : "";
  return guide ? guide(first, f) : [f.ruleId, "leakmeter fix 참고"];
}

export function stripAnsi(str) {
  return String(str).replace(ANSI_RE, "");
}

function codePointCols(cp) {
  if (cp === undefined) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    cp === 0x26a0
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(str) {
  const clean = stripAnsi(str);
  let width = 0;
  for (const ch of clean) {
    width += codePointCols(ch.codePointAt(0));
  }
  return width;
}

/**
 * Truncate an ANSI-colored string to fit within `maxCols` display columns without breaking ANSI sequences.
 */
export function fitLine(str, maxCols) {
  const raw = String(str).replace(/[\r\n]+/g, " ");
  if (maxCols <= 0) return "";
  if (displayWidth(raw) <= maxCols) return raw;

  const target = Math.max(1, maxCols - 1);
  let cols = 0;
  let out = "";
  let i = 0;
  let sawAnsi = false;

  while (i < raw.length) {
    if (raw[i] === "\x1b" && raw[i + 1] === "[") {
      const m = raw.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) {
        out += m[0];
        sawAnsi = true;
        i += m[0].length;
        continue;
      }
    }
    const cp = raw.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = codePointCols(cp);
    if (cols + cw > target) {
      out += "…";
      break;
    }
    out += ch;
    cols += cw;
    i += ch.length;
  }

  if (sawAnsi && !out.endsWith("\x1b[0m")) {
    out += "\x1b[0m";
  }
  return out;
}

function makeBar(pct, len = 10) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return `[${"·".repeat(len)}]`;
  }
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * len);
  return `[${"█".repeat(filled)}${"░".repeat(Math.max(0, len - filled))}]`;
}

function makeScaledBar(value, min, max, len = 10) {
  if (value === null || value === undefined || !Number.isFinite(value) || max <= min) {
    return makeBar(value, len);
  }
  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const filled = Math.round(ratio * len);
  return `[${"█".repeat(filled)}${"░".repeat(Math.max(0, len - filled))}]`;
}

export function formatCompactTokens(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1000) return `${Math.round(v)}t`;
  if (v < 1_000_000) {
    const k = v / 1000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1)}Kt`;
  }
  return `${(v / 1_000_000).toFixed(1)}Mt`;
}

function formatClock(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function padRightCols(str, targetCols) {
  const w = displayWidth(str);
  return w >= targetCols ? str : `${str}${" ".repeat(targetCols - w)}`;
}

/**
 * Render full-screen ANSI dashboard frame strictly bounded to `width` columns.
 * Displays ONLY anonymized metrics and numeric telemetry — zero prompt text or raw session IDs.
 */
export function renderWatchFrame(snapshot, options = {}) {
  const width = Math.max(40, Math.min(120, Number(options.width ?? 80) || 80));
  const color = Boolean(options.color);
  const days = snapshot.days ?? 7;
  const st = snapshot.telemetry;
  const scan = snapshot.scan;

  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    red: (s) => (color ? `\x1b[31m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const lines = [];
  const divider = c.dim("─".repeat(width));

  // 1. Header
  const leftHead = `${c.bold(c.cyan(`Leakmeter Watch (${days}d)`))} ${c.dim("· 0-Upload Local")}`;
  const rightHead = `${c.dim(formatClock(snapshot.updatedAtMs ?? Date.now()))}`;
  const gapCols = Math.max(
    1,
    width - displayWidth(leftHead) - displayWidth(rightHead),
  );
  lines.push(fitLine(`${leftHead}${" ".repeat(gapCols)}${rightHead}`, width));
  lines.push(fitLine(divider, width));

  const limitSummary = snapshot.limitSummary ?? null;
  const fixReport = snapshot.fixReport ?? null;
  const nowMs = snapshot.updatedAtMs ?? Date.now();

  // 2. Subscriber Rate Limits & Observed Miss Delta
  const isSubscriber = Boolean(
    !options.apiMode &&
      limitSummary &&
      (limitSummary.latestFiveHour || limitSummary.latestSevenDay),
  );
  if (limitSummary && (limitSummary.latestFiveHour || limitSummary.latestSevenDay)) {
    const winParts = [];
    if (limitSummary.latestFiveHour) {
      const pct = Math.round(limitSummary.latestFiveHour.usedPct);
      const rst = formatResetCountdown(limitSummary.latestFiveHour.resetsAt, nowMs);
      const raw = `5h ${pct}%${rst ? ` (↺${rst})` : ""}`;
      winParts.push(pct >= 80 ? c.red(raw) : pct >= 50 ? c.yellow(raw) : raw);
    }
    if (limitSummary.latestSevenDay) {
      const pct = Math.round(limitSummary.latestSevenDay.usedPct);
      const rst = formatResetCountdown(limitSummary.latestSevenDay.resetsAt, nowMs);
      const raw = `7d ${pct}%${rst ? ` (↺${rst})` : ""}`;
      winParts.push(pct >= 80 ? c.red(raw) : pct >= 50 ? c.yellow(raw) : raw);
    }
    lines.push(fitLine(`${c.bold("한도")} ${winParts.join(" · ")}`, width));
  }

  if (limitSummary) {
    if (limitSummary.missIntervals > 0) {
      lines.push(
        fitLine(
          `${c.bold("미스 직후 한도 변화(관찰, 인과 아님):")} ` +
            c.yellow(`+${limitSummary.missWindowDeltaPct}%p`) +
            ` (${limitSummary.missEvents}회 미스)`,
          width,
        ),
      );
    } else if (limitSummary.totalEntries > 0) {
      lines.push(
        fitLine(
          c.dim("미스 직후 한도 변화(관찰, 인과 아님): 구간 집계 대기"),
          width,
        ),
      );
    }

    const causeEntries = Object.entries(limitSummary.missCauses ?? {}).sort(
      (a, b) => b[1] - a[1],
    );
    if (causeEntries.length > 0) {
      const dist = causeEntries
        .slice(0, 4)
        .map(([k, v]) => `${formatMissCauseLabel(k, "ko")} ${v}`)
        .join(" · ");
      lines.push(fitLine(`${c.bold("미스 원인:")} ${dist}`, width));
    }
  }

  if (fixReport && Array.isArray(fixReport.prescriptions)) {
    const count = fixReport.prescriptions.length;
    if (count > 0) {
      const fixCauseLabel = (cause) =>
        cause === "subagent_low_hit" ? "서브저적중" : formatMissCauseLabel(cause, "ko");
      const topLabels = fixReport.prescriptions
        .slice(0, 2)
        .map((p) => fixCauseLabel(p.cause))
        .join(", ");
      lines.push(
        fitLine(
          `${c.bold("처방:")} ${topLabels} 등 ${count}건 ${c.cyan("→ leakmeter fix")}`,
          width,
        ),
      );
    } else {
      lines.push(fitLine(`${c.bold("처방:")} ${c.green("특이사항 없음")}`, width));
    }
  }

  if (
    (limitSummary && (limitSummary.latestFiveHour || limitSummary.latestSevenDay || limitSummary.totalEntries > 0)) ||
    (fixReport && Array.isArray(fixReport.prescriptions))
  ) {
    lines.push(fitLine(divider, width));
  }

  // 3. Per-agent summary lines (only agents with data or explicit telemetry status)
  const sessionAudit = snapshot.sessionAudit ?? null;
  const activeAgentIds = (sessionAudit?.activeAgents ?? []).filter(
    (id) => sessionAudit?.byAgent?.[id],
  );
  if (activeAgentIds.length > 0) {
    const labelMap = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };
    lines.push(fitLine(c.bold(c.cyan("에이전트별 캐시 (첫 턴 제외)")), width));
    for (const id of activeAgentIds) {
      const a = sessionAudit.byAgent[id];
      const name = padRightCols(labelMap[id] ?? id, 8);
      if (a.turnsCount === 0 && a.statusMessageKo) {
        lines.push(fitLine(`  ${name} ${c.dim(a.statusMessageKo.split(" — ")[0])}`, width));
        continue;
      }
      if (a.turnsCount === 0) continue;
      const mStr = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
      const sStr = a.subagentCacheHitRatePct !== null ? `${a.subagentCacheHitRatePct}%` : "--";
      const missedStr = isSubscriber
        ? `${(a.missedSavingsTokens ?? 0).toLocaleString()}t`
        : a.missedSavingsUsd !== null
          ? `$${a.missedSavingsUsd.toFixed(2)}${a.unverifiedMissedTokens > 0 ? `+${a.unverifiedMissedTokens.toLocaleString()}t` : ""}`
          : `${(a.missedSavingsTokens ?? 0).toLocaleString()}t(미확인)`;
      const writeStr = isSubscriber
        ? a.writeSurchargeStatus === "surcharge"
          ? `${(a.cacheCreationTokens ?? 0).toLocaleString()}t쓰기`
          : a.writeSurchargeLabelKo
        : a.writeSurchargeLabelKo;
      lines.push(
        fitLine(
          `  ${c.bold(name)} 메인 ${mStr}(n=${a.mainWarmTurns ?? 0}) 서브 ${sStr}(n=${a.subagentWarmTurns ?? 0}) · 놓친 ${missedStr} · 쓰기 ${writeStr}`,
          width,
        ),
      );
    }
    lines.push(fitLine(divider, width));
  }

  // 4. Main vs Subagent & Cache Leak Summary (Turn-1 cold start excluded for fair comparison)
  const mainPct = st?.mainCacheHitRatePct ?? null;
  const subPct = st?.subagentCacheHitRatePct ?? null;
  const subWarmN = st?.subagentWarmTurns ?? st?.subagentTurns ?? 0;
  const subChainsN = st?.subagentChainsCount ?? st?.subagentGapStats?.chainsCount ?? 0;
  const singleTurnSubN = st?.singleTurnSubagentChains ?? 0;
  const subInclPct = st?.subagentCacheHitRateInclColdPct ?? null;
  const subColdTok = st?.subagentColdStartWriteTokens ?? 0;
  const mainWarmN = st?.mainWarmTurns ?? st?.mainTurns ?? 0;

  const overallPct = st ? `${st.cacheHitRatePct}%` : "N/A";
  const mainStr = mainPct !== null ? `${mainPct}%` : "--";
  const subStr =
    subWarmN === 0 || subPct === null
      ? "--"
      : `${subPct}%`;
  const subShowWarn = subWarmN >= 5 && subPct !== null && subPct < 50;
  const subWarn = subShowWarn ? c.yellow(" ⚠") : "";

  const hitLine =
    `${c.bold("적중률")} ${c.bold(overallPct)}  ` +
    `메인 ${c.green(mainStr)} ${c.green(makeBar(mainPct, 8))}  ` +
    `서브 ${subShowWarn ? c.yellow(subStr) : c.cyan(subStr)} ${makeBar(subWarmN === 0 ? null : subPct, 8)}${subWarn}`;
  lines.push(fitLine(hitLine, width));

  if (st) {
    const sampleParts = [
      `첫 턴 제외: 메인 n=${mainWarmN}`,
      `서브 n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}체인` : ""}${subWarmN > 0 && subWarmN < 5 ? "·소표본" : ""}`,
    ];
    if (singleTurnSubN > 0) sampleParts.push(`1턴제외 ${singleTurnSubN}`);
    if (subInclPct !== null) sampleParts.push(`포함 ${subInclPct}%`);
    if (subColdTok > 0) sampleParts.push(`콜드 ${subColdTok.toLocaleString()}t`);
    lines.push(fitLine(c.dim(`  ${sampleParts.join(" · ")}`), width));
  }

  if (st) {
    const ttlC = st.bustByReason.ttlExpiry.events;
    const preC = st.bustByReason.prefixMutation.events;
    const modC = st.bustByReason.modelSwitch.events;
    if (isSubscriber) {
      lines.push(
        fitLine(
          `${c.bold("중도붕괴")} ${st.cacheBustEvents > 0 ? c.yellow(`${st.cacheBustEvents}회`) : c.green("0회")} ` +
            `(TTL ${ttlC} · Prefix ${preC} · Model ${modC})  |  재작성 ${st.cacheBustWriteTokens.toLocaleString()}t`,
          width,
        ),
      );
      lines.push(
        fitLine(
          `${c.dim("캐시 쓰기 내역:")} 콜드 ${formatCompactTokens(st.coldStartWriteTokens)} · 정상 ${formatCompactTokens(st.incrementalWriteTokens)} · 붕괴 ${formatCompactTokens(st.cacheBustWriteTokens)} (${st.sessionsCount}세션·${st.turnsCount.toLocaleString()}턴)`,
          width,
        ),
      );
    } else {
      const bustUsd = `$${st.avoidableBustExtraUsd.toFixed(2)}`;
      const spendUsd = `$${st.estimatedActualCostUsd.toFixed(2)}`;
      lines.push(
        fitLine(
          `${c.bold("누수(중도붕괴)")} ${st.avoidableBustExtraUsd > 0 ? c.yellow(bustUsd) : c.green(bustUsd)} ` +
            `(${st.cacheBustEvents}회: TTL ${ttlC} · Prefix ${preC} · Model ${modC})  |  지출 ${spendUsd}`,
          width,
        ),
      );
      lines.push(
        fitLine(
          `${c.dim("캐시 쓰기 추가비용(지출의 일부):")} 콜드 $${st.coldStartExtraUsd.toFixed(2)} · 정상 $${st.incrementalExtraUsd.toFixed(2)} · 붕괴 $${st.avoidableBustExtraUsd.toFixed(2)} (${st.sessionsCount}세션·${st.turnsCount.toLocaleString()}턴)`,
          width,
        ),
      );
    }
  } else {
    lines.push(fitLine(c.dim("최근 세션 JSONL 로그 없음"), width));
  }

  lines.push(fitLine(divider, width));

  // 3. 7-Day Trend (relative zoom when hit rates cluster tightly)
  const trendPts = (st?.dailyTrend ?? []).slice(-7);
  let scaleMin = 0;
  let scaleMax = 100;
  let useZoomScale = false;
  if (trendPts.length >= 2) {
    const rates = trendPts.map((pt) => pt.cacheHitRatePct);
    const minRate = Math.min(...rates);
    const maxRate = Math.max(...rates);
    if (minRate >= 70 && maxRate - minRate >= 0.5 && maxRate - minRate < 30) {
      scaleMin = Math.max(0, Math.floor((minRate - 2) / 5) * 5);
      scaleMax = Math.min(100, Math.ceil((maxRate + 1) / 5) * 5);
      if (scaleMax > scaleMin) useZoomScale = true;
    }
  }
  lines.push(
    fitLine(
      c.bold(
        c.cyan(
          useZoomScale
            ? `7일 추세 (${days}d Trend · ${scaleMin}–${scaleMax}% 확대)`
            : `7일 추세 (${days}d Trend)`,
        ),
      ),
      width,
    ),
  );
  if (trendPts.length === 0) {
    lines.push(fitLine(c.dim("  표시할 일별 추세 데이터가 없습니다."), width));
  } else {
    for (const pt of trendPts) {
      const mmdd = pt.date.slice(5);
      const turns = `${String(pt.turns).padStart(4)}턴`;
      const bar = useZoomScale
        ? makeScaledBar(pt.cacheHitRatePct, scaleMin, scaleMax, 10)
        : makeBar(pt.cacheHitRatePct, 10);
      const rate = `${pt.cacheHitRatePct.toFixed(1).padStart(5)}%`;
      const bustCnt = `bust ${String(pt.bustEvents).padStart(2)}x`;
      if (isSubscriber) {
        const row = `  ${mmdd}  ${turns}  ${pt.cacheHitRatePct >= 90 ? c.green(bar) : c.yellow(bar)}  ${rate}  ${pt.bustEvents > 0 ? c.yellow(bustCnt) : c.dim(bustCnt)}`;
        lines.push(fitLine(row, width));
      } else {
        const bustUsd = `$${pt.bustExtraUsd.toFixed(2).padStart(6)}`;
        const row = `  ${mmdd}  ${turns}  ${pt.cacheHitRatePct >= 90 ? c.green(bar) : c.yellow(bar)}  ${rate}  ${bustCnt}  ${pt.bustExtraUsd > 0 ? c.yellow(bustUsd) : c.dim(bustUsd)}`;
        lines.push(fitLine(row, width));
      }
    }
  }

  lines.push(fitLine(divider, width));

  // 4. Top 5 Worst Sessions (Strictly Anonymized)
  lines.push(
    fitLine(
      c.bold(
        c.cyan(
          isSubscriber
            ? "최악 세션 Top 5 (익명 ID · 턴수 · 붕괴)"
            : "최악 세션 Top 5 (익명 ID · 턴수 · 누수액)",
        ),
      ),
      width,
    ),
  );
  const worst = (st?.worstSessions ?? []).slice(0, 5);
  if (worst.length === 0) {
    lines.push(fitLine(c.dim("  중도 캐시 붕괴 또는 누수 세션이 없습니다."), width));
  } else {
    for (const w of worst) {
      const label = padRightCols(w.label, 22);
      const turns = `${String(w.turns).padStart(4)}턴`;
      const hit = `hit ${w.cacheHitRatePct.toFixed(1).padStart(5)}%`;
      const bust = `bust ${String(w.bustEvents).padStart(2)}x`;
      if (isSubscriber) {
        const tok = `${Math.round((w.bustWriteTokens ?? 0) / 1000).toLocaleString().padStart(5)}Kt`;
        const line = `  ${label} ${turns}  ${hit}  ${bust}  ${w.bustEvents > 0 ? c.yellow(tok) : c.dim(tok)}`;
        lines.push(fitLine(line, width));
      } else {
        const usd = `$${w.avoidableBustExtraUsd.toFixed(2).padStart(6)}`;
        const line = `  ${label} ${turns}  ${hit}  ${bust}  ${w.avoidableBustExtraUsd > 0 ? c.yellow(usd) : c.dim(usd)}`;
        lines.push(fitLine(line, width));
      }
    }
  }

  lines.push(fitLine(divider, width));

  // 5. Config Diagnostics Summary
  lines.push(fitLine(c.bold(c.cyan("설정 진단 요약 (Config Diagnostics)")), width));
  if (scan) {
    const winLabel = scan.contextWindowTokens >= 1_000_000 ? "1M" : "200K";
    const gradeColor =
      scan.grade === "S" || scan.grade === "A"
        ? c.green
        : scan.grade === "B" || scan.grade === "C"
          ? c.yellow
          : c.red;
    const hasProjectSecret = (scan.secrets ?? []).some((s) => s.scope !== "global");
    const secretLabel =
      scan.secrets.length === 0
        ? ""
        : hasProjectSecret
          ? ` · ${c.red(`시크릿 경고 ${scan.secrets.length}건`)}`
          : ` · ${c.yellow(`로컬 토큰 ${scan.secrets.length}건`)}`;
    const summaryLine =
      `  등급 ${gradeColor(c.bold(scan.grade))} (${scan.healthScore}/100) · ` +
      `시작 ${scan.startupTokens.toLocaleString()}t (${scan.contextWindowPct}% of ${winLabel}) · ` +
      `MCP ${scan.mcpServers.length}개` +
      secretLabel;
    lines.push(fitLine(summaryLine, width));

    const rank = { critical: 0, warning: 1, info: 2 };
    const findings = [...scan.findings]
      .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
      .slice(0, 4);
    if (findings.length === 0) {
      lines.push(fitLine(c.green("  • 비대화/캐시 브레이커 규칙 위반 없음"), width));
    } else {
      for (const f of findings) {
        const tag =
          f.ruleId === "SECRET_EXPOSURE_RISK" && f.scope === "global"
            ? c.yellow("[주의·로컬]")
            : f.severity === "critical"
              ? c.red("[긴급]")
              : f.severity === "warning"
                ? c.yellow("[주의]")
                : c.dim("[참고]");
        const save =
          f.saveableTokens > 0
            ? c.green(` (줄이면 -${f.saveableTokens.toLocaleString()}t/세션)`)
            : "";
        const [what, todo] = describeFinding(f);
        lines.push(fitLine(`  ${tag} ${what}${save}`, width));
        lines.push(fitLine(`         ${c.cyan("→")} ${todo}`, width));
      }
    }
  }

  lines.push(fitLine(divider, width));
  if (options.toast) {
    lines.push(fitLine(`  ${c.green(options.toast)}`, width));
  }
  lines.push(
    fitLine(
      c.dim("[f] 보완 미리보기  [s] 스킬 추천·정리  [u] 되돌리기  [r] 갱신  [q] 종료"),
      width,
    ),
  );

  return `${lines.join("\n")}\n`;
}

export function renderWatchFixOverlay(plan, options = {}) {
  const width = Math.max(40, Math.min(120, Number(options.width ?? 80) || 80));
  const color = Boolean(options.color);
  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const lines = [];
  const div = c.dim("─".repeat(width));
  const saved = plan?.estimatedSavedTokens ?? 0;
  lines.push(
    fitLine(
      `${c.bold(c.cyan("Leakmeter 자동 보완 미리보기"))} ${c.dim(`· 안전 예상 -${saved.toLocaleString()}t`)}`,
      width,
    ),
  );
  lines.push(fitLine(div, width));

  const proj = plan?.projectActions ?? [];
  const glob = plan?.globalActions ?? [];
  if (proj.length === 0 && glob.length === 0) {
    lines.push(fitLine(c.green("  자동 보완할 항목이 없습니다."), width));
  } else {
    for (const a of proj) {
      const tag = a.risk === "safe" ? c.green("[PROJECT]") : c.yellow("[OPT-IN]");
      const sv = a.estimatedSavedTokens > 0 ? c.green(` -${a.estimatedSavedTokens}t`) : "";
      lines.push(fitLine(`  ${tag} ${c.bold(a.titleKo)}${sv}`, width));
      lines.push(fitLine(`         ${c.dim(a.detailKo)}`, width));
    }
    for (const a of glob) {
      lines.push(fitLine(`  ${c.yellow("[GLOBAL]")} ${c.bold(a.titleKo)}`, width));
      lines.push(fitLine(`         ${c.dim(a.detailKo)}`, width));
    }
  }

  lines.push(fitLine(div, width));
  if (plan?.hasProjectFixes) {
    lines.push(
      fitLine(
        `${c.green("[y]")} 안전 프로젝트 보완 적용  ${c.dim("[u] 되돌리기  [f/Esc/b] 돌아가기  [q] 종료")}`,
        width,
      ),
    );
  } else {
    lines.push(
      fitLine(c.dim("[u] 되돌리기  [f/Esc/b] 돌아가기  [r] 갱신  [q] 종료"), width),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function collectWatchSnapshot(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days ?? 7) || 7));
  const targetDir = options.targetDir ?? ".";
  const homeDir = options.homeDir ?? os.homedir();
  const cacheDir = options.cacheDir ?? defaultStatuslineCacheDir();
  const nowMs = options.nowMs ?? Date.now();
  const claudeProjectsDir =
    options.claudeProjectsDir ?? path.join(homeDir, ".claude", "projects");
  const sessionAgent = normalizeSessionAgent(options.agent ?? "all");

  const sessionAudit = auditSessionsByAgent({
    agent: sessionAgent,
    days,
    nowMs,
    homeDir,
    claudeProjectsDir,
    codexSessionsDir: options.codexSessionsDir,
    opencodeDir: options.opencodeDir,
  });
  const telemetry =
    sessionAudit.byAgent.claude ??
    (sessionAgent !== "all" ? sessionAudit.byAgent[sessionAgent] : null) ??
    null;
  const scanAgent =
    sessionAgent === "codex" ? "codex" : options.agent && !["all", "claude", "opencode"].includes(String(options.agent).toLowerCase()) ? options.agent : "claude-code-tool-search";
  const scan = scanProject(targetDir, {
    projectOnly: Boolean(options.projectOnly),
    agent: scanAgent,
    includeSystemBaseline: true,
    homeDir,
  });
  const observations =
    options.observations ??
    (sessionAgent === "all" || sessionAgent === "claude"
      ? readLimitObservations({ cacheDir, days, nowMs })
      : []);
  const limitSummary = summarizeLimitObservations(observations, { nowMs, days });
  const fixReport = buildFixReport({
    targetDir,
    days,
    nowMs,
    homeDir,
    cacheDir,
    claudeProjectsDir,
    codexSessionsDir: options.codexSessionsDir,
    opencodeDir: options.opencodeDir,
    agent: sessionAgent,
    projectOnly: Boolean(options.projectOnly),
    scan,
    telemetry,
    sessionAudit,
    observations,
  });

  return {
    days,
    updatedAtMs: nowMs,
    telemetry,
    sessionAudit,
    scan,
    limitSummary,
    fixReport,
  };
}

function collectWatchTargets(claudeProjectsDir, targetDir) {
  const dirs = [];
  const absTarget = path.resolve(targetDir || ".");
  if (fs.existsSync(absTarget)) dirs.push(absTarget);

  if (claudeProjectsDir && fs.existsSync(claudeProjectsDir)) {
    dirs.push(claudeProjectsDir);
    try {
      const subdirs = fs
        .readdirSync(claudeProjectsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const full = path.join(claudeProjectsDir, e.name);
          try {
            return { full, mtimeMs: fs.statSync(full).mtimeMs };
          } catch {
            return { full, mtimeMs: 0 };
          }
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 24);
      for (const sd of subdirs) dirs.push(sd.full);
    } catch {
      // ignore unreadable projects dir
    }
  }
  return dirs;
}

// Korean 2-set layout sends jamo for the same physical keys (f → ㄹ), so map them back.
const HANGUL_KEYS = { ㄹ: "f", ㄴ: "s", ㅂ: "q", ㅃ: "q", ㅕ: "u", ㄱ: "r", ㄲ: "r", ㅛ: "y", ㅠ: "b" };

export function normalizeWatchKey(raw) {
  if (raw === "\u0003" || raw === "\u001b") return raw;
  if (raw.startsWith("\u001b")) return ""; // arrow keys and other escape sequences
  const ch = [...raw.trim()].pop() ?? "";
  return (HANGUL_KEYS[ch] ?? ch).toLowerCase();
}

/**
 * Run interactive full-screen `leakmeter watch` dashboard with fs.watch + polling fallback.
 */
export async function runWatchDashboard(options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stdin = options.stdin ?? process.stdin;
  const once = Boolean(options.once);
  const intervalMs = Math.max(500, Number(options.intervalMs ?? 3000) || 3000);
  const isTty = Boolean(stdout.isTTY);
  const useColor = options.color ?? isTty;

  let mode = "main"; // "main" | "fix" | "skills"
  let toast = null;
  let lastSnapshot = null;
  let cachedPlan = null;
  let cachedSkills = null;

  let lastFrame = null;
  const writeFrame = (frame) => {
    if (once) {
      stdout.write(frame);
      return;
    }
    if (frame === lastFrame) return;
    lastFrame = frame;
    if (isTty) {
      // Overwrite in place (no full clear = no flash); 2026 = synchronized update where supported.
      stdout.write(`\x1b[?2026h\x1b[H${frame.replace(/\n/g, "\x1b[K\n")}\x1b[K\x1b[J\x1b[?2026l`);
    } else {
      stdout.write(`\n${frame}`);
    }
  };

  const draw = () => {
    const width = stdout.columns || 80;
    const height = stdout.rows || 24;
    if (mode === "fix" && cachedPlan) {
      writeFrame(renderWatchFixOverlay(cachedPlan, { width, height, color: useColor }));
      return;
    }
    if (mode === "skills" && cachedSkills) {
      writeFrame(cachedSkills.__render(cachedSkills.report, { width, height, color: useColor }));
      return;
    }
    lastSnapshot = collectWatchSnapshot(options);
    const frame = renderWatchFrame(lastSnapshot, {
      width,
      height,
      color: useColor,
      toast,
    });
    writeFrame(frame);
  };

  if (once) {
    draw();
    return;
  }

  const claudeProjectsDir =
    options.claudeProjectsDir ??
    path.join(options.homeDir ?? os.homedir(), ".claude", "projects");

  return new Promise((resolve) => {
    let closed = false;
    let debounceTimer = null;
    const watchers = [];

    if (isTty) {
      stdout.write("\x1b[?1049h\x1b[?25l");
    }

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
      stdout.off?.("resize", onResize);
      if (stdin.isTTY) {
        try {
          stdin.setRawMode(false);
        } catch {
          // ignore
        }
        stdin.off("data", onData);
        stdin.pause?.();
      }
      if (isTty) {
        stdout.write("\x1b[?25h\x1b[?1049l");
      }
      resolve();
    };

    const scheduleRefresh = () => {
      if (closed || mode !== "main") return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!closed && mode === "main") draw();
      }, 1500);
    };

    const onSig = () => cleanup();
    const onResize = () => {
      lastFrame = null;
      if (!closed) draw();
    };
    const onData = async (buf) => {
      if (closed) return;
      const s = normalizeWatchKey(buf.toString("utf8"));
      if (s === "\u0003" || s === "q" || s === "Q") {
        cleanup();
        return;
      }
      if (s === "\u001b" || s === "b" || s === "B") {
        mode = "main";
        draw();
        return;
      }
      if (s === "r" || s === "R") {
        cachedPlan = null;
        cachedSkills = null;
        toast = null;
        draw();
        return;
      }
      if (s === "f" || s === "F") {
        if (mode === "fix") {
          mode = "main";
          draw();
          return;
        }
        try {
          const { buildRemediationPlan } = await import("./remediate.mjs");
          if (!lastSnapshot) lastSnapshot = collectWatchSnapshot(options);
          cachedPlan = buildRemediationPlan(options.targetDir ?? ".", {
            homeDir: options.homeDir,
            scan: lastSnapshot.scan,
            telemetry: lastSnapshot.telemetry,
            projectOnly: Boolean(options.projectOnly),
            days: lastSnapshot.days,
          });
          mode = "fix";
          toast = null;
          draw();
        } catch (err) {
          toast = `보완 미리보기 오류: ${err?.message ?? err}`;
          mode = "main";
          draw();
        }
        return;
      }
      if ((s === "y" || s === "Y") && mode === "fix") {
        try {
          const { applyRemediationPlan } = await import("./remediate.mjs");
          const applied = applyRemediationPlan(options.targetDir ?? ".", {
            global: false,
            projectOnly: Boolean(options.projectOnly),
            homeDir: options.homeDir,
            plan: cachedPlan ?? undefined,
          });
          cachedPlan = null;
          mode = "main";
          toast =
            applied.status === "applied"
              ? `적용 완료 (${applied.actionsApplied.length}건, 예상 -${applied.totalSavedTokens}t) · [u]로 되돌리기`
              : "적용할 안전 프로젝트 보완 항목 없음";
          draw();
        } catch (err) {
          mode = "main";
          toast = `적용 오류: ${err?.message ?? err}`;
          draw();
        }
        return;
      }
      if ((s === "u" || s === "U") && (mode === "main" || mode === "fix")) {
        try {
          const { undoLastDiet } = await import("./applyDiet.mjs");
          const undone = undoLastDiet(options.targetDir ?? ".");
          cachedPlan = null;
          mode = "main";
          toast = `원복 완료: ${undone.snapshot}`;
          draw();
        } catch {
          mode = "main";
          toast = "복원할 .leakmeter-backup 스냅샷 없음";
          draw();
        }
        return;
      }
      if (s === "s" || s === "S") {
        if (mode === "skills") {
          mode = "main";
          draw();
          return;
        }
        try {
          const { analyzeSkills, renderWatchSkillsOverlay } = await import("./skills.mjs");
          if (!lastSnapshot) lastSnapshot = collectWatchSnapshot(options);
          const report = analyzeSkills({
            targetDir: options.targetDir ?? ".",
            homeDir: options.homeDir,
            days: Math.max(Number(options.days ?? 7) || 7, 14),
            scan: lastSnapshot.scan,
            telemetry: lastSnapshot.telemetry,
            projectOnly: Boolean(options.projectOnly),
            includeDirectoryCache: false,
          });
          cachedSkills = { report, __render: renderWatchSkillsOverlay };
          mode = "skills";
          toast = null;
          draw();
        } catch (err) {
          toast = `스킬 분석 오류: ${err?.message ?? err}`;
          mode = "main";
          draw();
        }
      }
    };

    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    stdout.on?.("resize", onResize);

    if (stdin.isTTY) {
      try {
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on("data", onData);
      } catch {
        toast = "키 입력을 받을 수 없는 터미널 — Ctrl+C로 종료";
      }
    } else {
      toast = "키 입력을 받을 수 없는 터미널 — Ctrl+C로 종료";
    }

    for (const dir of collectWatchTargets(claudeProjectsDir, options.targetDir ?? ".")) {
      try {
        const watcher = fs.watch(dir, { persistent: false }, scheduleRefresh);
        watcher.on("error", () => {});
        watchers.push(watcher);
      } catch {
        // fallback polling still covers updates
      }
    }

    const pollTimer = setInterval(() => {
      if (!closed && mode === "main") draw();
    }, intervalMs);

    draw();
  });
}
