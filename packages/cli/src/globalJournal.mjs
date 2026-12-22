import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileHash, removeStaleTmp, withLock, writeFileAtomic } from "./applyDiet.mjs";

const GLOBAL_BACKUP_DIRNAME = ".leakmeter-global-backups";
export const DISABLED_SKILLS_DIRNAME = "skills.disabled";

/**
 * Runs `fn(journal)` with every change under the home folder recorded BEFORE it happens, so
 * `undoGlobalFixes` works even after a kill or power loss. If `fn` throws, it is rolled back.
 */
export function withGlobalJournal(homeDir, fn) {
  return withLock(path.join(homeDir, ".claude"), () => runInJournal(homeDir, fn));
}

function runInJournal(homeDir, fn) {
  const backupDir = path.join(homeDir, ".claude", GLOBAL_BACKUP_DIRNAME);
  const createdDirs = missingDirs(backupDir);
  try {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    // Backups may hold tokens: keep them out of a dotfiles repository.
    const ignorePath = path.join(backupDir, ".gitignore");
    if (!fs.existsSync(ignorePath)) writeFileAtomic(ignorePath, "*\n");
  } catch (err) {
    if (fs.existsSync(backupDir)) globalRecords(backupDir); // drops the folder when it is empty
    throw err;
  }
  const baseStamp = new Date().toISOString().replace(/[:.]/g, "-");
  let stamp;
  for (let n = 1; ; n++) {
    const cand = `${baseStamp}-${String(n).padStart(4, "0")}`;
    if (!fs.existsSync(path.join(backupDir, `${cand}.json`))) {
      stamp = cand;
      break;
    }
  }
  const recordPath = path.join(backupDir, `${stamp}.json`);
  const record = {
    version: 2,
    createdAt: new Date().toISOString(),
    backups: [], // { target, backupPath, tag, beforeHash, beforeMode, afterHash }
    createdFiles: [],
    createdTags: {},
    createdHashes: {},
    createdDirs: createdDirs.filter((d) => d !== backupDir),
    movedDirs: [], // { from, to }
    actionsApplied: [],
  };
  const save = () => writeJsonAtomic(recordPath, record, 0o600);
  const planDirs = (dir) => record.createdDirs.push(...missingDirs(dir));

  const journal = {
    record,
    recordPath,
    writeFile(target, tag, text, mode, before = null) {
      const hash = crypto.createHash("sha256").update(text).digest("hex");
      if (fs.existsSync(target)) {
        const original = before ?? fs.readFileSync(target);
        const beforeMode = fs.statSync(target).mode & 0o777;
        if (original.equals(Buffer.from(text)) && (mode ?? beforeMode) === beforeMode) return;
        const backupPath = path.join(backupDir, `${stamp}-${tag}.leakmeter-backup-copy`);
        const beforeHash = crypto.createHash("sha256").update(original).digest("hex");
        record.backups.push({ target, backupPath, tag, beforeHash, beforeMode, afterHash: hash });
        save(); // before the copy, which may hold a token: undo must know to delete it
        fs.writeFileSync(backupPath, original, { mode: 0o600, flush: true });
        if (fileHash(target) !== beforeHash) {
          record.backups.pop();
          fs.rmSync(backupPath, { force: true });
          if (
            record.backups.length === 0 &&
            record.createdFiles.length === 0 &&
            record.movedDirs.length === 0
          ) {
            fs.rmSync(recordPath, { force: true });
          } else {
            save();
          }
          throw new Error(`${target} was changed by another program meanwhile. Run the command again.`);
        }
      } else {
        planDirs(path.dirname(target));
        record.createdFiles.push(target);
        record.createdTags[target] = tag;
        record.createdHashes[target] = hash;
        save();
        fs.mkdirSync(path.dirname(target), { recursive: true });
      }
      writeFileAtomic(target, text, mode ?? (fs.existsSync(target) ? undefined : 0o600));
    },
    /** Changes a JSON settings file from one consistent read of it. */
    editJson(target, tag, mutate, mode) {
      const before = fs.existsSync(target) ? fs.readFileSync(target) : null;
      const obj = before ? parseSettings(before.toString("utf8"), target) : {};
      mutate(obj);
      journal.writeFile(target, tag, `${JSON.stringify(obj, null, 2)}\n`, mode, before);
    },
    moveDir(from, to) {
      planDirs(path.dirname(to));
      record.movedDirs.push({ from, to });
      save();
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    },
  };

  try {
    const result = fn(journal);
    if (fs.existsSync(recordPath)) save();
    globalRecords(backupDir);
    return result;
  } catch (err) {
    if (fs.existsSync(recordPath)) undoLastRecord(homeDir);
    else if (fs.existsSync(backupDir)) globalRecords(backupDir);
    throw err;
  }
}

/** Folders on the way to `dir` that do not exist yet, outermost first. */
function missingDirs(dir) {
  const out = [];
  for (let d = dir; !fs.existsSync(d); d = path.dirname(d)) out.unshift(d);
  return out;
}

function writeJsonAtomic(file, obj, mode) {
  writeFileAtomic(file, `${JSON.stringify(obj, null, 2)}\n`, mode);
}

export function forEachMcpMap(obj, fn) {
  fn(obj?.mcpServers, null);
  if (obj?.projects && typeof obj.projects === "object") {
    for (const [proj, cfg] of Object.entries(obj.projects))
      fn(cfg?.mcpServers, proj);
  }
}

/** Parses a settings object, refusing what a rewrite would silently change. */
export function parseSettings(text, file) {
  const obj = text.trim()
    ? JSON.parse(text, (_key, value, context) => {
        if (
          typeof value === "number" &&
          (!Number.isFinite(value) ||
            (/^-?\d+(?:\.0+)?$/.test(context?.source ?? "") && !Number.isSafeInteger(value)))
        ) {
          throw new Error(`${file} holds a number that cannot be rewritten safely.`);
        }
        return value;
      })
    : {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`${file} is not a JSON object.`);
  }
  return obj;
}

export const authHeaderKey = (headers) =>
  Object.keys(headers ?? {}).find((k) => k.toLowerCase() === "authorization");

/** Takes back only leakmeter's own keys, so edits made after apply survive. */
function revertOwnKeys(tag, cur, before, record) {
  if (tag === "settings") {
    // Records before 0.2.5 only ever wrote the TTL.
    for (const [key, written] of Object.entries(record.settingsWritten ?? { subagentPromptCacheTtl: "1h" })) {
      if (cur[key] !== written) continue; // the user chose another value since
      if (before[key] === undefined) delete cur[key];
      else cur[key] = before[key];
    }
  } else if (tag === "statusline") {
    if (cur.statusLine?.command !== record.statusLineCommand) return cur;
    if (before.statusLine === undefined) delete cur.statusLine;
    else cur.statusLine = before.statusLine;
  } else if (tag === "claude-json") {
    const beforeMaps = new Map();
    forEachMcpMap(before, (map, proj) => beforeMaps.set(proj, map));
    forEachMcpMap(cur, (map, proj) => {
      for (const [name, cfg] of Object.entries(map ?? {})) {
        if (!cfg || cfg.headersHelper !== record.helperScriptPath) continue;
        const old = beforeMaps.get(proj)?.[name];
        const key = authHeaderKey(old?.headers);
        if (!key || old.headersHelper) continue; // not converted by this run
        delete cfg.headersHelper;
        if (!authHeaderKey(cfg.headers)) cfg.headers = { ...cfg.headers, [key]: old.headers[key] };
      }
    });
  }
  return cur;
}

const REVERTIBLE_TAGS = new Set(["settings", "statusline", "claude-json"]);

const RECORD_STAMP_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?\.json$/;
const BACKUP_STAMP_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?)-/;

function compareRecordNames(a, b) {
  const ma = a.match(RECORD_STAMP_RE);
  const mb = b.match(RECORD_STAMP_RE);
  if (ma && mb) {
    const cmp = ma[1].localeCompare(mb[1]);
    if (cmp !== 0) return cmp;
    return Number(ma[2] ?? 0) - Number(mb[2] ?? 0);
  }
  return a.localeCompare(b);
}

/** Undo records, oldest first. Also clears what an interrupted run left in the folder. */
function globalRecords(backupDir) {
  const names = fs.readdirSync(backupDir);
  const records = names.filter((f) => /^\d{4}-.*\.json$/.test(f)).sort(compareRecordNames);
  const recordStamps = new Set(records.map((r) => r.slice(0, -5)));
  // A copy without a matching record belongs to a finished undo and may hold a token.
  const isOrphan = (f) => {
    if (!f.endsWith(".leakmeter-backup-copy")) return false;
    const stamp = f.match(BACKUP_STAMP_RE)?.[1];
    return !stamp || !recordStamps.has(stamp);
  };
  for (const f of names.filter((f) => f.includes(".json.leakmeter-tmp-") || isOrphan(f))) {
    fs.rmSync(path.join(backupDir, f), { force: true });
  }
  if (fs.readdirSync(backupDir).every((f) => f.startsWith(".gitignore"))) {
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
  return records;
}

export function undoGlobalFixes(homeDir = os.homedir()) {
  return withLock(path.join(homeDir, ".claude"), () => undoLastRecord(homeDir));
}

function undoLastRecord(homeDir) {
  const backupDir = path.join(homeDir, ".claude", GLOBAL_BACKUP_DIRNAME);
  if (!fs.existsSync(backupDir)) {
    throw new Error(`No global backup snapshots found in ${backupDir}`);
  }
  const files = globalRecords(backupDir);
  const latest = files.pop();
  if (!latest) {
    throw new Error(`No global backup snapshots found in ${backupDir}`);
  }
  const recordPath = path.join(backupDir, latest);
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const restoredFiles = [];
  const removedFiles = [];

  // Work out every result first. Nothing is touched unless all of it can be undone.
  const problems = [];
  const writes = []; // { target, data, mode }
  const deletes = [];
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);
  const revert = (tag, target, before) => {
    try {
      const cur = parseSettings(fs.readFileSync(target, "utf8"), target);
      const was = before ? parseSettings(before.toString("utf8"), target) : {};
      const text = JSON.stringify(cur);
      const next = revertOwnKeys(tag, cur, was, record);
      if (JSON.stringify(next) !== text) {
        writes.push({ target, data: `${JSON.stringify(next, null, 2)}\n` });
      }
    } catch (err) {
      problems.push(`${target} cannot be read as settings (${err.message})`);
    }
  };
  for (const b of record.backups ?? []) {
    const now = fileHash(b.target);
    const copy = read(b.backupPath);
    const copyIsWhole = copy && (b.beforeHash === undefined || fileHash(b.backupPath) === b.beforeHash);
    // Interrupted before the write: target still matches original hash.
    if (b.beforeHash !== undefined && now === b.beforeHash) continue;
    if (!copyIsWhole) problems.push(`backup copy of ${b.target} is missing or damaged`);
    else if (now === b.afterHash) writes.push({ target: b.target, data: copy, mode: b.beforeMode });
    else if (now === null || !REVERTIBLE_TAGS.has(b.tag)) problems.push(`${b.target} changed after apply (backup: ${b.backupPath})`);
    else revert(b.tag, b.target, copy);
  }
  for (const f of record.createdFiles ?? []) {
    const now = fileHash(f);
    const tag = record.createdTags?.[f];
    if (now === null) continue;
    if (now === record.createdHashes?.[f]) deletes.push(f);
    else if (REVERTIBLE_TAGS.has(tag)) revert(tag, f, null);
    else problems.push(`${f} changed after apply`);
  }
  if (problems.length === 0 && deletes.includes(record.helperScriptPath)) {
    const file = path.join(homeDir, ".claude.json");
    const planned = writes.find((w) => w.target === file)?.data ?? read(file);
    const users = [];
    if (planned) {
      try {
        forEachMcpMap(parseSettings(String(planned), file), (map) => {
          for (const [name, cfg] of Object.entries(map ?? {})) {
            if (cfg?.headersHelper === record.helperScriptPath) users.push(name);
          }
        });
      } catch (err) {
        problems.push(`${file} cannot be read as settings (${err.message})`);
      }
    }
    if (users.length > 0) {
      problems.push(`MCP server ${users.join(", ")} was added or renamed since and still uses ${record.helperScriptPath}`);
    }
  }
  for (const m of record.movedDirs ?? []) {
    if (fs.existsSync(m.from) && fs.existsSync(m.to)) problems.push(`${m.from} exists again (the old one is in ${m.to})`);
  }
  if (problems.length > 0) {
    throw new Error(`Not undone, nothing was changed: ${problems.join("; ")}. The backups are kept.`);
  }

  for (const f of [...(record.backups ?? []).map((b) => b.target), ...(record.createdFiles ?? [])]) removeStaleTmp(f);
  for (const { target, data, mode } of writes) {
    writeFileAtomic(target, data, mode);
    restoredFiles.push(target);
  }
  for (const f of deletes) {
    fs.unlinkSync(f);
    removedFiles.push(f);
  }
  for (const m of [...(record.movedDirs ?? [])].reverse()) {
    if (m?.to && fs.existsSync(m.to) && !fs.existsSync(m.from)) {
      fs.mkdirSync(path.dirname(m.from), { recursive: true });
      fs.renameSync(m.to, m.from);
      restoredFiles.push(m.from);
      const p = path.dirname(m.to);
      if (
        path.basename(p) === DISABLED_SKILLS_DIRNAME &&
        fs.existsSync(p) &&
        fs.readdirSync(p).length === 0
      ) {
        fs.rmdirSync(p);
      }
    }
  }
  const dropCreatedDirs = () => {
    for (const d of [...(record.createdDirs ?? [])].reverse()) {
      if (fs.existsSync(d) && fs.readdirSync(d).length === 0) fs.rmdirSync(d);
    }
  };
  dropCreatedDirs();
  fs.unlinkSync(recordPath);
  // Last: until the record is gone, an interrupted undo can run again.
  for (const b of record.backups ?? []) fs.rmSync(b.backupPath, { force: true });
  const remaining = globalRecords(backupDir).length;
  dropCreatedDirs(); // ~/.claude itself, when apply created it for the record
  return {
    snapshot: latest,
    restoredFiles,
    removedFiles,
    remaining,
  };
}
