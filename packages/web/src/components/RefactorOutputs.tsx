"use client";

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  GitCompare,
  Terminal,
  Wand2,
} from "lucide-react";
import { useState } from "react";
import type {
  CrossAgentSyncResult,
  RefactorOutputs as RefactorOutputsData,
} from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";

interface RefactorOutputsProps {
  lang: Lang;
  outputs: RefactorOutputsData;
  syncResult: CrossAgentSyncResult | null;
}

type OutputTab = "slim" | "index" | "mcp" | "sync" | "prompt";
type SyncTarget = "claude" | "agents" | "cursor";

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function RefactorOutputs({
  lang,
  outputs,
  syncResult,
}: RefactorOutputsProps) {
  const t = DICT[lang];
  const [activeTab, setActiveTab] = useState<OutputTab>("slim");
  const profileKeys = Object.keys(outputs.mcpProfiles);
  const [selectedProfile, setSelectedProfile] = useState(
    profileKeys[0] ?? "coding-mcp.json",
  );
  const [syncTarget, setSyncTarget] = useState<SyncTarget>("claude");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const resolvedProfile = outputs.mcpProfiles[selectedProfile]
    ? selectedProfile
    : (profileKeys[0] ?? "coding-mcp.json");

  const syncContent = syncResult
    ? syncTarget === "claude"
      ? syncResult.canonicalClaudeMd
      : syncTarget === "agents"
        ? syncResult.canonicalAgentsMd
        : syncResult.canonicalCursorMdc
    : outputs.slimClaudeMd;

  const syncFilename =
    syncTarget === "claude"
      ? "CLAUDE.md"
      : syncTarget === "agents"
        ? "AGENTS.md"
        : "project-core.mdc";

  const currentContent =
    activeTab === "slim"
      ? outputs.slimClaudeMd
      : activeTab === "index"
        ? outputs.docsIndexMd
        : activeTab === "mcp"
          ? (outputs.mcpProfiles[resolvedProfile] ?? "{}")
          : activeTab === "sync"
            ? syncContent
            : outputs.slimPrompt;

  const currentFilename =
    activeTab === "slim"
      ? "CLAUDE.md"
      : activeTab === "index"
        ? "INDEX.md"
        : activeTab === "mcp"
          ? resolvedProfile
          : activeTab === "sync"
            ? syncFilename
            : "leakmeter-prompt.txt";

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <section className="space-y-4 border-t border-[var(--rule-strong)] pt-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-serif text-2xl tracking-tight text-[var(--ink)]">
          <Wand2 className="h-5 w-5 text-[var(--ink)]" />
          {t.refactorTitle}
        </h2>
        {syncResult && syncResult.findings.length > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--leak-text)]">
            <GitCompare className="h-3.5 w-3.5" />
            {lang === "ko"
              ? `에이전트 동기화 점수 ${syncResult.parityScore}/100`
              : `Cross-Agent Parity ${syncResult.parityScore}/100`}
          </span>
        )}
      </div>

      <div className="draft-plate overflow-hidden rounded-[2px] bg-[var(--paper-elevated)]">
        {/* Tabs Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule-strong)] bg-[var(--paper-recessed)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "slim", label: t.tabSlimClaude },
                { id: "index", label: t.tabDocsIndex },
                { id: "mcp", label: t.tabMcpProfiles },
                { id: "sync", label: t.tabCrossSync },
                { id: "prompt", label: t.tabSlimPrompt },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-[2px] px-3 font-mono text-xs font-semibold transition ${
                  activeTab === tab.id
                    ? "border border-[var(--rule-strong)] bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--paper)]"
                }`}
              >
                {tab.label}
                {tab.id === "sync" &&
                  syncResult &&
                  syncResult.findings.length > 0 && (
                    <span className="border border-[var(--leak)] bg-[var(--leak-wash)] px-1 font-mono text-[10px] font-bold text-[var(--leak-text)]">
                      {syncResult.findings.length}
                    </span>
                  )}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => downloadTextFile(currentFilename, currentContent)}
              className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2.5 font-mono text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.downloadFile}
            </button>
            <button
              type="button"
              onClick={() => void handleCopy("main", currentContent)}
              className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-3 font-mono text-xs font-semibold text-[var(--paper)] transition hover:opacity-90"
            >
              {copiedKey === "main" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedKey === "main" ? t.copied : t.copyContent}
            </button>
          </div>
        </div>

        {/* MCP Profile Sub-Selector & Launch Command */}
        {activeTab === "mcp" && (
          <div className="space-y-2.5 border-b border-[var(--rule)] bg-[var(--paper)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {profileKeys.map((pk) => (
                <button
                  key={pk}
                  type="button"
                  onClick={() => setSelectedProfile(pk)}
                  className={`rounded-[2px] px-2.5 py-1 font-mono text-xs font-semibold transition ${
                    resolvedProfile === pk
                      ? "bg-[var(--ink)] text-[var(--paper)]"
                      : "border border-[var(--rule-strong)] bg-[var(--paper-elevated)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {pk}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--terminal-bg)] px-3 py-2 font-mono text-xs text-[var(--terminal-fg)]">
              <span className="flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--terminal-muted)]" />
                <code>
                  claude --strict-mcp-config ~/.claude/{resolvedProfile}
                </code>
              </span>
              <button
                type="button"
                onClick={() =>
                  void handleCopy(
                    "strict-cmd",
                    `claude --strict-mcp-config ~/.claude/${resolvedProfile}`,
                  )
                }
                className="rounded-[2px] border border-white/25 px-2 py-1 text-[11px] font-medium text-[var(--terminal-fg)] hover:bg-white hover:text-[#16140f]"
              >
                {copiedKey === "strict-cmd" ? t.copied : t.copyContent}
              </button>
            </div>
          </div>
        )}

        {/* Cross-Agent Sync Audit & Target Switcher */}
        {activeTab === "sync" && syncResult && (
          <div className="space-y-3 border-b border-[var(--rule)] bg-[var(--paper)] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "claude", label: "CLAUDE.md" },
                    { id: "agents", label: "AGENTS.md (Codex/Antigravity)" },
                    { id: "cursor", label: ".cursor/rules/project-core.mdc" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSyncTarget(item.id)}
                    className={`rounded-[2px] px-2.5 py-1 font-mono text-xs font-semibold transition ${
                      syncTarget === item.id
                        ? "bg-[var(--ink)] text-[var(--paper)]"
                        : "border border-[var(--rule-strong)] bg-[var(--paper-elevated)] text-[var(--ink-secondary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="font-mono text-xs font-bold text-[var(--ink)] tabular-nums">
                Parity: {syncResult.parityScore}/100 ({syncResult.totalDirectives} rules)
              </span>
            </div>

            {syncResult.findings.length === 0 ? (
              <div className="flex items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-3 py-2 text-xs font-medium text-[var(--ink)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {lang === "ko"
                    ? "충돌하는 교차 에이전트 지침이 없습니다. 아래 단일 표준 템플릿을 CLAUDE.md·AGENTS.md·.mdc에 함께 적용할 수 있습니다."
                    : "Zero cross-agent contradictions detected. Export the synchronized canonical rules below for Claude Code, Codex, and Cursor."}
                </span>
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {syncResult.findings.map((df) => (
                  <div
                    key={df.id}
                    className={`rounded-[2px] border px-3 py-2 text-xs ${
                      df.kind === "contradiction"
                        ? "border-[var(--leak)] bg-[var(--leak-wash)] text-[var(--ink)]"
                        : "border-[var(--rule-strong)] bg-[var(--paper-elevated)] text-[var(--ink)]"
                    }`}
                  >
                    <p className="flex items-center gap-1.5 font-bold">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--leak)]" />
                      {lang === "ko" ? df.titleKo : df.titleEn}
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--ink-secondary)]">
                      {lang === "ko" ? df.detailKo : df.detailEn}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Code Display */}
        <pre className="max-h-96 overflow-auto p-4 font-mono text-xs leading-relaxed text-[var(--ink)]">
          <code>{currentContent}</code>
        </pre>
      </div>
    </section>
  );
}
