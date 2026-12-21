export const DISABLED_SKILLS_DIRNAME: string;

export interface GlobalJournalContext {
  record: {
    version: number;
    createdAt: string;
    backups: Array<Record<string, unknown>>;
    createdFiles: string[];
    createdTags: Record<string, string>;
    createdHashes: Record<string, string>;
    createdDirs: string[];
    movedDirs: Array<{ from: string; to: string }>;
    actionsApplied: string[];
    [key: string]: unknown;
  };
  recordPath: string;
  writeFile(
    target: string,
    tag: string,
    text: string,
    mode?: number,
    before?: Buffer | null,
  ): void;
  editJson(
    target: string,
    tag: string,
    mutate: (obj: Record<string, unknown>) => void,
    mode?: number,
  ): void;
  moveDir(from: string, to: string): void;
}

export function withGlobalJournal<T>(
  homeDir: string,
  fn: (ctx: GlobalJournalContext) => T,
): T;

export function parseSettings(
  text: string,
  file: string,
): Record<string, unknown>;

export function undoGlobalFixes(homeDir?: string): {
  snapshot: string;
  restoredFiles: string[];
  removedFiles: string[];
  remaining: number;
};

export function forEachMcpMap(
  obj: Record<string, unknown>,
  fn: (map: Record<string, unknown> | undefined, proj: string | null) => void,
): void;

export function authHeaderKey(
  headers?: Record<string, unknown>,
): string | undefined;
