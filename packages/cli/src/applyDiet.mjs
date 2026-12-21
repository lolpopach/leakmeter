import { isUtf8 } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  estimateTokens,
  findVolatileCacheBreakerLines,
  parseSections,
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

export function toSlug(input) {
  return (
    String(input || "section")
      .toLowerCase()
      .replace(/[^a-z0-9가-힣\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40) || "section"
  );
}

export function splitMarkdownSectionsWithText(content, fileName) {
  const parsedMeta = parseSections(content, fileName);
  const lines = content.split(/\r?\n/);
  const blocks = [];
  let inFence = false;
  let heading = "(Preamble)";
  let curLines = [];

  const flush = () => {
    if (!curLines.some((l) => l.trim().length > 0)) return;
    const text = curLines.join("\n");
    const idx = blocks.length;
    const meta = parsedMeta[idx] ?? {
      fileName,
      heading,
      tokens: estimateTokens(text),
      lines: curLines.length,
      hasLargeCodeBlock: false,
      looksLikeChangelog: false,
      isProtectedCore: false,
    };
    blocks.push({ ...meta, text });
  };

  for (const line of lines) {
    if (/^(?:```|~~~)/.test(line.trim())) {
      inFence = !inFence;
      curLines.push(line);
      continue;
    }
    if (!inFence) {
      const m = line.match(/^(#{1,3})\s+(.+)$/);
      if (m) {
        flush();
        heading = m[2].trim();
        curLines = [line];
        continue;
      }
    }
    curLines.push(line);
  }
  flush();
  return blocks;
}

/**
 * Deduplicate repeated non-code prose lines (>=24 chars) while NEVER deleting fenced code blocks
 * or emitting dangling archive pointers for content that was not actually archived.
 */
export function dedupeProseLinesPreservingCode(text) {
  const out = [];
  const seenNorm = new Set();
  let inFence = false;

  for (const line of text.split(/\r?\n/)) {
    if (/^(?:```|~~~)/.test(line.trim())) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const norm = line.trim().replace(/^[-*•]\s+/, "").toLowerCase();
    if (norm.length >= 24 && seenNorm.has(norm)) continue;
    if (norm.length >= 24) seenNorm.add(norm);
    out.push(line);
  }

  return out.join("\n");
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

/** Keep a CRLF file CRLF. */
export function matchEol(original, text) {
  return /\r\n/.test(original) && !/(^|[^\r])\n/.test(original)
    ? text.replace(/\r?\n/g, "\r\n")
    : text;
}

/**
 * Runs `fn(snap)` with every project write going through a journal that is saved BEFORE the
 * file changes, so `undoLastDiet` works even after a kill or power loss between two writes.
 * If `fn` throws, everything it did is rolled back and the error is rethrown.
 */
export function withSnapshot(absRoot, kind, fn) {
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
    write(relPath, text) {
      const rel = relPath.replace(/\\/g, "/");
      const abs = assertInsideRoot(absRoot, path.join(absRoot, rel));
      if (!manifest.afterHashes[rel]) {
        if (fs.existsSync(abs)) {
          const bytes = fs.readFileSync(abs);
          if (!isUtf8(bytes)) {
            throw new Error(`${rel} is not valid UTF-8; rewriting it would damage it.`);
          }
          const dest = path.join(backupFilesDir, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(abs, dest);
          manifest.backedUpFiles.push(rel);
        } else {
          manifest.createdFiles.push(rel);
          planDirs(path.dirname(abs));
        }
        manifest.afterHashes[rel] = [];
      }
      manifest.afterHashes[rel].push(sha256(text));
      save();
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writeFileAtomic(abs, text);
      return manifest.backedUpFiles.includes(rel);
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
      undoLastDiet(absRoot);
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
  const keptBlocks = [];
  const offloadedSections = [];

  for (const sec of sections) {
    if (
      !sec.isProtectedCore &&
      (sec.looksLikeChangelog || sec.hasLargeCodeBlock || sec.tokens >= 500)
    ) {
      offloadedSections.push(sec);
    } else if (sec.isProtectedCore) {
      // Never mutate or trim protected core sections.
      keptBlocks.push(sec.text.trim());
    } else {
      keptBlocks.push(dedupeProseLinesPreservingCode(sec.text.trim()));
    }
  }

  const docsIndexRel = "docs/INDEX.md";
  const docsArchiveRel = "docs/context-archive.md";
  const pointerBlock =
    offloadedSections.length > 0
      ? [
          "## On-Demand Context (`@docs/` / `.claude/rules/`)",
          ...offloadedSections.map(
            (s) =>
              `- **${s.heading}** (${s.tokens.toLocaleString()}t archived) → \`@docs/context-archive.md#${toSlug(s.heading)}\``,
          ),
        ].join("\n")
      : "";

  const combinedSlim = [...keptBlocks, pointerBlock]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  const slimContent = `${combinedSlim}\n`;
  const afterTokens = estimateTokens(slimContent);

  const modifiedFiles = [];
  const createdFiles = [];

  const backupDir = withSnapshot(absRoot, "legacy_apply", (snap) => {
    const write = (rel, text) =>
      (snap.write(rel, text) ? modifiedFiles : createdFiles).push(rel);

    // Archive before slimming, so the text is never missing from both places.
    if (offloadedSections.length > 0) {
      const existingArchive = readIfExists(absRoot, docsArchiveRel);
      write(
        docsArchiveRel,
        `${[
          existingArchive.trimEnd() ||
            `# Context Archive (offloaded from ${primaryRel})`,
          ...offloadedSections.map((s) => s.text.trim()),
        ].join("\n\n")}\n`,
      );
      write(
        docsIndexRel,
        mergeArchiveIndex(
          readIfExists(absRoot, docsIndexRel),
          offloadedSections.map(
            (s) =>
              `| \`${primaryRel}\` → \`docs/context-archive.md\` | ${s.heading} | ${s.tokens.toLocaleString()} |`,
          ),
        ),
      );
    }
    write(primaryRel, matchEol(originalContent, slimContent));

    for (const [name, obj] of Object.entries(scanResult?.mcpProfiles ?? {})) {
      write(
        path.join(".claude", "mcp-profiles", name),
        `${JSON.stringify(obj, null, 2)}\n`,
      );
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
  };
}

/**
 * Restores the most recent .leakmeter-backup (or legacy .contextdiet-backup) snapshot cleanly,
 * removing newly created helper files and restoring originals byte-for-byte.
 */
export function undoLastDiet(targetDir = ".") {
  const absRoot = fs.realpathSync(path.resolve(targetDir));
  const candidates = [];

  for (const rootName of [BACKUP_ROOT, LEGACY_BACKUP_ROOT]) {
    const rootAbs = assertInsideRoot(absRoot, path.join(absRoot, rootName));
    if (!fs.existsSync(rootAbs)) continue;
    const stamps = fs
      .readdirSync(rootAbs, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ rootName, rootAbs, stamp: d.name }));
    candidates.push(...stamps);
  }

  candidates.sort((a, b) => a.stamp.localeCompare(b.stamp));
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
    return { snapshot, restoredFiles: [], removedFiles: [] };
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  // Refuse before touching anything if a file was edited after apply: restoring would erase that work.
  const created = new Set(manifest.createdFiles ?? []);
  const changed = Object.entries(manifest.afterHashes ?? {})
    .filter(([rel, written]) => {
      const now = fileHash(assertInsideRoot(absRoot, path.join(absRoot, rel)));
      if (now === null) return !created.has(rel);
      // Still (or again) the original: an interrupted apply or undo.
      return ![].concat(written).includes(now) && now !== fileHash(path.join(filesDir, rel));
    })
    .map(([rel]) => rel);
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
      writeFileAtomic(dest, fs.readFileSync(src), fs.statSync(src).mode & 0o777);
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
  return { snapshot, restoredFiles, removedFiles };
}

function dropEmptyBackupRoot(dir) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).every((n) => n === ".gitignore")) {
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
    fs.mkdirSync(rootAbs, { recursive: true });
    if (!fs.existsSync(ignorePath)) fs.writeFileSync(ignorePath, "*\n", "utf8");
    fs.mkdirSync(backupFilesDir, { recursive: true });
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

/** A killed process can leave its temp file next to the target. */
export function removeStaleTmp(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(path.basename(file) + TMP_MARK)) {
      fs.rmSync(path.join(dir, name), { force: true });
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
  const allMatches = findVolatileCacheBreakerLines(originalContent, 35);
  const volatileMatches = includeLowImpact
    ? allMatches
    : allMatches.filter((m) => m.impact === "high");
  const skippedLowImpactCount = allMatches.length - volatileMatches.length;

  if (volatileMatches.length === 0) {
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
  const newline = originalContent.includes("\r\n") ? "\r\n" : "\n";
  const allLines = originalContent.split(/\r?\n/);
  const keptLines = [];
  const movedLines = [];

  for (let i = 0; i < allLines.length; i++) {
    if (movedSet.has(i + 1)) {
      movedLines.push(allLines[i]);
    } else {
      keptLines.push(allLines[i]);
    }
  }

  const archiveRel = "docs/volatile-metadata.md";
  const backupRelDir = withSnapshot(absRoot, "volatile_header_fix", (snap) => {
    const header =
      readIfExists(absRoot, archiveRel).trimEnd() ||
      `# Volatile Metadata (moved from ${primaryRel})`;
    snap.write(archiveRel, `${header}\n\n${movedLines.join("\n")}\n`);
    snap.write(primaryRel, keptLines.join(newline));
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
