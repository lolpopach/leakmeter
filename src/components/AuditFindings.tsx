"use client";

import type { AuditFinding, AuditReport } from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";

interface AuditFindingsProps {
  lang: Lang;
  report: AuditReport;
}

function severityStyles(sev: AuditFinding["severity"]): {
  border: string;
  badge: string;
  labelEn: string;
  labelKo: string;
} {
  if (sev === "critical") {
    return {
      border: "border-[var(--leak)] bg-[var(--leak-wash)]",
      badge: "border border-[var(--leak)] text-[var(--leak-text)] bg-[var(--paper)]",
      labelEn: "CRITICAL",
      labelKo: "심각",
    };
  }
  if (sev === "warning") {
    return {
      border: "border-[var(--rule-strong)] bg-[var(--paper-elevated)]",
      badge: "border border-[var(--rule-strong)] text-[var(--ink)] bg-[var(--paper-recessed)]",
      labelEn: "WARNING",
      labelKo: "주의",
    };
  }
  return {
    border: "border-[var(--rule)] bg-[var(--paper-elevated)]",
    badge: "border border-[var(--rule)] text-[var(--ink-secondary)] bg-[var(--paper)]",
    labelEn: "INFO",
    labelKo: "참고",
  };
}

export function AuditFindings({ lang, report }: AuditFindingsProps) {
  const t = DICT[lang];

  return (
    <section className="space-y-4 border-t border-[var(--rule-strong)] pt-8">
      <div className="flex items-center justify-between">
        <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)]">
          {t.findingsTitle}
        </h2>
        <span className="font-mono text-xs font-medium text-[var(--ink-muted)] tabular-nums">
          {report.findings.length} triggered
        </span>
      </div>

      {/* Dedicated Local Security Callout */}
      {report.secrets.length > 0 && (
        <div className="rounded-[2px] border-2 border-[var(--leak)] bg-[var(--leak-wash)] p-4">
          <div className="min-w-0 flex-1">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--leak-text)]">
              [SECURITY] {t.secretBannerTitle} ({report.secrets.length})
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink)]">
              {t.secretBannerSub}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {report.secrets.map((sec) => (
                <span
                  key={sec.id}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--leak)] bg-[var(--paper)] px-2.5 py-1 font-mono text-[11px] text-[var(--ink)]"
                >
                  <span className="font-semibold">
                    {sec.fileName}:{sec.line}
                  </span>
                  <span className="text-[var(--ink-muted)]">·</span>
                  <span>{sec.kind}</span>
                  <span className="border border-[var(--rule)] bg-[var(--paper-recessed)] px-1 text-[var(--leak-text)]">
                    {sec.maskedPreview}
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {report.findings.length === 0 ? (
        <div className="rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-5 font-mono text-xs font-semibold text-[var(--ink)]">
          [OK] {t.noFindings}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {report.findings.map((finding) => {
            const st = severityStyles(finding.severity);
            return (
              <article
                key={finding.ruleId}
                className={`flex flex-col justify-between rounded-[2px] border p-4 ${st.border}`}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-[2px] px-2 py-0.5 font-mono text-[10px] font-bold tracking-wide ${st.badge}`}
                      >
                        {lang === "ko" ? st.labelKo : st.labelEn}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                        {finding.ruleId}
                      </span>
                    </div>

                    {finding.saveableTokens > 0 && (
                      <span className="rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ink)] tabular-nums">
                        -{finding.saveableTokens.toLocaleString()}t{" "}
                        {t.saveableLabel}
                      </span>
                    )}
                  </div>

                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    {lang === "ko" ? finding.titleKo : finding.titleEn}
                  </h3>
                  <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {lang === "ko" ? finding.detailKo : finding.detailEn}
                  </p>

                  {finding.affected.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {finding.affected.slice(0, 4).map((item, idx) => (
                        <span
                          key={`${finding.ruleId}-${idx}`}
                          className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                        >
                          {item}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-3 border-t border-[var(--rule)] pt-2.5 font-mono text-xs font-medium text-[var(--ink)]">
                  →{" "}
                  {lang === "ko"
                    ? finding.recommendationKo
                    : finding.recommendationEn}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
