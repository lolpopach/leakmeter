import type { LimitObservationEntry, LimitObservationSummary } from "./limitLog.mjs";
import type { RemediationPlan } from "./remediate.mjs";
import type { MultiAgentSessionAudit, SessionAgentFilter, SessionAgentId } from "./sessionAudit.mjs";

export interface VolatileHeaderHit {
  file: string;
  line: number;
  key: string;
  ruleId: string;
  impact: "high" | "low";
  autoFixable: boolean;
}

export interface FixPrescription {
  cause:
    | "system_prompt_changed"
    | "tools_changed"
    | "messages_changed"
    | "model_changed"
    | "ttl_expired_5m"
    | "subagent_low_hit"
    | "likely_server_side"
    | "cache_eviction_possible"
    | "agent_telemetry_unavailable";
  agent?: SessionAgentId;
  severity: "warning" | "info";
  title: string;
  evidence: string;
  action: string;
  docUrl: string;
  autoFixable: boolean;
  volatileHits?: VolatileHeaderHit[];
  mcpServers?: string[];
}

export interface FixReport {
  targetDir: string;
  days: number;
  lang: "ko" | "en";
  agent?: SessionAgentFilter;
  isSubscriber?: boolean;
  observedDisclaimer: string;
  limitSummary: LimitObservationSummary;
  mcpServerNames: string[];
  volatileHits: VolatileHeaderHit[];
  sessionAudit?: MultiAgentSessionAudit;
  prescriptions: FixPrescription[];
  remediationPlan?: RemediationPlan;
}

export const DOC_URLS: {
  promptCaching: string;
  subAgents: string;
  costs: string;
  statusline: string;
};

export function buildFixReport(options?: {
  targetDir?: string;
  lang?: "ko" | "en";
  days?: number;
  nowMs?: number;
  homeDir?: string;
  cacheDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  opencodeDir?: string;
  agent?: string;
  mode?: "subscriber" | "api";
  apiMode?: boolean;
  t3ClaudeCachePath?: string;
  recordObservation?: boolean;
  projectOnly?: boolean;
  scan?: Record<string, unknown>;
  telemetry?: Record<string, unknown>;
  sessionAudit?: MultiAgentSessionAudit;
  observations?: LimitObservationEntry[];
}): FixReport;

export function formatFixReport(
  report: FixReport,
  options?: { lang?: "ko" | "en"; color?: boolean; apiMode?: boolean },
): string;

export function applyFixToProject(
  targetDir?: string,
  options?: {
    includeLowImpact?: boolean;
    global?: boolean;
    pruneUnusedSkills?: boolean;
    homeDir?: string;
    projectOnly?: boolean;
    days?: number;
    claudeProjectsDir?: string;
    plan?: RemediationPlan;
    selectedActionIds?: string[] | Set<string> | null;
  },
): {
  status: "applied" | "noop" | "no_claude_md";
  primaryFile: string | null;
  backupDir: string | null;
  archiveFile: string | null;
  movedLineNumbers: number[];
  movedKeys?: string[];
  movedCount: number;
  skippedLowImpactCount?: number;
  includeLowImpact?: boolean;
};
