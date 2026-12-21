export const DEFAULT_WEB_VIEWER_URL: string;
export const VOLATILE_CACHE_BREAKER_RE: RegExp;
export const DATE_ONLY_VALUE_RE: RegExp;
export function extractImports(content: string): string[];
export function findVolatileCacheBreakerLines(
  content: string,
  headLimit?: number,
): Array<{ line: number; key: string; ruleId: string; impact: "high" | "low" }>;
export function estimateTokens(text: string): number;
export function parseSections(
  content: string,
  fileName: string,
): Array<{
  fileName: string;
  heading: string;
  tokens: number;
  lines: number;
  hasLargeCodeBlock: boolean;
  looksLikeChangelog: boolean;
  isProtectedCore: boolean;
}>;
export function scanProject(
  targetDir?: string,
  options?: {
    projectOnly?: boolean;
    agent?: string;
    sessionsDays?: number;
    includeSystemBaseline?: boolean;
    baseUrl?: string;
    sessionAgent?: string;
    claudeProjectsDir?: string;
    codexSessionsDir?: string;
    opencodeDir?: string;
    homeDir?: string;
  },
): Record<string, unknown>;
export function writeStrictMcpProfiles(
  scanResult: Record<string, unknown>,
  outDir: string,
): string[];
