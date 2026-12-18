export type TargetAgentId =
  | "claude-code-tool-search"
  | "claude-code-legacy"
  | "cursor"
  | "codex"
  | "claude-desktop";

export type ConfigFileKind =
  | "claude_md"
  | "claude_rule"
  | "memory_md"
  | "agents_md"
  | "cursor_rules"
  | "skill_md"
  | "mcp_config"
  | "other_config";

export type ConfigSource =
  | "paste"
  | "upload"
  | "preset"
  | "cli"
  | "context_cmd"
  | "jsonl_xray"
  | "web";

export type FileLoadMode =
  | "always"
  | "frontmatter_only"
  | "on_demand"
  | "mcp_config";

export interface ConfigFileInput {
  id?: string;
  name: string;
  path?: string;
  content: string;
  source?: ConfigSource;
}

export interface ParsedSection {
  id: string;
  fileId: string;
  fileName: string;
  heading: string;
  level: number;
  startLine: number;
  endLine: number;
  tokens: number;
  lines: number;
  codeBlockLines: number;
  hasLargeCodeBlock: boolean;
  looksLikeChangelog: boolean;
  hasModularPointers: boolean;
  isProtectedCore: boolean;
  text: string;
}

export type McpCategory =
  | "browser"
  | "database"
  | "vcs"
  | "docs"
  | "comms"
  | "design"
  | "search"
  | "ops"
  | "memory"
  | "unknown";

export type McpProfileName =
  | "coding"
  | "browser"
  | "data"
  | "research"
  | "ops"
  | "comms";

export interface McpCatalogEntry {
  id: string;
  displayName: string;
  aliases: string[];
  category: Exclude<McpCategory, "unknown">;
  estimatedTools: number;
  estimatedTokens: number;
  tokenRange: [number, number];
  recommendedProfile: McpProfileName;
  noteEn: string;
  noteKo: string;
}

export interface ParsedMcpServer {
  id: string;
  name: string;
  fileId: string;
  fileName: string;
  catalogId: string | null;
  displayName: string;
  category: McpCategory;
  estimatedTools: number;
  estimatedTokens: number;
  tokenRange: [number, number];
  recommendedProfile: McpProfileName;
  isUnknown: boolean;
  isEstimate: true;
  noteEn: string;
  noteKo: string;
  rawConfig: Record<string, unknown>;
}

export interface FrontmatterInfo {
  name?: string;
  description?: string;
  alwaysApply?: boolean;
  globs?: string;
  paths?: string;
}

export interface ParsedFile {
  id: string;
  name: string;
  path: string;
  kind: ConfigFileKind;
  loadMode: FileLoadMode;
  tokens: number;
  startupTokens: number;
  onDemandTokens: number;
  lines: number;
  bytes: number;
  truncatedLines: number;
  imports: string[];
  unresolvedImports: string[];
  sections: ParsedSection[];
  frontmatter?: FrontmatterInfo;
  hasModularPointers: boolean;
  hooksCount: number;
  parseError?: string;
  content: string;
}

export interface SecretFinding {
  id: string;
  fileName: string;
  line: number;
  kind: string;
  maskedPreview: string;
}

export type AuditRuleId =
  | "MCP_TOKEN_OVERLOAD"
  | "MCP_SERVER_COUNT"
  | "MCP_HEAVY_OUTLIER"
  | "CLAUDE_MD_BLOAT"
  | "APPEND_ONLY_LOG_DRIFT"
  | "DUPLICATE_RULES"
  | "VERBOSE_EXAMPLES_INLINE"
  | "SKILL_ALWAYS_LOADED"
  | "SECRET_EXPOSURE_RISK"
  | "MISSING_MODULAR_POINTERS"
  | "PROMPT_CACHE_BREAKER"
  | "MEMORY_TRUNCATION_RISK";

export type AuditSeverity = "critical" | "warning" | "info";

export interface AuditFinding {
  ruleId: AuditRuleId;
  severity: AuditSeverity;
  titleEn: string;
  titleKo: string;
  detailEn: string;
  detailKo: string;
  recommendationEn: string;
  recommendationKo: string;
  affected: string[];
  saveableTokens: number;
}

export type Grade = "S" | "A" | "B" | "C" | "D" | "F";

export interface ModelPricing {
  id: string;
  label: string;
  provider: string;
  inputPerMillionUsd: number;
  cachedReadMultiplier: number;
  cacheWriteMultiplier: number;
  contextWindowTokens: number;
  rotThresholdTokens: number;
  longContextThresholdTokens?: number;
  longContextInputPerMillionUsd?: number;
  verified?: boolean;
  sourceUrl?: string | null;
}

export interface CostEstimate {
  modelId: string;
  turnsPerDay: number;
  workingDaysPerMonth: number;
  uncachedMonthlyUsd: number;
  cachedMonthlyUsd: number;
  subagentCacheMissMonthlyUsd: number;
  contextWindowTokens: number;
  contextWindowPct: number;
  rotWindowPct: number;
  haikuCliffTriggered: boolean;
}

export interface TopCulprit {
  id: string;
  label: string;
  kind: "file" | "mcp" | "baseline";
  tokens: number;
  sharePct: number;
  isEstimate: boolean;
  range?: [number, number];
}

export interface BustCauseBucket {
  events: number;
  tokens: number;
  extraUsd: number;
}

export type CacheBustDominantReason =
  | "ttl_expiry"
  | "prefix_mutation"
  | "model_switch"
  | "subagent_cold";

export interface DailyCacheTrendPoint {
  date: string;
  turns: number;
  cacheHitRatePct: number;
  bustEvents: number;
  actualCostUsd: number;
  bustExtraUsd: number;
}

export interface ModelUsageSummary {
  model: string;
  turns: number;
  cacheHitRatePct: number;
  estimatedCostUsd: number;
  sharePct: number;
}

export interface WorstCacheSessionSummary {
  label: string;
  isSidechain: boolean;
  turns: number;
  cacheHitRatePct: number;
  bustEvents: number;
  bustWriteTokens: number;
  avoidableBustExtraUsd: number;
  dominantReason: CacheBustDominantReason;
}

export interface CacheRecoveryPrescription {
  id: string;
  severity: AuditSeverity;
  titleEn: string;
  titleKo: string;
  detailEn: string;
  detailKo: string;
  impactUsd: number;
}

export interface SubscriberLimitSummary {
  /** True when official rate_limits telemetry was present (subscriber mode). */
  hasRateLimits: boolean;
  /** Total observed 5h limit delta (%p) immediately after cache misses (not causal). */
  observedMissLimitDeltaPct?: number | null;
  /** Number of miss intervals included in the observation sum. */
  observedMissIntervals?: number;
  /** 7-day miss counts grouped by cause for subscriber share card. */
  missCauses?: {
    toolsChanged?: number;
    systemPromptChanged?: number;
    ttlExpired?: number;
    serverSide?: number;
  };
  /** Pre-sanitized one-line prescription (no raw text or paths). */
  topPrescriptionEn?: string;
  topPrescriptionKo?: string;
}

export interface SubagentGapStats {
  chainsCount: number;
  gapPairs: number;
  over5mPairs: number;
  over5mBusts: number;
  shortBusts: number;
  modelSwitchBusts: number;
  totalNonModelBusts: number;
  over5mSharePct: number | null;
  over5mRecacheTokens: number;
  write5mTokens: number;
}

export interface SessionCacheTelemetry {
  days: number;
  isDemoSample?: boolean;
  filesScanned: number;
  totalBytesScanned: number;
  parseDurationMs: number;
  sessionsCount: number;
  turnsCount: number;
  mainTurns: number;
  subagentTurns: number;
  /** Turns counted in mainCacheHitRatePct (excludes Turn-1 cold start of each session). */
  mainWarmTurns?: number;
  /** Turns counted in subagentCacheHitRatePct (excludes Turn-1 cold start of each chain). */
  subagentWarmTurns?: number;
  mainChainsCount?: number;
  subagentChainsCount?: number;
  singleTurnMainChains?: number;
  singleTurnSubagentChains?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  ephemeral5mTokens: number;
  ephemeral1hTokens: number;
  cacheHitRatePct: number;
  /** Primary subagent hit rate excluding Turn-1 cold start of each chain (null if no warm turns). */
  subagentCacheHitRatePct: number | null;
  /** Primary main-session hit rate excluding Turn-1 cold start of each session (null if no warm turns). */
  mainCacheHitRatePct: number | null;
  /** Secondary reference hit rate including Turn-1 cold starts. */
  subagentCacheHitRateInclColdPct?: number | null;
  /** Secondary reference hit rate including Turn-1 cold starts. */
  mainCacheHitRateInclColdPct?: number | null;
  mainColdStartWriteTokens?: number;
  subagentColdStartWriteTokens?: number;
  estimatedActualCostUsd: number;
  /** Honest avoidable extra cost from mid-session cache busts & subagent 5m TTL misses (excludes Turn-1 cold start & incremental growth). */
  estimatedCacheMissExtraUsd: number;
  coldStartWriteTokens: number;
  coldStartExtraUsd: number;
  incrementalWriteTokens: number;
  incrementalExtraUsd: number;
  cacheBustWriteTokens: number;
  cacheBustEvents: number;
  avoidableBustExtraUsd: number;
  totalCacheWriteSurchargeUsd: number;
  bustByReason: {
    ttlExpiry: BustCauseBucket;
    prefixMutation: BustCauseBucket;
    modelSwitch: BustCauseBucket;
  };
  dailyTrend: DailyCacheTrendPoint[];
  modelBreakdown: ModelUsageSummary[];
  worstSessions: WorstCacheSessionSummary[];
  prescriptions: CacheRecoveryPrescription[];
  subscriberSummary?: SubscriberLimitSummary;
  subagentGapStats?: SubagentGapStats;
}

export interface JsonlStreamProgress {
  filesTotal: number;
  filesProcessed: number;
  bytesProcessed: number;
  bytesTotal: number;
  turnsParsed: number;
}

export interface AuditReport {
  id: string;
  createdAt: string;
  source: ConfigSource;
  targetAgent: TargetAgentId;
  isVerifiedGroundTruth: boolean;
  includeSystemBaseline: boolean;
  systemBaselineTokens: number;
  instructionTokens: number;
  onDemandTokens: number;
  mcpTokens: number;
  mcpFullSchemaTokens: number;
  mcpTokenRange: [number, number];
  startupTokens: number;
  contextWindowTokens: number;
  contextWindowPct: number;
  rotWindowPct: number;
  healthScore: number;
  grade: Grade;
  gradeCapReasonEn?: string;
  gradeCapReasonKo?: string;
  percentileLighterThan: number;
  unresolvedImports: string[];
  files: ParsedFile[];
  mcpServers: ParsedMcpServer[];
  secrets: SecretFinding[];
  findings: AuditFinding[];
  topCulprits: TopCulprit[];
  costEstimate: CostEstimate;
  sessionTelemetry?: SessionCacheTelemetry;
  warnings: string[];
}

export interface DietSimulationState {
  disabledMcpIds: string[];
  offloadedSectionIds: string[];
  dedupAndTrimEnabled: boolean;
  includeSystemBaseline: boolean;
  targetAgent: TargetAgentId;
  contextWindowTokens: 200_000 | 1_000_000;
  modelId: string;
  turnsPerDay: number;
}

export interface DietSimulationResult {
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  savedPct: number;
  beforeGrade: Grade;
  afterGrade: Grade;
  afterGradeCapReasonEn?: string;
  afterGradeCapReasonKo?: string;
  beforeScore: number;
  afterScore: number;
  beforeCost: CostEstimate;
  afterCost: CostEstimate;
  afterInstructionTokens: number;
  afterMcpTokens: number;
  afterSystemBaselineTokens: number;
  afterContextWindowPct: number;
  afterRotWindowPct: number;
  afterPercentileLighterThan: number;
}

export interface RefactorOutputs {
  slimClaudeMd: string;
  docsIndexMd: string;
  mcpProfiles: Record<string, string>;
  strictMcpCommands: string[];
  slimPrompt: string;
}

export interface CrossAgentDirective {
  id: string;
  normalized: string;
  raw: string;
  sourceFile: string;
  family: "claude" | "agents" | "cursor";
  polarity: "always" | "never" | "neutral";
  topic?: string;
}

export interface CrossAgentDriftFinding {
  id: string;
  kind: "contradiction" | "drift";
  severity: AuditSeverity;
  titleEn: string;
  titleKo: string;
  detailEn: string;
  detailKo: string;
  affectedFiles: string[];
}

export interface CrossAgentSyncResult {
  familiesPresent: Array<"claude" | "agents" | "cursor">;
  parityScore: number;
  totalDirectives: number;
  findings: CrossAgentDriftFinding[];
  canonicalClaudeMd: string;
  canonicalAgentsMd: string;
  canonicalCursorMdc: string;
}

export interface HashReportPayload {
  v: 1;
  createdAt: string;
  source: "cli" | "web" | "context_cmd" | "jsonl_xray";
  targetAgent?: TargetAgentId;
  isVerifiedGroundTruth?: boolean;
  startupTokens: number;
  instructionTokens: number;
  onDemandTokens?: number;
  mcpTokens: number;
  systemBaselineTokens: number;
  grade: Grade;
  healthScore: number;
  fileCount: number;
  mcpCount: number;
  secretCount: number;
  topCulprits: TopCulprit[];
  findings: Array<{
    ruleId: AuditRuleId;
    severity: AuditSeverity;
    saveableTokens: number;
    affected: string[];
  }>;
  afterTokens?: number;
  afterGrade?: Grade;
  sessionTelemetry?: SessionCacheTelemetry;
}
