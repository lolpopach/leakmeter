export interface InstalledSkillInfo {
  dirName: string;
  name: string;
  scope: "project" | "global";
  relPath: string;
  l1Tokens: number;
  l2Tokens: number;
  isHeavyL2: boolean;
  calls?: number;
  addedMs?: number;
  evidence?: UsageEvidence;
}

export interface UsageEvidence {
  idleDays: number | null;
  en: string;
  ko: string;
}

export interface InstalledPluginInfo {
  id: string;
  slug: string;
  marketplace: string;
  version: string | null;
  isPassiveLike: boolean;
  calls?: number;
  noteKo?: string;
  noteEn?: string;
}

export interface GhostMcpInfo {
  name: string;
  cleanKey: string;
  estimatedFullTokens: number;
  recommendedProfile: string;
  evidence?: UsageEvidence;
}

export interface GhostAuditSummary {
  status: "ok" | "insufficient_logs";
  days: number;
  unusedSkills: InstalledSkillInfo[];
  activeSkills: InstalledSkillInfo[];
  unusedPlugins: InstalledPluginInfo[];
  passivePlugins: InstalledPluginInfo[];
  ghostMcps: GhostMcpInfo[];
  heavyInstalledSkills: InstalledSkillInfo[];
  unusedSkillL1Tokens: number;
  ghostMcpStartupTokens: number;
}

export interface SkillRecommendation {
  id: string;
  slug: string;
  name: string;
  category: string;
  reviewedBy: "anthropic" | "partner";
  trustBadgeKo: string;
  trustBadgeEn: string;
  tokenImpact: "skill" | "lsp" | "mcp";
  addsMcp: boolean;
  estimatedMcpTokens: number;
  tokenImpactLabelKo: string;
  tokenImpactLabelEn: string;
  installCommand: string;
  sourceUrl: string;
  summaryKo: string;
  summaryEn: string;
  score: number;
  reasonsKo: string[];
  reasonsEn: string[];
}

export interface SkillsAnalysisReport {
  targetDir: string;
  days: number;
  catalogSource: string;
  marketplaceCount: number;
  reviewedDirectoryCount: number;
  detectedStackLabels: string[];
  behaviorSummary: {
    toolCallCount: number;
    toolResultCount: number;
    toolErrorCount: number;
    toolErrorRatePct: number;
    activeSkillsCount: number;
    activeMcpsCount: number;
  } | null;
  installedCount: { skills: number; plugins: number };
  ghostAudit: GhostAuditSummary;
  recommendations: SkillRecommendation[];
  allRecommendations: SkillRecommendation[];
  promotionCandidates: Array<{
    fileName: string;
    heading: string;
    slug: string;
    tokens: number;
  }>;
}

export function analyzeSkills(options?: Record<string, unknown>): SkillsAnalysisReport;
export function scaffoldLocalSkill(
  targetDir?: string,
  templateId?: string,
  options?: { homeDir?: string },
): {
  status: "created" | "updated";
  templateId: string;
  file: string;
  backupDir: string;
  l1Tokens: number;
};
export function formatSkillsReport(
  report: SkillsAnalysisReport,
  options?: { lang?: "ko" | "en"; color?: boolean; showAll?: boolean },
): string;
export function renderWatchSkillsOverlay(
  report: Record<string, unknown>,
  options?: { width?: number; height?: number; color?: boolean; lang?: "ko" | "en" },
): string;
