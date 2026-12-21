"use client";

import { useState } from "react";
import { submitWaitlist } from "@/lib/api";
import { DICT, type Lang } from "@/lib/i18n";
import { ArrowRightGlyph, CheckGlyph } from "./MeterMark";

interface EraWaitlistProps {
  lang: Lang;
  grade?: string;
  onRegistered?: () => void;
}

export function EraWaitlist({ lang, grade, onRegistered }: EraWaitlistProps) {
  const t = DICT[lang];
  const [email, setEmail] = useState("");
  const [tool, setTool] = useState("claude-code");
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<
    "idle" | "created" | "already_registered" | "local_saved" | "invalid"
  >("idle");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const res = await submitWaitlist({ email, tool, lang, grade });
    setSubmitting(false);
    if (!res.ok) {
      setStatus("invalid");
      return;
    }
    setStatus(res.status);
    if (res.status === "created" || res.status === "local_saved") {
      onRegistered?.();
    }
  };

  return (
    <section className="draft-plate rounded-[2px] bg-[var(--paper-elevated)] p-6">
      <div className="grid items-center gap-6 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-7">
          <div className="inline-block rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--ink)]">
            {t.waitlistEyebrow}
          </div>
          <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)]">
            {t.waitlistTitle}
          </h2>
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)] sm:text-sm">
            {t.waitlistSub}
          </p>
        </div>

        <div className="lg:col-span-5">
          {status === "created" ||
          status === "already_registered" ||
          status === "local_saved" ? (
            <div className="flex items-center gap-3 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] p-4 font-mono text-xs font-semibold text-[var(--ink)]">
              <CheckGlyph className="h-4 w-4 shrink-0" />
              <span>
                {status === "already_registered"
                  ? t.waitlistDuplicate
                  : t.waitlistSuccess}
              </span>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-2.5">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (status === "invalid") setStatus("idle");
                  }}
                  placeholder={t.waitlistEmailPlaceholder}
                  className="h-10 flex-1 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-3 font-mono text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
                />
                <select
                  aria-label={t.waitlistToolLabel}
                  value={tool}
                  onChange={(e) => setTool(e.target.value)}
                  className="h-10 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2.5 font-mono text-xs font-medium text-[var(--ink)]"
                >
                  <option value="claude-code">Claude Code</option>
                  <option value="cursor">Cursor</option>
                  <option value="codex">Codex</option>
                  <option value="antigravity">Antigravity</option>
                  <option value="other">Other</option>
                </select>
              </div>

              {status === "invalid" && (
                <p className="font-mono text-xs font-medium text-[var(--leak-text)]">
                  {t.waitlistError}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-4 font-mono text-xs font-bold uppercase tracking-[0.06em] text-[var(--paper)] transition hover:opacity-90 disabled:opacity-60"
              >
                <span>{submitting ? t.waitlistSubmitting : t.waitlistSubmit}</span>
                <ArrowRightGlyph className="h-4 w-4" />
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
