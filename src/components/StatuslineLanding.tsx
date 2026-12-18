"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_TARGET_AGENT,
  DEFAULT_TURNS_PER_DAY,
  calculateMonthlyCost,
} from "@/lib/engine/pricing";
import { FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import type { AuditReport, DietSimulationResult } from "@/lib/engine/types";
import type { Lang } from "@/lib/i18n";
import { type CardMode, type CardTheme, renderShareCard } from "@/lib/shareCard";
import {
  ArrowRightGlyph,
  CheckGlyph,
  ChevronGlyph,
  CopyGlyph,
  WarningTriGlyph,
} from "./MeterMark";

interface StatuslineLandingProps {
  lang: Lang;
  appTheme: "light" | "dark";
  showBrowserTools: boolean;
  onToggleBrowserTools: () => void;
  onOpenDemoReport: () => void;
}

const INSTALL_CMD = "npm i -g leakmeter && leakmeter statusline --install";
const WATCH_CMD = "leakmeter watch";
const FIX_CMD = "leakmeter fix";
const INITIAL_TTL_SECONDS = 47 * 60 + 12; // 47:12 (1h subscriber main chat TTL)
const SEGMENT_COUNT = 5;

interface LeaderGeometry {
  width: number;
  height: number;
  paths: Array<{
    id: string;
    d: string;
    length: number;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    isLeak: boolean;
  }>;
}

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m > 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}h${String(remM).padStart(2, "0")}m`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function StatuslineLanding({
  lang,
  appTheme,
  showBrowserTools,
  onToggleBrowserTools,
  onOpenDemoReport,
}: StatuslineLandingProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const plateRef = useRef<HTMLDivElement>(null);
  const segRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const noteRefs = useRef<Array<HTMLLIElement | null>>([]);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [cardTheme, setCardTheme] = useState<CardTheme>(appTheme);
  const [cardMode, setCardMode] = useState<CardMode>("subscriber");
  const [ttlSeconds, setTtlSeconds] = useState<number>(INITIAL_TTL_SECONDS);
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const [leadersSettled, setLeadersSettled] = useState<boolean>(false);
  const [calloutCols, setCalloutCols] = useState<string | null>(null);
  const [leaderGeo, setLeaderGeo] = useState<LeaderGeometry | null>(null);

  useEffect(() => {
    setCardTheme(appTheme);
  }, [appTheme]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      setReducedMotion(mq.matches);
      if (mq.matches) setLeadersSettled(true);
    };
    sync();
    mq.addEventListener("change", sync);
    const fallbackTimer = window.setTimeout(() => setLeadersSettled(true), 1350);
    return () => {
      mq.removeEventListener("change", sync);
      window.clearTimeout(fallbackTimer);
    };
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setTtlSeconds(INITIAL_TTL_SECONDS);
      return;
    }
    const timer = window.setInterval(() => {
      setTtlSeconds((prev) => (prev <= 1 ? 60 * 60 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [reducedMotion]);

  const demoPreview = useMemo(() => {
    const telemetry = FEATURED_XRAY_PRESET.sessionTelemetry!;
    const cost = calculateMonthlyCost(
      0,
      DEFAULT_TURNS_PER_DAY,
      DEFAULT_MODEL_ID,
      22,
      1_000_000,
    );
    const report: AuditReport = {
      id: "landing-demo-preview",
      createdAt: "2026-12-18T00:00:00.000Z",
      source: "jsonl_xray",
      targetAgent: DEFAULT_TARGET_AGENT,
      isVerifiedGroundTruth: false,
      includeSystemBaseline: false,
      systemBaselineTokens: 0,
      instructionTokens: 0,
      onDemandTokens: 0,
      mcpTokens: 0,
      mcpFullSchemaTokens: 0,
      mcpTokenRange: [0, 0],
      startupTokens: 0,
      contextWindowTokens: 1_000_000,
      contextWindowPct: 0,
      rotWindowPct: 0,
      healthScore: 96,
      grade: "A",
      percentileLighterThan: 50,
      unresolvedImports: [],
      files: [],
      mcpServers: [],
      secrets: [],
      findings: [],
      topCulprits: [],
      costEstimate: cost,
      sessionTelemetry: telemetry,
      warnings: [],
    };
    const sim: DietSimulationResult = {
      beforeTokens: 0,
      afterTokens: 0,
      savedTokens: 0,
      savedPct: 0,
      beforeGrade: "A",
      afterGrade: "A",
      beforeScore: 96,
      afterScore: 96,
      beforeCost: cost,
      afterCost: cost,
      afterInstructionTokens: 0,
      afterMcpTokens: 0,
      afterSystemBaselineTokens: 0,
      afterContextWindowPct: 0,
      afterRotWindowPct: 0,
      afterPercentileLighterThan: 50,
    };
    return { report, sim };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const draw = () => {
      if (cancelled || !canvasRef.current) return;
      renderShareCard({
        canvas: canvasRef.current,
        report: demoPreview.report,
        sim: demoPreview.sim,
        format: "square",
        theme: cardTheme,
        lang,
        mode: cardMode,
      });
    };
    draw();
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(draw);
    }
    return () => {
      cancelled = true;
    };
  }, [demoPreview, cardTheme, cardMode, lang]);

  useLayoutEffect(() => {
    const computeColumns = () => {
      const stage = stageRef.current;
      if (!stage || window.innerWidth < 768) {
        setCalloutCols((prev) => (prev === null ? prev : null));
        return;
      }
      const stageRect = stage.getBoundingClientRect();
      if (stageRect.width < 100) return;

      const srs = Array.from({ length: SEGMENT_COUNT }, (_, i) =>
        segRefs.current[i]?.getBoundingClientRect(),
      );
      if (srs.some((r) => !r)) return;
      const rects = srs as DOMRect[];
      const tops = rects.map((r) => r.top);
      if (Math.max(...tops) - Math.min(...tops) > 12) {
        setCalloutCols((prev) => (prev === null ? prev : null));
        return;
      }

      const gap = 16;
      const stageW = stageRect.width;
      const avail = stageW - (SEGMENT_COUNT - 1) * gap;
      const minW = Math.min(138, Math.floor(avail / SEGMENT_COUNT));

      const bounds: number[] = [];
      for (let i = 0; i < SEGMENT_COUNT - 1; i++) {
        bounds.push((rects[i].right + rects[i + 1].left) / 2 - stageRect.left);
      }

      const w: number[] = [];
      for (let i = 0; i < SEGMENT_COUNT; i++) {
        const leftEdge = i === 0 ? 0 : bounds[i - 1] + gap / 2;
        const rightEdge = i === SEGMENT_COUNT - 1 ? stageW : bounds[i] - gap / 2;
        w.push(rightEdge - leftEdge);
      }

      for (let pass = 0; pass < 5; pass++) {
        let deficit = 0;
        const flexIndices: number[] = [];
        for (let i = 0; i < SEGMENT_COUNT; i++) {
          if (w[i] < minW) {
            deficit += minW - w[i];
            w[i] = minW;
          } else if (w[i] > minW) {
            flexIndices.push(i);
          }
        }
        if (deficit <= 0.01 || flexIndices.length === 0) break;
        const flexSurplus = flexIndices.reduce(
          (acc, idx) => acc + (w[idx] - minW),
          0,
        );
        if (flexSurplus <= 0) break;
        for (const idx of flexIndices) {
          w[idx] -= ((w[idx] - minW) / flexSurplus) * deficit;
        }
      }

      const nextCols = w
        .map((v) => `${Math.max(minW, Math.round(v))}fr`)
        .join(" ");
      setCalloutCols((prev) => (prev === nextCols ? prev : nextCols));
    };

    computeColumns();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && stageRef.current) {
      ro = new ResizeObserver(computeColumns);
      ro.observe(stageRef.current);
    }
    window.addEventListener("resize", computeColumns);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(computeColumns);
    }
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", computeColumns);
    };
  }, [lang]);

  useLayoutEffect(() => {
    const computeLeaders = () => {
      const stage = stageRef.current;
      const plate = plateRef.current;
      if (!stage || !plate || window.innerWidth < 768) {
        setLeaderGeo((prev) => (prev === null ? prev : null));
        return;
      }
      const stageRect = stage.getBoundingClientRect();
      const plateRect = plate.getBoundingClientRect();
      if (stageRect.width < 100) return;

      const startY = Math.round(plateRect.bottom - stageRect.top + 4);
      const paths: LeaderGeometry["paths"] = [];

      for (let i = 0; i < SEGMENT_COUNT; i++) {
        const seg = segRefs.current[i];
        const note = noteRefs.current[i];
        if (!seg || !note) continue;

        const sr = seg.getBoundingClientRect();
        const nr = note.getBoundingClientRect();

        const startX = Math.round(sr.left - stageRect.left + sr.width * 0.5);
        const colLeft = nr.left - stageRect.left;
        const colRight = nr.right - stageRect.left;
        const endY = Math.round(nr.top - stageRect.top);
        const clampedX = Math.round(
          Math.max(colLeft + 14, Math.min(colRight - 14, startX)),
        );

        let endX = startX;
        let d: string;
        let length: number;
        if (Math.abs(clampedX - startX) <= 2) {
          d = `M ${startX} ${startY} V ${endY}`;
          length = Math.abs(endY - startY);
        } else {
          endX = clampedX;
          const midY = Math.round((startY + endY) / 2);
          d = `M ${startX} ${startY} V ${midY} H ${endX} V ${endY}`;
          length =
            Math.abs(midY - startY) +
            Math.abs(endX - startX) +
            Math.abs(endY - midY);
        }

        paths.push({
          id: `0${i + 1}`,
          d,
          length,
          startX,
          startY,
          endX,
          endY,
          isLeak: i === 2,
        });
      }

      const nextW = Math.round(stageRect.width);
      const nextH = Math.round(stageRect.height);
      setLeaderGeo((prev) => {
        if (
          prev &&
          prev.width === nextW &&
          prev.height === nextH &&
          prev.paths.length === paths.length &&
          prev.paths.every((p, idx) => p.d === paths[idx]?.d)
        ) {
          return prev;
        }
        return { width: nextW, height: nextH, paths };
      });
    };

    computeLeaders();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && stageRef.current) {
      ro = new ResizeObserver(computeLeaders);
      ro.observe(stageRef.current);
    }
    window.addEventListener("resize", computeLeaders);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(computeLeaders);
    }
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", computeLeaders);
    };
  }, [lang, calloutCols]);

  const copyCommand = async (key: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const callouts = useMemo(
    () => [
      {
        num: "01",
        metric: "5h 42% ↺2:10",
        title: lang === "ko" ? "구독 5h 한도" : "5h Rate Limit",
        note:
          lang === "ko"
            ? "Claude가 알려 주는 5시간 한도 사용률 · 미스 직후 변화는 관찰값(인과 아님)"
            : "5-hour limit usage reported by Claude · post-miss changes are observed, not causal",
        isLeak: false,
      },
      {
        num: "02",
        metric: lang === "ko" ? "캐시 94%" : "Cache 94%",
        title: lang === "ko" ? "메인 적중률 (보조)" : "Main Hit Rate",
        note:
          lang === "ko"
            ? "세션 첫 턴(콜드스타트) 제외 기준 · 데모 예시"
            : "Excludes session Turn-1 cold start · demo value",
        isLeak: false,
      },
      {
        num: "03",
        metric: lang === "ko" ? "서브 38% (n=18)" : "Sub 38% (n=18)",
        title: lang === "ko" ? "서브에이전트 캐시 ★" : "Subagent Cache ★",
        note:
          lang === "ko"
            ? "공식 화면 제외 · 체인별 첫 턴 제외 기준 (1턴 체인은 분모 제외, n=표본 턴 수) · 데모 예시"
            : "Hidden from built-in views · excl. each chain's Turn 1 (1-turn chains excl., n=turns) · demo",
        isLeak: true,
      },
      {
        num: "04",
        metric: lang === "ko" ? "미스 2 도구변경" : "Miss 2 tools",
        title: lang === "ko" ? "미스 횟수·원인 (보조)" : "Misses & Cause",
        note:
          lang === "ko"
            ? "캐시가 깨진 횟수와 최근 원인 · 데모 예시 (처방은 leakmeter fix)"
            : "Cache-miss count and latest cause · demo value (run leakmeter fix)",
        isLeak: false,
      },
      {
        num: "05",
        metric: `TTL ${formatCountdown(ttlSeconds)}`,
        title: lang === "ko" ? "캐시 잔여 시간" : "Cache Time Left",
        note:
          lang === "ko"
            ? "캐시가 식기까지 남은 시간(구독 메인 대화 기본 1시간)"
            : "Time left before cache goes cold (1h default for subscriber main chat)",
        isLeak: false,
      },
    ],
    [lang, ttlSeconds],
  );

  const legendItems = useMemo(
    () => [
      {
        num: "01",
        title:
          lang === "ko"
            ? "기본 한도·캐시 표시 + 서브에이전트 분리"
            : "Limit & cache readout + subagent split",
        body:
          lang === "ko"
            ? "Claude가 알려 주는 한도와 캐시 수치를 먼저 읽고, 빠진 서브에이전트 캐시만 로컬 기록 숫자로 보강합니다. 달러($)는 API 사용자에게만 기본 표시됩니다."
            : "Reads Claude's reported limit and cache numbers first, filling in missing subagent stats from local numeric logs. Dollars ($) appear by default for API users only.",
      },
      {
        num: "02",
        title:
          lang === "ko"
            ? "미스 직후 한도 변화 기록 (관찰값, 인과 아님)"
            : "Observed limit-change log (not causal)",
        body:
          lang === "ko"
            ? "최근 7일간의 시각·세션 식별값·5시간 사용률·리셋 시각·미스 횟수만 작게 저장합니다. 다른 기기·claude.ai 사용과 섞일 수 있어 관찰값으로만 표기하며, 한도 구간이 바뀌면 계산에서 뺍니다."
            : "Stores 7 days of timestamps, hashed sessions, 5h usage, reset times, and miss counts. Shared with claude.ai and other devices, so deltas are strictly observational and skip window resets.",
      },
      {
        num: "03",
        title:
          lang === "ko"
            ? "leakmeter fix — 원인별 처방 · 안전 --apply"
            : "leakmeter fix — cause prescriptions & safe --apply",
        body:
          lang === "ko"
            ? "지침 변경(줄 번호·규칙명), 도구 변경(.mcp.json 서버 목록), 유지 시간 만료(/compact 권고), 서브에이전트 적중률 사실, 서버 측 추정(할 일 없음)을 정리합니다."
            : "Maps prompt changes (line numbers & rules), tool changes (.mcp.json servers), cache expirations (/compact tip), factual subagent stats, and likely server-side misses (no action needed).",
      },
      {
        num: "04",
        title:
          lang === "ko"
            ? "증분 판독 (p95 < 100ms · 직접 실행 기준)"
            : "Incremental reader (p95 < 100ms · direct exec)",
        body:
          lang === "ko"
            ? "전역 설치 절대 경로로 직접 실행해 npx 기동 지연을 없애고, 새로 추가된 숫자 기록만 읽어 대화 원문은 0바이트 전송합니다."
            : "Runs directly via the installed absolute path to avoid npx startup latency, reading only newly appended numeric stats with zero prompt text uploaded.",
      },
    ],
    [lang],
  );

  return (
    <div
      className={`min-w-0 space-y-12 py-2 sm:space-y-16 ${
        lang === "ko" ? "break-keep [overflow-wrap:break-word]" : ""
      }`}
    >
      {/* ================================================================= */}
      {/* HERO: Annotated Instrument Blueprint                              */}
      {/* ================================================================= */}
      <section aria-labelledby="hero-heading" className="space-y-6 sm:space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] pb-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--ink-muted)]">
          <span>FIG. 01 — SUBAGENT CACHE METER</span>
          <span>
            {lang === "ko"
              ? "원문 전송 0바이트 · 로컬 증분 판독"
              : "0 BYTES UPLOADED · LOCAL TAIL AUDIT"}
          </span>
        </div>

        {/* Asymmetric Editorial Title Row */}
        <div className="grid items-end gap-4 lg:grid-cols-12 lg:gap-8">
          <div className="min-w-0 lg:col-span-8">
            <h1
              id="hero-heading"
              className="font-serif text-[2.2rem] leading-[1.05] tracking-[-0.02em] text-[var(--ink)] sm:text-[3.1rem] lg:text-[3.75rem]"
            >
              {lang === "ko" ? (
                <>
                  서브에이전트 캐시 적중률은 공식 화면에 안 나옵니다.
                  <br className="hidden sm:inline" />{" "}
                  <em className="italic text-[var(--leak-text)]">한 줄로</em>{" "}
                  보여 드립니다.
                </>
              ) : (
                <>
                  Subagent cache hit rate isn&apos;t in built-in views.
                  <br className="hidden sm:inline" />{" "}
                  <em className="italic text-[var(--leak-text)]">One line</em>{" "}
                  puts it in view.
                </>
              )}
            </h1>
            <p className="mt-2.5 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
              {lang === "ko"
                ? "※ 아래 상태줄은 전부 데모 예시입니다 · 메인·서브 모두 체인별 첫 턴(콜드스타트) 제외 기준"
                : "※ Statusline below uses demo values only · both main & sub exclude each chain's Turn-1 cold start"}
            </p>
          </div>
          <div className="min-w-0 lg:col-span-4 lg:pb-1">
            <p className="border-l-2 border-[var(--rule-strong)] pl-3.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
              {lang === "ko"
                ? "공식 캐시 지표와 /usage는 메인 대화만 표시합니다. Leakmeter는 체인별 첫 턴(콜드스타트)을 제외한 서브에이전트 캐시 적중률과 5분 초과 만료 비중을 따로 분리해 보여 주고, 메인 캐시·한도는 보조로 표시합니다."
                : "Official cache metrics and /usage only report the main chat. Leakmeter separates subagent cache hit rates (excl. each chain's Turn-1 cold start) and >5m expiry ratios, alongside main cache and limits."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              <span className="rounded-[2px] border border-[var(--rule-strong)] px-1.5 py-0.5 text-[var(--ink)]">
                Claude Code
              </span>
              <span className="rounded-[2px] border border-[var(--rule)] px-1.5 py-0.5">
                Codex CLI
              </span>
              <span className="rounded-[2px] border border-[var(--rule)] px-1.5 py-0.5">
                OpenCode
              </span>
              <span className="pl-1 normal-case tracking-normal">
                {lang === "ko"
                  ? "watch · fix · --sessions 통합 지원 (statusline은 Claude Code 전용)"
                  : "watch · fix · --sessions supported (statusline: Claude Code only)"}
              </span>
            </div>
          </div>
        </div>

        {/* Annotated Statusline Diagram Stage */}
        <div ref={stageRef} className="relative min-w-0">
          {/* Primary Terminal Instrument Strip */}
          <div
            ref={plateRef}
            className="draft-plate relative z-10 rounded-[2px] bg-[var(--terminal-bg)] text-[var(--terminal-fg)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--terminal-muted)] sm:px-6">
              <span>CLAUDE CODE · STATUSLINE OUTPUT</span>
              <div className="flex items-center gap-3 tabular-nums">
                <span className="border border-white/25 px-1.5 py-0.5 text-[var(--terminal-fg)]">
                  {lang === "ko" ? "전부 데모 예시" : "DEMO VALUES ONLY"}
                </span>
                <span>
                  {lang === "ko"
                    ? "p95 < 100ms (직접 실행 기준)"
                    : "p95 < 100ms (direct exec)"}
                </span>
              </div>
            </div>

            <div className="px-4 py-5 sm:px-6 sm:py-7">
              <div className="statusline-typing flex flex-wrap items-baseline gap-x-2.5 gap-y-2.5 font-mono text-[0.95rem] leading-tight tracking-tight tabular-nums sm:text-lg md:flex-nowrap md:justify-between md:gap-x-2 md:text-[0.95rem] lg:text-[1.22rem] xl:text-[1.45rem]">
                <span className="inline-flex items-baseline gap-2 whitespace-nowrap">
                  <span
                    className="select-none text-[var(--terminal-muted)]"
                    aria-hidden="true"
                  >
                    ›
                  </span>

                  <span
                    ref={(el) => {
                      segRefs.current[0] = el;
                    }}
                    className="inline-flex flex-col items-start gap-1"
                  >
                    <span className="font-bold text-[var(--terminal-fg)]">
                      5h 42% ↺2:10
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[2px] w-full bg-white/35"
                    />
                  </span>
                </span>

                <span className="inline-flex items-baseline gap-2 whitespace-nowrap md:contents">
                  <span
                    className="select-none text-[var(--terminal-muted)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>

                  <span
                    ref={(el) => {
                      segRefs.current[1] = el;
                    }}
                    className="inline-flex flex-col items-start gap-1"
                  >
                    <span className="font-medium text-white/80">
                      {lang === "ko" ? "캐시 94%" : "Cache 94%"}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[2px] w-full bg-white/25"
                    />
                  </span>
                </span>

                <span className="inline-flex items-baseline gap-2 whitespace-nowrap md:contents">
                  <span
                    className="select-none text-[var(--terminal-muted)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>

                  <span
                    ref={(el) => {
                      segRefs.current[2] = el;
                    }}
                    className="inline-flex flex-col items-start gap-1 rounded-[2px] border border-[var(--terminal-leak)]/80 bg-[var(--terminal-leak)]/15 px-2.5 py-1"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[1.04em] font-bold text-[var(--terminal-leak)]">
                      <span>{lang === "ko" ? "서브 38% (n=18)" : "Sub 38% (n=18)"}</span>
                      <WarningTriGlyph className="h-4 w-4 shrink-0 sm:h-[1.1rem] sm:w-[1.1rem]" />
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[3px] w-full bg-[var(--terminal-leak)]"
                    />
                  </span>
                </span>

                <span className="inline-flex items-baseline gap-2 whitespace-nowrap md:contents">
                  <span
                    className="select-none text-[var(--terminal-muted)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>

                  <span
                    ref={(el) => {
                      segRefs.current[3] = el;
                    }}
                    className="inline-flex flex-col items-start gap-1"
                  >
                    <span className="font-medium text-white/80">
                      {lang === "ko" ? "미스 2 도구변경" : "Miss 2 tools"}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[2px] w-full bg-white/25"
                    />
                  </span>
                </span>

                <span className="inline-flex items-baseline gap-2 whitespace-nowrap md:contents">
                  <span
                    className="select-none text-[var(--terminal-muted)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>

                  <span
                    ref={(el) => {
                      segRefs.current[4] = el;
                    }}
                    className="inline-flex flex-col items-start gap-1"
                  >
                    <span className="font-medium text-[var(--terminal-fg)]">
                      TTL {formatCountdown(ttlSeconds)}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[2px] w-full bg-white/35"
                    />
                  </span>
                </span>
              </div>
              <p className="mt-3 font-mono text-[10px] text-[var(--terminal-muted)]">
                {lang === "ko"
                  ? "※ 위 수치는 전부 데모 예시입니다 · 서브·메인 모두 체인별 첫 턴(콜드스타트) 제외 기준 (1턴 체인은 분모 제외, 표본 n<5이면 서브 -- 표시) · API 사용자는 예상 누수($) 표시"
                  : "※ All values above are demo examples · main & sub exclude each chain's Turn-1 cold start (1-turn chains excluded; shows Sub -- when n<5) · API mode shows leak $"}
              </p>
            </div>
          </div>

          {/* Desktop SVG Leader Lines (originating from bottom datum edge of terminal plate) */}
          {leaderGeo && leaderGeo.paths.length === SEGMENT_COUNT && (
            <svg
              aria-hidden="true"
              data-testid="hero-leaders"
              width={leaderGeo.width}
              height={leaderGeo.height}
              viewBox={`0 0 ${leaderGeo.width} ${leaderGeo.height}`}
              className="pointer-events-none absolute inset-0 z-20 hidden overflow-visible md:block"
            >
              {leaderGeo.paths.map((lp, idx) => (
                <g key={lp.id}>
                  <path
                    d={lp.d}
                    pathLength={leadersSettled ? undefined : 1}
                    fill="none"
                    stroke={lp.isLeak ? "var(--leak)" : "var(--ink)"}
                    strokeWidth="1.5"
                    strokeLinecap="square"
                    strokeLinejoin="miter"
                    className={leadersSettled ? undefined : "leader-path"}
                    onAnimationEnd={
                      idx === SEGMENT_COUNT - 1
                        ? () => setLeadersSettled(true)
                        : undefined
                    }
                    style={
                      leadersSettled
                        ? undefined
                        : ({
                            "--leader-delay": `${420 + idx * 90}ms`,
                          } as React.CSSProperties)
                    }
                  />
                  <rect
                    x={lp.startX - 2}
                    y={lp.startY - 2}
                    width="4"
                    height="4"
                    fill={lp.isLeak ? "var(--leak)" : "var(--ink)"}
                  />
                  <circle
                    cx={lp.endX}
                    cy={lp.endY}
                    r="3"
                    fill="var(--paper)"
                    stroke={lp.isLeak ? "var(--leak)" : "var(--ink)"}
                    strokeWidth="1.5"
                  />
                </g>
              ))}
            </svg>
          )}

          {/* Callout Annotations (01..05) — Open Drafting Callouts (No Card Boxes) */}
          <ol
            style={calloutCols ? { gridTemplateColumns: calloutCols } : undefined}
            className="relative z-10 mt-5 grid grid-cols-1 gap-3 border-l border-[var(--rule-strong)] pl-4 md:mt-14 md:grid-cols-5 md:gap-4 md:border-l-0 md:pl-0"
          >
            {callouts.map((c, idx) => (
              <li
                key={c.num}
                ref={(el) => {
                  noteRefs.current[idx] = el;
                }}
                style={
                  {
                    "--callout-delay": `${780 + idx * 110}ms`,
                  } as React.CSSProperties
                }
                className={`callout-reveal relative min-w-0 border-t-2 border-b border-b-[var(--rule)] py-3 pr-2 ${
                  c.isLeak
                    ? "border-t-[var(--leak)]"
                    : "border-t-[var(--rule-strong)]"
                }`}
              >
                {/* Mobile horizontal drafting tick from left rail */}
                <span
                  aria-hidden="true"
                  className={`absolute -left-4 top-4 h-px w-4 md:hidden ${
                    c.isLeak ? "bg-[var(--leak)]" : "bg-[var(--rule-strong)]"
                  }`}
                />
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={`font-mono text-[11px] font-bold tracking-[0.12em] ${
                      c.isLeak ? "text-[var(--leak-text)]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {c.num}
                  </span>
                  <span
                    className={`font-mono text-xs font-bold tabular-nums ${
                      c.isLeak ? "text-[var(--leak-text)]" : "text-[var(--ink)]"
                    }`}
                  >
                    {c.metric}
                  </span>
                </div>
                <p className="mt-1.5 text-xs font-bold text-[var(--ink)]">
                  {c.title}
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                  {c.note}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ================================================================= */}
      {/* SEC. 01: Install Command + Numbered Blueprint Legend (01/02/03)   */}
      {/* ================================================================= */}
      <section
        id="install-statusline"
        aria-labelledby="install-heading"
        className="grid gap-8 border-t border-[var(--rule-strong)] pt-8 lg:grid-cols-12"
      >
        {/* Left: Honest Install Block */}
        <div className="min-w-0 space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--ink-muted)]">
              SEC. 01 / {lang === "ko" ? "로컬 훅 설치" : "LOCAL HOOK INSTALL"}
            </span>
          </div>

          <h2
            id="install-heading"
            className="font-serif text-2xl leading-tight tracking-tight text-[var(--ink)] sm:text-3xl"
          >
            {lang === "ko"
              ? "한 번 설치로 매 턴 로컬 계측"
              : "Install once. Zero uploads."}
          </h2>

          <div className="draft-plate-sm overflow-hidden rounded-[2px] bg-[var(--terminal-bg)] text-[var(--terminal-fg)]">
            <div className="flex items-center justify-between gap-2 border-b border-white/15 px-3.5 py-2 font-mono text-[11px] text-[var(--terminal-muted)]">
              <span>STATUSLINE HOOK · ~/.claude/settings.json</span>
              <button
                type="button"
                onClick={() => void copyCommand("install", INSTALL_CMD)}
                className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[2px] border border-white/25 px-2 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--terminal-fg)] transition hover:bg-white hover:text-[#16140f]"
              >
                {copiedKey === "install" ? (
                  <CheckGlyph className="h-3 w-3" />
                ) : (
                  <CopyGlyph className="h-3 w-3" />
                )}
                <span>
                  {copiedKey === "install"
                    ? lang === "ko"
                      ? "복사됨"
                      : "Copied"
                    : lang === "ko"
                      ? "복사"
                      : "Copy"}
                </span>
              </button>
            </div>
            <div className="px-3.5 py-3 font-mono text-[11px] leading-relaxed sm:text-[13px]">
              <code className="block whitespace-pre-wrap break-words text-[var(--terminal-fg)]">
                <span className="select-none text-[var(--terminal-muted)]">$ </span>
                npm i -g leakmeter &amp;&amp; leakmeter{" "}
                <span className="whitespace-nowrap">statusline --install</span>
              </code>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-white/15 bg-black/25 px-3.5 py-2.5 font-mono text-[11px] sm:text-xs">
              <div className="min-w-0 flex-1">
                <code className="block whitespace-pre-wrap break-words text-[var(--terminal-fg)]">
                  <span className="select-none text-[var(--terminal-muted)]">$ </span>
                  leakmeter{" "}
                  <span className="whitespace-nowrap">watch</span>
                </code>
              </div>
              <button
                type="button"
                onClick={() => void copyCommand("watch", WATCH_CMD)}
                className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[2px] border border-white/25 px-2 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--terminal-fg)] transition hover:bg-white hover:text-[#16140f]"
              >
                {copiedKey === "watch" ? (
                  <CheckGlyph className="h-3 w-3" />
                ) : (
                  <CopyGlyph className="h-3 w-3" />
                )}
                <span>
                  {copiedKey === "watch"
                    ? lang === "ko"
                      ? "복사됨"
                      : "Copied"
                    : "watch"}
                </span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-white/15 bg-black/35 px-3.5 py-2.5 font-mono text-[11px] sm:text-xs">
              <div className="min-w-0 flex-1">
                <code className="block whitespace-pre-wrap break-words text-[var(--terminal-fg)]">
                  <span className="select-none text-[var(--terminal-muted)]">$ </span>
                  leakmeter{" "}
                  <span className="whitespace-nowrap">fix</span>
                </code>
              </div>
              <button
                type="button"
                onClick={() => void copyCommand("fix", FIX_CMD)}
                className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[2px] border border-white/25 px-2 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--terminal-fg)] transition hover:bg-white hover:text-[#16140f]"
              >
                {copiedKey === "fix" ? (
                  <CheckGlyph className="h-3 w-3" />
                ) : (
                  <CopyGlyph className="h-3 w-3" />
                )}
                <span>
                  {copiedKey === "fix"
                    ? lang === "ko"
                      ? "복사됨"
                      : "Copied"
                    : "fix"}
                </span>
              </button>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
            {lang === "ko"
              ? "기존 statusLine 설정이 이미 있으면 덮어쓰지 않고 타임스탬프 백업 후 수동 병합 안내만 출력합니다."
              : "Backs up ~/.claude/settings.json before adding the hook; never overwrites an existing statusLine silently."}
          </p>
        </div>

        {/* Right: Numbered Blueprint Legend (No Card Grid) */}
        <div className="min-w-0 lg:col-span-5">
          <div className="mb-3 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--ink-muted)]">
            {lang === "ko" ? "설계 범례 · SPECIFICATION" : "INSTRUMENT LEGEND"}
          </div>
          <ol className="divide-y divide-[var(--rule)] border-y border-[var(--rule-strong)]">
            {legendItems.map((item) => (
              <li
                key={item.num}
                className="grid grid-cols-[2.25rem_1fr] gap-3 py-3.5"
              >
                <span className="font-mono text-xs font-bold tracking-[0.08em] text-[var(--ink-muted)] tabular-nums">
                  {item.num}
                </span>
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-[var(--ink)] sm:text-sm">
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {item.body}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ================================================================= */}
      {/* SEC. 02: Share Card Specimen + Secondary Browser Entry            */}
      {/* ================================================================= */}
      <section
        aria-labelledby="specimen-heading"
        className="grid items-start gap-8 border-t border-[var(--rule-strong)] pt-8 lg:grid-cols-12"
      >
        <div className="min-w-0 space-y-5 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--ink-muted)]">
              SEC. 02 / {lang === "ko" ? "공유 카드 시트" : "SHARE SPECIMEN"}
            </span>
            <span className="rounded-[2px] border border-[var(--rule-strong)] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--ink)]">
              {lang === "ko" ? "데모" : "DEMO"}
            </span>
          </div>

          <h2
            id="specimen-heading"
            className="font-serif text-2xl leading-tight tracking-tight text-[var(--ink)] sm:text-3xl"
          >
            {lang === "ko"
              ? "실측 #report= 해시 공유 카드"
              : "Shareable #report= audit plates."}
          </h2>

          <p className="text-xs leading-relaxed text-[var(--ink-secondary)] sm:text-sm">
            {lang === "ko" ? (
              <>
                구독자 카드를 기본으로 메인 vs 서브 적중률, 7일 미스 원인 분포, 미스 직후 한도 변화(관찰값, 인과 아님), 처방 1줄을 한 장에 담습니다. API 사용자는{" "}
                <code className="whitespace-nowrap rounded-[2px] border border-[var(--rule)] bg-[var(--paper-recessed)] px-1 py-0.5 font-mono text-[11px] text-[var(--ink)]">
                  --sessions 7d --url
                </code>
                로 달러($) 누수 카드로 전환할 수 있습니다.
              </>
            ) : (
              <>
                Defaults to the subscriber plate: main vs subagent hit rate, 7d miss causes, observed post-miss limit delta (not causal), and a one-line fix. API users can switch to the dollar ($) leak card via{" "}
                <code className="whitespace-nowrap rounded-[2px] border border-[var(--rule)] bg-[var(--paper-recessed)] px-1 py-0.5 font-mono text-[11px] text-[var(--ink)]">
                  --sessions 7d --url
                </code>
                .
              </>
            )}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--ink-muted)]">
                {lang === "ko" ? "모드" : "MODE"}
              </span>
              <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
                {(["subscriber", "cache"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setCardMode(m)}
                    className={`rounded-[1px] px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] transition ${
                      cardMode === m
                        ? "bg-[var(--ink)] text-[var(--paper)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {m === "subscriber"
                      ? lang === "ko"
                        ? "구독자"
                        : "Sub"
                      : "API ($)"}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--ink-muted)]">
                {lang === "ko" ? "카드 용지" : "PLATE"}
              </span>
              <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
                {(["light", "dark"] as const).map((tm) => (
                  <button
                    key={tm}
                    type="button"
                    onClick={() => setCardTheme(tm)}
                    className={`rounded-[1px] px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] transition ${
                      cardTheme === tm
                        ? "bg-[var(--ink)] text-[var(--paper)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {tm === "light"
                      ? lang === "ko"
                        ? "라이트"
                        : "Paper"
                      : lang === "ko"
                        ? "다크"
                        : "Ink"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Secondary Actions: Browser Drop & Demo Report */}
          <div className="divide-y divide-[var(--rule)] border-y border-[var(--rule-strong)]">
            <button
              type="button"
              onClick={onToggleBrowserTools}
              className="flex w-full items-center justify-between gap-3 py-3 text-left text-xs font-semibold text-[var(--ink)] transition hover:text-[var(--leak-text)]"
            >
              <span className="min-w-0">
                {lang === "ko"
                  ? "보조 도구: 브라우저에서 .jsonl / CLAUDE.md 드롭 또는 /context 붙여넣기"
                  : "Secondary: Drop .jsonl / CLAUDE.md files or paste /context"}
              </span>
              <ChevronGlyph open={showBrowserTools} className="h-4 w-4 shrink-0" />
            </button>

            <button
              type="button"
              onClick={onOpenDemoReport}
              className="flex w-full items-center justify-between gap-3 py-3 text-left font-mono text-xs font-semibold text-[var(--ink)] transition hover:text-[var(--leak-text)]"
            >
              <span>
                {lang === "ko"
                  ? "전체 데모 X-Ray 리포트 열어보기"
                  : "Inspect full demo X-Ray report"}
              </span>
              <ArrowRightGlyph className="h-4 w-4 shrink-0" />
            </button>
          </div>
        </div>

        <div className="min-w-0 lg:col-span-7">
          <canvas
            ref={canvasRef}
            data-testid="landing-share-card-preview"
            data-mode={cardMode}
            className="mx-auto block aspect-square h-auto w-full max-w-[560px] lg:ml-auto lg:mr-0"
          />
        </div>
      </section>
    </div>
  );
}
