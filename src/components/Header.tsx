"use client";

import type { GlobalStats } from "@/lib/api";
import { DICT, type Lang } from "@/lib/i18n";
import { MeterMark, ThemeDialGlyph } from "./MeterMark";

interface HeaderProps {
  lang: Lang;
  onToggleLang: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  stats: GlobalStats;
  onOpenCli?: () => void;
}

export function Header({
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  stats,
  onOpenCli,
}: HeaderProps) {
  const t = DICT[lang];

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--rule-strong)] bg-[var(--paper)]/95 backdrop-blur-xs">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:gap-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <MeterMark className="h-8 w-8 shrink-0 text-[var(--ink)]" />
          <div className="flex min-w-0 flex-col">
            <div className="flex items-baseline gap-2">
              <span className="whitespace-nowrap font-serif text-xl leading-none tracking-tight text-[var(--ink)] sm:text-2xl">
                {t.brandName}
              </span>
              <span className="hidden whitespace-nowrap font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--ink-muted)] sm:inline">
                {t.byEra}
              </span>
            </div>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-secondary)] sm:inline">
              {lang === "ko" ? "0-UPLOAD · 로컬 계량기" : "0-UPLOAD · LOCAL METER"}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {stats.auditsCount > 0 && (
            <div className="hidden items-center gap-2 rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] px-2.5 py-1 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums md:inline-flex">
              <span>
                {stats.auditsCount.toLocaleString()} {t.auditsDone}
              </span>
              {stats.tokensSavedTotal > 0 && (
                <>
                  <span className="text-[var(--rule)]">/</span>
                  <span className="font-semibold text-[var(--ink)]">
                    {stats.tokensSavedTotal.toLocaleString()} {t.tokensTrimmed}
                  </span>
                </>
              )}
            </div>
          )}

          {onOpenCli && (
            <button
              type="button"
              onClick={onOpenCli}
              className="inline-flex h-8 items-center rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
              title="Jump to 0-dependency CLI install"
            >
              <span className="sm:hidden">CLI</span>
              <span className="hidden sm:inline">{t.cliQuickBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleLang}
            className="inline-flex h-8 items-center rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-2.5 font-mono text-[11px] font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
          >
            {lang === "en" ? "한국어" : "EN"}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={
              theme === "light" ? "Switch to ink dark mode" : "Switch to paper light mode"
            }
            title={theme === "light" ? "Ink dark" : "Paper light"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
          >
            <ThemeDialGlyph className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
