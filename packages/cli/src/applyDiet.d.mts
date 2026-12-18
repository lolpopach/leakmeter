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
};
