import fs from "node:fs";
import path from "node:path";
import {
  estimateTokens,
  findVolatileCacheBreakerLines,
  parseSections,
} from "./scanner.mjs";

const BACKUP_ROOT = ".leakmeter-backup";
// Keep reading legacy backup directories created before the rename from contextdiet.
const LEGACY_BACKUP_ROOT = ".contextdiet-backup";

function assertInsideRoot(absRoot, candidatePath) {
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

function toSlug(input) {
  return (
    String(input || "section")
      .toLowerCase()
      .replace(/[^a-z0-9가-힣\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40) || "section"
  );
}

function splitMarkdownSectionsWithText(content, fileName) {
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
function dedupeProseLinesPreservingCode(text) {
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

function backupFile(absRoot, relPath, backupFilesDir, manifest) {
  const absFile = assertInsideRoot(absRoot, path.join(absRoot, relPath));
  if (fs.existsSync(absFile)) {
    const dest = path.join(backupFilesDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(absFile, dest);
    manifest.backedUpFiles.push(relPath);
  } else {
    manifest.createdFiles.push(relPath);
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

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupRelDir = path.join(BACKUP_ROOT, stamp);
  const backupAbsDir = assertInsideRoot(
    absRoot,
    path.join(absRoot, backupRelDir),
  );
  const backupFilesDir = path.join(backupAbsDir, "files");
  fs.mkdirSync(backupFilesDir, { recursive: true });

  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    backedUpFiles: [],
    createdFiles: [],
  };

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
  const archiveAbsPre =
    offloadedSections.length > 0
      ? assertInsideRoot(absRoot, path.join(absRoot, docsArchiveRel))
      : null;
  const indexAbsPre =
    offloadedSections.length > 0
      ? assertInsideRoot(absRoot, path.join(absRoot, docsIndexRel))
      : null;
  if (scanResult?.mcpProfiles && Object.keys(scanResult.mcpProfiles).length > 0) {
    for (const profileName of Object.keys(scanResult.mcpProfiles)) {
      assertInsideRoot(
        absRoot,
        path.join(absRoot, ".claude", "mcp-profiles", profileName),
      );
    }
  }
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

  backupFile(absRoot, primaryRel, backupFilesDir, manifest);
  fs.writeFileSync(primaryAbs, slimContent, "utf8");
  modifiedFiles.push(primaryRel);

  if (offloadedSections.length > 0) {
    const archiveAbs = archiveAbsPre ?? assertInsideRoot(
      absRoot,
      path.join(absRoot, docsArchiveRel),
    );
    const indexAbs = indexAbsPre ?? assertInsideRoot(absRoot, path.join(absRoot, docsIndexRel));

    const archiveExisted = fs.existsSync(archiveAbs);
    const indexExisted = fs.existsSync(indexAbs);
    backupFile(absRoot, docsArchiveRel, backupFilesDir, manifest);
    backupFile(absRoot, docsIndexRel, backupFilesDir, manifest);

    fs.mkdirSync(path.dirname(archiveAbs), { recursive: true });
    fs.writeFileSync(
      archiveAbs,
      [
        `# Context Archive (offloaded from ${primaryRel})`,
        "",
        ...offloadedSections.map((s) => s.text.trim()),
        "",
      ].join("\n\n"),
      "utf8",
    );
    (archiveExisted ? modifiedFiles : createdFiles).push(docsArchiveRel);

    fs.writeFileSync(
      indexAbs,
      [
        "# docs/INDEX.md — On-Demand Context Map",
        "",
        "| File | Original Section | Tokens |",
        "|---|---|---:|",
        ...offloadedSections.map(
          (s) =>
            `| \`docs/context-archive.md\` | ${s.heading} | ${s.tokens.toLocaleString()} |`,
        ),
        "",
      ].join("\n"),
      "utf8",
    );
    (indexExisted ? modifiedFiles : createdFiles).push(docsIndexRel);
  }

  if (scanResult?.mcpProfiles && Object.keys(scanResult.mcpProfiles).length > 0) {
    for (const [profileName, obj] of Object.entries(scanResult.mcpProfiles)) {
      const rel = path.join(".claude", "mcp-profiles", profileName);
      const abs = assertInsideRoot(absRoot, path.join(absRoot, rel));
      const existed = fs.existsSync(abs);
      backupFile(absRoot, rel, backupFilesDir, manifest);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
      (existed ? modifiedFiles : createdFiles).push(rel);
    }
  }

  fs.writeFileSync(
    path.join(backupAbsDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  return {
    backupDir: backupRelDir,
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
    throw new Error(
      `No ${BACKUP_ROOT} (or legacy ${LEGACY_BACKUP_ROOT}) snapshots found in target directory.`,
    );
  }

  const { rootName: activeRootName, rootAbs: backupRootAbs, stamp: latestStamp } = latest;

  const snapAbs = path.join(backupRootAbs, latestStamp);
  const manifestPath = path.join(snapAbs, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const filesDir = path.join(snapAbs, "files");

  const restoredFiles = [];
  const removedFiles = [];

  for (const rel of manifest.backedUpFiles ?? []) {
    const src = path.join(filesDir, rel);
    const dest = assertInsideRoot(absRoot, path.join(absRoot, rel));
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      restoredFiles.push(rel);
    }
  }

  for (const rel of manifest.createdFiles ?? []) {
    const dest = assertInsideRoot(absRoot, path.join(absRoot, rel));
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
      removedFiles.push(rel);
    }
  }

  fs.rmSync(snapAbs, { recursive: true, force: true });
  const remaining = fs.readdirSync(backupRootAbs);
  if (remaining.length === 0) {
    fs.rmSync(backupRootAbs, { recursive: true, force: true });
  }

  return {
    snapshot: path.join(activeRootName, latestStamp),
    restoredFiles,
    removedFiles,
  };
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
  fs.mkdirSync(backupFilesDir, { recursive: true });
  return { backupRelDir, backupAbsDir, backupFilesDir };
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
  // Validate archive destination BEFORE creating backup/modifying primary file.
  const archiveAbs = assertInsideRoot(absRoot, path.join(absRoot, archiveRel));

  const { backupRelDir, backupAbsDir, backupFilesDir } =
    createBackupSnapshotDir(absRoot);
  const manifest = {
    version: 1,
    kind: "volatile_header_fix",
    createdAt: new Date().toISOString(),
    backedUpFiles: [],
    createdFiles: [],
  };

  backupFile(absRoot, primaryRel, backupFilesDir, manifest);
  backupFile(absRoot, archiveRel, backupFilesDir, manifest);

  fs.writeFileSync(primaryAbs, keptLines.join(newline), "utf8");

  fs.mkdirSync(path.dirname(archiveAbs), { recursive: true });
  const header = fs.existsSync(archiveAbs)
    ? `${fs.readFileSync(archiveAbs, "utf8").trimEnd()}\n\n`
    : `# Volatile Metadata (moved from ${primaryRel})\n\n`;
  fs.writeFileSync(
    archiveAbs,
    `${header}${movedLines.join("\n")}\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(backupAbsDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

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
