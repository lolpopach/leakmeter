"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type GlobalStats, fetchGlobalStats, recordAuditStat } from "@/lib/api";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_TARGET_AGENT,
  DEFAULT_TURNS_PER_DAY,
  analyzeConfigs,
  analyzeCrossAgentSync,
  auditJsonlFilesStreaming,
  auditJsonlText,
  calculateMonthlyCost,
  createBaselineSimulation,
  createRecommendedSimulation,
  decodeHashReport,
  ensureTokenizerLoaded,
  estimatePercentile,
  generateRefactorOutputs,
  getTargetAgent,
  parseContextCommandOutput,
  simulateDiet,
} from "@/lib/engine";
import { type DemoPreset, FEATURED_XRAY_PRESET } from "@/lib/engine/presets";
import type {
  AuditFinding,
  AuditReport,
  AuditRuleId,
  ConfigFileInput,
  DietSimulationState,
  HashReportPayload,
  JsonlStreamProgress,
  SessionCacheTelemetry,
  TargetAgentId,
} from "@/lib/engine/types";
import { DICT, type Lang } from "@/lib/i18n";
import { AuditFindings } from "./AuditFindings";
import { CacheXrayDashboard } from "./CacheXrayDashboard";
import { DietSimulator } from "./DietSimulator";
import { EraWaitlist } from "./EraWaitlist";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { type InputTab, InputZone } from "./InputZone";
import { ArrowLeftGlyph } from "./MeterMark";
import { RefactorOutputs } from "./RefactorOutputs";
import { ReportOverview } from "./ReportOverview";
import { ShareCardStudio } from "./ShareCardStudio";
import { StatuslineLanding } from "./StatuslineLanding";

const RULE_COPY_MAP: Record<
  AuditRuleId,
  {
    titleEn: string;
    titleKo: string;
    detailEn: string;
    detailKo: string;
    recommendationEn: string;
    recommendationKo: string;
  }
> = {
  MCP_TOKEN_OVERLOAD: {
    titleEn: "MCP tool schemas bloat startup context",
    titleKo: "MCP 도구 스키마가 시작 컨텍스트를 과도하게 점유합니다",
    detailEn:
      "Connected MCP servers inject large JSON schemas before every prompt.",
    detailKo:
      "연결된 MCP 서버의 도구 스키마가 매 프롬프트 시작마다 주입됩니다.",
    recommendationEn:
      "Split servers using --strict-mcp-config profiles or Tool Search.",
    recommendationKo:
      "--strict-mcp-config 프로필이나 Tool Search로 용도별 MCP를 분리하세요.",
  },
  MCP_SERVER_COUNT: {
    titleEn: "Too many always-on MCP servers",
    titleKo: "상시 활성화된 MCP 서버 수가 많습니다",
    detailEn:
      "More than 5 concurrent MCP servers degrade tool selection accuracy.",
    detailKo:
      "5개 초과 MCP 서버가 동시에 켜져 있어 도구 선택 정확도가 떨어집니다.",
    recommendationEn: "Keep ≤3 core servers in global coding config.",
    recommendationKo: "전역 코딩 프로필에는 3개 이하만 유지하세요.",
  },
  MCP_HEAVY_OUTLIER: {
    titleEn: "Heavy-schema MCP server detected (≥5k tokens)",
    titleKo: "대형 스키마 MCP 서버 감지 (서버당 5,000토큰 이상)",
    detailEn:
      "One or more MCP servers carry dozens of verbose tool definitions.",
    detailKo:
      "특정 MCP 서버가 다수의 장황한 도구 스키마를 포함하고 있습니다.",
    recommendationEn: "Replace with native CLI or isolate into task profiles.",
    recommendationKo: "CLI 도구로 대체하거나 작업 전용 프로필로 분리하세요.",
  },
  CLAUDE_MD_BLOAT: {
    titleEn: "Instruction file exceeds 100-line / 1.5k-token target",
    titleKo: "지침 파일이 권장 크기(100줄 / 1,500토큰)를 초과했습니다",
    detailEn: "Always-loaded rules act as recurring token rent on every turn.",
    detailKo: "상시 로드 지침이 매 턴 반복적인 토큰 비용을 발생시킵니다.",
    recommendationEn:
      "Trim core instructions and move scoped rules to .claude/rules/ or docs/.",
    recommendationKo:
      "핵심 규칙만 남기고 세부 규칙은 .claude/rules/ 또는 docs/로 분리하세요.",
  },
  APPEND_ONLY_LOG_DRIFT: {
    titleEn: "Append-only changelogs or session logs found in instructions",
    titleKo: "지침 파일 내부에 날짜별 변경 이력·로그가 누적되어 있습니다",
    detailEn: "Historical logs stay in active context even on unrelated tasks.",
    detailKo: "과거 진행 기록이 새 세션마다 불필요한 문맥을 차지합니다.",
    recommendationEn: "Move changelogs to docs/CHANGELOG.md.",
    recommendationKo: "이력은 docs/CHANGELOG.md로 옮기세요.",
  },
  DUPLICATE_RULES: {
    titleEn: "Duplicate or overlapping rule lines detected",
    titleKo: "지침 파일 간 중복 또는 유사한 규칙 문장이 감지되었습니다",
    detailEn: "Repeated constraints waste tokens across files.",
    detailKo: "동일하거나 유사한 규칙이 여러 곳에 반복 작성되어 있습니다.",
    recommendationEn: "Keep one canonical source of truth.",
    recommendationKo: "공통 규칙은 단일 위치에만 유지하세요.",
  },
  VERBOSE_EXAMPLES_INLINE: {
    titleEn: "Large inline code examples or tables inside instructions",
    titleKo: "상시 지침 안에 긴 코드 예제나 대형 표가 포함되어 있습니다",
    detailEn: "Multi-line snippets load even when editing unrelated code.",
    detailKo: "긴 예제 코드가 관련 없는 작업 시에도 매 턴 포함됩니다.",
    recommendationEn:
      "Link @src/example files instead of pasting inline code.",
    recommendationKo: "직접 붙여넣기 대신 @파일 포인터를 사용하세요.",
  },
  SKILL_ALWAYS_LOADED: {
    titleEn: "Heavy SKILL.md bodies or alwaysApply rule files",
    titleKo: "대형 SKILL.md 본문 또는 alwaysApply 규칙 파일이 감지되었습니다",
    detailEn:
      "SKILL.md bodies bloat activation context; alwaysApply rules load every turn.",
    detailKo:
      "SKILL.md 본문이 크거나 alwaysApply 규칙이 매 턴 상시 로드됩니다.",
    recommendationEn: "Use globs/paths and references/ for lazy loading.",
    recommendationKo: "globs/paths 조건과 references/ 지연 로드로 전환하세요.",
  },
  SECRET_EXPOSURE_RISK: {
    titleEn: "Potential secret or API key detected in config",
    titleKo: "설정 파일 내 민감한 API 키/토큰 의심 문자열 감지",
    detailEn: "Credentials inside config files risk leaking to providers or git.",
    detailKo: "설정 파일 내 비밀키가 외부로 노출될 위험이 있습니다.",
    recommendationEn: "Rotate keys immediately and use ${ENV_VAR}.",
    recommendationKo: "즉시 키를 교체하고 ${ENV_VAR}로 대체하세요.",
  },
  MISSING_MODULAR_POINTERS: {
    titleEn:
      "Monolithic instruction file lacks @docs/ or .claude/rules/ pointers",
    titleKo:
      "단일 지침 파일에 @docs/ 또는 .claude/rules/ 모듈 포인터가 없습니다",
    detailEn: "Splitting topics into docs/ lets the agent load details on demand.",
    detailKo:
      "주제별 문서를 docs/로 나누면 필요할 때만 읽게 할 수 있습니다.",
    recommendationEn: "Introduce docs/INDEX.md or .claude/rules/ with path globs.",
    recommendationKo:
      "docs/INDEX.md 또는 경로별 .claude/rules/를 도입하세요.",
  },
  PROMPT_CACHE_BREAKER: {
    titleEn:
      "Volatile top metadata or logs risk invalidating prompt cache (0.05x → 1.25x)",
    titleKo:
      "상단 변동 날짜·로그로 인해 프롬프트 캐시가 깨질 위험이 있습니다 (0.05x → 1.25x)",
    detailEn:
      "Mutating the prefix forces full cache rewrites, especially across 5-min TTL subagents.",
    detailKo:
      "프리픽스가 바뀌면 캐시 적중이 깨져 5분 TTL 서브에이전트 등에서 25배 비용이 발생합니다.",
    recommendationEn: "Keep static invariant rules at the top of CLAUDE.md.",
    recommendationKo: "상단에는 절대 변하지 않는 불변 규칙만 유지하세요.",
  },
  MEMORY_TRUNCATION_RISK: {
    titleEn: "MEMORY.md exceeds Claude Code's 200-line / 25KB startup cap",
    titleKo: "MEMORY.md가 Claude Code 200줄 / 25KB 상한을 초과해 잘립니다",
    detailEn: "Lines beyond line 200 or 25KB are silently truncated at startup.",
    detailKo: "200줄 또는 25KB 이후 줄은 시작 시 자동으로 잘려 읽히지 않습니다.",
    recommendationEn:
      "Move detailed topic notes out and keep MEMORY.md <150 lines.",
    recommendationKo:
      "세부 기억을 별도 파일로 옮겨 MEMORY.md를 150줄 이하로 유지하세요.",
  },
};

function buildPureJsonlReport(
  telemetry: SessionCacheTelemetry,
  targetAgent: TargetAgentId,
): AuditReport {
  const agent = getTargetAgent(targetAgent);
  const costEstimate = calculateMonthlyCost(
    0,
    DEFAULT_TURNS_PER_DAY,
    DEFAULT_MODEL_ID,
    22,
    agent.defaultWindowTokens,
  );
  return {
    id: `jsonl-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    source: "jsonl_xray",
    targetAgent,
    isVerifiedGroundTruth: !telemetry.isDemoSample,
    includeSystemBaseline: false,
    systemBaselineTokens: 0,
    instructionTokens: 0,
    onDemandTokens: 0,
    mcpTokens: 0,
    mcpFullSchemaTokens: 0,
    mcpTokenRange: [0, 0],
    startupTokens: 0,
    contextWindowTokens: agent.defaultWindowTokens,
    contextWindowPct: 0,
    rotWindowPct: 0,
    healthScore: Math.max(0, Math.round(telemetry.cacheHitRatePct)),
    grade:
      telemetry.cacheHitRatePct >= 95
        ? "A"
        : telemetry.cacheHitRatePct >= 88
          ? "B"
          : telemetry.cacheHitRatePct >= 75
            ? "C"
            : "D",
    percentileLighterThan: 50,
    unresolvedImports: [],
    files: [],
    mcpServers: [],
    secrets: [],
    findings: [],
    topCulprits: [],
    costEstimate,
    sessionTelemetry: telemetry,
    warnings: [],
  };
}

function hydrateCliHashReport(payload: HashReportPayload): AuditReport {
  const targetAgent = payload.targetAgent ?? DEFAULT_TARGET_AGENT;
  const agent = getTargetAgent(targetAgent);

  const findings: AuditFinding[] = payload.findings.map((f) => {
    const copy = RULE_COPY_MAP[f.ruleId];
    return {
      ruleId: f.ruleId,
      severity: f.severity,
      titleEn: copy.titleEn,
      titleKo: copy.titleKo,
      detailEn: copy.detailEn,
      detailKo: copy.detailKo,
      recommendationEn: copy.recommendationEn,
      recommendationKo: copy.recommendationKo,
      affected: f.affected,
      saveableTokens: f.saveableTokens,
    };
  });

  const costEstimate = calculateMonthlyCost(
    payload.startupTokens,
    DEFAULT_TURNS_PER_DAY,
    DEFAULT_MODEL_ID,
    22,
    agent.defaultWindowTokens,
  );

  return {
    id: `cli-${payload.createdAt}`,
    createdAt: payload.createdAt,
    source: payload.source,
    targetAgent,
    isVerifiedGroundTruth: Boolean(payload.isVerifiedGroundTruth),
    includeSystemBaseline: payload.systemBaselineTokens > 0,
    systemBaselineTokens: payload.systemBaselineTokens,
    instructionTokens: payload.instructionTokens,
    onDemandTokens: payload.onDemandTokens ?? 0,
    mcpTokens: payload.mcpTokens,
    mcpFullSchemaTokens: payload.mcpTokens,
    mcpTokenRange: [
      Math.round(payload.mcpTokens * 0.7),
      Math.round(payload.mcpTokens * 1.4),
    ],
    startupTokens: payload.startupTokens,
    contextWindowTokens: agent.defaultWindowTokens,
    contextWindowPct: costEstimate.contextWindowPct,
    rotWindowPct: costEstimate.rotWindowPct,
    healthScore: payload.healthScore,
    grade: payload.grade,
    percentileLighterThan: estimatePercentile(payload.startupTokens),
    unresolvedImports: [],
    files: [],
    mcpServers: [],
    secrets: [],
    findings,
    topCulprits: payload.topCulprits,
    costEstimate,
    sessionTelemetry: payload.sessionTelemetry,
    warnings: [],
  };
}

export function ContextDietApp() {
  const [lang, setLang] = useState<Lang>("en");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [showBrowserTools, setShowBrowserTools] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<InputTab>("drop");
  const [jsonlDays, setJsonlDays] = useState<number>(7);
  const [jsonlProgress, setJsonlProgress] =
    useState<JsonlStreamProgress | null>(null);
  const [targetAgent, setTargetAgent] =
    useState<TargetAgentId>(DEFAULT_TARGET_AGENT);
  const [stats, setStats] = useState<GlobalStats>({
    auditsCount: 0,
    tokensSavedTotal: 0,
    waitlistCount: 0,
  });

  const [files, setFiles] = useState<ConfigFileInput[]>([]);
  const [liveTelemetry, setLiveTelemetry] =
    useState<SessionCacheTelemetry | null>(null);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [cliHashPayload, setCliHashPayload] =
    useState<HashReportPayload | null>(null);
  const [simState, setSimState] = useState<DietSimulationState | null>(null);

  const lastJsonlFilesRef = useRef<File[]>([]);
  const recordedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("lang") === "ko") {
        setLang("ko");
      }
      const urlTheme = params.get("theme");
      if (urlTheme === "dark" || urlTheme === "light") {
        document.documentElement.classList.toggle("dark", urlTheme === "dark");
      }
      const isDark = document.documentElement.classList.contains("dark");
      setTheme(isDark ? "dark" : "light");

      if (window.location.hash.includes("report=")) {
        const decoded = decodeHashReport(window.location.hash);
        if (decoded) {
          const hydrated = hydrateCliHashReport(decoded);
          setCliHashPayload(decoded);
          if (decoded.targetAgent) setTargetAgent(decoded.targetAgent);
          if (decoded.sessionTelemetry) setLiveTelemetry(decoded.sessionTelemetry);
          setReport(hydrated);
          setSimState(createBaselineSimulation(hydrated));
        }
      }
    }

    void fetchGlobalStats().then(setStats);
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
  }, [lang]);

  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("dark", next === "dark");
    }
    try {
      window.localStorage.setItem("leakmeter_theme", next);
    } catch {
      // ignore
    }
  };

  const toggleLang = () => {
    setLang((prev) => (prev === "en" ? "ko" : "en"));
  };

  const runAnalysis = useCallback(
    async (
      inputFiles: ConfigFileInput[],
      agentOverride?: TargetAgentId,
      telemetryOverride?: SessionCacheTelemetry | null,
    ) => {
      const resolvedTelemetry =
        telemetryOverride !== undefined ? telemetryOverride : liveTelemetry;

      if (inputFiles.length === 0) {
        if (resolvedTelemetry) {
          const pure = buildPureJsonlReport(
            resolvedTelemetry,
            agentOverride ?? targetAgent,
          );
          setCliHashPayload(null);
          setReport(pure);
          setSimState(createBaselineSimulation(pure));
        } else {
          setReport(null);
          setSimState(null);
          setCliHashPayload(null);
        }
        return;
      }

      await ensureTokenizerLoaded();

      const activeAgent = agentOverride ?? targetAgent;
      const baseReport = analyzeConfigs(inputFiles, {
        includeSystemBaseline: true,
        turnsPerDay: DEFAULT_TURNS_PER_DAY,
        modelId: DEFAULT_MODEL_ID,
        targetAgent: activeAgent,
      });
      const nextReport: AuditReport = resolvedTelemetry
        ? { ...baseReport, sessionTelemetry: resolvedTelemetry }
        : baseReport;
      const recSim = createRecommendedSimulation(nextReport);
      const simRes = simulateDiet(nextReport, recSim);

      setCliHashPayload(null);
      setReport(nextReport);
      setSimState(recSim);

      if (!recordedIdsRef.current.has(nextReport.id)) {
        recordedIdsRef.current.add(nextReport.id);
        void recordAuditStat(simRes.savedTokens).then(setStats);
      }
    },
    [targetAgent, liveTelemetry],
  );

  const handleDropMixedInputs = useCallback(
    async (configFiles: ConfigFileInput[], jsonlFiles: File[]) => {
      let telemetry = liveTelemetry;
      if (jsonlFiles.length > 0) {
        lastJsonlFilesRef.current = jsonlFiles;
        telemetry = await auditJsonlFilesStreaming(jsonlFiles, {
          days: jsonlDays,
          onProgress: (p) => setJsonlProgress(p),
        });
        setJsonlProgress(null);
        setLiveTelemetry(telemetry);
      }

      const nextConfigs = configFiles.length > 0 ? configFiles : files;
      if (configFiles.length > 0) {
        setFiles(configFiles);
      }

      await runAnalysis(nextConfigs, targetAgent, telemetry);
    },
    [files, jsonlDays, liveTelemetry, runAnalysis, targetAgent],
  );

  const handleChangeJsonlDays = useCallback(
    async (days: number) => {
      setJsonlDays(days);
      if (lastJsonlFilesRef.current.length > 0) {
        const telemetry = await auditJsonlFilesStreaming(
          lastJsonlFilesRef.current,
          {
            days,
            onProgress: (p) => setJsonlProgress(p),
          },
        );
        setJsonlProgress(null);
        setLiveTelemetry(telemetry);
        await runAnalysis(files, targetAgent, telemetry);
      }
    },
    [files, runAnalysis, targetAgent],
  );

  const handleChangeTargetAgent = (nextAgent: TargetAgentId) => {
    setTargetAgent(nextAgent);
    if (files.length > 0 && report?.source !== "context_cmd") {
      void runAnalysis(files, nextAgent);
    } else if (simState) {
      const profile = getTargetAgent(nextAgent);
      setSimState({
        ...simState,
        targetAgent: nextAgent,
        contextWindowTokens: profile.defaultWindowTokens,
      });
    }
  };

  const handleSetFiles = (
    nextFiles: ConfigFileInput[],
    autoAnalyze = false,
  ) => {
    setFiles(nextFiles);
    if (nextFiles.length === 0) {
      setLiveTelemetry(null);
      lastJsonlFilesRef.current = [];
      setReport(null);
      setSimState(null);
      setCliHashPayload(null);
      return;
    }
    if (autoAnalyze) {
      void runAnalysis(nextFiles);
    }
  };

  const handleSelectPreset = (preset: DemoPreset) => {
    lastJsonlFilesRef.current = [];
    setFiles(preset.files);
    const telemetry = preset.sessionTelemetry ?? null;
    setLiveTelemetry(telemetry);
    void runAnalysis(preset.files, targetAgent, telemetry);
  };

  const handleParseContextOutput = (raw: string): boolean => {
    const parsedReport = parseContextCommandOutput(raw, {
      turnsPerDay: DEFAULT_TURNS_PER_DAY,
    });
    if (!parsedReport) return false;
    setCliHashPayload(null);
    setFiles([]);
    setTargetAgent(parsedReport.targetAgent);
    const merged: AuditReport = liveTelemetry
      ? { ...parsedReport, sessionTelemetry: liveTelemetry }
      : parsedReport;
    setReport(merged);
    setSimState(createBaselineSimulation(merged));
    if (!recordedIdsRef.current.has(merged.id)) {
      recordedIdsRef.current.add(merged.id);
      void recordAuditStat(0).then(setStats);
    }
    return true;
  };

  const handleParseJsonlText = (raw: string): boolean => {
    const telemetry = auditJsonlText(raw, { days: jsonlDays });
    if (telemetry.turnsCount === 0) return false;
    lastJsonlFilesRef.current = [];
    setLiveTelemetry(telemetry);
    void runAnalysis(files, targetAgent, telemetry);
    return true;
  };

  const simResult = useMemo(() => {
    if (!report || !simState) return null;
    const res = simulateDiet(report, simState);
    if (
      cliHashPayload &&
      typeof cliHashPayload.afterTokens === "number" &&
      cliHashPayload.afterGrade &&
      res.savedTokens === 0
    ) {
      const saved = Math.max(0, res.beforeTokens - cliHashPayload.afterTokens);
      const pct =
        res.beforeTokens > 0
          ? Number(((saved / res.beforeTokens) * 100).toFixed(1))
          : 0;
      return {
        ...res,
        afterTokens: cliHashPayload.afterTokens,
        afterGrade: cliHashPayload.afterGrade,
        savedTokens: saved,
        savedPct: pct,
        afterContextWindowPct: Number(
          Math.min(
            100,
            (cliHashPayload.afterTokens / simState.contextWindowTokens) * 100,
          ).toFixed(1),
        ),
      };
    }
    return res;
  }, [report, simState, cliHashPayload]);

  const refactorOutputs = useMemo(() => {
    if (
      !report ||
      !simResult ||
      !simState ||
      report.source === "cli" ||
      report.source === "context_cmd" ||
      report.source === "jsonl_xray"
    ) {
      return null;
    }
    return generateRefactorOutputs(report, simResult, simState, lang);
  }, [report, simResult, simState, lang]);

  const crossAgentSync = useMemo(() => {
    if (
      !report ||
      report.source === "cli" ||
      report.source === "context_cmd" ||
      report.source === "jsonl_xray" ||
      report.files.length === 0
    ) {
      return null;
    }
    return analyzeCrossAgentSync(report);
  }, [report]);

  const updateSimState = (patch: Partial<DietSimulationState>) => {
    setSimState((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleToggleMcp = (mcpId: string) => {
    setSimState((prev) => {
      if (!prev) return prev;
      const exists = prev.disabledMcpIds.includes(mcpId);
      return {
        ...prev,
        disabledMcpIds: exists
          ? prev.disabledMcpIds.filter((id) => id !== mcpId)
          : [...prev.disabledMcpIds, mcpId],
      };
    });
  };

  const handleToggleSection = (sectionId: string) => {
    setSimState((prev) => {
      if (!prev) return prev;
      const exists = prev.offloadedSectionIds.includes(sectionId);
      return {
        ...prev,
        offloadedSectionIds: exists
          ? prev.offloadedSectionIds.filter((id) => id !== sectionId)
          : [...prev.offloadedSectionIds, sectionId],
      };
    });
  };

  const handleOpenCli = () => {
    if (report || showBrowserTools) {
      setActiveTab("cli");
      if (typeof document !== "undefined") {
        document
          .getElementById("workbench")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }
    if (typeof document !== "undefined") {
      document
        .getElementById("install-statusline")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleBackToLanding = () => {
    setFiles([]);
    setLiveTelemetry(null);
    lastJsonlFilesRef.current = [];
    setReport(null);
    setSimState(null);
    setCliHashPayload(null);
    setShowBrowserTools(false);
    if (typeof window !== "undefined" && window.location.hash.includes("report=")) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  };

  const t = DICT[lang];
  const hasConfigReport = Boolean(report && report.source !== "jsonl_xray");

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        lang={lang}
        onToggleLang={toggleLang}
        theme={theme}
        onToggleTheme={toggleTheme}
        stats={stats}
        onOpenCli={handleOpenCli}
      />

      <main className="mx-auto w-full min-w-0 max-w-6xl flex-1 space-y-6 px-4 py-5 sm:px-6">
        {!report && (
          <StatuslineLanding
            lang={lang}
            appTheme={theme}
            showBrowserTools={showBrowserTools}
            onToggleBrowserTools={() => setShowBrowserTools((v) => !v)}
            onOpenDemoReport={() => handleSelectPreset(FEATURED_XRAY_PRESET)}
          />
        )}

        {(showBrowserTools || Boolean(report)) && (
          <>
            {report && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] pb-3">
                <button
                  type="button"
                  onClick={handleBackToLanding}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-3 font-mono text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--ink)] hover:text-[var(--paper)]"
                >
                  <ArrowLeftGlyph className="h-3.5 w-3.5" />
                  {lang === "ko" ? "상태줄 홈으로" : "Back to Statusline Home"}
                </button>

                {!showBrowserTools && (
                  <button
                    type="button"
                    onClick={() => setShowBrowserTools(true)}
                    className="font-mono text-xs font-semibold text-[var(--ink)] underline underline-offset-4 transition hover:text-[var(--leak-text)]"
                  >
                    {lang === "ko"
                      ? "다른 파일 / .jsonl 추가 분석하기 ▾"
                      : "Load another file / .jsonl ▾"}
                  </button>
                )}
              </div>
            )}

            {showBrowserTools && (
              <InputZone
                lang={lang}
                files={files}
                targetAgent={targetAgent}
                activeTab={activeTab}
                onChangeTab={setActiveTab}
                jsonlDays={jsonlDays}
                onChangeJsonlDays={(d) => void handleChangeJsonlDays(d)}
                jsonlProgress={jsonlProgress}
                onChangeTargetAgent={handleChangeTargetAgent}
                onSetFiles={handleSetFiles}
                onDropMixedInputs={(cf, jf) => void handleDropMixedInputs(cf, jf)}
                onSelectPreset={handleSelectPreset}
                onRunAudit={() => void runAnalysis(files)}
                onParseContextOutput={handleParseContextOutput}
                onParseJsonlText={handleParseJsonlText}
              />
            )}
          </>
        )}

        {cliHashPayload && (
          <div className="flex items-center gap-3 rounded-[2px] border border-[var(--rule-strong)] bg-[var(--paper-elevated)] px-4 py-3 text-xs font-medium text-[var(--ink)]">
            <span className="shrink-0 border border-[var(--rule-strong)] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase">
              CLI
            </span>
            <span>{t.cliBanner}</span>
          </div>
        )}

        {report && simState && simResult && (
          <div className="space-y-10">
            {report.sessionTelemetry && (
              <CacheXrayDashboard
                lang={lang}
                telemetry={report.sessionTelemetry}
              />
            )}

            {hasConfigReport ? (
              <>
                <ReportOverview
                  lang={lang}
                  report={report}
                  sim={simResult}
                  simState={simState}
                  onUpdateSimState={updateSimState}
                />

                <AuditFindings lang={lang} report={report} />

                {report.source !== "cli" && report.source !== "context_cmd" && (
                  <DietSimulator
                    lang={lang}
                    report={report}
                    sim={simResult}
                    simState={simState}
                    onToggleMcp={handleToggleMcp}
                    onToggleSection={handleToggleSection}
                    onUpdateSimState={updateSimState}
                    onApplyRecommended={() =>
                      setSimState(createRecommendedSimulation(report))
                    }
                    onResetOriginal={() =>
                      setSimState(createBaselineSimulation(report))
                    }
                  />
                )}

                {refactorOutputs && (
                  <RefactorOutputs
                    lang={lang}
                    outputs={refactorOutputs}
                    syncResult={crossAgentSync}
                  />
                )}
              </>
            ) : (
              <div className="rounded-[2px] border border-dashed border-[var(--rule-strong)] bg-[var(--paper-elevated)] p-4 text-center text-xs font-medium text-[var(--ink-secondary)]">
                {lang === "ko"
                  ? "여기에 프로젝트의 CLAUDE.md, .mcp.json 또는 AGENTS.md를 추가로 끌어다 놓으면 시작 컨텍스트 다이어트 & 에이전트 간 동기화까지 바로 분석됩니다."
                  : "Want startup config savings too? Drop your repo's CLAUDE.md, .mcp.json, or AGENTS.md above to add Context Diet & Cross-Agent Sync."}
              </div>
            )}

            <ShareCardStudio
              lang={lang}
              report={report}
              sim={simResult}
              appTheme={theme}
            />

            <EraWaitlist
              lang={lang}
              grade={simResult?.afterGrade ?? report?.grade}
              onRegistered={() => {
                void fetchGlobalStats().then(setStats);
              }}
            />
          </div>
        )}
      </main>

      <Footer lang={lang} />
    </div>
  );
}
