export interface RemediationAction {
  id: string;
  kind: string;
  scope: "project" | "global";
  risk: "safe" | "opt-in" | "manual";
  optInFlag?: string;
  files: string[];
  estimatedSavedTokens: number;
  titleKo: string;
  titleEn: string;
  detailKo: string;
  detailEn: string;
  [key: string]: unknown;
}

export interface RemediationActionPreview {
  actionId: string;
  kind: string;
  scope: "project" | "global";
  summary: string;
  diffLines: string[];
}

export const DOCTOR_SKILL_CONTENT: string;

export interface RemediationPlan {
  targetDir: string;
  primaryFile: string | null;
  fileHashes?: Record<string, string | null>;
  projectActions: RemediationAction[];
  globalActions: RemediationAction[];
  allActions: RemediationAction[];
  estimatedSavedTokens: number;
  hasProjectFixes: boolean;
  hasGlobalFixes: boolean;
  skippedLowImpactVolatileCount: number;
}

export interface RemediationApplyResult {
  status: "applied" | "noop" | "no_claude_md";
  primaryFile: string | null;
  backupDir: string | null;
  archiveFile: string | null;
  movedLineNumbers: number[];
  movedKeys?: string[];
  movedCount: number;
  skippedLowImpactCount: number;
  includeLowImpact: boolean;
  actionsApplied: string[];
  modifiedFiles: string[];
  createdFiles: string[];
  promotedSkills: string[];
  prunedSkills: string[];
  totalSavedTokens: number;
  linesKept?: number;
  globalResult: {
    backupRecord: string;
    actionsApplied: string[];
    backupsCount: number;
    movedSkillsCount: number;
    movedSkills: string[];
  } | null;
}

export function buildRemediationPlan(
  targetDir?: string,
  options?: Record<string, unknown>,
): RemediationPlan;

export function applyRemediationPlan(
  targetDir?: string,
  options?: Record<string, unknown> & {
    selectedActionIds?: string[] | Set<string> | null;
  },
): RemediationApplyResult;

export function previewRemediationAction(
  targetDir: string | undefined,
  action: RemediationAction,
  options?: {
    includeLowImpact?: boolean;
    scan?: Record<string, unknown>;
    homeDir?: string;
  },
): RemediationActionPreview;

export function undoGlobalFixes(homeDir?: string): {
  snapshot: string;
  restoredFiles: string[];
  removedFiles: string[];
  remaining: number;
};

export function installDoctorSkill(options?: {
  targetDir?: string;
  homeDir?: string;
  project?: boolean;
}): {
  status: "installed" | "updated" | "already_up_to_date";
  scope: "project" | "global";
  file: string;
  backupDir?: string;
  backupPath?: string | null;
};

export function buildDoctorPrompt(
  plan: RemediationPlan,
  options?: { lang?: "ko" | "en" },
): string;

export function formatRemediationPlan(
  plan: RemediationPlan,
  options?: { lang?: "ko" | "en"; color?: boolean },
): string;

export function findPrunableSkills(options: {
  absRoot: string;
  homeDir: string;
  telemetry?: Record<string, unknown> | null;
  scan?: Record<string, unknown>;
  projectOnly?: boolean;
  claudeProjectsDir?: string;
  parseCacheDir?: string;
  skillsAudit?: Record<string, unknown>;
  nowMs?: number;
}): Array<Record<string, unknown>>;

export function evidenceLines(action: { skills?: Array<Record<string, unknown>> }, lang: string, max?: number): string[];
