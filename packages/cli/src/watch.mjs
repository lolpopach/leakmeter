import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { buildFixReport } from "./fix.mjs";
import {
  defaultStatuslineCacheDir,
  mergeLimitSummaryWithT3Fallback,
  observationLogPath,
  readLimitObservations,
  readT3ClaudeUsageLimits,
  summarizeLimitObservations,
} from "./limitLog.mjs";
import { readGhLogin } from "./remediate.mjs";
import { scanProject } from "./scanner.mjs";
import {
  auditSessionsByAgent,
  fileSignature,
  normalizeSessionAgent,
  sessionLogSignature,
} from "./sessionAudit.mjs";
import { formatMissCauseLabel, formatResetCountdown } from "./statusline.mjs";

export { renderWatchSkillsOverlay } from "./skills.mjs";

const ANSI_RE = /\x1b\[[0-9;]*m/g;

// Plain-language "what it is / what to do" per scanner rule; `a` = first affected item.
const FINDING_GUIDE = {
  CLAUDE_MD_BLOAT: (a, f, L) => [L(`매 세션 읽는 지침 파일이 큼 — ${a}`, `Instruction file read every session is large — ${a}`), L("이력·기록은 다른 파일로 옮기고 '필요할 때 읽기' 링크만 남기기", "Move history/logs to another file; keep only a 'read when needed' link")],
  APPEND_ONLY_LOG_DRIFT: (a, f, L) => [L(`계속 덧붙는 기록 섹션 — ${a}`, `Ever-growing log section — ${a}`), L("지난 기록은 별도 파일로 옮기고, 지금 상태만 남기기", "Move old entries to another file; keep only the current state here")],
  MCP_HEAVY_OUTLIER: (a, f, L) => [L(`도구 설명이 큰 MCP — ${a}`, `MCP with large tool descriptions — ${a}`), L("이 프로젝트에서 안 쓰면 끄기 (/mcp 에서 disable)", "Disable it here if unused (/mcp → disable)")],
  MCP_SERVER_COUNT: (a, f, L) => [L("MCP 서버가 많음", "Many MCP servers"), L("안 쓰는 서버 끄기 (/mcp)", "Disable unused servers (/mcp)")],
  MCP_TOKEN_OVERLOAD: (a, f, L) => [L("MCP 도구 설명이 시작 토큰 대부분", "MCP tool descriptions dominate startup tokens"), L("안 쓰는 서버 끄기 (/mcp)", "Disable unused servers (/mcp)")],
  SECRET_EXPOSURE_RISK: (a, f, L) =>
    f?.scope === "global"
      ? [
          L(`PC 전역 설정에 평문 토큰 — ${a}`, `Plaintext token in global config — ${a}`),
          L("로컬 전용(Git 미포함) · 전환 시 `leakmeter fix --apply --global`", "Local only (not in git) · to switch: `leakmeter fix --apply --global`"),
        ]
      : [
          L(`설정 파일에 토큰 평문 — ${a}`, `Plaintext token in config file — ${a}`),
          L("토큰 재발급 후, MCP 헤더면 headersHelper(예: gh auth token)로 바꾸기", "Rotate the token; for MCP headers use headersHelper (e.g. gh auth token)"),
        ],
  PROMPT_CACHE_BREAKER: (a, f, L) => [L(`캐시를 깨는 시각/날짜 값 — ${a}`, `Time/date value that breaks the cache — ${a}`), L("날짜만이면 무시해도 됨, 시각이면 `leakmeter fix --apply`", "Date only: ignore · time of day: `leakmeter fix --apply`")],
  SKILL_ALWAYS_LOADED: (a, f, L) => [L(`항상 로드되는 스킬 — ${a}`, `Always-loaded skill — ${a}`), L("필요할 때만 불러오도록 설명을 짧게", "Shorten its description so it loads only when needed")],
  VERBOSE_EXAMPLES_INLINE: (a, f, L) => [L(`지침에 긴 코드 예시 — ${a}`, `Long code examples in instructions — ${a}`), L("예시는 별도 파일로 옮기기 (`leakmeter fix --apply`)", "Move examples to a separate file (`leakmeter fix --apply`)")],
  DUPLICATE_RULES: (a, f, L) => [L(`중복 규칙 — ${a}`, `Duplicate rules — ${a}`), L("한 곳에만 남기기 (직접 고르기)", "Keep them in one place (your call which)")],
  MISSING_MODULAR_POINTERS: (a, f, L) => [L("지침이 한 파일에 몰려 있음", "All instructions in one file"), L("주제별 파일로 나누고 링크하기 (`leakmeter fix --apply`)", "Split by topic and link (`leakmeter fix --apply`)")],
};

const langPicker = (lang) => (ko, en) => (lang === "en" ? en : ko);

export function describeFinding(f, lang = "ko") {
  const L = langPicker(lang);
  const guide = FINDING_GUIDE[f.ruleId];
  const first = Array.isArray(f.affected) && f.affected.length > 0
    ? f.affected.slice(0, 2).join(", ") + (f.affected.length > 2 ? L(` 외 ${f.affected.length - 2}`, ` +${f.affected.length - 2}`) : "")
    : "";
  return guide ? guide(first, f, L) : [f.ruleId, L("leakmeter fix 참고", "see leakmeter fix")];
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
  const lang = options.lang === "en" ? "en" : "ko";
  const L = langPicker(lang);
  const surchargeLabel = (ko) =>
    L(ko, ko === "미확인" ? "unverified" : ko === "N/A (할증 없음)" ? "N/A (no surcharge)" : ko);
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
  const effMode = options.mode ?? snapshot.mode;
  const hasLoginAuth = Boolean(
    st?.authSummary?.hasLoginAuth && !st?.authSummary?.hasApiKeyAuth,
  );
  const isSubscriber =
    effMode === "api" || options.apiMode
      ? false
      : effMode === "subscriber"
        ? true
        : Boolean(
            (limitSummary &&
              (limitSummary.latestFiveHour || limitSummary.latestSevenDay)) ||
              hasLoginAuth,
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
    const srcTag = limitSummary.limitSource === "t3-cache" ? c.dim(" (T3)") : "";
    lines.push(fitLine(`${c.bold(L("한도", "Limits"))} ${winParts.join(" · ")}${srcTag}`, width));
  }

  if (limitSummary) {
    if (limitSummary.missIntervals > 0) {
      lines.push(
        fitLine(
          `${c.bold(L("미스 직후 한도 변화(관찰, 인과 아님):", "Limit change after misses (observed, not causal):"))} ` +
            c.yellow(`+${limitSummary.missWindowDeltaPct}%p`) +
            L(` (${limitSummary.missEvents}회 미스)`, ` (${limitSummary.missEvents} miss${limitSummary.missEvents === 1 ? "" : "es"})`),
          width,
        ),
      );
    } else if (limitSummary.totalEntries > 0) {
      lines.push(
        fitLine(
          c.dim(L("미스 직후 한도 변화(관찰, 인과 아님): 구간 집계 대기", "Limit change after misses (observed, not causal): collecting")),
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
        .map(([k, v]) => `${formatMissCauseLabel(k, lang)} ${v}`)
        .join(" · ");
      lines.push(fitLine(`${c.bold(L("미스 원인:", "Miss causes:"))} ${dist}`, width));
    } else if (st?.serverCacheDiagnostics?.totalEvents > 0) {
      const srvEntries = Object.entries(st.serverCacheDiagnostics.byReason ?? {}).sort(
        (a, b) => (b[1]?.count ?? 0) - (a[1]?.count ?? 0),
      );
      const dist = srvEntries
        .slice(0, 3)
        .map(([k, v]) => {
          const tok = v.missedTokens > 0 ? `(${formatCompactTokens(v.missedTokens)})` : "";
          return `${formatMissCauseLabel(k, lang)} ${v.count}${tok}`;
        })
        .join(" · ");
      lines.push(
        fitLine(
          `${c.bold(L("서버 미스 원인:", "Server miss causes:"))} ${dist}`,
          width,
        ),
      );
    }
  }

  if (fixReport && Array.isArray(fixReport.prescriptions)) {
    const actionable = fixReport.prescriptions.filter(
      (p) => p.severity === "warning" || p.autoFixable,
    );
    const infoOnly = fixReport.prescriptions.filter(
      (p) => p.severity !== "warning" && !p.autoFixable,
    );
    const safePlanCount = (
      fixReport.remediationPlan?.projectActions ?? []
    ).filter((a) => a.risk === "safe").length;
    const globalOptInCount = (
      fixReport.remediationPlan?.globalActions ?? []
    ).length;
    const fixCauseLabel = (cause) =>
      cause === "subagent_low_hit"
        ? L("서브저적중", "low subagent hit")
        : formatMissCauseLabel(cause, lang);

    if (actionable.length > 0 || safePlanCount > 0) {
      const topLabels = actionable
        .slice(0, 2)
        .map((p) => fixCauseLabel(p.cause))
        .join(", ");
      const summary =
        actionable.length > 0
          ? L(
              `${topLabels} 등 ${actionable.length}건`,
              `${actionable.length} (${topLabels})`,
            )
          : L(
              `안전 보완 ${safePlanCount}건`,
              `${safePlanCount} safe project fix(es)`,
            );
      lines.push(
        fitLine(
          `${c.bold(L("처방:", "Fixes:"))} ${summary} ${c.cyan("→ leakmeter fix -i")}`,
          width,
        ),
      );
    } else if (infoOnly.length > 0 || globalOptInCount > 0) {
      if (globalOptInCount > 0) {
        const partsEn = [];
        const partsKo = [];
        if (infoOnly.length > 0) {
          partsEn.push(`${infoOnly.length} info`);
          partsKo.push(`안내 ${infoOnly.length}건`);
        }
        partsEn.push(`${globalOptInCount} global opt-in`);
        partsKo.push(`전역 옵트인 ${globalOptInCount}건`);
        lines.push(
          fitLine(
            `${c.dim(L("참고:", "Notes:"))} ${L(partsKo.join(" · "), partsEn.join(" · "))} ${c.cyan("→ leakmeter fix -i")}`,
            width,
          ),
        );
      } else {
        const topLabels = infoOnly
          .slice(0, 2)
          .map((p) => fixCauseLabel(p.cause))
          .join(", ");
        lines.push(
          fitLine(
            `${c.dim(L("참고:", "Notes:"))} ${L(`${topLabels} 등 ${infoOnly.length}건 (자동수정 없음)`, `${infoOnly.length} info (${topLabels}) · 0 auto-fixes`)}`,
            width,
          ),
        );
      }
    } else {
      lines.push(
        fitLine(
          `${c.bold(L("처방:", "Fixes:"))} ${c.green(L("특이사항 없음", "nothing to fix"))}`,
          width,
        ),
      );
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
    lines.push(fitLine(c.bold(c.cyan(L("에이전트별 캐시 (첫 턴 제외)", "Cache by agent (first turn excluded)"))), width));
    for (const id of activeAgentIds) {
      const a = sessionAudit.byAgent[id];
      const name = padRightCols(labelMap[id] ?? id, 8);
      if (a.turnsCount === 0 && a.statusMessageKo) {
        const msg = L(a.statusMessageKo, a.statusMessageEn ?? a.statusMessageKo);
        lines.push(fitLine(`  ${name} ${c.dim(msg.split(" — ")[0])}`, width));
        continue;
      }
      if (a.turnsCount === 0) continue;
      const mStr = a.mainCacheHitRatePct !== null ? `${a.mainCacheHitRatePct}%` : "--";
      const sStr = a.subagentCacheHitRatePct !== null ? `${a.subagentCacheHitRatePct}%` : "--";
      const missedStr = isSubscriber
        ? formatCompactTokens(a.missedSavingsTokens ?? 0)
        : a.missedSavingsUsd !== null
          ? `$${a.missedSavingsUsd.toFixed(2)}${a.unverifiedMissedTokens > 0 ? `+${a.unverifiedMissedTokens.toLocaleString()}t` : ""}`
          : `${(a.missedSavingsTokens ?? 0).toLocaleString()}t${L("(미확인)", " (unverified)")}`;
      const writeStr = isSubscriber
        ? a.writeSurchargeStatus === "surcharge"
          ? formatCompactTokens(a.cacheCreationTokens ?? 0)
          : surchargeLabel(a.writeSurchargeLabelKo)
        : surchargeLabel(a.writeSurchargeLabelKo);
      lines.push(
        fitLine(
          `  ${c.bold(name)} ${L("메인", "main")} ${mStr}(n=${a.mainWarmTurns ?? 0}) ${L("서브", "sub")} ${sStr}(n=${a.subagentWarmTurns ?? 0}) · ${L("놓친", "missed")} ${missedStr} · ${L("쓰기", "writes")} ${writeStr}`,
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

  const overallPct = st?.turnsCount > 0 ? `${st.cacheHitRatePct}%` : "--";
  const mainStr = mainPct !== null ? `${mainPct}%` : "--";
  const subStr =
    subWarmN === 0 || subPct === null
      ? "--"
      : `${subPct}%`;
  const subShowWarn = subWarmN >= 5 && subPct !== null && subPct < 50;
  const subWarn = subShowWarn ? c.yellow(" ⚠") : "";

  const hitLine =
    `${c.bold(L("적중률", "Hit rate"))} ${c.bold(overallPct)}  ` +
    `${L("메인", "main")} ${c.green(mainStr)} ${c.green(makeBar(mainPct, 8))}  ` +
    `${L("서브", "sub")} ${subShowWarn ? c.yellow(subStr) : c.cyan(subStr)} ${makeBar(subWarmN === 0 ? null : subPct, 8)}${subWarn}`;
  lines.push(fitLine(hitLine, width));

  if (st) {
    const sampleParts = [
      L(`첫 턴 제외: 메인 n=${mainWarmN}`, `excl. 1st turn: main n=${mainWarmN}`),
      `${L("서브", "sub")} n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}${L("체인", " chains")}` : ""}${subWarmN > 0 && subWarmN < 5 ? L("·소표본", " · small sample") : ""}`,
    ];
    if (singleTurnSubN > 0) sampleParts.push(L(`1턴제외 ${singleTurnSubN}`, `1-turn excluded ${singleTurnSubN}`));
    if (subInclPct !== null) sampleParts.push(L(`포함 ${subInclPct}%`, `incl. ${subInclPct}%`));
    if (subColdTok > 0) sampleParts.push(L(`콜드 ${subColdTok.toLocaleString()}t`, `cold ${subColdTok.toLocaleString()}t`));
    lines.push(fitLine(c.dim(`  ${sampleParts.join(" · ")}`), width));
  }

  if (st) {
    const ttlC = st.bustByReason.ttlExpiry.events;
    const preC = st.bustByReason.prefixMutation.events;
    const modC = st.bustByReason.modelSwitch.events;
    if (isSubscriber) {
      lines.push(
        fitLine(
          `${c.bold(L("중도붕괴", "Mid-session busts"))} ${st.cacheBustEvents > 0 ? c.yellow(L(`${st.cacheBustEvents}회`, `${st.cacheBustEvents}x`)) : c.green(L("0회", "0x"))} ` +
            `(TTL ${ttlC} · Prefix ${preC} · Model ${modC})  |  ${L("재작성", "rewritten")} ${st.cacheBustWriteTokens.toLocaleString()}t`,
          width,
        ),
      );
      lines.push(
        fitLine(
          `${c.dim(L("캐시 쓰기 내역:", "Cache writes:"))} ${L("콜드", "cold")} ${formatCompactTokens(st.coldStartWriteTokens)} · ${L("정상", "normal")} ${formatCompactTokens(st.incrementalWriteTokens)} · ${L("붕괴", "bust")} ${formatCompactTokens(st.cacheBustWriteTokens)} (${st.sessionsCount}${L("세션", " sessions")})`,
          width,
        ),
      );
    } else {
      const bustUsd = `$${st.avoidableBustExtraUsd.toFixed(2)}`;
      const spendUsd = `$${st.estimatedActualCostUsd.toFixed(2)}`;
      lines.push(
        fitLine(
          `${c.bold(L("누수(중도붕괴)", "Leak (busts)"))} ${st.avoidableBustExtraUsd > 0 ? c.yellow(bustUsd) : c.green(bustUsd)} ` +
            `(${st.cacheBustEvents}${L("회", "x")}: TTL ${ttlC} · Prefix ${preC} · Model ${modC})  |  ${L("지출", "spend")} ${spendUsd}`,
          width,
        ),
      );
      lines.push(
        fitLine(
          `${c.dim(L("쓰기 추가비용(지출 일부):", "Write extra (in spend):"))} ${L("콜드", "cold")} $${st.coldStartExtraUsd.toFixed(2)} · ${L("정상", "normal")} $${st.incrementalExtraUsd.toFixed(2)} · ${L("붕괴", "bust")} $${st.avoidableBustExtraUsd.toFixed(2)} (${st.sessionsCount}${L("세션", " sessions")})`,
          width,
        ),
      );
    }
  } else {
    lines.push(fitLine(c.dim(L("최근 세션 JSONL 로그 없음", "No recent session JSONL logs")), width));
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
            ? L(`7일 추세 (${days}d Trend · ${scaleMin}–${scaleMax}% 확대)`, `${days}d trend (zoomed ${scaleMin}–${scaleMax}%)`)
            : L(`7일 추세 (${days}d Trend)`, `${days}d trend`),
        ),
      ),
      width,
    ),
  );
  if (trendPts.length === 0) {
    lines.push(fitLine(c.dim(L("  표시할 일별 추세 데이터가 없습니다.", "  No daily trend data yet.")), width));
  } else {
    for (const pt of trendPts) {
      const mmdd = pt.date.slice(5);
      const turns = `${String(pt.turns).padStart(4)}${L("턴", " turns")}`;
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
            ? L("최악 세션 Top 5 (익명 ID · 턴수 · 붕괴)", "Worst 5 sessions (anon ID · turns · busts)")
            : L("최악 세션 Top 5 (익명 ID · 턴수 · 누수액)", "Worst 5 sessions (anon ID · turns · leak)"),
        ),
      ),
      width,
    ),
  );
  const worst = (st?.worstSessions ?? []).slice(0, 5);
  if (worst.length === 0) {
    lines.push(fitLine(c.dim(L("  중도 캐시 붕괴 또는 누수 세션이 없습니다.", "  No sessions with cache busts or leaks.")), width));
  } else {
    for (const w of worst) {
      const label = padRightCols(w.label, 22);
      const turns = `${String(w.turns).padStart(4)}${L("턴", " turns")}`;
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
  lines.push(fitLine(c.bold(c.cyan(L("설정 진단 요약 (Config Diagnostics)", "Config diagnostics"))), width));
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
          ? ` · ${c.red(L(`시크릿 경고 ${scan.secrets.length}건`, `${scan.secrets.length} secret warning(s)`))}`
          : ` · ${c.yellow(L(`로컬 토큰 ${scan.secrets.length}건`, `${scan.secrets.length} local token(s)`))}`;
    const summaryLine =
      `  ${L("등급", "Grade")} ${gradeColor(c.bold(scan.grade))} (${scan.healthScore}/100) · ` +
      `${L("시작", "startup")} ${scan.startupTokens.toLocaleString()}t (${scan.contextWindowPct}% of ${winLabel}) · ` +
      `MCP ${scan.mcpServers.length}${L("개", "")}` +
      secretLabel;
    lines.push(fitLine(summaryLine, width));

    const rank = { critical: 0, warning: 1, info: 2 };
    const findings = [...scan.findings]
      .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3))
      .slice(0, 4);
    if (findings.length === 0) {
      lines.push(fitLine(c.green(L("  • 비대화/캐시 브레이커 규칙 위반 없음", "  • No bloat or cache-breaker issues")), width));
    } else {
      for (const f of findings) {
        const tag =
          f.ruleId === "SECRET_EXPOSURE_RISK" && f.scope === "global"
            ? c.yellow(L("[주의·로컬]", "[WARN·local]"))
            : f.severity === "critical"
              ? c.red(L("[긴급]", "[URGENT]"))
              : f.severity === "warning"
                ? c.yellow(L("[주의]", "[WARN]"))
                : c.dim(L("[참고]", "[INFO]"));
        const save =
          f.saveableTokens > 0
            ? c.green(L(` (줄이면 -${f.saveableTokens.toLocaleString()}t/세션)`, ` (save -${f.saveableTokens.toLocaleString()}t/session)`))
            : "";
        const [what, todo] = describeFinding(f, lang);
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
      c.dim(L("[f] 보완 미리보기  [s] 스킬 추천·정리  [u] 되돌리기  [r] 갱신  [q] 종료", "[f] fix preview  [s] skills  [u] undo  [r] refresh  [q] quit")),
      width,
    ),
  );

  return `${lines.join("\n")}\n`;
}

export function renderWatchFixOverlay(plan, options = {}) {
  const L = langPicker(options.lang);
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
      `${c.bold(c.cyan(L("Leakmeter 자동 보완 미리보기", "Leakmeter fix preview")))} ${c.dim(L(`· 안전 예상 -${saved.toLocaleString()}t`, `· safe est. -${saved.toLocaleString()}t`))}`,
      width,
    ),
  );
  lines.push(fitLine(div, width));

  const proj = plan?.projectActions ?? [];
  const glob = plan?.globalActions ?? [];
  if (proj.length === 0 && glob.length === 0) {
    lines.push(fitLine(c.green(L("  자동 보완할 항목이 없습니다.", "  Nothing to fix automatically.")), width));
  } else {
    for (const a of proj) {
      const tag = a.risk === "safe" ? c.green("[PROJECT]") : c.yellow("[OPT-IN]");
      const sv = a.estimatedSavedTokens > 0 ? c.green(` -${a.estimatedSavedTokens}t`) : "";
      lines.push(fitLine(`  ${tag} ${c.bold(L(a.titleKo, a.titleEn ?? a.titleKo))}${sv}`, width));
      lines.push(fitLine(`         ${c.dim(L(a.detailKo, a.detailEn ?? a.detailKo))}`, width));
    }
    for (const a of glob) {
      lines.push(fitLine(`  ${c.yellow("[GLOBAL]")} ${c.bold(L(a.titleKo, a.titleEn ?? a.titleKo))}`, width));
      lines.push(fitLine(`         ${c.dim(L(a.detailKo, a.detailEn ?? a.detailKo))}`, width));
    }
    lines.push(
      fitLine(
        c.dim(
          L(
            "  항목별 diff 확인·승인: leakmeter fix -i",
            "  Per-item diff & approval: leakmeter fix -i",
          ),
        ),
        width,
      ),
    );
  }

  lines.push(fitLine(div, width));
  if (plan?.hasProjectFixes) {
    lines.push(
      fitLine(
        `${c.green("[y]")} ${L("안전 프로젝트 보완 적용", "apply safe project fixes")}  ${c.dim(L("[u] 되돌리기  [f/Esc/b] 돌아가기  [q] 종료", "[u] undo  [f/Esc/b] back  [q] quit"))}`,
        width,
      ),
    );
  } else {
    lines.push(
      fitLine(c.dim(L("[u] 되돌리기  [f/Esc/b] 돌아가기  [r] 갱신  [q] 종료", "[u] undo  [f/Esc/b] back  [r] refresh  [q] quit")), width),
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
    parseCacheDir: options.cacheDir,
  });
  const telemetry =
    sessionAudit.byAgent.claude ??
    (sessionAgent !== "all" ? sessionAudit.byAgent[sessionAgent] : null) ??
    null;
  const scanAgent =
    sessionAgent === "codex" ? "codex" : options.agent && !["all", "claude", "opencode"].includes(String(options.agent).toLowerCase()) ? options.agent : "claude-code-tool-search";
  const scan = options.scan ?? scanProject(targetDir, {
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
  const fixReport = buildFixReport({
    targetDir,
    days,
    nowMs,
    homeDir,
    cacheDir: options.cacheDir,
    ghLogin: options.ghLogin,
    claudeProjectsDir,
    codexSessionsDir: options.codexSessionsDir,
    opencodeDir: options.opencodeDir,
    agent: sessionAgent,
    mode: options.mode,
    apiMode: options.apiMode,
    t3ClaudeCachePath: options.t3ClaudeCachePath,
    recordObservation: false,
    projectOnly: Boolean(options.projectOnly),
    scan,
    telemetry,
    sessionAudit,
    ...(options.observations !== undefined ? { observations: options.observations } : {}),
  });

  return {
    days,
    mode: options.mode,
    updatedAtMs: nowMs,
    telemetry,
    sessionAudit,
    scan,
    limitSummary,
    fixReport,
  };
}

/** Longest time a new config file outside the watched folder can stay unnoticed. */
const FULL_REFRESH_MS = 60_000;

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
  const lang = options.lang === "en" ? "en" : "ko";
  const L = langPicker(lang);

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

  // A refresh re-reads logs, config and `gh`. Polls first check whether any of those files changed.
  const homeDir = options.homeDir ?? os.homedir();
  const targetDir = path.resolve(options.targetDir ?? ".");
  const configSignature = (scan) =>
    fileSignature([
      ...(scan?.files ?? []).map(({ name }) => (name.startsWith("~") ? path.join(homeDir, name.slice(1)) : path.join(targetDir, name))),
      path.join(homeDir, ".claude.json"),
      options.t3ClaudeCachePath ?? path.join(homeDir, ".t3", "caches", "claudeAgent.json"),
      observationLogPath(options.cacheDir),
    ]);
  let logsSig = null;
  let configSig = null;
  let fullRefreshAt = 0;
  let gh = null;
  const ghLogin = () => {
    if (!gh || Date.now() - gh.at > 60_000) gh = { at: Date.now(), login: readGhLogin() };
    return gh.login;
  };

  const refreshSnapshot = (force) => {
    const now = Date.now();
    const full =
      force || !lastSnapshot || now - fullRefreshAt >= FULL_REFRESH_MS || configSignature(lastSnapshot.scan) !== configSig;
    const nextLogsSig = sessionLogSignature({ ...options, homeDir });
    if (!full && nextLogsSig === logsSig) {
      lastSnapshot = { ...lastSnapshot, updatedAtMs: options.nowMs ?? now }; // countdowns keep moving
      return;
    }
    lastSnapshot = collectWatchSnapshot({ ghLogin, ...options, ...(full ? {} : { scan: lastSnapshot.scan }) });
    logsSig = nextLogsSig;
    configSig = configSignature(lastSnapshot.scan);
    if (full) fullRefreshAt = now;
  };

  const draw = (force = true) => {
    const width = stdout.columns || 80;
    const height = stdout.rows || 24;
    if (mode === "fix" && cachedPlan) {
      writeFrame(renderWatchFixOverlay(cachedPlan, { width, height, color: useColor, lang }));
      return;
    }
    if (mode === "skills" && cachedSkills) {
      writeFrame(cachedSkills.__render(cachedSkills.report, { width, height, color: useColor, lang }));
      return;
    }
    refreshSnapshot(force);
    const frame = renderWatchFrame(lastSnapshot, {
      width,
      height,
      color: useColor,
      lang,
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

    let forceNext = false;
    const scheduleRefresh = (force) => {
      if (closed || mode !== "main") return;
      forceNext ||= force;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!closed && mode === "main") draw(forceNext);
        forceNext = false;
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
          toast = `${L("보완 미리보기 오류", "Fix preview error")}: ${err?.message ?? err}`;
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
              ? L(`적용 완료 (${applied.actionsApplied.length}건, 예상 -${applied.totalSavedTokens}t) · [u]로 되돌리기`, `Applied ${applied.actionsApplied.length} fix(es), est. -${applied.totalSavedTokens}t · [u] to undo`)
              : L("적용할 안전 프로젝트 보완 항목 없음", "No safe project fixes to apply");
          draw();
        } catch (err) {
          mode = "main";
          toast = `${L("적용 오류", "Apply error")}: ${err?.message ?? err}`;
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
          toast = `${L("원복 완료", "Undone")}: ${undone.snapshot}`;
          draw();
        } catch (err) {
          mode = "main";
          toast = !/^No /.test(err?.message ?? "") ? `${L("원복 안 됨", "Undo")}: ${err.message}` : L("복원할 .leakmeter-backup 스냅샷 없음", "No .leakmeter-backup snapshot to restore");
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
          toast = `${L("스킬 분석 오류", "Skills error")}: ${err?.message ?? err}`;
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
        toast = L("키 입력을 받을 수 없는 터미널 — Ctrl+C로 종료", "This terminal cannot take key input — Ctrl+C to quit");
      }
    } else {
      toast = L("키 입력을 받을 수 없는 터미널 — Ctrl+C로 종료", "This terminal cannot take key input — Ctrl+C to quit");
    }

    for (const dir of collectWatchTargets(claudeProjectsDir, options.targetDir ?? ".")) {
      try {
        const watcher = fs.watch(dir, { persistent: false }, () => scheduleRefresh(dir === targetDir));
        watcher.on("error", () => {});
        watchers.push(watcher);
      } catch {
        // fallback polling still covers updates
      }
    }

    const pollTimer = setInterval(() => {
      if (!closed && mode === "main") draw(false);
    }, intervalMs);

    draw();
  });
}
