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
    claudeProjectsDir?: string;
    homeDir?: string;
  },
): Record<string, unknown>;
