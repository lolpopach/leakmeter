"use client";

import { useEffect, useRef, useState } from "react";
import type { AuditReport, DietSimulationResult } from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";
import {
  type CardFormat,
  type CardMode,
  type CardTheme,
  copyShareCardToClipboard,
  downloadShareCardPng,
  generateSocialCaption,
  renderShareCard,
} from "@/lib/shareCard";
import { CheckGlyph, CopyGlyph, DownloadGlyph } from "./MeterMark";

interface ShareCardStudioProps {
  lang: Lang;
  report: AuditReport;
  sim: DietSimulationResult;
  appTheme: "light" | "dark";
}

export function ShareCardStudio({
  lang,
  report,
  sim,
  appTheme,
}: ShareCardStudioProps) {
  const t = DICT[lang];
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hasTelemetry = Boolean(report.sessionTelemetry);
  const hasRateLimits = Boolean(
    report.sessionTelemetry?.subscriberSummary?.hasRateLimits,
  );
  const hasConfig =
    report.source !== "jsonl_xray" &&
    (report.files.length > 0 ||
      report.mcpServers.length > 0 ||
      report.isVerifiedGroundTruth);

  const defaultMode: CardMode = hasTelemetry
    ? hasRateLimits
      ? "subscriber"
      : "cache"
    : "diet";

  const [mode, setMode] = useState<CardMode>(defaultMode);
  const [format, setFormat] = useState<CardFormat>("square");
  const [cardTheme, setCardTheme] = useState<CardTheme>(appTheme);
  const [copiedImg, setCopiedImg] = useState(false);
  const [copiedCaption, setCopiedCaption] = useState(false);

  const resolvedMode: CardMode =
    mode === "subscriber" && hasTelemetry
      ? "subscriber"
      : mode === "cache" && hasTelemetry
        ? "cache"
        : mode === "diet" && hasConfig
          ? "diet"
          : defaultMode;

  useEffect(() => {
    const nextDefault: CardMode = report.sessionTelemetry
      ? report.sessionTelemetry.subscriberSummary?.hasRateLimits
        ? "subscriber"
        : "cache"
      : "diet";
    setMode(nextDefault);
  }, [report.id, report.sessionTelemetry]);

  const caption = generateSocialCaption(report, sim, lang, resolvedMode);

  useEffect(() => {
    let cancelled = false;
    const draw = () => {
      if (cancelled || !canvasRef.current) return;
      renderShareCard({
        canvas: canvasRef.current,
        report,
        sim,
        format,
        theme: cardTheme,
        lang,
        mode: resolvedMode,
      });
    };
    draw();
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(draw);
    }
    return () => {
      cancelled = true;
    };
  }, [report, sim, format, cardTheme, lang, resolvedMode]);

  const handleDownload = () => {
    if (!canvasRef.current) return;
    const prefix =
      resolvedMode === "subscriber"
        ? `leakmeter-subscriber-${report.sessionTelemetry?.days ?? 7}d`
        : resolvedMode === "cache"
          ? `leakmeter-api-xray-${report.sessionTelemetry?.days ?? 7}d`
          : `leakmeter-${report.grade}-to-${sim.afterGrade}`;
    downloadShareCardPng(canvasRef.current, `${prefix}-${format}.png`);
  };

  const handleCopyImg = async () => {
    if (!canvasRef.current) return;
    try {
      const ok = await copyShareCardToClipboard(canvasRef.current);
      if (ok) {
        setCopiedImg(true);
        setTimeout(() => setCopiedImg(false), 2000);
      }
    } catch {
      handleDownload();
    }
  };

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(caption);
      setCopiedCaption(true);
      setTimeout(() => setCopiedCaption(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <section className="space-y-4 border-t border-[var(--rule-strong)] pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)]">
            {t.shareTitle}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            {t.shareSub}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasTelemetry && (
            <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
              <button
                type="button"
                onClick={() => setMode("subscriber")}
                className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                  resolvedMode === "subscriber"
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink-secondary)]"
                }`}
              >
                {t.cardModeSubscriber}
              </button>
              <button
                type="button"
                onClick={() => setMode("cache")}
                className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                  resolvedMode === "cache"
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink-secondary)]"
                }`}
              >
                {t.cardModeCache}
              </button>
              {hasConfig && (
                <button
                  type="button"
                  onClick={() => setMode("diet")}
                  className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                    resolvedMode === "diet"
                      ? "bg-[var(--ink)] text-[var(--paper)]"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {t.cardModeDiet}
                </button>
              )}
            </div>
          )}

          <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
            <button
              type="button"
              onClick={() => setFormat("square")}
              className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                format === "square"
                  ? "bg-[var(--ink)] text-[var(--paper)]"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.formatSquare}
            </button>
            <button
              type="button"
              onClick={() => setFormat("landscape")}
              className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                format === "landscape"
                  ? "bg-[var(--ink)] text-[var(--paper)]"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.formatLandscape}
            </button>
          </div>

          <div className="inline-flex rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-0.5">
            <button
              type="button"
              onClick={() => setCardTheme("light")}
              className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                cardTheme === "light"
                  ? "bg-[var(--ink)] text-[var(--paper)]"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.themeLight}
            </button>
            <button
              type="button"
              onClick={() => setCardTheme("dark")}
              className={`h-7 rounded-[1px] px-2.5 font-mono text-xs font-semibold transition ${
                cardTheme === "dark"
                  ? "bg-[var(--ink)] text-[var(--paper)]"
                  : "text-[var(--ink-secondary)]"
              }`}
            >
              {t.themeDark}
            </button>
          </div>
        </div>
      </div>

      <div className="draft-plate grid gap-5 rounded-[2px] bg-[var(--paper-elevated)] p-5 lg:grid-cols-12">
        {/* Canvas Preview */}
        <div className="flex flex-col items-center justify-center rounded-[2px] border border-[var(--rule)] bg-[var(--paper-recessed)] p-3 lg:col-span-7">
          <canvas
            ref={canvasRef}
            data-testid="share-card-canvas"
            data-mode={resolvedMode}
            data-format={format}
            className="max-h-[420px] w-auto max-w-full rounded-[2px] border border-[var(--rule-strong)]"
          />
        </div>

        {/* Export + Ready-to-Post Caption */}
        <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-4 font-mono text-xs font-bold text-[var(--paper)] transition hover:opacity-90"
              >
                <DownloadGlyph className="h-4 w-4" />
                {t.downloadPng}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyImg()}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-4 font-mono text-xs font-bold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
              >
                {copiedImg ? (
                  <CheckGlyph className="h-4 w-4" />
                ) : (
                  <CopyGlyph className="h-4 w-4" />
                )}
                {copiedImg ? t.copiedPng : t.copyPng}
              </button>
            </div>

            <div className="space-y-1.5 pt-2">
              <div className="flex items-center justify-between">
                <label className="font-mono text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.captionLabel}
                </label>
                <button
                  type="button"
                  onClick={() => void handleCopyCaption()}
                  className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[var(--ink)] underline underline-offset-4 hover:text-[var(--leak-text)]"
                >
                  {copiedCaption ? (
                    <CheckGlyph className="h-3.5 w-3.5" />
                  ) : (
                    <CopyGlyph className="h-3.5 w-3.5" />
                  )}
                  {copiedCaption ? t.copied : t.copyCaption}
                </button>
              </div>
              <textarea
                readOnly
                value={caption}
                rows={7}
                className="w-full rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] p-3 font-mono text-xs leading-relaxed text-[var(--ink)]"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
