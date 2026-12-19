"use client";

import {
  Activity,
  Check,
  Copy,
  FileCode2,
  FolderOpen,
  Lock,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SAMPLE_CONTEXT_OUTPUT } from "@/lib/engine/contextCmdParser";
import {
  DEMO_PRESETS,
  type DemoPreset,
  FEATURED_XRAY_PRESET,
} from "@/lib/engine/presets";
import { TARGET_AGENTS } from "@/lib/engine/pricing";
import type {
  ConfigFileInput,
  JsonlStreamProgress,
  TargetAgentId,
} from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";

export type InputTab = "drop" | "paste" | "cli";

interface InputZoneProps {
  lang: Lang;
  files: ConfigFileInput[];
  targetAgent: TargetAgentId;
  activeTab: InputTab;
  onChangeTab: (tab: InputTab) => void;
  jsonlDays: number;
  onChangeJsonlDays: (days: number) => void;
  jsonlProgress: JsonlStreamProgress | null;
  onChangeTargetAgent: (agent: TargetAgentId) => void;
  onSetFiles: (files: ConfigFileInput[], autoAnalyze?: boolean) => void;
  onDropMixedInputs: (
    configFiles: ConfigFileInput[],
    jsonlFiles: File[],
  ) => void;
  onSelectPreset: (preset: DemoPreset) => void;
  onRunAudit: () => void;
  onParseContextOutput: (raw: string) => boolean;
  onParseJsonlText: (raw: string) => boolean;
}

const RELEVANT_FILE_RE =
  /(?:^|\/)(?:CLAUDE\.md|AGENTS\.md|MEMORY\.md|GEMINI\.md|SKILL\.md|note\.md|\.mcp\.json|mcp\.json|claude_desktop_config\.json|\.claude\.json|settings\.json|settings\.local\.json|hooks\.json|\.cursorrules|copilot-instructions\.md)$|\.(?:mdc|md|json|jsonc)$/i;

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "out",
  "dist",
  "build",
  "vendor",
  ".wrangler",
  ".venv",
  "coverage",
]);

type DetectedPasteKind =
  | "context_cmd"
  | "jsonl"
  | "mcp_json"
  | "markdown";

function detectPastedKind(raw: string): {
  kind: DetectedPasteKind;
  suggestedName: string;
  badgeEn: string;
  badgeKo: string;
} {
  const trimmed = raw.trim();
  if (
    trimmed.includes('"usage"') &&
    (trimmed.includes("cache_read_input_tokens") ||
      trimmed.includes("input_tokens"))
  ) {
    return {
      kind: "jsonl",
      suggestedName: "session.jsonl",
      badgeEn: "Detected: Claude .jsonl session usage logs",
      badgeKo: "자동 판별: Claude .jsonl 세션 로그",
    };
  }
  if (
    /(?:System\s+prompt|System\s+tools|MCP\s+tools|Memory\s+files|Messages)/i.test(
      trimmed,
    ) &&
    /\d+(?:\.\d+)?k?\s*tokens?/i.test(trimmed)
  ) {
    return {
      kind: "context_cmd",
      suggestedName: "/context output",
      badgeEn: "Detected: Verified /context CLI output",
      badgeKo: "자동 판별: Claude Code /context 실측 출력",
    };
  }
  if (trimmed.startsWith("{") && /"mcpServers"|"mcp_servers"/i.test(trimmed)) {
    return {
      kind: "mcp_json",
      suggestedName: ".mcp.json",
      badgeEn: "Detected: MCP Server JSON",
      badgeKo: "자동 판별: MCP 서버 설정 JSON",
    };
  }
  if (/^---\s*[\r\n]+[\s\S]*?(?:globs|alwaysApply)\s*:/m.test(trimmed)) {
    return {
      kind: "markdown",
      suggestedName: ".cursor/rules/app.mdc",
      badgeEn: "Detected: Scoped .mdc / YAML rule",
      badgeKo: "자동 판별: 경로/규칙 Frontmatter (.mdc)",
    };
  }
  if (/^---\s*[\r\n]+[\s\S]*?name\s*:/m.test(trimmed)) {
    return {
      kind: "markdown",
      suggestedName: ".claude/skills/custom/SKILL.md",
      badgeEn: "Detected: SKILL.md (L1/L2 disclosure)",
      badgeKo: "자동 판별: SKILL.md 스킬 문서",
    };
  }
  return {
    kind: "markdown",
    suggestedName: "CLAUDE.md",
    badgeEn: "Detected: Instruction Markdown (CLAUDE.md)",
    badgeKo: "자동 판별: 지침 Markdown (CLAUDE.md)",
  };
}

function isLikelyConfigPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((seg) => IGNORED_DIRS.has(seg))) return false;
  if (normalized.endsWith(".json") || normalized.endsWith(".jsonc")) {
    const base = segments[segments.length - 1].toLowerCase();
    return (
      base === ".mcp.json" ||
      base === "mcp.json" ||
      base === "claude_desktop_config.json" ||
      base === ".claude.json" ||
      base === "settings.json" ||
      base === "settings.local.json" ||
      base === "hooks.json" ||
      base.endsWith("-mcp.json")
    );
  }
  if (normalized.endsWith(".md") || normalized.endsWith(".mdc")) {
    const lower = normalized.toLowerCase();
    const base = segments[segments.length - 1].toLowerCase();
    return (
      base === "claude.md" ||
      base === "agents.md" ||
      base === "memory.md" ||
      base === "gemini.md" ||
      base === "skill.md" ||
      base === "copilot-instructions.md" ||
      lower.includes("/.claude/") ||
      lower.includes("/.cursor/") ||
      lower.includes("/skills/") ||
      base.endsWith(".mdc")
    );
  }
  return RELEVANT_FILE_RE.test(normalized);
}

interface WebkitEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (cb: (file: File) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitEntry[]) => void) => void;
  };
}

async function readDroppedEntries(items: DataTransferItemList): Promise<File[]> {
  const collected: File[] = [];

  const traverse = async (entry: WebkitEntry, prefix = ""): Promise<void> => {
    if (entry.isFile && entry.file) {
      const f = await new Promise<File>((resolve) => entry.file!(resolve));
      const rel = prefix ? `${prefix}/${f.name}` : f.name;
      Object.defineProperty(f, "webkitRelativePath", {
        value: rel,
        configurable: true,
      });
      collected.push(f);
      return;
    }
    if (entry.isDirectory && entry.createReader) {
      if (IGNORED_DIRS.has(entry.name)) return;
      const reader = entry.createReader();
      const readBatch = (): Promise<WebkitEntry[]> =>
        new Promise((resolve) => reader.readEntries(resolve));
      let batch = await readBatch();
      while (batch.length > 0) {
        for (const child of batch) {
          await traverse(child, prefix ? `${prefix}/${entry.name}` : entry.name);
        }
        batch = await readBatch();
      }
    }
  };

  const entries: WebkitEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as DataTransferItem & {
      webkitGetAsEntry?: () => WebkitEntry | null;
    };
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }

  for (const entry of entries) {
    await traverse(entry);
  }
  return collected;
}

export function InputZone({
  lang,
  files,
  targetAgent,
  activeTab,
  onChangeTab,
  jsonlDays,
  onChangeJsonlDays,
  jsonlProgress,
  onChangeTargetAgent,
  onSetFiles,
  onDropMixedInputs,
  onSelectPreset,
  onRunAudit,
  onParseContextOutput,
  onParseJsonlText,
}: InputZoneProps) {
  const t = DICT[lang];
  const [isDragging, setIsDragging] = useState(false);
  const [customPasteName, setCustomPasteName] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [pasteErr, setPasteErr] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const detectedPaste = useMemo(() => detectPastedKind(pasteText), [pasteText]);
  const resolvedPasteName = customPasteName || detectedPaste.suggestedName;

  useEffect(() => {
    setPasteErr(false);
  }, [pasteText]);

  const copyText = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const ingestFileList = async (rawFiles: File[], filterFolder: boolean) => {
    // Separate .jsonl files BEFORE any 512KB config-size cap so 187MB+ logs stream cleanly!
    const jsonlFiles = rawFiles.filter((f) =>
      f.name.toLowerCase().endsWith(".jsonl"),
    );

    const nonJsonl = rawFiles.filter(
      (f) => !f.name.toLowerCase().endsWith(".jsonl") && f.size <= 512_000,
    );
    const matchedConfigs = nonJsonl.filter((f) => {
      const rel =
        (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
        f.name;
      return filterFolder ? isLikelyConfigPath(rel) : true;
    });

    const targetConfigs =
      matchedConfigs.length > 0
        ? matchedConfigs
        : filterFolder
          ? []
          : nonJsonl.slice(0, 12);

    const loadedConfigs: ConfigFileInput[] = await Promise.all(
      targetConfigs.map(async (f) => {
        const rel =
          (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
          f.name;
        return {
          name: rel,
          path: rel,
          content: await f.text(),
          source: "upload" as const,
        };
      }),
    );

    if (jsonlFiles.length > 0 || loadedConfigs.length > 0) {
      onDropMixedInputs(loadedConfigs, jsonlFiles);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      const dropped = await readDroppedEntries(e.dataTransfer.items);
      if (dropped.length > 0) {
        const hasNested = dropped.some((f) =>
          (
            (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
            ""
          ).includes("/"),
        );
        await ingestFileList(dropped, hasNested);
        return;
      }
    }
    if (e.dataTransfer.files.length > 0) {
      await ingestFileList(Array.from(e.dataTransfer.files), false);
    }
  };

  const handleSmartPasteSubmit = () => {
    if (!pasteText.trim()) return;
    if (detectedPaste.kind === "context_cmd") {
      const ok = onParseContextOutput(pasteText);
      setPasteErr(!ok);
      return;
    }
    if (detectedPaste.kind === "jsonl") {
      const ok = onParseJsonlText(pasteText);
      setPasteErr(!ok);
      return;
    }
    const next: ConfigFileInput[] = [
      ...files.filter((f) => f.name !== resolvedPasteName),
      {
        name: resolvedPasteName,
        content: pasteText,
        source: "paste",
      },
    ];
    onSetFiles(next, true);
  };

  const progressPct =
    jsonlProgress && jsonlProgress.bytesTotal > 0
      ? Math.min(
          100,
          Math.round(
            (jsonlProgress.bytesProcessed / jsonlProgress.bytesTotal) * 100,
          ),
        )
      : 0;

  return (
    <section className="space-y-5 border-t border-[var(--rule-strong)] pt-6">
      <div className="space-y-2">
        <span className="inline-block rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-recessed)] px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink)]">
          {t.heroEyebrow}
        </span>
        <h2 className="font-serif text-2xl tracking-tight text-[var(--ink)] sm:text-3xl">
          {t.heroTitle}
        </h2>
        <p className="max-w-2xl text-xs leading-relaxed text-[var(--ink-secondary)] sm:text-sm">
          {t.heroSubtitle}
        </p>
      </div>

      {/* Main Input Workbench */}
      <div
        id="workbench"
        className="draft-plate overflow-hidden rounded-[2px] bg-[var(--paper-elevated)]"
      >
        {/* Mode Tabs + Target Agent Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule-strong)] bg-[var(--paper-recessed)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "drop", label: t.tabDrop, icon: Upload },
                { id: "paste", label: t.tabPaste, icon: Activity },
                { id: "cli", label: t.tabCli, icon: Terminal },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeTab(id)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[2px] px-3 font-mono text-xs font-semibold transition ${
                    active
                      ? "border border-[var(--rule-strong)] bg-[var(--ink)] text-[var(--paper)]"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--paper)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {activeTab === "drop" && (
              <div className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2 py-1">
                <span className="font-mono text-[11px] font-semibold text-[var(--ink-muted)]">
                  {t.jsonlWindowLabel}:
                </span>
                {[7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => onChangeJsonlDays(d)}
                    className={`rounded-[1px] px-1.5 py-0.5 font-mono text-[11px] font-bold transition ${
                      jsonlDays === d
                        ? "bg-[var(--ink)] text-[var(--paper)]"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--paper-recessed)]"
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            )}

            <div className="flex min-w-0 max-w-full items-center gap-2">
              <label className="shrink-0 font-mono text-[11px] font-semibold text-[var(--ink-muted)]">
                {t.targetAgentLabel}
              </label>
              <select
                value={targetAgent}
                onChange={(e) =>
                  onChangeTargetAgent(e.target.value as TargetAgentId)
                }
                className="h-8 min-w-0 max-w-full truncate rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2 font-mono text-xs font-semibold text-[var(--ink)]"
              >
                {TARGET_AGENTS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {lang === "ko" ? a.labelKo : a.labelEn}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Tab Bodies */}
        <div className="p-4 sm:p-6">
          {activeTab === "drop" && (
            <div className="space-y-3">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center rounded-[2px] border border-dashed px-5 py-8 text-center transition ${
                  isDragging
                    ? "border-[var(--leak)] bg-[var(--leak-wash)]"
                    : "border-[var(--rule-strong)] bg-[var(--paper)]"
                }`}
              >
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] text-[var(--ink)]">
                  <Upload className="h-5 w-5" />
                </div>
                <p className="text-sm font-bold text-[var(--ink)] sm:text-base">
                  {t.dropTitle}
                </p>
                <p className="mt-1 max-w-xl text-xs text-[var(--ink-secondary)]">
                  {t.dropSub}
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void ingestFileList(Array.from(e.target.files), false);
                        e.target.value = "";
                      }
                    }}
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    webkitdirectory=""
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void ingestFileList(Array.from(e.target.files), true);
                        e.target.value = "";
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-4 font-mono text-xs font-semibold text-[var(--paper)] transition hover:opacity-90"
                  >
                    <FileCode2 className="h-4 w-4" />
                    {t.pickFiles}
                  </button>
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-4 font-mono text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
                  >
                    <FolderOpen className="h-4 w-4" />
                    {t.pickFolder}
                  </button>
                </div>

                {/* Live 4MB streaming progress */}
                {jsonlProgress && (
                  <div className="mt-5 w-full max-w-md space-y-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-3 text-left">
                    <div className="flex items-center justify-between font-mono text-[11px] font-semibold text-[var(--ink)] tabular-nums">
                      <span>
                        Streaming JSONL ({jsonlProgress.filesProcessed}/
                        {jsonlProgress.filesTotal} files)
                      </span>
                      <span>
                        {progressPct}% · {jsonlProgress.turnsParsed.toLocaleString()} turns
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden bg-[var(--paper-recessed)]">
                      <div
                        style={{ width: `${progressPct}%` }}
                        className="h-full bg-[var(--ink)] transition-all"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* macOS Dotfile Finder Helper Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] px-3.5 py-2 text-[11px]">
                <span className="text-[var(--ink-secondary)]">
                  {t.macDotfileTip}{" "}
                  <code className="rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] px-1.5 py-0.5 font-mono font-semibold text-[var(--ink)]">
                    {t.macOpenCmd}
                  </code>
                </span>
                <button
                  type="button"
                  onClick={() => void copyText("open-cmd", t.macOpenCmd)}
                  className="inline-flex h-6 items-center gap-1 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-2 font-mono text-[11px] font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
                >
                  {copiedKey === "open-cmd" ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedKey === "open-cmd" ? t.copied : t.copyOpenCmd}
                </button>
              </div>
            </div>
          )}

          {activeTab === "paste" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[var(--ink-secondary)]">
                  {t.pasteAutoHint}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setPasteText(SAMPLE_CONTEXT_OUTPUT);
                    setCustomPasteName("");
                    setPasteErr(false);
                  }}
                  className="rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2.5 py-1 font-mono text-xs font-semibold text-[var(--ink)] hover:bg-[var(--ink)] hover:text-[var(--paper)]"
                >
                  {t.loadSampleContext}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2.5 py-1 font-mono text-[11px] font-bold text-[var(--ink)]">
                  <Sparkles className="h-3 w-3" />
                  {lang === "ko" ? detectedPaste.badgeKo : detectedPaste.badgeEn}
                </span>

                {detectedPaste.kind !== "context_cmd" &&
                  detectedPaste.kind !== "jsonl" && (
                    <input
                      type="text"
                      value={customPasteName || detectedPaste.suggestedName}
                      onChange={(e) => setCustomPasteName(e.target.value)}
                      aria-label={t.pasteLabelFile}
                      className="h-7 min-w-[180px] rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-2.5 font-mono text-xs text-[var(--ink)]"
                    />
                  )}
              </div>

              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={7}
                placeholder={t.pastePlaceholder}
                className="w-full rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] p-3 font-mono text-xs leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
              />

              {pasteErr && (
                <p className="font-mono text-xs font-semibold text-[var(--leak-text)]">
                  {t.contextParseError}
                </p>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSmartPasteSubmit}
                  disabled={!pasteText.trim()}
                  className="inline-flex h-9 items-center gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-4 font-mono text-xs font-semibold text-[var(--paper)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Zap className="h-4 w-4" />
                  {t.smartAnalyzeBtn}
                </button>
              </div>
            </div>
          )}

          {activeTab === "cli" && (
            <div className="space-y-4 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--terminal-bg)] p-5 text-[var(--terminal-fg)]">
              <div>
                <p className="text-sm font-semibold text-[var(--terminal-fg)]">
                  {t.cliCardTitle}
                </p>
                <p className="mt-1 text-xs text-[var(--terminal-muted)]">{t.cliCardSub}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-white/20 bg-black/30 px-3.5 py-2.5 font-mono text-xs">
                <code className="text-[var(--terminal-fg)]">
                  npm i -g leakmeter &amp;&amp; leakmeter statusline --install
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      "cli-main",
                      "npm i -g leakmeter && leakmeter statusline --install",
                    )
                  }
                  className="inline-flex h-7 items-center gap-1.5 rounded-[2px] border border-white/25 px-2.5 text-xs font-medium text-[var(--terminal-fg)] transition hover:bg-white hover:text-[#16140f]"
                >
                  {copiedKey === "cli-main" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === "cli-main" ? t.copied : t.cliCopyCmd}
                </button>
              </div>

              <div className="grid gap-2 text-xs text-[var(--terminal-fg)] sm:grid-cols-3">
                <div className="rounded-[2px] border border-white/15 bg-black/25 p-2.5">
                  <code className="font-bold text-[var(--terminal-fg)]">--sessions 7d</code>
                  <p className="mt-1 text-[11px] text-[var(--terminal-muted)]">
                    {lang === "ko"
                      ? "3-Bucket 캐시 X-Ray · TTL 붕괴 원인 분석"
                      : "3-Bucket JSONL cache X-Ray & bust causes"}
                  </p>
                </div>
                <div className="rounded-[2px] border border-white/15 bg-black/25 p-2.5">
                  <code className="font-bold text-[var(--terminal-fg)]">--apply / --undo</code>
                  <p className="mt-1 text-[11px] text-[var(--terminal-muted)]">
                    {lang === "ko"
                      ? ".leakmeter-backup 생성 후 자동 다이어트 및 1초 롤백"
                      : "Backup snapshot + slim apply + byte-for-byte undo"}
                  </p>
                </div>
                <div className="rounded-[2px] border border-white/15 bg-black/25 p-2.5">
                  <code className="font-bold text-[var(--terminal-fg)]">--strict-mcp-out .claude</code>
                  <p className="mt-1 text-[11px] text-[var(--terminal-muted)]">
                    {lang === "ko"
                      ? "작업별 MCP 프로필 JSON 자동 생성"
                      : "Write scoped MCP profile JSONs locally"}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Privacy strip */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-[var(--ink)]" />
              {t.privacyNote}
            </span>
          </div>

          {/* Loaded Files Strip */}
          {files.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 font-mono text-xs font-semibold text-[var(--ink)]">
                  {t.loadedFiles} ({files.length}):
                </span>
                {files.map((f) => (
                  <span
                    key={f.name}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--rule)] bg-[var(--paper-elevated)] px-2 py-0.5 font-mono text-xs text-[var(--ink)]"
                  >
                    {f.name}
                    <button
                      type="button"
                      onClick={() =>
                        onSetFiles(
                          files.filter((x) => x.name !== f.name),
                          true,
                        )
                      }
                      aria-label={`Remove ${f.name}`}
                      className="text-[var(--ink-muted)] hover:text-[var(--leak-text)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSetFiles([], false)}
                  className="inline-flex h-8 items-center gap-1 rounded-[2px] border border-[var(--rule)] px-2.5 font-mono text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--rule-strong)] hover:text-[var(--ink)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t.clearAll}
                </button>
                <button
                  type="button"
                  onClick={onRunAudit}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-3 font-mono text-xs font-semibold text-[var(--paper)] transition hover:opacity-90"
                >
                  {t.analyzeNow}
                </button>
              </div>
            </div>
          )}

          {/* Featured 1-Click Cache Leak X-Ray Demo + Config Presets */}
          <div className="mt-5 space-y-3 border-t border-[var(--rule)] pt-4">
            <button
              type="button"
              onClick={() => onSelectPreset(FEATURED_XRAY_PRESET)}
              className="group flex w-full flex-col justify-between gap-3 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper)] p-4 text-left transition hover:bg-[var(--paper-recessed)] sm:flex-row sm:items-center"
            >
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--leak)] bg-[var(--leak-wash)] px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-[var(--leak-text)]">
                  <Zap className="h-3 w-3" />
                  {t.featuredPresetBadge}
                </span>
                <p className="text-sm font-bold text-[var(--ink)]">
                  {lang === "ko"
                    ? FEATURED_XRAY_PRESET.labelKo
                    : FEATURED_XRAY_PRESET.labelEn}
                </p>
                <p className="text-xs text-[var(--ink-secondary)]">
                  {lang === "ko"
                    ? FEATURED_XRAY_PRESET.summaryKo
                    : FEATURED_XRAY_PRESET.summaryEn}
                </p>
              </div>
              <span className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--ink)] px-4 font-mono text-xs font-bold text-[var(--paper)]">
                <Activity className="h-4 w-4" />
                {lang === "ko" ? "2초 만에 X-Ray 보기" : "Inspect 7d X-Ray"}
              </span>
            </button>

            <div>
              <p className="mb-2 font-mono text-xs font-semibold text-[var(--ink-muted)]">
                {t.presetsHeading}
              </p>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {DEMO_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectPreset(preset)}
                    className="group flex flex-col items-start rounded-[2px] border border-[var(--rule)] bg-[var(--paper)] p-3 text-left transition hover:border-[var(--rule-strong)] hover:bg-[var(--paper-recessed)]"
                  >
                    <span className="text-xs font-bold text-[var(--ink)]">
                      {lang === "ko" ? preset.labelKo : preset.labelEn}
                    </span>
                    <span className="mt-1 text-[11px] leading-snug text-[var(--ink-secondary)]">
                      {lang === "ko" ? preset.summaryKo : preset.summaryEn}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
