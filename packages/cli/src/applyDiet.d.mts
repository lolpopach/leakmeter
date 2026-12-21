export function applyDietToProject(
  targetDir?: string,
  scanResult?: Record<string, unknown>,
): {
  backupDir: string;
  primaryFile: string;
  modifiedFiles: string[];
  createdFiles: string[];
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
};

export function undoLastDiet(targetDir?: string): {
  snapshot: string;
  restoredFiles: string[];
  removedFiles: string[];
  remaining: number;
};

export function applyVolatileHeaderFix(
  targetDir?: string,
  options?: { includeLowImpact?: boolean },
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
