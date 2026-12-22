import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CHANGELOG_HEADING_RE,
  estimateTokens,
  extractImports,
  findVolatileCacheBreakerLines,
  sectionsWithText,
} from "./scanner.mjs";

export const BACKUP_ROOT = ".leakmeter-backup";
// Keep reading legacy backup directories created before the rename from contextdiet.
const LEGACY_BACKUP_ROOT = ".contextdiet-backup";
const TMP_MARK = ".leakmeter-tmp-";
const INDEX_TITLE = "# docs/INDEX.md — On-Demand Context Map";

export function assertInsideRoot(absRoot, candidatePath) {
  const absRootReal = fs.realpathSync(absRoot);
  const resolved = path.resolve(candidatePath);
  const rootWithSep = absRootReal.endsWith(path.sep)
    ? absRootReal
    : `${absRootReal}${path.sep}`;

  if (resolved !== absRootReal && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Refusing path outside target project: ${resolved}`);
  }

  // Walk upward to verify no existing path component is a symlink escaping absRootReal
  // (also rejects dangling symlinks).
  let probe = resolved;
  const trailing = [];
  while (true) {
    let lstat = null;
    try {
      lstat = fs.lstatSync(probe);
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        // does not exist yet — keep walking up
      } else {
        throw err;
      }
    }

    if (lstat !== null) {
      let realProbe;
      try {
        realProbe = fs.realpathSync(probe);
      } catch {
        throw new Error(`Refusing dangling or unresolvable symlink: ${probe}`);
      }
      if (realProbe !== absRootReal && !realProbe.startsWith(rootWithSep)) {
        throw new Error(`Refusing symlink path outside target project: ${probe} -> ${realProbe}`);
      }
      const reconstructed =
        trailing.length > 0 ? path.resolve(realProbe, ...trailing.reverse()) : realProbe;
      if (reconstructed !== absRootReal && !reconstructed.startsWith(rootWithSep)) {
        throw new Error(`Refusing path outside target project: ${reconstructed}`);
      }
      return reconstructed;
    }

    if (probe === absRootReal || probe === path.dirname(probe)) {
      break;
    }
    trailing.push(path.basename(probe));
    probe = path.dirname(probe);
  }

  return resolved;
}

/** Folder and `name:` of a generated skill: lowercase ASCII, digits and single hyphens. */
export function toSlug(input) {
  const text = String(input || "section");
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s-]+/g, "-")
    .replace(/^-/, "")
    .slice(0, 40)
    .replace(/-$/, "");
  return /[a-z]/.test(slug) ? slug : `section-${sha256(text).slice(0, 8)}`;
}

/** GitHub-style heading anchor. */
export function toAnchor(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const HISTORY_ENTRY_RE = /^\s*(?:[-*•]|#{2,6}|\d+\.)?\s*[[*`]*(?:20\d{2}[-/.]\d{1,2}|\d{1,2}\/\d{1,2}\b|v?\d+\.\d+\.\d+)/;

export const isMovable = (sec) =>
  !sec.isProtectedCore &&
  sec.tokens > estimateTokens(archivePointer(sec)) + 25 && // the pointer that replaces it must be smaller
  (sec.looksLikeChangelog || sec.hasLargeCodeBlock || sec.tokens >= 500);

/**
 * A dated log under a history heading. Only these move without a person reading them first:
 * no word list can tell "Tests live next to the source file" from background text.
 */
export const isHistory = (sec) => {
  const lines = sec.text.split("\n").slice(1).filter((l) => l.trim());
  const entries = lines.filter((l) => HISTORY_ENTRY_RE.test(l)).length;
  return CHANGELOG_HEADING_RE.test(sec.heading) && entries >= 3;
};

/**
 * Sections as units that can move without breaking the outline: a heading takes its
 * sub-headings along, and stays when one of them has to stay.
 */
export function splitMarkdownSectionsWithText(content, fileName) {
  const sections = sectionsWithText(content, fileName);
  const units = [];
  const title = sections.find((s) => s.level > 0);
  for (let i = 0; i < sections.length; i++) {
    // The first heading, when it is a "#", is the title of the document: it stays.
    const sec = sections[i] === title && title.level === 1 ? { ...title, isProtectedCore: true } : sections[i];
    let end = i + 1;
    while (sec.level > 0 && end < sections.length && sections[end].level > sec.level) end++;
    const children = sections.slice(i + 1, end);
    if (sec.level === 1) {
      units.push({ ...sec, isProtectedCore: true });
    } else if (children.length === 0 || sec.isProtectedCore) {
      units.push(sec);
    } else if (children.some((c) => c.isProtectedCore)) {
      units.push({ ...sec, isProtectedCore: true });
    } else {
      const all = [sec, ...children];
      const text = all.map((s) => s.text).join("\n");
      units.push({
        ...sec,
        text,
        tokens: estimateTokens(text),
        lines: all.reduce((n, s) => n + s.lines, 0),
        hasLargeCodeBlock: all.some((s) => s.hasLargeCodeBlock),
      });
      i = end - 1;
    }
  }
  return units;
}

/** Removes 1-based line numbers, leaving every other byte alone. */
export function dropLines(content, lineNumbers) {
  return (content.match(/[^\n]*\n|[^\n]+$/g) ?? [])
    .filter((_, i) => !lineNumbers.has(i + 1))
    .join("");
}

/** Block text without surrounding blank lines; indentation of the first line stays. */
export const tidyBlock = (text) => text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();

const POINTER_HEADING = "## On-Demand Context";

/** Joins kept blocks and adds pointers, extending the pointer list of an earlier run. */
export function joinWithPointers(blocks, pointers) {
  const kept = blocks.map(tidyBlock).filter(Boolean);
  if (pointers.length > 0) {
    const at = kept.findIndex((b) => b.startsWith("## On-Demand Context"));
    if (at >= 0) kept[at] = [kept[at], ...pointers].join("\n");
    else kept.push([POINTER_HEADING, ...pointers].join("\n"));
  }
  return `${kept.join("\n\n")}\n`;
}

/** Existing index files belong to the user: add rows, never replace. */
export function mergeArchiveIndex(existing, rows) {
  const last = existing.trimEnd().split(/\r?\n/).pop() ?? "";
  if (existing.includes(INDEX_TITLE) && last.startsWith("| `")) {
    return `${existing.trimEnd()}\n${rows.join("\n")}\n`;
  }
  const table = [
    INDEX_TITLE,
    "",
    "| Source File | Original Section | Tokens |",
    "|---|---|---:|",
    ...rows,
    "",
  ].join("\n");
  return existing.trim() ? `${existing.trimEnd()}\n\n${table}` : table;
}

/** Keep a CRLF file CRLF, and a byte order mark in place. */
export function matchFormat(original, text) {
  const bom = original.startsWith("\uFEFF") && !text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = /\r\n/.test(original) && !/(^|[^\r])\n/.test(original);
  return bom + (crlf ? text.replace(/\r?\n/g, "\r\n") : text);
}

/** Counts of non-empty lines, ignoring trailing whitespace. */
function countLines(texts) {
  const counts = new Map();
  for (const text of texts) {
    for (const raw of text.replace(/^\uFEFF/, "").split("\n")) {
      const line = raw.trimEnd();
      if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }
  return counts;
}

/** ~/.claude is shared by every project: project fixes must not touch homeDir, ~/.claude or anything in it. */
export function isHomeDir(absRoot, homeDir = os.homedir()) {
  if (!fs.existsSync(homeDir)) return false;
  const realHome = fs.realpathSync(homeDir);
  if (realHome === absRoot) return true;
  const claudeDir = path.join(realHome, ".claude");
  if (!fs.existsSync(claudeDir)) return false;
  const realClaude = fs.realpathSync(claudeDir);
  return absRoot === realClaude || absRoot.startsWith(realClaude + path.sep);
}

export const archivePointer = (sec) =>
  `- **${sec.heading}** (${sec.tokens.toLocaleString()}t archived) → \`@docs/context-archive.md#${toAnchor(sec.heading)}\``;

/** Resolves any symlinked directory prefixes inside absRoot so git check-ignore sees the real path. */
function resolveRepoRelForGit(absRoot, rel) {
  const absRootReal = fs.realpathSync(absRoot);
  const resolved = assertInsideRoot(absRootReal, path.join(absRootReal, rel));
  const realRel = path.relative(absRootReal, resolved).replace(/\\/g, "/");
  return realRel && !realRel.startsWith("..") ? realRel : null;
}

/** True when the folder or a parent has a `.git` entry or `.gitignore` (repository, worktree, submodule). */
function insideGitRepoOrHasIgnore(absRoot) {
  if (fs.existsSync(path.join(absRoot, ".gitignore"))) return true;
  for (let dir = path.resolve(absRoot); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

/** true = ignored, false = not ignored, null = unknown (fail closed). */
function isGitIgnoredSingle(absRoot, rel) {
  const realRel = resolveRepoRelForGit(absRoot, rel);
  if (realRel === null) return null;
  try {
    execFileSync("git", ["-C", absRoot, "check-ignore", "--", realRel], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    return true;
  } catch (err) {
    if (err?.status === 1) return false; // git answered: not ignored
    // git failed (not installed, submodule path, dubious ownership, ...). Only harmless outside a repo.
    return insideGitRepoOrHasIgnore(absRoot) ? null : false;
  }
}

/**
 * Text may only move between files git treats alike: private text must not reach a commit,
 * and text the team shares must not end up in a file git leaves out.
 */
export function canMoveText(absRoot, fromRel, toRels) {
  const fromIgnored = isGitIgnoredSingle(absRoot, fromRel);
  if (fromIgnored === null) return false;
  for (const to of toRels) {
    const toIgnored = isGitIgnoredSingle(absRoot, to);
    if (toIgnored === null || toIgnored !== fromIgnored) return false;
  }
  return true;
}

/**
 * Runs `fn(snap)` with every project write going through a journal that is saved BEFORE the
 * file changes, so `undoLastDiet` works even after a kill or power loss between two writes.
 * If `fn` throws, everything it did is rolled back and the error is rethrown.
 */
export function withSnapshot(absRoot, kind, fn) {
  return withLock(absRoot, () => runInSnapshot(absRoot, kind, fn));
}

/** Resolves symlinks on the deepest existing ancestor so lock keys match aliases (e.g. /tmp vs /private/tmp). */
function canonicalLockTarget(target) {
  let probe = path.resolve(target);
  const trailing = [];
  while (true) {
    if (fs.existsSync(probe)) {
      try {
        const real = fs.realpathSync(probe);
        return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
      } catch {
        break;
      }
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    trailing.push(path.basename(probe));
    probe = parent;
  }
  return path.resolve(target);
}

/** One apply or undo at a time per folder. A lock left by a dead process is taken over. */
export function withLock(target, fn) {
  const lock = path.join(os.tmpdir(), `leakmeter-${sha256(canonicalLockTarget(target)).slice(0, 16)}.lock`);
  for (let attempt = 0; ; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (err) {
      if (err.code !== "EEXIST" || attempt > 2) throw err;
      let alive = true;
      try {
        const pid = Number(fs.readFileSync(lock, "utf8"));
        // An empty lock was created a moment ago by a process that has not written its id yet.
        if (pid > 0) process.kill(pid, 0);
        else alive = Date.now() - fs.statSync(lock).mtimeMs < 5000;
      } catch (e) {
        alive = e.code === "EPERM";
      }
      if (alive) throw new Error("Another leakmeter is changing these files. Try again when it is done.");
      fs.rmSync(lock, { force: true });
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lock, { force: true });
    } catch {
      // The work itself is done; the next run takes over the lock of a dead process.
    }
  }
}

function runInSnapshot(absRoot, kind, fn) {
  const { backupRelDir, backupAbsDir, backupFilesDir } =
    createBackupSnapshotDir(absRoot);
  const manifest = {
    version: 2,
    kind,
    createdAt: new Date().toISOString(),
    backedUpFiles: [],
    createdFiles: [],
    createdDirs: [],
    movedDirs: [],
    beforeHashes: {},
    modes: {}, // rel -> [before, after]
    afterHashes: {}, // rel -> every content leakmeter wrote; anything else is a user edit
  };
  const save = () =>
    writeFileAtomic(
      path.join(backupAbsDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  const planDirs = (absDir) => {
    const missing = [];
    for (let d = absDir; !fs.existsSync(d); d = path.dirname(d)) {
      missing.unshift(path.relative(absRoot, d));
    }
    manifest.createdDirs.push(...missing);
  };

  const snap = {
    backupRelDir,
    /** Returns true when the file already existed before this snapshot. */
    write(relPath, text, { modeFrom, expected } = {}) {
      const abs = assertInsideRoot(absRoot, path.join(absRoot, relPath));
      // The real path: a symlink and its target are one file and need one backup.
      const rel = path
        .relative(absRoot, fs.existsSync(abs) ? fs.realpathSync.native(abs) : abs)
        .replace(/\\/g, "/");
      if (expected !== undefined && fs.readFileSync(abs, "utf8") !== expected) {
        throw new Error(`${rel} was changed by another program meanwhile.`);
      }
      let mode;
      if (modeFrom) {
        // Text from a private file must not become readable by others at its new place,
        // while keeping owner write permission so rollback/undo can still restore it.
        const source = (fs.statSync(path.join(absRoot, modeFrom)).mode & 0o666) | 0o200;
        mode = (source & (fs.existsSync(abs) ? fs.statSync(abs).mode : 0o666 & ~process.umask())) | 0o200;
      }
      if (!manifest.afterHashes[rel]) {
        if (fs.existsSync(abs)) {
          const stat = fs.statSync(abs);
          if (stat.nlink > 1) {
            throw new Error(`${rel} has ${stat.nlink} hard links; rewriting it would break the hard link.`);
          }
          const bytes = fs.readFileSync(abs);
          if (!isUtf8(bytes)) {
            throw new Error(`${rel} is not valid UTF-8; rewriting it would damage it.`);
          }
          const dest = path.join(backupFilesDir, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, bytes, { mode: 0o600, flush: true });
          const before = stat.mode & 0o777;
          manifest.modes[rel] = [before, mode ?? before];
          manifest.beforeHashes[rel] = sha256(bytes);
          manifest.backedUpFiles.push(rel);
        } else {
          manifest.createdFiles.push(rel);
          planDirs(path.dirname(abs));
        }
        manifest.afterHashes[rel] = [];
      } else if (mode !== undefined && manifest.modes[rel]) {
        manifest.modes[rel][1] = mode;
      }
      manifest.afterHashes[rel].push(sha256(text));
      save();
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writeFileAtomic(abs, text, mode);
      return manifest.backedUpFiles.includes(rel);
    },
    /** Throws (and so rolls back) unless every line of the changed Markdown files still exists somewhere. Returns how many it checked. */
    assertNothingLost() {
      const isMd = (rel) => /\.md$/i.test(rel);
      const before = countLines(
        manifest.backedUpFiles.filter(isMd).map((rel) => fs.readFileSync(path.join(backupFilesDir, rel), "utf8")),
      );
      const after = countLines(
        Object.keys(manifest.afterHashes).filter(isMd).map((rel) => fs.readFileSync(path.join(absRoot, rel), "utf8")),
      );
      const lost = [...before].filter(([line, n]) => (after.get(line) ?? 0) < n).length;
      if (lost > 0) throw new Error(`Safety check failed: ${lost} line(s) would have been lost.`);
      return [...before.values()].reduce((a, b) => a + b, 0);
    },
    moveDir(fromRel, toRel) {
      const from = assertInsideRoot(absRoot, path.join(absRoot, fromRel));
      const to = assertInsideRoot(absRoot, path.join(absRoot, toRel));
      planDirs(path.dirname(to));
      manifest.movedDirs.push({
        from: fromRel.replace(/\\/g, "/"),
        to: toRel.replace(/\\/g, "/"),
      });
      save();
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    },
  };

  try {
    return fn(snap);
  } catch (err) {
    try {
      undoLastSnapshot(absRoot);
    } catch (undoErr) {
      err.message += ` (automatic rollback failed: ${undoErr.message}; originals are in ${backupRelDir}/files)`;
      throw err;
    }
    err.message += " (rolled back: no files were changed)";
    throw err;
  }
}

/**
 * Safely applies recommended Leakmeter slimming to a target repository after creating
 * a timestamped rollback snapshot inside .leakmeter-backup/<timestamp>/manifest.json.
 */
export function applyDietToProject(targetDir = ".", scanResult) {
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  if (isHomeDir(absRoot)) {
    throw new Error("This is your home folder, not a project. Nothing was changed.");
  }
  const candidates = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
  const primaryRel = candidates.find((rel) =>
    fs.existsSync(path.join(absRoot, rel)),
  );

  if (!primaryRel) {
    throw new Error(
      "No project CLAUDE.md or AGENTS.md found inside target directory to slim.",
    );
  }

  const primaryAbs = assertInsideRoot(absRoot, path.join(absRoot, primaryRel));
  const originalContent = fs.readFileSync(primaryAbs, "utf8");
  const beforeTokens = estimateTokens(originalContent);

  const sections = splitMarkdownSectionsWithText(originalContent, primaryRel);
  const docsIndexRel = "docs/INDEX.md";
  const docsArchiveRel = "docs/context-archive.md";
  const imported = new Set(
    extractImports(originalContent).flatMap((imp) =>
      [path.dirname(primaryAbs), absRoot].map((dir) =>
        path.relative(absRoot, path.resolve(dir, imp)).replace(/\\/g, "/"),
      ),
    ),
  );
  const movable = sections.filter((s) => isMovable(s) && isHistory(s));
  const offloadedSections =
    movable.length > 0 &&
    !imported.has(docsArchiveRel) &&
    canMoveText(absRoot, primaryRel, [docsArchiveRel, docsIndexRel])
      ? movable
      : [];
  const slimContent =
    offloadedSections.length > 0
      ? matchFormat(
          originalContent,
          joinWithPointers(
            sections.filter((s) => !movable.includes(s)).map((s) => s.text),
            offloadedSections.map(archivePointer),
          ),
        )
      : originalContent;
  const afterTokens = estimateTokens(slimContent);

  const mcpSources = [".mcp.json", "mcp.json"].filter((f) =>
    fs.existsSync(path.join(absRoot, f)),
  );
  const candidateProfiles = Object.entries(scanResult?.projectMcpProfiles ?? {})
    .map(([name, obj]) => ({
      rel: path.join(".claude", "mcp-profiles", name).replace(/\\/g, "/"),
      obj,
    }))
    .filter(({ rel }) => !fs.existsSync(path.join(absRoot, rel)));
  const newProfiles =
    candidateProfiles.length > 0 &&
    mcpSources.length > 0 &&
    mcpSources.every((src) =>
      canMoveText(
        absRoot,
        src,
        candidateProfiles.map((p) => p.rel),
      ),
    )
      ? candidateProfiles
      : [];

  if (offloadedSections.length === 0 && newProfiles.length === 0) {
    return {
      backupDir: null,
      primaryFile: primaryRel,
      modifiedFiles: [],
      createdFiles: [],
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
    };
  }

  const modifiedFiles = [];
  const createdFiles = [];

  let linesKept = 0;
  const backupDir = withSnapshot(absRoot, "legacy_apply", (snap) => {
    const write = (rel, text, options) =>
      (snap.write(rel, text, options) ? modifiedFiles : createdFiles).push(rel);

    // Archive before slimming, so the text is never missing from both places.
    if (offloadedSections.length > 0) {
      const existingArchive = readIfExists(absRoot, docsArchiveRel);
      write(
        docsArchiveRel,
        `${[
          existingArchive.trimEnd() ||
            `# Context Archive (offloaded from ${primaryRel})`,
          ...offloadedSections.map((s) => tidyBlock(s.text)),
        ].join("\n\n")}\n`,
        { modeFrom: primaryRel },
      );
      write(
        docsIndexRel,
        mergeArchiveIndex(
          readIfExists(absRoot, docsIndexRel),
          offloadedSections.map(
            (s) =>
              `| \`${primaryRel}\` → \`docs/context-archive.md\` | ${s.heading.replace(/\|/g, "\\|")} | ${s.tokens.toLocaleString()} |`,
          ),
        ),
        { modeFrom: primaryRel },
      );
    }
    if (slimContent !== originalContent) {
      write(primaryRel, slimContent, { expected: originalContent });
    }
    linesKept = snap.assertNothingLost();

    for (const { rel, obj } of newProfiles) {
      write(rel, `${JSON.stringify(obj, null, 2)}\n`, { modeFrom: mcpSources[0] });
    }
    return snap.backupRelDir;
  });

  return {
    backupDir,
    primaryFile: primaryRel,
    modifiedFiles: Array.from(new Set(modifiedFiles)),
    createdFiles: Array.from(new Set(createdFiles)),
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens),
    linesKept,
  };
}

/** Even a dated log can hold a fact the agent needs, and no word list can tell. */
export function formatMovedNote(applied, lang) {
  const files = [...(applied?.createdFiles ?? []), ...(applied?.modifiedFiles ?? [])];
  const moved = files.find((f) => f.endsWith("docs/context-archive.md"));
  if (!moved) return "";
  return lang === "ko"
    ? `한번 훑어보기: ${moved} · 옮긴 글은 에이전트가 시작할 때 더는 읽지 않음. 매번 필요한 내용이 있으면 다시 옮기기`
    : `Skim ${moved}: your agent no longer reads the moved text at startup. Copy back anything it needs every time`;
}

/** Result of the check above, for people who fear losing text. Empty when no text file changed. */
export function formatLinesKept(applied, lang) {
  const n = applied?.linesKept ?? 0;
  if (n === 0) return "";
  return lang === "ko"
    ? `확인함: 바뀐 파일에 있던 글 ${n.toLocaleString()}줄이 모두 프로젝트 안에 그대로 있음 (삭제 0줄)`
    : `Checked: all ${n.toLocaleString()} lines of text from the changed files are still in your project (0 deleted)`;
}

/**
 * Restores the most recent .leakmeter-backup (or legacy .contextdiet-backup) snapshot cleanly,
 * removing newly created helper files and restoring originals byte-for-byte.
 */
export function undoLastDiet(targetDir = ".") {
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  return withLock(absRoot, () => undoLastSnapshot(absRoot));
}

const STAMP_RE = /^\d{4}-\d{2}-\d{2}T[\dZ-]+$/;

/**
 * A manifest can arrive inside a cloned repository, so it is untrusted: only the kinds of
 * files leakmeter itself changes are accepted, never .git, scripts or package files.
 */
const SHA256_RE = /^[0-9a-f]{64}$/;

function readManifest(manifestPath, snapshot) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    manifest = null;
  }
  const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const list = (key) => manifest?.[key] ?? [];
  const parts = (rel) => (typeof rel === "string" ? rel.split(/[\\/]/) : [".."]);
  const isPlainPath = (rel) =>
    typeof rel === "string" &&
    rel.length > 0 &&
    !path.isAbsolute(rel) &&
    !parts(rel).some((s) => s === ".." || s === "." || s === "" || s.toLowerCase() === ".git");
  const isOurFile = (rel) =>
    isPlainPath(rel) &&
    (/^(?:CLAUDE|AGENTS|MEMORY)\.md$/i.test(rel) ||
      /^(?:\.claude|docs)[\\/].*\.md$/i.test(rel) ||
      /^\.claude[\\/]mcp-profiles[\\/][\w.-]+\.json$/.test(rel) ||
      /^\.?mcp\.json$/.test(rel));
  const isCreatableFile = (rel) =>
    isPlainPath(rel) &&
    (/^docs[\\/].*\.md$/i.test(rel) ||
      /^\.claude[\\/]skills[\\/][^\\/]+[\\/]SKILL\.md$/i.test(rel) ||
      /^\.claude[\\/]mcp-profiles[\\/][\w.-]+\.json$/.test(rel));
  const isCreatedDir = (rel) =>
    isPlainPath(rel) && /^(?:\.claude|docs)(?:[\\/]|$)/.test(rel);
  const isSkillDir = (rel) =>
    isPlainPath(rel) && /^\.claude[\\/](?:skills|skills\.disabled|\.disabled|skills[\\/]\.disabled)[\\/][^\\/]+$/.test(rel);
  const isValidHashEntry = (entry) => {
    const arr = Array.isArray(entry) ? entry : typeof entry === "string" ? [entry] : [];
    return arr.length > 0 && arr.every((h) => typeof h === "string" && SHA256_RE.test(h));
  };
  const trackedFiles = isObj(manifest)
    ? [...(Array.isArray(manifest.backedUpFiles) ? manifest.backedUpFiles : []), ...(Array.isArray(manifest.createdFiles) ? manifest.createdFiles : [])]
    : [];
  const hasAfterHashes = manifest?.afterHashes !== undefined;
  const afterHashesOk =
    !hasAfterHashes
      ? (manifest?.version ?? 1) < 2
      : isObj(manifest.afterHashes) &&
        Object.keys(manifest.afterHashes).every(isOurFile) &&
        Object.values(manifest.afterHashes).every(isValidHashEntry) &&
        trackedFiles.every((rel) => isValidHashEntry(manifest.afterHashes[rel]));
  const beforeHashesOk =
    (manifest?.version ?? 1) < 2 ||
    (isObj(manifest?.beforeHashes) &&
      list("backedUpFiles").every((rel) => typeof manifest.beforeHashes[rel] === "string" && SHA256_RE.test(manifest.beforeHashes[rel])));
  const ok =
    isObj(manifest) &&
    ["backedUpFiles", "createdFiles", "createdDirs", "movedDirs"].every((k) => Array.isArray(list(k))) &&
    Array.isArray(manifest.backedUpFiles) &&
    list("backedUpFiles").every(isOurFile) &&
    list("createdFiles").every(isCreatableFile) &&
    list("createdDirs").every(isCreatedDir) &&
    list("movedDirs").every((m) => isSkillDir(m?.from) && isSkillDir(m?.to)) &&
    afterHashesOk &&
    beforeHashesOk;
  if (!ok) {
    throw new Error(`Not undone: ${snapshot}/manifest.json is damaged or was not written by leakmeter. Nothing was changed.`);
  }
  return manifest;
}

function undoLastSnapshot(absRoot) {
  const candidates = [];

  for (const rootName of [BACKUP_ROOT, LEGACY_BACKUP_ROOT]) {
    const rootAbs = assertInsideRoot(absRoot, path.join(absRoot, rootName));
    if (!fs.existsSync(rootAbs)) continue;
    const stamps = fs
      .readdirSync(rootAbs, { withFileTypes: true })
      .filter((d) => d.isDirectory() && STAMP_RE.test(d.name))
      .map((d) => ({ rootName, rootAbs, stamp: d.name }));
    candidates.push(...stamps);
  }

  candidates.sort((a, b) => {
    const pa = a.stamp.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?$/);
    const pb = b.stamp.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?$/);
    if (pa && pb) {
      const cmp = pa[1].localeCompare(pb[1]);
      if (cmp !== 0) return cmp;
      return Number(pa[2] ?? 0) - Number(pb[2] ?? 0);
    }
    return a.stamp.localeCompare(b.stamp);
  });
  const latest = candidates.pop();
  if (!latest) {
    for (const name of [BACKUP_ROOT, LEGACY_BACKUP_ROOT]) {
      dropEmptyBackupRoot(path.join(absRoot, name));
    }
    throw new Error(
      `No ${BACKUP_ROOT} (or legacy ${LEGACY_BACKUP_ROOT}) snapshots found in target directory.`,
    );
  }

  const { rootName: activeRootName, rootAbs: backupRootAbs, stamp: latestStamp } = latest;

  const snapAbs = path.join(backupRootAbs, latestStamp);
  const manifestPath = path.join(snapAbs, "manifest.json");
  const filesDir = path.join(snapAbs, "files");
  const snapshot = path.join(activeRootName, latestStamp);
  const dropSnapshot = () => {
    // Manifest first: a half-removed snapshot must not look usable.
    fs.rmSync(manifestPath, { force: true });
    fs.rmSync(snapAbs, { recursive: true, force: true });
    dropEmptyBackupRoot(backupRootAbs);
  };

  if (!fs.existsSync(manifestPath)) {
    // The journal is saved before any change, so no journal means nothing changed.
    // Versions up to 0.2.0 saved it last: check before dropping the only copies.
    const stale = listFiles(filesDir).filter(
      (rel) => fileHash(path.join(filesDir, rel)) !== fileHash(path.join(absRoot, rel)),
    );
    if (stale.length > 0) {
      throw new Error(
        `Snapshot ${snapshot} is incomplete (leakmeter was interrupted). ` +
          `Original copies are in ${snapshot}/files: ${stale.join(", ")} — copy back what you need by hand.`,
      );
    }
    dropSnapshot();
    return { snapshot, restoredFiles: [], removedFiles: [], remaining: candidates.length };
  }
  const manifest = readManifest(manifestPath, snapshot);

  // Refuse before touching anything if a file was edited after apply: restoring would erase that work.
  const created = new Set(manifest.createdFiles ?? []);
  const damaged = manifest.backedUpFiles.filter((rel) => {
    const src = path.join(filesDir, rel);
    if (!fs.lstatSync(src, { throwIfNoEntry: false })?.isFile()) return true;
    if (fs.realpathSync(src) !== path.join(fs.realpathSync(filesDir), rel)) return true;
    const want = manifest.beforeHashes?.[rel];
    return want !== undefined && fileHash(src) !== want;
  });
  if (damaged.length > 0) {
    throw new Error(`Not undone: backup copy missing or damaged: ${damaged.join(", ")} (in ${snapshot}/files). Nothing was changed.`);
  }
  if (!manifest.afterHashes) {
    throw new Error(
      `Not undone: this old snapshot cannot tell whether you edited the files since. Originals are in ${snapshot}/files.`,
    );
  }
  const changed = Object.entries(manifest.afterHashes ?? {})
    .filter(([rel, written]) => {
      const now = fileHash(assertInsideRoot(absRoot, path.join(absRoot, rel)));
      if (now === null) return !created.has(rel);
      // Still (or again) the original: an interrupted apply or undo.
      return ![].concat(written).includes(now) && now !== fileHash(path.join(filesDir, rel));
    })
    .map(([rel]) => rel);
  for (const { from, to } of manifest.movedDirs ?? []) {
    if (fs.existsSync(path.join(absRoot, from)) && fs.existsSync(path.join(absRoot, to))) changed.push(from);
  }
  if (changed.length > 0) {
    throw new Error(
      `Not undone: changed after apply: ${changed.join(", ")}. ` +
        `Snapshot kept at ${snapshot}/files — copy back what you need by hand.`,
    );
  }

  const restoredFiles = [];
  const removedFiles = [];

  for (const rel of manifest.backedUpFiles ?? []) {
    const src = path.join(filesDir, rel);
    const dest = assertInsideRoot(absRoot, path.join(absRoot, rel));
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      removeStaleTmp(dest);
      if (fileHash(dest) === fileHash(src)) continue; // interrupted before this write
      const now = fs.existsSync(dest) ? fs.statSync(dest).mode & 0o777 : undefined;
      const [before, after] = manifest.modes?.[rel] ?? [];
      // Permissions the user changed since stay as they are.
      writeFileAtomic(dest, fs.readFileSync(src), now === undefined || now === after ? before : now);
      restoredFiles.push(rel);
    }
  }

  for (const rel of manifest.createdFiles ?? []) {
    const dest = assertInsideRoot(absRoot, path.join(absRoot, rel));
    removeStaleTmp(dest);
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
      removedFiles.push(rel);
    }
  }

  // Restore any moved directories (e.g. pruned skills moved into skills.disabled/) in reverse order.
  const movedDirs = Array.isArray(manifest.movedDirs) ? [...manifest.movedDirs].reverse() : [];
  for (const item of movedDirs) {
    if (!item || typeof item.from !== "string" || typeof item.to !== "string") continue;
    const fromAbs = assertInsideRoot(absRoot, path.join(absRoot, item.from));
    const toAbs = assertInsideRoot(absRoot, path.join(absRoot, item.to));
    if (fs.existsSync(toAbs) && !fs.existsSync(fromAbs)) {
      fs.mkdirSync(path.dirname(fromAbs), { recursive: true });
      fs.renameSync(toAbs, fromAbs);
      restoredFiles.push(item.from);
      const disabledParent = path.dirname(toAbs);
      if (
        disabledParent !== absRoot &&
        fs.existsSync(disabledParent) &&
        (path.basename(disabledParent) === ".disabled" || path.basename(disabledParent) === "skills.disabled") &&
        fs.readdirSync(disabledParent).length === 0
      ) {
        fs.rmdirSync(disabledParent);
      }
    }
  }

  // Clean up empty directories created during skill promotion / scaffolding.
  const createdDirs = Array.isArray(manifest.createdDirs) ? [...manifest.createdDirs].reverse() : [];
  for (const relDir of createdDirs) {
    if (typeof relDir !== "string" || !relDir) continue;
    let cur = assertInsideRoot(absRoot, path.join(absRoot, relDir));
    while (cur !== absRoot && cur !== path.dirname(cur)) {
      if (!fs.existsSync(cur)) {
        cur = path.dirname(cur);
        continue;
      }
      if (fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
        // Version 2 lists every created directory; older snapshots listed only the deepest.
        if (manifest.version >= 2) break;
        cur = path.dirname(cur);
      } else {
        break;
      }
    }
  }

  dropSnapshot();
  return { snapshot, restoredFiles, removedFiles, remaining: candidates.length };
}

function dropEmptyBackupRoot(dir) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).every((n) => n.startsWith(".gitignore"))) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

export function readIfExists(absRoot, rel) {
  const abs = assertInsideRoot(absRoot, path.join(absRoot, rel));
  return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
}

function createBackupSnapshotDir(absRoot) {
  const baseStamp = new Date().toISOString().replace(/[:.]/g, "-");
  let stamp = baseStamp;
  let suffix = 1;
  if (fs.lstatSync(path.join(absRoot, BACKUP_ROOT), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${BACKUP_ROOT} is a symlink; backups need a real folder.`);
  }
  while (fs.existsSync(path.join(absRoot, BACKUP_ROOT, stamp))) {
    stamp = `${baseStamp}-${suffix++}`;
  }
  const backupRelDir = path.join(BACKUP_ROOT, stamp);
  const backupAbsDir = assertInsideRoot(absRoot, path.join(absRoot, backupRelDir));
  const backupFilesDir = path.join(backupAbsDir, "files");
  // Snapshots hold original contents (possibly secrets): keep them out of git from the start.
  const rootAbs = path.join(absRoot, BACKUP_ROOT);
  const ignorePath = path.join(rootAbs, ".gitignore");
  try {
    fs.mkdirSync(rootAbs, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(ignorePath, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(ignorePath);
    if (readIfExists(absRoot, path.join(BACKUP_ROOT, ".gitignore")).trim() !== "*") {
      writeFileAtomic(ignorePath, "*\n");
    }
    fs.mkdirSync(backupFilesDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    dropEmptyBackupRoot(rootAbs);
    throw err;
  }
  return { backupRelDir, backupAbsDir, backupFilesDir };
}

// tmp + rename so a running Claude Code never reads a half-written file. Writes through
// symlinks (dotfiles repos) and keeps the existing mode unless one is given.
export function writeFileAtomic(file, text, mode) {
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const finalMode = mode ?? (fs.existsSync(real) ? fs.statSync(real).mode & 0o777 : undefined);
  if (real === file && fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${file} is a symlink to a missing file; fix or remove it first.`);
  }
  // rename() would silently replace a file the user made read-only.
  if (fs.existsSync(real)) fs.accessSync(real, fs.constants.W_OK);
  const tmp = `${real}${TMP_MARK}${process.pid}`;
  try {
    fs.writeFileSync(tmp, text, { mode: finalMode ?? 0o666, flush: true });
    if (finalMode) fs.chmodSync(tmp, finalMode);
    fs.renameSync(tmp, real);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** A killed process can leave its temp file next to the target (or its symlink destination). */
export function removeStaleTmp(file) {
  const targets = new Set([file]);
  if (fs.existsSync(file)) {
    try {
      targets.add(fs.realpathSync(file));
    } catch {
      // ignore unresolvable path
    }
  }
  for (const target of targets) {
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(path.basename(target) + TMP_MARK)) {
        fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  }
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function fileHash(absPath) {
  try {
    return sha256(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

/**
 * Safely move volatile header lines (matching PROMPT_CACHE_BREAKER in the top 35 lines)
 * out of CLAUDE.md / .claude/CLAUDE.md into `docs/volatile-metadata.md`, using the same
 * `.leakmeter-backup/<timestamp>/manifest.json` snapshot format that `undoLastDiet()` restores.
 * By default moves only `impact === "high"` lines; date-only (`impact === "low"`) lines require
 * `{ includeLowImpact: true }`.
 * Returns line numbers & rule metadata only (zero raw line contents).
 */
export function applyVolatileHeaderFix(targetDir = ".", options = {}) {
  const includeLowImpact = Boolean(options?.includeLowImpact);
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  if (isHomeDir(absRoot, options?.homeDir) || isHomeDir(absRoot)) {
    throw new Error("This is your home folder, not a project. Nothing was changed.");
  }
  const candidates = ["CLAUDE.md", ".claude/CLAUDE.md"];
  const primaryRel = candidates.find((rel) =>
    fs.existsSync(path.join(absRoot, rel)),
  );

  if (!primaryRel) {
    return {
      status: "no_claude_md",
      primaryFile: null,
      backupDir: null,
      archiveFile: null,
      movedLineNumbers: [],
      movedCount: 0,
      skippedLowImpactCount: 0,
      includeLowImpact,
    };
  }

  const primaryAbs = assertInsideRoot(absRoot, path.join(absRoot, primaryRel));
  const originalContent = fs.readFileSync(primaryAbs, "utf8");
  const allMatches = findVolatileCacheBreakerLines(originalContent, 35).filter((m) => m.movable);
  const volatileMatches = includeLowImpact
    ? allMatches
    : allMatches.filter((m) => m.impact === "high");
  const skippedLowImpactCount = allMatches.length - volatileMatches.length;

  const archiveRel = "docs/volatile-metadata.md";
  const imported = new Set(
    extractImports(originalContent).flatMap((imp) =>
      [path.dirname(primaryAbs), absRoot].map((dir) =>
        path.relative(absRoot, path.resolve(dir, imp)).replace(/\\/g, "/"),
      ),
    ),
  );
  if (
    volatileMatches.length === 0 ||
    imported.has(archiveRel) ||
    !canMoveText(absRoot, primaryRel, [archiveRel])
  ) {
    return {
      status: "noop",
      primaryFile: primaryRel,
      backupDir: null,
      archiveFile: null,
      movedLineNumbers: [],
      movedCount: 0,
      skippedLowImpactCount,
      includeLowImpact,
    };
  }

  const movedSet = new Set(volatileMatches.map((m) => m.line));
  const movedLines = originalContent
    .split(/\r?\n/)
    .filter((_, i) => movedSet.has(i + 1))
    .map((l) => l.replace(/^\uFEFF/, ""));

  const backupRelDir = withSnapshot(absRoot, "volatile_header_fix", (snap) => {
    const header =
      readIfExists(absRoot, archiveRel).trimEnd() ||
      `# Volatile Metadata (moved from ${primaryRel})`;
    snap.write(archiveRel, `${header}\n\n${movedLines.join("\n")}\n`, { modeFrom: primaryRel });
    snap.write(primaryRel, matchFormat(originalContent, dropLines(originalContent, movedSet)), {
      expected: originalContent,
    });
    snap.assertNothingLost();
    return snap.backupRelDir;
  });

  return {
    status: "applied",
    primaryFile: primaryRel,
    backupDir: backupRelDir,
    archiveFile: archiveRel,
    movedLineNumbers: volatileMatches.map((m) => m.line),
    movedKeys: volatileMatches.map((m) => m.key),
    movedCount: volatileMatches.length,
    skippedLowImpactCount,
    includeLowImpact,
  };
}
