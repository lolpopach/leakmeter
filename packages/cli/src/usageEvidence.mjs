import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./applyDiet.mjs";
import { mcpKeyMatchesUsage } from "./skills.mjs";

/**
 * When something was last used, so nobody has to take "unused" on trust.
 * Skills: Claude Code's own record (`skillUsage` in ~/.claude.json), which outlives its 30 days of logs.
 * MCP servers: Claude Code keeps no such record, so Leakmeter remembers the dates it saw in the logs.
 */
const DAY_MS = 86_400_000;
export const LONG_UNUSED_DAYS = 90;
const LOG_DAYS = 30;

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const isDate = (v, nowMs) => Number.isFinite(v) && v > 0 && v <= nowMs + DAY_MS;
const daysSince = (ms, nowMs) => Math.max(0, Math.floor((nowMs - ms) / DAY_MS));
const span = (days, lang) => {
  const months = Math.floor(days / 30.44);
  if (lang === "ko") return days >= 60 ? `${months}개월` : `${days}일`;
  return days >= 60 ? `${months} months` : `${days} ${days === 1 ? "day" : "days"}`;
};

/** Names and dates only. `since` is the oldest date in the record: it proves the record goes back that far. */
export function readSkillRecord(homeDir, nowMs = Date.now()) {
  const raw = readJson(path.join(homeDir, ".claude.json"))?.skillUsage;
  const uses = Object.entries(raw && typeof raw === "object" ? raw : {})
    .filter(([, v]) => isDate(v?.lastUsedAt, nowMs))
    .map(([name, v]) => ({ name: name.toLowerCase(), lastMs: v.lastUsedAt, count: Number(v.usageCount) || 1 }));
  return { uses, since: uses.length > 0 ? Math.min(...uses.map((u) => u.lastMs)) : null };
}

/** `idleDays` is null when only the logs can tell. */
export function skillEvidence(skill, record, { nowMs = Date.now(), logDays = LOG_DAYS } = {}) {
  const names = [skill.name, skill.dirName].map((n) => String(n ?? "").toLowerCase());
  // A plugin's skill of the same name counts too: better to keep one skill too many.
  const hits = record.uses.filter((u) => names.some((n) => u.name === n || u.name.endsWith(`:${n}`)));
  if (hits.length > 0) {
    const idleDays = daysSince(Math.max(...hits.map((h) => h.lastMs)), nowMs);
    const count = hits.reduce((n, h) => n + h.count, 0);
    return {
      idleDays,
      en: `last used ${span(idleDays, "en")} ago (${count} ${count === 1 ? "use" : "uses"} in total)`,
      ko: `마지막 사용 ${span(idleDays, "ko")} 전 (모두 ${count}번)`,
    };
  }
  if (record.since === null) {
    return { idleDays: null, en: `0 uses in ${logDays} days of logs`, ko: `최근 ${logDays}일 기록에서 0번 사용` };
  }
  const added = skill.addedMs > 0 ? skill.addedMs : nowMs;
  const idleDays = daysSince(Math.max(added, record.since), nowMs);
  return added >= record.since
    ? { idleDays, en: `never used since it was installed ${span(idleDays, "en")} ago`, ko: `설치하고 ${span(idleDays, "ko")} 동안 한 번도 안 씀` }
    : { idleDays, en: `not used in at least ${span(idleDays, "en")}`, ko: `적어도 ${span(idleDays, "ko")} 동안 안 씀` };
}

/** A skill may be offered for moving after months without use, or when no record exists to ask. */
export const isLongUnused = (evidence) => evidence.idleDays === null || evidence.idleDays >= LONG_UNUSED_DAYS;

/** Adds what the logs show now to what earlier runs saw. Returns the dates per server; `file` null keeps nothing. */
export function updateMcpRecord({ file, serverNames, history, homeDir, nowMs = Date.now(), save = true }) {
  const kept = readJson(path.join(homeDir, ".claude", "settings.json"))?.cleanupPeriodDays;
  const logDays = Math.min(LOG_DAYS, Number.isFinite(kept) && kept >= 0 ? kept : LOG_DAYS);
  const old = file ? readJson(file) : null;
  const known = old?.v === 1 && isDate(old.since, nowMs) && isDate(old.seenUntil, nowMs) && old.servers && typeof old.servers === "object";
  // Claude Code deletes old logs. After a longer pause between runs there is a hole nobody can vouch for.
  const unbroken = known && nowMs - old.seenUntil < logDays * DAY_MS;
  const firstLog = Math.max(nowMs - logDays * DAY_MS, history.earliestLogMs ?? nowMs);
  const since = unbroken ? old.since : firstLog;
  const servers = { ...(known ? old.servers : {}) };
  for (const name of serverNames) {
    const prev = known && Object.hasOwn(servers, name) ? servers[name] : null;
    const seen = Object.entries(history.mcpServerLastMs ?? {})
      .filter(([key]) => mcpKeyMatchesUsage(name, { [key]: 1 }) > 0)
      .map(([, ms]) => ms);
    const last = Math.max(0, ...seen, isDate(prev?.last, nowMs) ? prev.last : 0);
    // Not here on an earlier run: it was just added.
    const first = isDate(prev?.first, nowMs) ? prev.first : known ? nowMs : firstLog;
    servers[name] = { first, last };
  }
  if (save && file && serverNames.length > 0) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileAtomic(file, `${JSON.stringify({ v: 1, since, seenUntil: nowMs, servers })}\n`, 0o600);
    } catch {
      // A read-only cache folder only means the dates are not remembered.
    }
  }
  return { since, servers };
}

export function mcpEvidence(name, record, nowMs = Date.now()) {
  const { first, last } = record.servers[name];
  if (last > 0) {
    const idleDays = daysSince(last, nowMs);
    return { idleDays, en: `last called ${span(idleDays, "en")} ago`, ko: `마지막 호출 ${span(idleDays, "ko")} 전` };
  }
  const idleDays = daysSince(Math.max(first, record.since), nowMs);
  return { idleDays, en: `0 calls in ${span(idleDays, "en")}`, ko: `${span(idleDays, "ko")} 동안 호출 0번` };
}
