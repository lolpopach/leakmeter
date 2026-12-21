import type { RemediationApplyResult, RemediationPlan } from "./remediate.mjs";

export interface InitStreamOptions {
  targetDir?: string;
  homeDir?: string;
  lang?: "ko" | "en";
  days?: number;
  agent?: string;
  projectOnly?: boolean;
  includeLowImpact?: boolean;
  includeGlobal?: boolean;
  pruneUnusedSkills?: boolean;
  global?: boolean;
  yes?: boolean;
  color?: boolean;
  silent?: boolean;
  isInteractive?: boolean;
  ghLogin?: { ghPath: string; token: string } | null;
  cacheDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout?: NodeJS.WritableStream & { isTTY?: boolean };
  scan?: Record<string, unknown>;
  plan?: RemediationPlan;
}

export interface InteractiveFixResult {
  status: "applied" | "noop" | "cancelled" | "non_interactive" | "preview_only" | "no_claude_md";
  applied: RemediationApplyResult | null;
  plan: RemediationPlan | null;
  beforeScan: Record<string, unknown> | null;
  afterScan: Record<string, unknown> | null;
  selectedProjectIds: string[];
  selectedGlobalIds: string[];
}

export interface InitWizardResult extends Omit<InteractiveFixResult, "status"> {
  status: "applied" | "connected" | "cancelled" | "non_interactive";
  integrations: {
    statusline: Record<string, unknown>;
    doctorSkill: Record<string, unknown>;
  };
}

export function normalizePromptAnswer(raw: string | null | undefined): string | null;

export function runInteractiveFix(
  options?: InitStreamOptions,
): Promise<InteractiveFixResult>;

export function runInitWizard(
  options?: InitStreamOptions & {
    apply?: boolean;
    json?: boolean;
    noStatusline?: boolean;
    noSkill?: boolean;
    projectSkill?: boolean;
    statuslineCommand?: string;
    binPath?: string;
  },
): Promise<InitWizardResult>;

export function sanitizeScanSummary(
  scan: Record<string, unknown> | null | undefined,
): {
  startupTokens: number;
  grade: string;
  healthScore: number;
  contextWindowPct: number;
} | null;
