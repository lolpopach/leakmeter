import type { SessionCacheTelemetry } from "../../../src/lib/engine/types";

export function auditClaudeSessions(options?: {
  days?: number;
  nowMs?: number;
  claudeProjectsDir?: string;
}): SessionCacheTelemetry;
