import type { UsageEvidence } from "./skills.mjs";
export const LONG_UNUSED_DAYS: number;
export interface SkillRecord {
  uses: Array<{ name: string; lastMs: number; count: number }>;
  since: number | null;
}
export interface McpRecord {
  since: number;
  servers: Record<string, { first: number; last: number }>;
}
export function readSkillRecord(homeDir: string, nowMs?: number): SkillRecord;
export function skillEvidence(
  skill: { name?: string; dirName?: string; addedMs?: number },
  record: SkillRecord,
  options?: { nowMs?: number; logDays?: number },
): UsageEvidence;
export function isLongUnused(evidence: UsageEvidence): boolean;
export function updateMcpRecord(options: {
  file: string | null;
  serverNames: string[];
  history: { mcpServerLastMs?: Record<string, number>; earliestLogMs?: number };
  homeDir: string;
  nowMs?: number;
  save?: boolean;
}): McpRecord;
export function mcpEvidence(name: string, record: McpRecord, nowMs?: number): UsageEvidence;
