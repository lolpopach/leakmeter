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
export type CardMode = "cache" | "diet";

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

  // Main bar (monochrome ink weight)
  const mY = y + (format === "square" ? 72 : 54);
  ctx.fillStyle = p.textPrimary;
  ctx.font = `600 ${format === "square" ? 19 : 15}px ${FONT_SANS}`;
  ctx.fillText(
    lang === "ko"
      ? `Main (${st.mainTurns.toLocaleString()}턴)`
      : `Main (${st.mainTurns.toLocaleString()} turns)`,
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
      ? `Subagent (${st.subagentTurns.toLocaleString()}턴)`
      : `Subagent (${st.subagentTurns.toLocaleString()} turns)`,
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
    params.mode === "cache" && report.sessionTelemetry ? "cache" : "diet";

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
  const activeMode = mode ?? (st ? "cache" : "diet");

  if (activeMode === "cache" && st) {
    const mainPct = st.mainCacheHitRatePct ?? st.cacheHitRatePct;
    const subStr =
      st.subagentCacheHitRatePct !== null
        ? `${st.subagentCacheHitRatePct}%`
        : "N/A";
    if (lang === "ko") {
      return `최근 ${st.days}일 Claude Code .jsonl 세션 로그를 로컬에서 뜯어봤습니다 (${st.sessionsCount}세션 · ${st.turnsCount.toLocaleString()}턴).\n\n메인 캐시 적중률 ${mainPct}% vs 서브에이전트 ${subStr}.\n첫 턴 콜드스타트($${st.coldStartExtraUsd.toFixed(2)})와 정상 증가분($${st.incrementalExtraUsd.toFixed(2)})을 빼고도, 세션 중도 캐시 붕괴 ${st.cacheBustEvents}회(TTL 만료 ${st.bustByReason.ttlExpiry.events}회 / 프리픽스 붕괴 ${st.bustByReason.prefixMutation.events}회)로 $${st.avoidableBustExtraUsd.toFixed(2)}를 더 쓰고 있었습니다.`;
    }
    return `Audited ${st.days}d of my local Claude Code JSONL logs (${st.sessionsCount} sessions · ${st.turnsCount.toLocaleString()} turns, zero data uploaded).\n\nMain cache hit: ${mainPct}% vs Subagents: ${subStr}.\nExcluding unavoidable Turn-1 cold starts ($${st.coldStartExtraUsd.toFixed(2)}) and incremental writes ($${st.incrementalExtraUsd.toFixed(2)}), ${st.cacheBustEvents} mid-session cache busts (${st.bustByReason.ttlExpiry.events} TTL expirations, ${st.bustByReason.prefixMutation.events} prefix drifts) added $${st.avoidableBustExtraUsd.toFixed(2)} in avoidable rewrites.`;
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
