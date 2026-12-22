export function applyDietToProject(
  targetDir?: string,
  scanResult?: Record<string, unknown>,
): {
  backupDir: string | null;
  primaryFile: string;
  modifiedFiles: string[];
  createdFiles: string[];
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  linesKept: number;
};

export function formatMovedNote(applied: { createdFiles?: string[]; modifiedFiles?: string[] } | null, lang?: string): string;
export function formatLinesKept(applied: { linesKept?: number } | null, lang?: string): string;

export function undoLastDiet(targetDir?: string): {
  snapshot: string;
  restoredFiles: string[];
  removedFiles: string[];
  remaining: number;
};

export function applyVolatileHeaderFix(
  targetDir?: string,
  options?: { includeLowImpact?: boolean; homeDir?: string },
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
export function writeFileAtomic(file: string, text: string | Uint8Array, mode?: number): void;
export function canMoveText(absRoot: string, fromRel: string, toRels: string[]): boolean;
export function removeStaleTmp(file: string): void;
export function withLock<T>(target: string, fn: () => T): T;
