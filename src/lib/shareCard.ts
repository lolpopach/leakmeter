import { getTargetAgent } from "./engine/pricing";
import type {
  AuditReport,
  DietSimulationResult,
  Grade,
  SessionCacheTelemetry,
} from "./engine/types";
import type { Lang } from "./i18n";

export type CardFormat = "square" | "landscape";
export type CardTheme = "light" | "dark";
export type CardMode = "subscriber" | "cache" | "diet";

interface Palette {
  bgOuter: string;
  bgCard: string;
  border: string;
  borderStrong: string;
  gridLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  leak: string;
  leakSoft: string;
  barTrack: string;
  barCold: string;
  barIncr: string;
  barServer: string;
}

const LIGHT_PALETTE: Palette = {
  bgOuter: "#F1ECE2",
  bgCard: "#F1ECE2",
  border: "rgba(22, 20, 15, 0.24)",
  borderStrong: "#16140F",
  gridLine: "rgba(22, 20, 15, 0.05)",
  textPrimary: "#16140F",
  textSecondary: "#474238",
  textMuted: "#635C4F",
  leak: "#D9412B",
  leakSoft: "rgba(217, 65, 43, 0.09)",
  barTrack: "#DED6C6",
  barCold: "#8C8475",
  barIncr: "#474238",
  barServer: "#B5AD9E",
};

const DARK_PALETTE: Palette = {
  bgOuter: "#16140F",
  bgCard: "#16140F",
  border: "rgba(241, 236, 226, 0.22)",
  borderStrong: "#F1ECE2",
  gridLine: "rgba(241, 236, 226, 0.045)",
  textPrimary: "#F1ECE2",
  textSecondary: "#C6BFB1",
  textMuted: "#9E9687",
  leak: "#E6513B",
  leakSoft: "rgba(230, 81, 59, 0.16)",
  barTrack: "#2E2A22",
  barCold: "#6E675A",
  barIncr: "#C6BFB1",
  barServer: "#4F493E",
};

const FONT_SERIF = '"Instrument Serif", "IBM Plex Sans KR", Georgia, serif';
const FONT_SANS = '"IBM Plex Sans KR", sans-serif';
const FONT_MONO = '"IBM Plex Mono", monospace';

function gradeColor(grade: Grade, p: Palette): { fg: string; bg: string } {
  if (grade === "S" || grade === "A" || grade === "B") {
    return { fg: p.textPrimary, bg: p.bgCard };
  }
  return { fg: p.leak, bg: p.leakSoft };
}

function fillSharpRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function strokeSharpRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  lineWidth = 1,
) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  if (lineWidth === 1) {
    ctx.strokeRect(
      Math.round(x) + 0.5,
      Math.round(y) + 0.5,
      Math.round(w) - 1,
      Math.round(h) - 1,
    );
  } else {
    ctx.strokeRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }
}

/**
 * Draw the Leakmeter semicircular meter + needle + signal-red droplet mark
 * at exact 1.5px scaled stroke thickness on Canvas 2D.
 */
function drawMeterMarkCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  p: Palette,
) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 32;
  ctx.scale(s, s);

  ctx.fillStyle = p.bgCard;
  ctx.strokeStyle = p.borderStrong;
  ctx.lineWidth = 1.6;
  ctx.fillRect(1.5, 1.5, 29, 29);
  ctx.strokeRect(1.5, 1.5, 29, 29);

  ctx.lineCap = "square";
  ctx.beginPath();
  ctx.arc(16, 21.5, 9.5, Math.PI, 0, false);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(5, 21.5);
  ctx.lineTo(27, 21.5);
  ctx.stroke();

  const ticks: Array<[number, number, number, number]> = [
    [7.5, 18.2, 9.3, 18.9],
    [10.8, 13.6, 12.1, 15],
    [16, 12, 16, 13.8],
    [21.2, 13.6, 19.9, 15],
    [24.5, 18.2, 22.7, 18.9],
  ];
  for (const [x1, y1, x2, y2] of ticks) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.moveTo(16, 21.5);
  ctx.lineTo(22.3, 13.4);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(16, 21.5, 1.4, 0, Math.PI * 2);
  ctx.fillStyle = p.bgCard;
  ctx.fill();
  ctx.stroke();

  // Falling leak droplet (single signal-red accent)
  ctx.beginPath();
  ctx.moveTo(23.4, 15.1);
  ctx.bezierCurveTo(23.4, 15.1, 25.4, 17.7, 25.4, 19);
  ctx.arc(23.4, 19, 2, 0, Math.PI, false);
  ctx.bezierCurveTo(21.4, 17.7, 23.4, 15.1, 23.4, 15.1);
  ctx.closePath();
  ctx.fillStyle = p.leak;
  ctx.fill();

  ctx.restore();
}

function drawCardFrame(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  format: CardFormat;
  p: Palette;
  subtitle: string;
  badgeText: string;
  badgeIsAlert: boolean;
}) {
  const { ctx, width, height, format, p, subtitle, badgeText, badgeIsAlert } =
    params;

  ctx.fillStyle = p.bgOuter;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = p.gridLine;
  ctx.lineWidth = 1;
  for (let gx = 0; gx < width; gx += 40) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
    ctx.stroke();
  }
  for (let gy = 0; gy < height; gy += 40) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
    ctx.stroke();
  }

  const pad = format === "square" ? 24 : 18;
  const shadowOffset = 6;
  const cardW = width - pad * 2 - shadowOffset;
  const cardH = height - pad * 2 - shadowOffset;

  // Hard offset drafting plate shadow
  fillSharpRect(
    ctx,
    pad + shadowOffset,
    pad + shadowOffset,
    cardW,
    cardH,
    p.borderStrong,
  );

  fillSharpRect(ctx, pad, pad, cardW, cardH, p.bgCard);
  strokeSharpRect(ctx, pad, pad, cardW, cardH, p.borderStrong, 2);

  const innerX = pad + (format === "square" ? 44 : 36);
  const innerW = cardW - (format === "square" ? 88 : 72);
  const topY = pad + (format === "square" ? 38 : 24);

  drawMeterMarkCanvas(ctx, innerX, topY, 44, p);

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `400 28px ${FONT_SERIF}`;
  ctx.fillText("Leakmeter", innerX + 58, topY + 13);
  ctx.fillStyle = p.textMuted;
  ctx.font = `600 12px ${FONT_MONO}`;
  ctx.fillText(subtitle.toUpperCase(), innerX + 58, topY + 35);

  ctx.font = `700 12px ${FONT_MONO}`;
  const badgeW = ctx.measureText(badgeText).width + 24;
  const badgeX = innerX + innerW - badgeW;
  const badgeY = topY + 6;
  if (badgeIsAlert) {
    fillSharpRect(ctx, badgeX, badgeY, badgeW, 30, p.leakSoft);
  }
  strokeSharpRect(
    ctx,
    badgeX,
    badgeY,
    badgeW,
    30,
    badgeIsAlert ? p.leak : p.borderStrong,
    1,
  );
  ctx.fillStyle = badgeIsAlert ? p.leak : p.textPrimary;
  ctx.textAlign = "center";
  ctx.fillText(badgeText, badgeX + badgeW / 2, badgeY + 16);
  ctx.textAlign = "left";

  // Header divider rule
  const ruleY = topY + (format === "square" ? 60 : 54);
  ctx.strokeStyle = p.borderStrong;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, ruleY);
  ctx.lineTo(innerX + innerW, ruleY);
  ctx.stroke();

  return {
    pad,
    cardH,
    innerX,
    innerW,
    contentTopY: ruleY + (format === "square" ? 28 : 20),
  };
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return n.toLocaleString();
}

function getSubscriberBreakdown(st: SessionCacheTelemetry) {
  const mc = st.subscriberSummary?.missCauses;
  if (mc) {
    const tools = Math.max(0, Math.round(mc.toolsChanged ?? 0));
    const sys = Math.max(0, Math.round(mc.systemPromptChanged ?? 0));
    const ttl = Math.max(0, Math.round(mc.ttlExpired ?? 0));
    const server = Math.max(0, Math.round(mc.serverSide ?? 0));
    const total = tools + sys + ttl + server;
    return { tools, sys, ttl, server, total, hasExactCauses: true };
  }
  const ttl = Math.max(0, Math.round(st.bustByReason.ttlExpiry.events));
  const sys = Math.max(0, Math.round(st.bustByReason.prefixMutation.events));
  const tools = 0;
  const server = 0;
  const total = Math.max(st.cacheBustEvents, ttl + sys);
  return { tools, sys, ttl, server, total, hasExactCauses: false };
}

function getSubscriberOneLineFix(
  st: SessionCacheTelemetry,
  lang: Lang,
  causes: ReturnType<typeof getSubscriberBreakdown>,
): string {
  if (lang === "ko" && st.subscriberSummary?.topPrescriptionKo) {
    return st.subscriberSummary.topPrescriptionKo;
  }
  if (lang === "en" && st.subscriberSummary?.topPrescriptionEn) {
    return st.subscriberSummary.topPrescriptionEn;
  }
  const ranked: Array<{ key: "ttl" | "tools" | "sys" | "server"; count: number }> = [
    { key: "ttl", count: causes.ttl },
    { key: "tools", count: causes.tools },
    { key: "sys", count: causes.sys },
    { key: "server", count: causes.server },
  ];
  ranked.sort((a, b) => b.count - a.count);

  const top = ranked[0];
  if (!top || top.count === 0) {
    return lang === "ko"
      ? "leakmeter fix 로 원인별 처방 확인"
      : "Run leakmeter fix for cause-specific next steps";
  }
  if (top.key === "ttl") {
    return lang === "ko"
      ? "자리 비우기 전 /compact 실행 (공식 권고)"
      : "Run /compact before stepping away (official tip)";
  }
  if (top.key === "tools") {
    return lang === "ko"
      ? "세션 중 MCP 서버 연결·해제 변경 피하기"
      : "Keep MCP server/tool list fixed during a session";
  }
  if (top.key === "sys") {
    return lang === "ko"
      ? "지침 상단의 시각·동적 출력 항목 분리 (leakmeter fix)"
      : "Move timestamps/dynamic header lines out (leakmeter fix)";
  }
  return lang === "ko"
    ? "서버 측 추정 미스 — 사용자가 할 일 없음"
    : "Likely server-side miss — no user action needed";
}

function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fallbackFont?: string,
) {
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y);
    return;
  }
  if (fallbackFont) {
    const prev = ctx.font;
    ctx.font = fallbackFont;
    if (ctx.measureText(text).width <= maxWidth) {
      ctx.fillText(text, x, y);
      ctx.font = prev;
      return;
    }
    ctx.font = prev;
  }
  let out = text;
  while (out.length > 4 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  ctx.fillText(`${out}…`, x, y);
}

function renderSubscriberCard(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  telemetry: SessionCacheTelemetry;
  format: CardFormat;
  lang: Lang;
  p: Palette;
}) {
  const { ctx, width, height, telemetry: st, format, lang, p } = params;
  const isDemo = Boolean(st.isDemoSample);
  const badgeText = isDemo
    ? lang === "ko"
      ? `데모 · SAMPLE ${st.days}D`
      : `DEMO SAMPLE · ${st.days}D`
    : `LOCAL · ${st.days}D`;

  const { pad, cardH, innerX, innerW, contentTopY } = drawCardFrame({
    ctx,
    width,
    height,
    format,
    p,
    subtitle:
      lang === "ko"
        ? "by ERA · 구독 한도 계량기"
        : "by ERA · Subscriber Limit Meter",
    badgeText,
    badgeIsAlert: isDemo,
  });

  const isSq = format === "square";
  let y = contentTopY;

  ctx.fillStyle = p.textPrimary;
  ctx.font = `400 ${isSq ? 38 : 29}px ${FONT_SERIF}`;
  ctx.fillText(
    lang === "ko"
      ? `서브에이전트 캐시 격차 계측${isDemo ? " (데모)" : ""}`
      : `Subagent Cache Gap Meter${isDemo ? " (Demo)" : ""}`,
    innerX,
    y + 18,
  );
  y += isSq ? 52 : 36;

  // Row 1 (HERO): Full-width Main vs Subagent cache gap plate (Turn-1 cold start excluded)
  const mainRate = st.mainCacheHitRatePct ?? st.cacheHitRatePct;
  const subRate = st.subagentCacheHitRatePct;
  const mainWarmN = st.mainWarmTurns ?? st.mainTurns;
  const subWarmN = st.subagentWarmTurns ?? st.subagentTurns;
  const subChainsN = st.subagentChainsCount ?? st.subagentGapStats?.chainsCount ?? 0;
  const singleSubN = st.singleTurnSubagentChains ?? 0;
  const gapPp =
    subRate !== null ? Number((mainRate - subRate).toFixed(1)) : null;
  const subLow = subRate !== null && subRate < 50;

  const heroH = isSq ? 216 : 148;
  fillSharpRect(ctx, innerX, y, innerW, heroH, subLow ? p.leakSoft : p.bgCard);
  strokeSharpRect(ctx, innerX, y, innerW, heroH, subLow ? p.leak : p.borderStrong, 2);

  const hx = innerX + 26;
  const hw = innerW - 52;
  ctx.fillStyle = subLow ? p.leak : p.textMuted;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko"
      ? `01 / 메인 vs 서브 적중률 (첫 턴 제외 · 공식 화면 미포함${isDemo ? " · 데모" : ""})`
      : `01 / MAIN VS SUB HIT RATE (EXCL. TURN 1${isDemo ? " · DEMO" : ""})`,
    hx,
    y + (isSq ? 26 : 20),
  );

  // Right-hand gap badge inside hero box
  const gapColW = isSq ? 236 : 196;
  const barsW = hw - gapColW - 28;
  const gapX = hx + barsW + 28;

  // Vertical rule separating bars and gap number
  ctx.strokeStyle = subLow ? p.leak : p.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gapX - 14, y + (isSq ? 46 : 36));
  ctx.lineTo(gapX - 14, y + heroH - (isSq ? 20 : 14));
  ctx.stroke();

  // Main bar (secondary/baseline)
  const mY = y + (isSq ? 66 : 48);
  ctx.fillStyle = p.textSecondary;
  ctx.font = `600 ${isSq ? 17 : 13}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `메인 대화 (n=${mainWarmN.toLocaleString()}턴)`
      : `Main chat (n=${mainWarmN.toLocaleString()})`,
    hx,
    mY,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 ${isSq ? 26 : 20}px ${FONT_MONO}`;
  ctx.fillText(`${mainRate}%`, hx + barsW, mY);
  ctx.textAlign = "left";

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(hx, mY + 14, barsW, isSq ? 14 : 11);
  ctx.fillStyle = p.textPrimary;
  ctx.fillRect(
    hx,
    mY + 14,
    Math.max(10, Math.round((mainRate / 100) * barsW)),
    isSq ? 14 : 11,
  );

  // Subagent bar (HERO alert)
  const sY = y + (isSq ? 136 : 96);
  ctx.fillStyle = subLow ? p.leak : p.textPrimary;
  ctx.font = `700 ${isSq ? 19 : 14}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `서브에이전트 (n=${subWarmN.toLocaleString()}턴${subChainsN > 0 ? `/${subChainsN}체인` : ""})`
      : `Subagents (n=${subWarmN.toLocaleString()}${subChainsN > 0 ? `/${subChainsN}ch` : ""})`,
    hx,
    sY,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = subLow ? p.leak : p.textPrimary;
  ctx.font = `700 ${isSq ? 30 : 22}px ${FONT_MONO}`;
  ctx.fillText(subRate !== null ? `${subRate}%` : "N/A", hx + barsW, sY);
  ctx.textAlign = "left";

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(hx, sY + 15, barsW, isSq ? 18 : 13);
  ctx.fillStyle = subLow ? p.leak : p.textSecondary;
  ctx.fillRect(
    hx,
    sY + 15,
    subRate !== null ? Math.max(8, Math.round((subRate / 100) * barsW)) : 0,
    isSq ? 18 : 13,
  );

  ctx.fillStyle = p.textMuted;
  ctx.font = `500 ${isSq ? 12 : 10}px ${FONT_SANS}`;
  const subRefPartsKo = ["첫 턴 제외 기준"];
  const subRefPartsEn = ["Excl. Turn 1"];
  if (st.subagentCacheHitRateInclColdPct != null) {
    subRefPartsKo.push(`서브 포함 ${st.subagentCacheHitRateInclColdPct}%`);
    subRefPartsEn.push(`incl. ${st.subagentCacheHitRateInclColdPct}%`);
  }
  if (st.subagentColdStartWriteTokens) {
    subRefPartsKo.push(`콜드 ${fmtCompact(st.subagentColdStartWriteTokens)}`);
    subRefPartsEn.push(`cold ${fmtCompact(st.subagentColdStartWriteTokens)}`);
  }
  if (singleSubN > 0) {
    subRefPartsKo.push(`1턴 체인 ${singleSubN} 제외`);
    subRefPartsEn.push(`${singleSubN} 1-turn excl.`);
  }
  drawFittedText(
    ctx,
    lang === "ko" ? subRefPartsKo.join(" · ") : subRefPartsEn.join(" · "),
    hx,
    y + heroH - (isSq ? 18 : 12),
    barsW,
  );

  // Right hero stat: Gap (%p)
  ctx.fillStyle = p.textMuted;
  ctx.font = `700 ${isSq ? 12 : 10}px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko" ? "적중률 격차" : "HIT-RATE GAP",
    gapX,
    y + (isSq ? 62 : 46),
  );
  ctx.fillStyle = subLow ? p.leak : p.textPrimary;
  ctx.font = `700 ${isSq ? 52 : 36}px ${FONT_MONO}`;
  ctx.fillText(
    gapPp !== null ? `-${gapPp}%p` : "N/A",
    gapX,
    y + (isSq ? 116 : 84),
  );
  ctx.fillStyle = p.textSecondary;
  ctx.font = `600 ${isSq ? 13 : 11}px ${FONT_SANS}`;
  drawFittedText(
    ctx,
    subLow
      ? lang === "ko"
        ? isDemo
          ? "서브 적중률 저하 (데모 예시)"
          : "서브 적중률 낮음 (첫 턴 제외)"
        : isDemo
          ? "Lower subagent hit (demo)"
          : "Lower sub hit (excl. Turn 1)"
      : lang === "ko"
        ? "서브 캐시 양호"
        : "Subagent cache healthy",
    gapX,
    y + (isSq ? 156 : 112),
    gapColW,
  );

  const delta = st.subscriberSummary?.observedMissLimitDeltaPct;
  const intervals = st.subscriberSummary?.observedMissIntervals;
  const hasDelta = typeof delta === "number" && Number.isFinite(delta);
  const causes = getSubscriberBreakdown(st);

  ctx.fillStyle = p.textMuted;
  ctx.font = `500 ${isSq ? 11 : 10}px ${FONT_MONO}`;
  drawFittedText(
    ctx,
    hasDelta
      ? lang === "ko"
        ? `미스 후 5h ${delta >= 0 ? "+" : ""}${delta}%p (관찰, 인과 아님)`
        : `Post-miss 5h ${delta >= 0 ? "+" : ""}${delta}%p (obs.)`
      : lang === "ko"
        ? `${st.days}일 미스 ${causes.total}회${intervals ? ` · ${intervals}구간` : ""}`
        : `${causes.total} misses / ${st.days}d`,
    gapX,
    y + heroH - (isSq ? 18 : 12),
    gapColW,
  );

  y += heroH + (isSq ? 24 : 16);

  // Row 2: 7-day miss count & cause distribution (4 causes)
  ctx.fillStyle = p.textMuted;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko"
      ? `02 / ${st.days}일 미스 원인 분포`
      : `02 / ${st.days}D MISS CAUSES`,
    innerX,
    y,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko"
      ? `총 ${causes.total}회 미스${hasDelta ? ` · 5h +${delta}%p(관찰)` : ""}${isDemo ? " (데모)" : ""}`
      : `${causes.total} MISSES${hasDelta ? ` · 5h +${delta}%p (obs.)` : ""}${isDemo ? " (DEMO)" : ""}`,
    innerX + innerW,
    y,
  );
  ctx.textAlign = "left";
  y += isSq ? 18 : 14;

  const barH = isSq ? 18 : 14;
  const barTotal = Math.max(1, causes.tools + causes.sys + causes.ttl + causes.server);
  const wTools = Math.round((causes.tools / barTotal) * innerW);
  const wSys = Math.round((causes.sys / barTotal) * innerW);
  const wTtl = Math.round((causes.ttl / barTotal) * innerW);
  const wServer = Math.max(0, innerW - wTools - wSys - wTtl);

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(innerX, y, innerW, barH);
  ctx.fillStyle = p.leak;
  ctx.fillRect(innerX, y, wTools, barH);
  ctx.fillStyle = p.textPrimary;
  ctx.fillRect(innerX + wTools, y, wSys, barH);
  ctx.fillStyle = p.barCold;
  ctx.fillRect(innerX + wTools + wSys, y, wTtl, barH);
  ctx.fillStyle = p.barServer;
  ctx.fillRect(innerX + wTools + wSys + wTtl, y, wServer, barH);
  strokeSharpRect(ctx, innerX, y, innerW, barH, p.borderStrong, 1);

  y += barH + (isSq ? 16 : 12);

  const causeItems = [
    {
      label: lang === "ko" ? "도구변경" : "Tools changed",
      count: causes.tools,
      color: p.leak,
      highlight: causes.tools > 0,
      na: !causes.hasExactCauses && causes.tools === 0,
    },
    {
      label: lang === "ko" ? "시스템프롬프트변경" : "Prompt changed",
      count: causes.sys,
      color: p.textPrimary,
      highlight: false,
      na: false,
    },
    {
      label: lang === "ko" ? "TTL만료" : "TTL expired",
      count: causes.ttl,
      color: p.barCold,
      highlight: false,
      na: false,
    },
    {
      label: lang === "ko" ? "서버" : "Server-side",
      count: causes.server,
      color: p.barServer,
      highlight: false,
      na: !causes.hasExactCauses && causes.server === 0,
    },
  ];

  const tileGap = 12;
  const tileW = (innerW - tileGap * 3) / 4;
  const tileH = isSq ? 108 : 70;

  causeItems.forEach((item, idx) => {
    const bx = innerX + idx * (tileW + tileGap);
    if (item.highlight) {
      fillSharpRect(ctx, bx, y, tileW, tileH, p.leakSoft);
    }
    strokeSharpRect(
      ctx,
      bx,
      y,
      tileW,
      tileH,
      item.highlight ? p.leak : p.borderStrong,
      1,
    );

    ctx.fillStyle = item.color;
    ctx.fillRect(bx + 14, y + (isSq ? 16 : 11), 9, 9);

    ctx.fillStyle = item.highlight ? p.leak : p.textSecondary;
    ctx.font = `700 ${isSq ? 14 : 11}px ${FONT_SANS}`;
    drawFittedText(ctx, item.label, bx + 28, y + (isSq ? 21 : 16), tileW - 40);

    const valStr = item.na
      ? "—"
      : lang === "ko"
        ? `${item.count}회`
        : `${item.count}`;
    ctx.fillStyle = item.highlight ? p.leak : p.textPrimary;
    ctx.font = `700 ${isSq ? 30 : 22}px ${FONT_MONO}`;
    ctx.fillText(valStr, bx + 14, y + (isSq ? 60 : 42));

    const pctStr = item.na
      ? lang === "ko"
        ? "훅 필요"
        : "hook req."
      : `${Math.round((item.count / barTotal) * 100)}%`;
    ctx.fillStyle = p.textMuted;
    ctx.font = `500 ${isSq ? 12 : 10}px ${FONT_MONO}`;
    ctx.fillText(pctStr, bx + 14, y + tileH - (isSq ? 16 : 11));
  });

  y += tileH + (isSq ? 26 : 18);

  // Row 3: One-line prescription
  const rxBoxH = isSq ? 112 : 74;
  strokeSharpRect(ctx, innerX, y, innerW, rxBoxH, p.borderStrong, 1);
  fillSharpRect(ctx, innerX, y, 6, rxBoxH, p.borderStrong);

  ctx.fillStyle = p.textMuted;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko" ? "03 / 처방 1줄" : "03 / ONE-LINE FIX",
    innerX + 24,
    y + (isSq ? 26 : 20),
  );
  ctx.textAlign = "right";
  ctx.fillStyle = p.textMuted;
  ctx.font = `600 11px ${FONT_MONO}`;
  ctx.fillText("leakmeter fix", innerX + innerW - 22, y + (isSq ? 26 : 20));
  ctx.textAlign = "left";

  const oneLineFix = getSubscriberOneLineFix(st, lang, causes);
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 ${isSq ? 22 : 17}px ${FONT_SANS}`;
  drawFittedText(
    ctx,
    oneLineFix,
    innerX + 24,
    y + (isSq ? 70 : 48),
    innerW - 48,
    `700 ${isSq ? 17 : 14}px ${FONT_SANS}`,
  );

  // Row 4 (Square only): 7-day daily miss count bars (counts, NOT dollars)
  if (isSq) {
    y += rxBoxH + 24;
    const trendH = 192;
    strokeSharpRect(ctx, innerX, y, innerW, trendH, p.borderStrong, 1);

    ctx.fillStyle = p.textMuted;
    ctx.font = `700 12px ${FONT_MONO}`;
    ctx.fillText(
      lang === "ko"
        ? `04 / ${st.days}일 일별 미스 횟수 추이 (${st.sessionsCount}세션 · ${st.turnsCount.toLocaleString()}턴)`
        : `04 / DAILY MISS COUNT (${st.sessionsCount} SESSIONS · ${st.turnsCount.toLocaleString()} TURNS)`,
      innerX + 22,
      y + 24,
    );

    const pts = st.dailyTrend.slice(-7);
    if (pts.length > 0) {
      const maxBust = Math.max(1, ...pts.map((d) => d.bustEvents));
      const chartX = innerX + 34;
      const chartW = innerW - 68;
      const slotW = chartW / pts.length;
      const colW = Math.min(48, Math.max(18, slotW * 0.52));
      const baseLineY = y + trendH - 48;

      ctx.strokeStyle = p.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartX, baseLineY);
      ctx.lineTo(chartX + chartW, baseLineY);
      ctx.stroke();

      pts.forEach((d, idx) => {
        const cx = chartX + idx * slotW + slotW / 2;
        const colH = Math.max(6, Math.round((d.bustEvents / maxBust) * 86));
        const by = baseLineY - colH;
        ctx.fillStyle = d.bustEvents > 0 ? p.leak : p.textPrimary;
        ctx.fillRect(cx - colW / 2, by, colW, colH);

        ctx.textAlign = "center";
        ctx.fillStyle = p.textPrimary;
        ctx.font = `700 13px ${FONT_MONO}`;
        ctx.fillText(`${d.bustEvents}`, cx, by - 10);

        ctx.fillStyle = p.textMuted;
        ctx.font = `600 12px ${FONT_MONO}`;
        ctx.fillText(d.date.slice(5), cx, baseLineY + 18);
        ctx.fillStyle = p.textSecondary;
        ctx.font = `600 11px ${FONT_MONO}`;
        ctx.fillText(`${d.cacheHitRatePct}%`, cx, baseLineY + 34);
      });
      ctx.textAlign = "left";
    }
  }

  // Footer
  const footerY = pad + cardH - (isSq ? 34 : 22);
  ctx.strokeStyle = p.borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, footerY - (isSq ? 24 : 20));
  ctx.lineTo(innerX + innerW, footerY - (isSq ? 24 : 20));
  ctx.stroke();

  ctx.fillStyle = p.textSecondary;
  ctx.font = `600 ${isSq ? 13 : 12}px ${FONT_SANS}`;
  ctx.fillText(
    isDemo
      ? lang === "ko"
        ? "데모 샘플 수치 · 원문 전송 0바이트 · 달러($)는 API 사용자 모드"
        : "Demo sample data · 0 bytes uploaded · Dollars ($) in API mode"
      : lang === "ko"
        ? "로컬 기록 기반 · 원문 전송 0바이트 · 달러($)는 API 사용자 모드"
        : "Local telemetry · 0 bytes uploaded · Dollars ($) in API mode",
    innerX,
    footerY,
  );

  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 14px ${FONT_MONO}`;
  ctx.fillText("leakmeter · by ERA", innerX + innerW, footerY);
  ctx.textAlign = "left";
}

function renderCacheXrayCard(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  telemetry: SessionCacheTelemetry;
  format: CardFormat;
  lang: Lang;
  p: Palette;
}) {
  const { ctx, width, height, telemetry: st, format, lang, p } = params;
  const isDemo = Boolean(st.isDemoSample);
  const badgeText = isDemo
    ? `SAMPLE DEMO · ${st.days}D`
    : `LOCAL .JSONL · ${st.days}D`;

  const { pad, cardH, innerX, innerW, contentTopY } = drawCardFrame({
    ctx,
    width,
    height,
    format,
    p,
    subtitle: "by ERA · Cache-Leak Meter",
    badgeText,
    badgeIsAlert: isDemo,
  });

  let y = contentTopY;

  ctx.fillStyle = p.textPrimary;
  ctx.font = `400 ${format === "square" ? 40 : 30}px ${FONT_SERIF}`;
  ctx.fillText(
    lang === "ko"
      ? `최근 ${st.days}일 Claude 캐시 누수 계측`
      : `My ${st.days}-Day Claude Cache-Leak Meter`,
    innerX,
    y + 18,
  );
  y += format === "square" ? 56 : 40;

  // Hero split: Main vs Subagent Cache Hit + Avoidable Bust Cost
  const heroH = format === "square" ? 240 : 172;
  const gap = 20;
  const leftW = Math.round(innerW * 0.56);
  const rightW = innerW - leftW - gap;

  strokeSharpRect(ctx, innerX, y, leftW, heroH, p.borderStrong, 1);

  const lx = innerX + 24;
  const lw = leftW - 48;
  ctx.fillStyle = p.textMuted;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    "01 / MAIN VS SUBAGENT CACHE HIT",
    lx,
    y + (format === "square" ? 28 : 22),
  );

  const mainRate = st.mainCacheHitRatePct ?? st.cacheHitRatePct;
  const subRate = st.subagentCacheHitRatePct;
  const mainWarmN = st.mainWarmTurns ?? st.mainTurns;
  const subWarmN = st.subagentWarmTurns ?? st.subagentTurns;
  const subChainsN = st.subagentChainsCount ?? st.subagentGapStats?.chainsCount ?? 0;

  // Main bar (monochrome ink weight)
  const mY = y + (format === "square" ? 72 : 54);
  ctx.fillStyle = p.textPrimary;
  ctx.font = `600 ${format === "square" ? 19 : 15}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `Main (n=${mainWarmN.toLocaleString()}턴)`
      : `Main (n=${mainWarmN.toLocaleString()})`,
    lx,
    mY,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 ${format === "square" ? 26 : 20}px ${FONT_MONO}`;
  ctx.fillText(`${mainRate}%`, lx + lw, mY);
  ctx.textAlign = "left";

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(lx, mY + 18, lw, 12);
  ctx.fillStyle = p.textPrimary;
  ctx.fillRect(
    lx,
    mY + 18,
    Math.max(10, Math.round((mainRate / 100) * lw)),
    12,
  );

  // Subagent bar (leak red when <50%)
  const sY = y + (format === "square" ? 154 : 112);
  const subLow = subRate !== null && subRate < 50;
  ctx.fillStyle = p.textPrimary;
  ctx.font = `600 ${format === "square" ? 19 : 15}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `Subagent (n=${subWarmN.toLocaleString()}턴${subChainsN > 0 ? `/${subChainsN}체인` : ""})`
      : `Subagent (n=${subWarmN.toLocaleString()}${subChainsN > 0 ? `/${subChainsN}ch` : ""})`,
    lx,
    sY,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = subLow ? p.leak : p.textPrimary;
  ctx.font = `700 ${format === "square" ? 26 : 20}px ${FONT_MONO}`;
  ctx.fillText(subRate !== null ? `${subRate}%` : "N/A", lx + lw, sY);
  ctx.textAlign = "left";

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(lx, sY + 18, lw, 12);
  ctx.fillStyle = subLow ? p.leak : p.textSecondary;
  ctx.fillRect(
    lx,
    sY + 18,
    Math.max(8, Math.round(((subRate ?? 0) / 100) * lw)),
    12,
  );

  // Right Box: Avoidable Bust Cost (Signal Red Plate)
  const rx = innerX + leftW + gap;
  fillSharpRect(ctx, rx, y, rightW, heroH, p.leakSoft);
  strokeSharpRect(ctx, rx, y, rightW, heroH, p.leak, 1);

  ctx.fillStyle = p.leak;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko" ? "02 / 절감 가능 중도 붕괴비" : "02 / AVOIDABLE CACHE BUSTS",
    rx + 24,
    y + (format === "square" ? 28 : 22),
  );

  ctx.fillStyle = p.leak;
  ctx.font = `700 ${format === "square" ? 60 : 44}px ${FONT_MONO}`;
  ctx.fillText(
    `$${st.avoidableBustExtraUsd.toFixed(2)}`,
    rx + 24,
    y + (format === "square" ? 110 : 80),
  );

  ctx.fillStyle = p.textPrimary;
  ctx.font = `600 ${format === "square" ? 16 : 13}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `${st.cacheBustEvents}회 중도 붕괴 (${fmtCompact(st.cacheBustWriteTokens)} 재작성)`
      : `${st.cacheBustEvents} mid-session busts (${fmtCompact(st.cacheBustWriteTokens)} rewritten)`,
    rx + 24,
    y + (format === "square" ? 164 : 118),
  );

  ctx.fillStyle = p.textMuted;
  ctx.font = `500 ${format === "square" ? 13 : 11}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? "첫 턴 콜드스타트 · 정상 증가분 제외"
      : "Excludes Turn-1 cold start & normal growth",
    rx + 24,
    y + heroH - (format === "square" ? 26 : 18),
  );

  y += heroH + (format === "square" ? 32 : 20);

  // 3-Bucket Cache Write Bar
  ctx.fillStyle = p.textMuted;
  ctx.font = `700 12px ${FONT_MONO}`;
  ctx.fillText(
    `03 / 3-BUCKET CACHE WRITES ($${st.totalCacheWriteSurchargeUsd.toFixed(2)} SURCHARGE)`,
    innerX,
    y,
  );
  y += format === "square" ? 20 : 14;

  const totalW = Math.max(1, st.cacheCreationTokens);
  const wCold = Math.round((st.coldStartWriteTokens / totalW) * innerW);
  const wIncr = Math.round((st.incrementalWriteTokens / totalW) * innerW);
  const wBust = Math.max(0, innerW - wCold - wIncr);

  ctx.fillStyle = p.barTrack;
  ctx.fillRect(innerX, y, innerW, 14);
  ctx.fillStyle = p.barCold;
  ctx.fillRect(innerX, y, wCold, 14);
  ctx.fillStyle = p.barIncr;
  ctx.fillRect(innerX + wCold, y, wIncr, 14);
  ctx.fillStyle = p.leak;
  ctx.fillRect(innerX + wCold + wIncr, y, wBust, 14);

  strokeSharpRect(ctx, innerX, y, innerW, 14, p.borderStrong, 1);

  y += format === "square" ? 32 : 26;

  // 3 Bucket Tiles
  const tileGap = 14;
  const tileW = (innerW - tileGap * 2) / 3;
  const tileH = format === "square" ? 116 : 88;

  const buckets = [
    {
      label: lang === "ko" ? "첫 턴 콜드스타트" : "Turn-1 Cold Start",
      val: `$${st.coldStartExtraUsd.toFixed(2)}`,
      sub: `${fmtCompact(st.coldStartWriteTokens)} tok`,
      dot: p.barCold,
      isLeak: false,
    },
    {
      label: lang === "ko" ? "정상 대화 증가" : "Incremental Growth",
      val: `$${st.incrementalExtraUsd.toFixed(2)}`,
      sub: `${fmtCompact(st.incrementalWriteTokens)} tok`,
      dot: p.barIncr,
      isLeak: false,
    },
    {
      label: lang === "ko" ? "중도 캐시 붕괴" : "Mid-Session Busts",
      val: `$${st.avoidableBustExtraUsd.toFixed(2)}`,
      sub: `TTL ${st.bustByReason.ttlExpiry.events}× · Prefix ${st.bustByReason.prefixMutation.events}×`,
      dot: p.leak,
      isLeak: true,
    },
  ];

  buckets.forEach((b, idx) => {
    const bx = innerX + idx * (tileW + tileGap);
    if (b.isLeak) {
      fillSharpRect(ctx, bx, y, tileW, tileH, p.leakSoft);
    }
    strokeSharpRect(
      ctx,
      bx,
      y,
      tileW,
      tileH,
      b.isLeak ? p.leak : p.borderStrong,
      1,
    );

    ctx.fillStyle = b.dot;
    ctx.fillRect(bx + 16, y + (format === "square" ? 17 : 13), 9, 9);

    ctx.fillStyle = b.isLeak ? p.leak : p.textSecondary;
    ctx.font = `700 ${format === "square" ? 14 : 12}px ${FONT_SANS}`;
    ctx.fillText(b.label, bx + 32, y + (format === "square" ? 22 : 18));

    ctx.fillStyle = b.isLeak ? p.leak : p.textPrimary;
    ctx.font = `700 ${format === "square" ? 30 : 22}px ${FONT_MONO}`;
    ctx.fillText(b.val, bx + 16, y + (format === "square" ? 60 : 48));

    ctx.fillStyle = p.textMuted;
    ctx.font = `500 ${format === "square" ? 12 : 10}px ${FONT_MONO}`;
    ctx.fillText(b.sub, bx + 16, y + tileH - (format === "square" ? 18 : 13));
  });

  if (format === "square") {
    y += tileH + 24;
    const trendPanelH = 276;
    strokeSharpRect(ctx, innerX, y, innerW, trendPanelH, p.borderStrong, 1);

    ctx.fillStyle = p.textMuted;
    ctx.font = `700 12px ${FONT_MONO}`;
    ctx.fillText(
      `04 / DAILY BUST TREND (${st.sessionsCount} SESSIONS · 5M 1.25× / 1H 2.0× WRITES)`,
      innerX + 22,
      y + 26,
    );

    const pts = st.dailyTrend.slice(-7);
    if (pts.length > 0) {
      const maxD = Math.max(0.5, ...pts.map((d) => d.bustExtraUsd));
      const chartX = innerX + 34;
      const chartW = innerW - 68;
      const slotW = chartW / pts.length;
      const barW = Math.min(48, Math.max(18, slotW * 0.52));
      const baseLineY = y + trendPanelH - 56;

      // Baseline datum line
      ctx.strokeStyle = p.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartX, baseLineY);
      ctx.lineTo(chartX + chartW, baseLineY);
      ctx.stroke();

      pts.forEach((d, idx) => {
        const cx = chartX + idx * slotW + slotW / 2;
        const barH = Math.max(8, Math.round((d.bustExtraUsd / maxD) * 120));
        const by = baseLineY - barH;
        ctx.fillStyle = d.bustExtraUsd > 0 ? p.leak : p.textPrimary;
        ctx.fillRect(cx - barW / 2, by, barW, barH);

        ctx.textAlign = "center";
        ctx.fillStyle = p.textPrimary;
        ctx.font = `700 13px ${FONT_MONO}`;
        ctx.fillText(
          `$${d.bustExtraUsd >= 10 ? d.bustExtraUsd.toFixed(0) : d.bustExtraUsd.toFixed(1)}`,
          cx,
          by - 12,
        );

        ctx.fillStyle = p.textMuted;
        ctx.font = `600 12px ${FONT_MONO}`;
        ctx.fillText(d.date.slice(5), cx, baseLineY + 18);
        ctx.fillStyle = p.textSecondary;
        ctx.font = `600 11px ${FONT_MONO}`;
        ctx.fillText(`${d.cacheHitRatePct}%`, cx, baseLineY + 36);
      });
      ctx.textAlign = "left";
    } else {
      ctx.fillStyle = p.textSecondary;
      ctx.font = `600 16px ${FONT_MONO}`;
      ctx.fillText(
        `Sessions: ${st.sessionsCount} · Turns: ${st.turnsCount.toLocaleString()} · 5m: ${fmtCompact(st.ephemeral5mTokens)} · 1h: ${fmtCompact(st.ephemeral1hTokens)}`,
        innerX + 22,
        y + 138,
      );
    }
  }

  // Footer
  const footerY = pad + cardH - (format === "square" ? 34 : 22);
  ctx.strokeStyle = p.borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, footerY - (format === "square" ? 24 : 22));
  ctx.lineTo(innerX + innerW, footerY - (format === "square" ? 24 : 22));
  ctx.stroke();

  ctx.fillStyle = p.textSecondary;
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `실제 총 지출 추정 $${st.estimatedActualCostUsd.toFixed(2)} · 100% 로컬 .jsonl 분석`
      : `Est. total spend $${st.estimatedActualCostUsd.toFixed(2)} · 100% local .jsonl audit`,
    innerX,
    footerY,
  );

  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 14px ${FONT_MONO}`;
  ctx.fillText("leakmeter · by ERA", innerX + innerW, footerY);
  ctx.textAlign = "left";
}

function renderDietCard(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  report: AuditReport;
  sim: DietSimulationResult;
  format: CardFormat;
  lang: Lang;
  p: Palette;
}) {
  const { ctx, width, height, report, sim, format, lang, p } = params;
  const agent = getTargetAgent(report.targetAgent);
  const winLabel = sim.afterCost.contextWindowTokens >= 1_000_000 ? "1M" : "200K";
  const badgeText = report.isVerifiedGroundTruth
    ? "VERIFIED VIA /CONTEXT"
    : "100% LOCAL · DEC 2026";

  const { pad, cardH, innerX, innerW, contentTopY } = drawCardFrame({
    ctx,
    width,
    height,
    format,
    p,
    subtitle: `by ERA · ${agent.shortLabel}`,
    badgeText,
    badgeIsAlert: false,
  });

  let y = contentTopY;

  ctx.fillStyle = p.textPrimary;
  ctx.font = `400 ${format === "square" ? 40 : 30}px ${FONT_SERIF}`;
  const headline =
    lang === "ko"
      ? "프롬프트 전에 태우던 토큰을 이만큼 줄였습니다"
      : "Startup tokens burned before my first prompt";
  ctx.fillText(headline, innerX, y + 18);

  y += format === "square" ? 58 : 42;

  const hasSavings = sim.savedTokens > 0;
  const boxH = format === "square" ? 256 : 178;
  const gap = 42;
  const boxW = (innerW - gap) / 2;

  const drawStatBox = (
    bx: number,
    by: number,
    bw: number,
    bh: number,
    label: string,
    tokens: number,
    grade: Grade,
    windowPct: number,
    isAfter: boolean,
    capNote?: string,
  ) => {
    strokeSharpRect(ctx, bx, by, bw, bh, p.borderStrong, 1);

    const gc = gradeColor(grade, p);
    const isRedGrade = gc.bg === p.leakSoft;
    const padX = 26;
    const topY = by + (format === "square" ? 32 : 24);

    ctx.fillStyle = isAfter ? p.textPrimary : p.textMuted;
    ctx.font = `700 13px ${FONT_MONO}`;
    ctx.fillText(label, bx + padX, topY);

    const gW = 50;
    const gH = 36;
    if (isRedGrade) {
      fillSharpRect(ctx, bx + bw - padX - gW, topY - 16, gW, gH, gc.bg);
    }
    strokeSharpRect(
      ctx,
      bx + bw - padX - gW,
      topY - 16,
      gW,
      gH,
      isRedGrade ? p.leak : p.borderStrong,
      1,
    );
    ctx.fillStyle = gc.fg;
    ctx.font = `700 20px ${FONT_MONO}`;
    ctx.textAlign = "center";
    ctx.fillText(grade, bx + bw - padX - gW / 2, topY + 3);

    if (capNote) {
      ctx.fillStyle = p.leak;
      ctx.font = `600 10px ${FONT_MONO}`;
      ctx.fillText(capNote, bx + bw - padX - gW / 2, topY + 30);
    }
    ctx.textAlign = "left";

    ctx.fillStyle = p.textPrimary;
    ctx.font = `700 ${format === "square" ? 56 : 40}px ${FONT_MONO}`;
    ctx.fillText(
      tokens.toLocaleString(),
      bx + padX,
      by + (format === "square" ? 118 : 84),
    );

    ctx.fillStyle = p.textSecondary;
    ctx.font = `500 ${format === "square" ? 17 : 14}px ${FONT_SANS}`;
    ctx.fillText(
      lang === "ko"
        ? `시작 토큰 · ${winLabel} 중 ${windowPct}%`
        : `startup tokens · ${windowPct}% of ${winLabel}`,
      bx + padX,
      by + (format === "square" ? 168 : 122),
    );

    const barW = bw - padX * 2;
    const barY = by + bh - (format === "square" ? 38 : 26);
    ctx.fillStyle = p.barTrack;
    ctx.fillRect(bx + padX, barY, barW, 10);

    const fillW = Math.max(10, Math.min(barW, (windowPct / 100) * barW));
    ctx.fillStyle = !isAfter && tokens > 20000 ? p.leak : p.textPrimary;
    ctx.fillRect(bx + padX, barY, fillW, 10);
  };

  drawStatBox(
    innerX,
    y,
    boxW,
    boxH,
    lang === "ko" ? "01 / BEFORE (원본)" : "01 / BEFORE",
    sim.beforeTokens,
    sim.beforeGrade,
    sim.beforeCost.contextWindowPct,
    false,
  );

  const secretCapNote =
    hasSavings && sim.afterGradeCapReasonEn
      ? lang === "ko"
        ? "시크릿 제한"
        : "secret cap"
      : undefined;

  drawStatBox(
    innerX + boxW + gap,
    y,
    boxW,
    boxH,
    hasSavings
      ? lang === "ko"
        ? `02 / AFTER (-${sim.savedPct}%)`
        : `02 / AFTER DIET (-${sim.savedPct}%)`
      : lang === "ko"
        ? "02 / 현재 상태"
        : "02 / CURRENT",
    hasSavings ? sim.afterTokens : sim.beforeTokens,
    hasSavings ? sim.afterGrade : sim.beforeGrade,
    hasSavings ? sim.afterContextWindowPct : sim.beforeCost.contextWindowPct,
    hasSavings,
    secretCapNote,
  );

  if (hasSavings) {
    const cx = innerX + boxW + gap / 2;
    const cy = y + boxH / 2;
    fillSharpRect(ctx, cx - 16, cy - 16, 32, 32, p.textPrimary);
    ctx.fillStyle = p.bgCard;
    ctx.font = `700 18px ${FONT_MONO}`;
    ctx.textAlign = "center";
    ctx.fillText("→", cx, cy + 1);
    ctx.textAlign = "left";
  }

  y += boxH + (format === "square" ? 36 : 22);

  ctx.fillStyle = p.textMuted;
  ctx.font = `700 13px ${FONT_MONO}`;
  ctx.fillText(
    lang === "ko"
      ? "03 / TOP TOKEN CULPRITS (원문 비공개 · 항목명만 표시)"
      : "03 / TOP TOKEN CULPRITS (ANONYMIZED LABELS)",
    innerX,
    y,
  );
  y += format === "square" ? 26 : 20;

  const culprits = report.topCulprits
    .filter((c) => c.kind !== "baseline")
    .slice(0, format === "square" ? 4 : 3);

  const rowH = format === "square" ? 56 : 42;
  const maxCulpritTokens = Math.max(1, culprits[0]?.tokens ?? 1);

  culprits.forEach((c, idx) => {
    const ry = y + idx * (rowH + 12);
    const barFill = Math.max(
      12,
      Math.round((c.tokens / maxCulpritTokens) * innerW * 0.45),
    );
    ctx.fillStyle = idx === 0 ? p.leakSoft : p.barTrack;
    ctx.fillRect(innerX + 1, ry + 1, barFill, rowH - 2);
    strokeSharpRect(
      ctx,
      innerX,
      ry,
      innerW,
      rowH,
      idx === 0 ? p.leak : p.borderStrong,
      1,
    );

    ctx.fillStyle = p.textPrimary;
    ctx.font = `600 ${format === "square" ? 19 : 15}px ${FONT_SANS}`;
    const labelStr = c.label.length > 42 ? `${c.label.slice(0, 40)}…` : c.label;
    ctx.fillText(labelStr, innerX + 16, ry + rowH / 2 + 1);

    ctx.textAlign = "right";
    ctx.fillStyle = idx === 0 ? p.leak : p.textSecondary;
    ctx.font = `700 ${format === "square" ? 17 : 14}px ${FONT_MONO}`;
    ctx.fillText(
      `${c.isEstimate ? "~" : ""}${c.tokens.toLocaleString()}t (${c.sharePct}%)`,
      innerX + innerW - 16,
      ry + rowH / 2 + 1,
    );
    ctx.textAlign = "left";
  });

  const footerY = pad + cardH - (format === "square" ? 34 : 22);
  ctx.strokeStyle = p.borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, footerY - (format === "square" ? 24 : 22));
  ctx.lineTo(innerX + innerW, footerY - (format === "square" ? 24 : 22));
  ctx.stroke();

  const savedSubagentUsd = Math.max(
    0,
    sim.beforeCost.subagentCacheMissMonthlyUsd -
      sim.afterCost.subagentCacheMissMonthlyUsd,
  ).toFixed(2);
  ctx.fillStyle = p.textSecondary;
  ctx.font = `600 14px ${FONT_SANS}`;
  ctx.fillText(
    hasSavings
      ? lang === "ko"
        ? `절감: ${sim.savedTokens.toLocaleString()}t/턴 · 5분 캐시미스 시 월 $${savedSubagentUsd} 절약`
        : `Saved ${sim.savedTokens.toLocaleString()}t/turn · -$${savedSubagentUsd}/mo on 5m cache misses`
      : lang === "ko"
        ? `파일 ${report.files.length}개 · MCP ${report.mcpServers.length}개 로컬 진단`
        : `${report.files.length} config file(s) · ${report.mcpServers.length} MCP server(s) audited locally`,
    innerX,
    footerY,
  );

  ctx.textAlign = "right";
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 14px ${FONT_MONO}`;
  ctx.fillText("leakmeter · by ERA", innerX + innerW, footerY);
  ctx.textAlign = "left";
}

export function renderShareCard(params: {
  canvas: HTMLCanvasElement;
  report: AuditReport;
  sim: DietSimulationResult;
  format: CardFormat;
  theme: CardTheme;
  lang: Lang;
  mode?: CardMode;
}): void {
  const { canvas, report, sim, format, theme, lang } = params;
  const width = format === "square" ? 1080 : 1200;
  const height = format === "square" ? 1080 : 630;
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const p = theme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
  const resolvedMode: CardMode =
    params.mode === "subscriber" && report.sessionTelemetry
      ? "subscriber"
      : params.mode === "cache" && report.sessionTelemetry
        ? "cache"
        : params.mode === "diet"
          ? "diet"
          : report.sessionTelemetry
            ? report.sessionTelemetry.subscriberSummary?.hasRateLimits
              ? "subscriber"
              : "cache"
            : "diet";

  if (resolvedMode === "subscriber" && report.sessionTelemetry) {
    renderSubscriberCard({
      ctx,
      width,
      height,
      telemetry: report.sessionTelemetry,
      format,
      lang,
      p,
    });
    return;
  }

  if (resolvedMode === "cache" && report.sessionTelemetry) {
    renderCacheXrayCard({
      ctx,
      width,
      height,
      telemetry: report.sessionTelemetry,
      format,
      lang,
      p,
    });
    return;
  }

  renderDietCard({
    ctx,
    width,
    height,
    report,
    sim,
    format,
    lang,
    p,
  });
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

export function downloadShareCardPng(
  canvas: HTMLCanvasElement,
  filename = "leakmeter-audit.png",
): void {
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function copyShareCardToClipboard(
  canvas: HTMLCanvasElement,
): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  const blob = await canvasToBlob(canvas);
  if (!blob) return false;
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return true;
}

export function generateSocialCaption(
  report: AuditReport,
  sim: DietSimulationResult,
  lang: Lang,
  mode?: CardMode,
): string {
  const st = report.sessionTelemetry;
  const activeMode: CardMode =
    mode ??
    (st
      ? st.subscriberSummary?.hasRateLimits
        ? "subscriber"
        : "cache"
      : "diet");

  if (activeMode === "subscriber" && st) {
    const mainPct = st.mainCacheHitRatePct ?? st.cacheHitRatePct;
    const subWarmN = st.subagentWarmTurns ?? st.subagentTurns;
    const subChainsN = st.subagentChainsCount ?? st.subagentGapStats?.chainsCount ?? 0;
    const subStr =
      st.subagentCacheHitRatePct !== null
        ? `${st.subagentCacheHitRatePct}% (n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}체인` : ""})`
        : "N/A";
    const subStrEn =
      st.subagentCacheHitRatePct !== null
        ? `${st.subagentCacheHitRatePct}% (n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}ch` : ""})`
        : "N/A";
    const causes = getSubscriberBreakdown(st);
    const delta = st.subscriberSummary?.observedMissLimitDeltaPct;
    const hasDelta = typeof delta === "number" && Number.isFinite(delta);
    const rx = getSubscriberOneLineFix(st, lang, causes);
    const demoTag = st.isDemoSample
      ? lang === "ko"
        ? " [데모 샘플]"
        : " [Demo sample]"
      : "";
    if (lang === "ko") {
      return `최근 ${st.days}일 Claude Code 로컬 계측 요약${demoTag} (${st.sessionsCount}세션 · ${st.turnsCount.toLocaleString()}턴).\n\n메인 적중률 ${mainPct}% vs 서브에이전트 ${subStr} (체인별 첫 턴 제외).\n7일 미스 ${causes.total}회 (도구변경 ${causes.tools} / 시스템프롬프트변경 ${causes.sys} / TTL만료 ${causes.ttl} / 서버 ${causes.server}).${hasDelta ? `\n미스 직후 한도 변화(관찰값, 인과 아님): ${delta >= 0 ? "+" : ""}${delta}%p.` : ""}\n처방 1줄: ${rx}`;
    }
    return `${st.days}d local Claude Code summary${demoTag} (${st.sessionsCount} sessions · ${st.turnsCount.toLocaleString()} turns, zero uploads).\n\nMain cache hit: ${mainPct}% vs Subagent: ${subStrEn} (excl. Turn-1 cold start).\n7d misses: ${causes.total} (tools ${causes.tools} / prompt ${causes.sys} / TTL ${causes.ttl} / server ${causes.server}).${hasDelta ? `\nPost-miss limit delta (observed, not causal): ${delta >= 0 ? "+" : ""}${delta}%p.` : ""}\nOne-line fix: ${rx}`;
  }

  if (activeMode === "cache" && st) {
    const mainPct = st.mainCacheHitRatePct ?? st.cacheHitRatePct;
    const subWarmN = st.subagentWarmTurns ?? st.subagentTurns;
    const subChainsN = st.subagentChainsCount ?? st.subagentGapStats?.chainsCount ?? 0;
    const subStr =
      st.subagentCacheHitRatePct !== null
        ? `${st.subagentCacheHitRatePct}% (n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}체인` : ""})`
        : "N/A";
    const subStrEn =
      st.subagentCacheHitRatePct !== null
        ? `${st.subagentCacheHitRatePct}% (n=${subWarmN}${subChainsN > 0 ? `/${subChainsN}ch` : ""})`
        : "N/A";
    if (lang === "ko") {
      return `최근 ${st.days}일 Claude Code .jsonl 세션 로그를 로컬에서 뜯어봤습니다 (${st.sessionsCount}세션 · ${st.turnsCount.toLocaleString()}턴).\n\n메인 캐시 적중률 ${mainPct}% vs 서브에이전트 ${subStr} (체인별 첫 턴 제외).\n첫 턴 콜드스타트($${st.coldStartExtraUsd.toFixed(2)})와 정상 증가분($${st.incrementalExtraUsd.toFixed(2)})을 빼고도, 세션 중도 캐시 붕괴 ${st.cacheBustEvents}회(TTL 만료 ${st.bustByReason.ttlExpiry.events}회 / 프리픽스 붕괴 ${st.bustByReason.prefixMutation.events}회)로 $${st.avoidableBustExtraUsd.toFixed(2)}를 더 쓰고 있었습니다.`;
    }
    return `Audited ${st.days}d of my local Claude Code JSONL logs (${st.sessionsCount} sessions · ${st.turnsCount.toLocaleString()} turns, zero data uploaded).\n\nMain cache hit: ${mainPct}% vs Subagents: ${subStrEn} (excl. Turn-1 cold start).\nExcluding unavoidable Turn-1 cold starts ($${st.coldStartExtraUsd.toFixed(2)}) and incremental writes ($${st.incrementalExtraUsd.toFixed(2)}), ${st.cacheBustEvents} mid-session cache busts (${st.bustByReason.ttlExpiry.events} TTL expirations, ${st.bustByReason.prefixMutation.events} prefix drifts) added $${st.avoidableBustExtraUsd.toFixed(2)} in avoidable rewrites.`;
  }

  const agent = getTargetAgent(report.targetAgent);
  const top = report.topCulprits
    .filter((c) => c.kind !== "baseline")
    .slice(0, 2)
    .map(
      (c) =>
        `${c.label.split(" ")[0]} (${c.isEstimate ? "~" : ""}${c.tokens.toLocaleString()}t)`,
    )
    .join(" + ");

  if (lang === "ko") {
    if (sim.savedTokens > 0) {
      return `[${agent.shortLabel}] 설정 시작 토큰 측정해 봤더니 프롬프트 전에 ${sim.beforeTokens.toLocaleString()}t(${report.grade}등급)을 쓰고 있었습니다.\n\n주범: ${top || "MCP + 비대한 CLAUDE.md"}\n--strict-mcp-config + @docs 분리 적용하니 ${sim.afterTokens.toLocaleString()}t(${sim.afterGrade}등급, -${sim.savedPct}%)까지 줄어드네요.`;
    }
    return `[${agent.shortLabel}${report.isVerifiedGroundTruth ? " /context 실측" : ""}] 시작 컨텍스트 측정 결과: ${sim.beforeTokens.toLocaleString()}t (${report.grade}등급).`;
  }

  if (sim.savedTokens > 0) {
    return `Audited my ${agent.shortLabel} setup locally — I was paying ${sim.beforeTokens.toLocaleString()} startup tokens (Grade ${report.grade}) before typing a single prompt.\n\nTop culprits: ${top || "MCP schemas + bloated CLAUDE.md"}\nScoped MCPs + @docs/ offload drops it to ${sim.afterTokens.toLocaleString()} tokens (Grade ${sim.afterGrade}, -${sim.savedPct}%).`;
  }
  return `Audited my ${agent.shortLabel} startup context${report.isVerifiedGroundTruth ? " (verified via /context)" : ""}: ${sim.beforeTokens.toLocaleString()} tokens (Grade ${report.grade}).`;
}
