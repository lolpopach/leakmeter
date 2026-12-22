import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSettings } from "./globalJournal.mjs";
import { CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, computeTurnActualCostUsd, resolveModelRate, resolveProviderBillingProfile } from "./pricing.mjs";
import { mcpRecordFile, readClaudeHistory, readOtherAgentTurns } from "./sessionAudit.mjs";
import { writeFileAtomic } from "./applyDiet.mjs";
import { mcpEvidence, updateMcpRecord } from "./usageEvidence.mjs";

const DAYS = 30;
const MIN_REQUESTS = 100;
const MIN_SAVED_PCT = 2;
const HOUR_MS = 3_600_000;
const SUMMARY_TOKENS = 5_000; // output of one compaction
const REWORK_TOKENS = 20_000; // files read again because the summary lost them
const MIN_IDLE_TOKENS = 120_000; // compacting a shorter conversation is not worth it
const CHEAPER_MODEL = "claude-sonnet-5-6";
const WINDOWS = [300_000, 200_000]; // gentlest first
const WINDOW_MARGIN_PCT = 5; // a smaller window must save this much more to be suggested

const hiddenPath = (homeDir) => path.join(homeDir, ".config", "leakmeter", "hidden-advice.json");

/** Advice the user does not want. A missing or broken file hides nothing. */
export function readHidden(homeDir = os.homedir()) {
  try {
    const list = JSON.parse(fs.readFileSync(hiddenPath(homeDir), "utf8"));
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Adds "model,advisor" to the hidden advice; "none" shows everything again. */
export function hideAdvice(names, homeDir = os.homedir()) {
  const list = names === "none" ? [] : [...new Set([...readHidden(homeDir), ...names.split(",")])];
  fs.mkdirSync(path.dirname(hiddenPath(homeDir)), { recursive: true });
  writeFileAtomic(hiddenPath(homeDir), `${JSON.stringify(list)}\n`);
}

const contextOf = (t) => t.uncachedInput + t.cacheRead + t.cacheWrite;
export const AGENTS = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const agentOf = (t) => t.agent ?? "claude";
const isAnthropic = (t) => (t.provider ?? "anthropic") === "anthropic";

/** Price of writing to the cache, relative to normal input. */
function writeMultOf(t) {
  if (isAnthropic(t)) return t.eph1h > t.eph5m ? CACHE_WRITE_1H_MULT : CACHE_WRITE_5M_MULT;
  return resolveProviderBillingProfile(t.provider, t.model, { nowMs: t.ts }).defaultWriteMult ?? 1;
}

function costUsd(t, model = t.model) {
  if (!isAnthropic(t)) {
    const rate = resolveModelRate(model, contextOf(t));
    const input = t.uncachedInput + t.cacheRead * rate.cacheReadMult + t.cacheWrite * writeMultOf(t);
    return (input * rate.inputPerM + t.output * rate.outputPerM) / 1e6;
  }
  return computeTurnActualCostUsd(
    {
      inputTokens: t.uncachedInput,
      cacheReadTokens: t.cacheRead,
      cacheCreationTokens: t.cacheWrite,
      eph5m: t.eph5m,
      eph1h: t.eph1h,
      outputTokens: t.output,
    },
    resolveModelRate(model, contextOf(t)),
  );
}

const median = (xs) => (xs.length === 0 ? null : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]);
const sum = (xs, fn) => xs.reduce((n, x) => n + fn(x), 0);

/** The same request with `off` fewer tokens of history. */
function shrink(t, off) {
  if (off <= 0) return t;
  // Agents that do not log cache writes rebuild an expired history as plain input.
  if (t.cacheWrite === 0 && t.cacheRead < contextOf(t) / 2) {
    return { ...t, uncachedInput: Math.max(0, t.uncachedInput - off), cacheRead: Math.max(0, t.cacheRead - Math.max(0, off - t.uncachedInput)) };
  }
  const fromRead = t.cacheRead >= contextOf(t) / 2; // warm: history is in the cached part
  const cacheRead = Math.max(0, t.cacheRead - (fromRead ? off : Math.max(0, off - t.cacheWrite)));
  const cacheWrite = Math.max(0, t.cacheWrite - (fromRead ? Math.max(0, off - t.cacheRead) : off));
  const share = t.cacheWrite > 0 ? cacheWrite / t.cacheWrite : 0;
  const uncachedInput = Math.max(0, t.uncachedInput - Math.max(0, off - (t.cacheRead + t.cacheWrite - cacheRead - cacheWrite)));
  return { ...t, uncachedInput, cacheRead, cacheWrite, eph5m: t.eph5m * share, eph1h: t.eph1h * share };
}

/**
 * Replays the real requests with one habit changed and returns what they would have cost.
 * With no option it returns the real cost.
 */
export function replay(history, { window = 0, compactBeforeBreaks = false, clearOnReturn = false, startupCut = 0 } = {}) {
  const { afterCompact, afterCompactWrite, freshStart } = history;
  let usd = history.subagentUsd;
  for (const chain of history.chains) {
    let off = startupCut;
    let prev = null;
    for (const t of chain) {
      if (t.compactedBefore) off = startupCut; // the real history was cut here
      const context = contextOf(t);
      const expired =
        prev !== null &&
        !t.compactedBefore &&
        t.ts - prev.ts > HOUR_MS &&
        t.cacheRead < contextOf(prev) / 2 &&
        t.cacheWrite + t.uncachedInput > 5_000;
      const rate = resolveModelRate(t.model, context);
      const writeMult = writeMultOf(t);
      const compact = (writeTokens) => {
        const sim = context - off;
        off += sim - afterCompact;
        usd +=
          (sim * rate.inputPerM * rate.cacheReadMult +
            SUMMARY_TOKENS * rate.outputPerM +
            (writeTokens + REWORK_TOKENS) * rate.inputPerM * writeMult) /
          1e6;
      };
      if (expired && compactBeforeBreaks && context - off > Math.max(MIN_IDLE_TOKENS, afterCompact + 10_000)) compact(0);
      else if (expired && clearOnReturn && context - off > freshStart + 10_000) off += context - off - freshStart;
      if (window > afterCompact && context - off > window) compact(expired ? 0 : afterCompactWrite);
      off = Math.max(0, Math.min(off, context - 1_000));
      usd += costUsd(shrink(t, off));
      prev = t;
    }
  }
  return usd;
}

/**
 * Codex and OpenCode mark compactions differently in each version, so go by size: the conversation
 * fell to under 60% and stayed there (one small side request does not count).
 */
const shrankAt = (chain, i) => {
  const before = contextOf(chain[i - 1]);
  return before > 50_000 && [chain[i], chain[i + 1] ?? chain[i]].every((t) => contextOf(t) < before * 0.6);
};

/** Groups one agent's requests into conversations and learns this reader's own typical sizes. */
export function prepareHistory({ turns, advisorCalls = [], compactions = [] }) {
  const main = turns.filter((t) => !t.isSidechain && t.ts > 0);
  const bySession = Map.groupBy(main, (t) => t.sessionId);
  const cuts = Map.groupBy(compactions, (c) => c.sessionId);
  const chains = [];
  const firstRequests = [];
  const compacted = [];
  for (const [id, list] of bySession) {
    const chain = list.sort((a, b) => a.ts - b.ts);
    const cutTimes = (cuts.get(id) ?? []).map((c) => c.ts);
    chains.push(
      chain.map((t, i) => {
        const compactedBefore =
          i > 0 &&
          (agentOf(t) === "claude" ? cutTimes.some((ts) => ts > chain[i - 1].ts && ts <= t.ts) : shrankAt(chain, i));
        if (compactedBefore) compacted.push(t);
        return { ...t, compactedBefore };
      }),
    );
    firstRequests.push(contextOf(chain[0]));
  }
  const startup = median(firstRequests) ?? 0;
  const own = compacted.length >= 3;
  const afterCompact = own ? median(compacted.map(contextOf)) : startup + 45_000;
  return {
    chains,
    mainRequests: main.length,
    startupTokens: startup,
    sessions: firstRequests.length,
    freshStart: startup,
    afterCompact,
    afterCompactWrite: own ? median(compacted.map((t) => t.cacheWrite)) : Math.round(afterCompact * 0.66),
    subagentUsd: sum(turns.filter((t) => t.isSidechain || !(t.ts > 0)), (t) => costUsd(t)),
    advisorUsd: sum(advisorCalls, (t) => costUsd(t)),
    advisorCalls: advisorCalls.length,
    turns,
  };
}

/** 200000, "200k" or "0.5M" as tokens; Infinity for anything else ("auto", unset). */
function parseWindow(value) {
  const m = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(String(value ?? "").trim());
  return m ? Number(m[1]) * { "": 1, k: 1e3, m: 1e6 }[m[2].toLowerCase()] : Infinity;
}

/**
 * Whether writing `autoCompactWindow` to the user settings would take effect.
 * `current` is the window already in force (Infinity when Claude Code picks its own).
 * `blocker` names what stops the setting from working: "off", "env", "model" or "unreadable".
 */
export function autoCompactState(homeDir, env = process.env) {
  let s = {};
  try {
    const file = path.join(homeDir, ".claude", "settings.json");
    if (fs.existsSync(file)) s = parseSettings(fs.readFileSync(file, "utf8"), file);
  } catch {
    return { current: Infinity, blocker: "unreadable" }; // not plain JSON: leave it alone
  }
  // Strongest first: each of these wins over the ones below it.
  if (s.autoCompactEnabled === false || env.DISABLE_AUTO_COMPACT || s.env?.DISABLE_AUTO_COMPACT) {
    return { current: Infinity, blocker: "off" };
  }
  const fromEnv = env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || s.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  if (fromEnv) return { current: parseWindow(fromEnv), blocker: "env" };
  const perModel = Object.values(s.modelSettings ?? {}).filter((m) => m?.autoCompactWindow !== undefined);
  // The largest one: a model that still runs long is worth the advice.
  if (perModel.length > 0) return { current: Math.max(...perModel.map((m) => parseWindow(m.autoCompactWindow))), blocker: "model" };
  return { current: parseWindow(s.autoCompactWindow), blocker: null };
}

/** The compaction limit in the Codex config, when there is one. */
function codexWindow(homeDir) {
  try {
    const top = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8").split(/^\s*\[/m)[0];
    return Number(/^\s*model_auto_compact_token_limit\s*=\s*([\d_]+)/m.exec(top)?.[1].replaceAll("_", "")) || Infinity;
  } catch {
    return Infinity;
  }
}

/** Largest savings first. Percentages are of the real cost of all agents at API prices; they overlap. */
export function rankLevers(raw, { unusedMcp = null, hidden = [], autoCompact = { current: Infinity, blocker: null }, codexCurrent = Infinity } = {}) {
  // A cost made up from a guessed price would skew every percentage.
  const priced = raw.turns.filter((t) => isAnthropic(t) || resolveModelRate(t.model, contextOf(t)).verified);
  const byAgent = Map.groupBy(priced, agentOf);
  const all = [...byAgent].map(([agent, turns]) => ({
    agent,
    ...prepareHistory(agent === "claude" ? { ...raw, turns } : { turns }),
  }));
  const used = all.filter((h) => h.mainRequests >= MIN_REQUESTS);
  const claude = all.find((h) => h.agent === "claude");
  const base = {
    days: DAYS,
    requests: sum(used.length > 0 ? used : all, (h) => h.turns.length),
    sessions: claude?.sessions ?? 0,
    startupTokens: claude?.startupTokens ?? 0,
    tooFew: all.filter((h) => !used.includes(h)).map((h) => ({ agent: h.agent, requests: h.mainRequests })),
    unpriced: raw.turns.length - priced.length,
    agents: [],
    levers: [],
  };
  if (used.length === 0) return { ...base, status: "not_enough_data" };

  for (const h of used) {
    h.real = replay(h);
    h.total = h.real + h.advisorUsd;
  }
  const total = sum(used, (h) => h.total);
  const pct = (saved) => (saved / total) * 100;
  const savingOf = (h, options) => pct(h.real - replay(h, options));
  const saving = (options) => sum(used, (h) => savingOf(h, options));

  const turns = used.flatMap((h) => h.turns);
  const advisorUsd = sum(used, (h) => h.advisorUsd);
  const pricey = turns.filter((t) => /opus|fable|mythos/i.test(t.model));
  const cheaper = (t) => Math.max(0, costUsd(t) - costUsd(t, CHEAPER_MODEL));
  const mcpTokens = unusedMcp?.tokens ?? 0;
  const startupCut = (h) => (h.agent === "claude" ? mcpTokens : 0);
  // Every agent has its own setting for this one.
  const windows = used.map((h) => {
    const best = WINDOWS.map((window) => ({ window, savedPct: savingOf(h, { window }) })).reduce((a, b) =>
      b.savedPct > a.savedPct + WINDOW_MARGIN_PCT ? b : a,
    );
    const { current, blocker } =
      h.agent === "claude" ? autoCompact : { current: h.agent === "codex" ? codexCurrent : Infinity, blocker: h.agent };
    // Logs from before the setting was changed would keep suggesting it.
    return { id: "window", agent: h.agent, ...best, savedPct: current <= best.window ? 0 : best.savedPct, blocker };
  });

  const levers = [
    { id: "model", optional: true, savedPct: pct(sum(pricey, cheaper) / 2), models: [...new Set(pricey.map((t) => /opus|fable|mythos/i.exec(t.model)[0].toLowerCase()))].map((m) => m[0].toUpperCase() + m.slice(1)) },
    { id: "breaks", savedPct: saving({ compactBeforeBreaks: true }) },
    ...windows,
    { id: "clear", savedPct: saving({ clearOnReturn: true }) / 2 },
    { id: "mcp", savedPct: mcpTokens > 0 ? sum(used, (h) => savingOf(h, { startupCut: startupCut(h) })) : 0, servers: unusedMcp?.names ?? [], evidence: unusedMcp?.evidence ?? [] },
    { id: "advisor", optional: true, savedPct: pct(advisorUsd / 2), calls: sum(used, (h) => h.advisorCalls) },
  ]
    .filter((l) => l.savedPct >= MIN_SAVED_PCT && !hidden.includes(l.id))
    .sort((a, b) => b.savedPct - a.savedPct)
    .map((l) => ({ ...l, savedPct: Math.round(l.savedPct) }));
  const has = (id) => levers.some((l) => l.id === id);

  // The rows that keep the model and advisor, except /clear, replayed at once.
  const together = sum(used, (h) =>
    savingOf(h, {
      window: levers.find((l) => l.id === "window" && l.agent === h.agent)?.window ?? 0,
      compactBeforeBreaks: has("breaks"),
      startupCut: has("mcp") ? startupCut(h) : 0,
    }),
  );
  return {
    ...base,
    status: "ok",
    agents: used.map((h) => ({ agent: h.agent, requests: h.turns.length, sharePct: Math.round(pct(h.total)) })).sort((a, b) => b.sharePct - a.sharePct),
    levers,
    combinedPct: together > Math.max(0, ...levers.filter((l) => !l.optional && l.id !== "clear").map((l) => l.savedPct)) ? Math.round(together) : 0,
    highEffortSharePct: hidden.includes("effort") ? 0 : Math.round(pct(sum(turns.filter((t) => t.effort === "xhigh" || t.effort === "max"), (t) => costUsd(t)))),
  };
}

/** Reads the last 30 days of logs and ranks what would have saved the most. */
export function adviseFromLogs({ homeDir = os.homedir(), agent = "all", claudeProjectsDir, codexSessionsDir, opencodeDir, parseCacheDir, nowMs = Date.now(), scan = null } = {}) {
  const history = readClaudeHistory({ days: DAYS, nowMs, homeDir, claudeProjectsDir, parseCacheDir });
  const others = agent === "claude" ? [] : readOtherAgentTurns({ days: DAYS, nowMs, homeDir, codexSessionsDir, opencodeDir });
  const hidden = readHidden(homeDir);
  const servers = scan?.mcpServers ?? []; // `cleanKey` is the name in the logs
  const record = updateMcpRecord({ file: mcpRecordFile(claudeProjectsDir ?? path.join(homeDir, ".claude", "projects"), parseCacheDir), serverNames: servers.map((m) => m.cleanKey), history, homeDir, nowMs });
  const unused = servers
    .map((m) => ({ ...m, evidence: mcpEvidence(m.cleanKey, record, nowMs) }))
    .filter((m) => m.evidence.idleDays >= DAYS - 1); // logs rarely start at midnight
  const startupShare = scan?.mcpFullSchemaTokens > 0 ? scan.mcpTokens / scan.mcpFullSchemaTokens : 0;
  const advice = rankLevers({ ...history, turns: [...history.turns, ...others].filter((t) => agent === "all" || agentOf(t) === agent) }, {
    hidden,
    autoCompact: autoCompactState(homeDir),
    codexCurrent: codexWindow(homeDir),
    unusedMcp: { names: unused.map((m) => m.name), evidence: unused.map((m) => m.evidence), tokens: Math.round(sum(unused, (m) => m.estimatedTokens) * startupShare) },
  });
  return { ...advice, hidden, beforeAfter: ["all", "claude"].includes(agent) ? compareWindowChange(history.turns, homeDir, nowMs) : null };
}

/** Requests before and after `fix -i` set the auto-compact window. Observed, not proof of a cause. */
export function compareWindowChange(turns, homeDir, nowMs = Date.now()) {
  const dir = path.join(homeDir, ".claude", ".leakmeter-global-backups");
  let since = 0;
  try {
    for (const f of fs.readdirSync(dir).filter((f) => /^\d{4}-.*\.json$/.test(f))) {
      const record = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (record.actionsApplied?.includes("global_auto_compact_window")) since = Math.max(since, Date.parse(record.createdAt) || 0);
    }
  } catch {
    // no journal, or one that cannot be read: nothing to compare
  }
  if (!since) return null;
  const side = (list) => ({
    requests: list.length,
    medianContext: median(list.map(contextOf)) ?? 0,
    usdPerRequest: list.length ? sum(list, (t) => costUsd(t)) / list.length : 0,
  });
  const main = turns.filter((t) => !t.isSidechain && t.ts > 0);
  const before = side(main.filter((t) => t.ts < since));
  const after = side(main.filter((t) => t.ts >= since));
  const enough = before.requests >= MIN_REQUESTS && after.requests >= MIN_REQUESTS;
  // The requests from before are leaving the 30-day window: a fair comparison will not come any more.
  if (!enough && nowMs - since > (DAYS / 2) * 86_400_000) return null;
  return {
    since: new Date(since).toISOString(),
    before,
    after,
    costChangePct: enough ? Math.round((after.usdPerRequest / before.usdPerRequest - 1) * 100) : null,
  };
}

const tokens = (n) => `${Math.round(n / 1000)}k`;

/** [title, how to do it] of one row. */
export function describeLever(l, L, agents) {
  const uses = (id) => agents.some((a) => a.agent === id);
  switch (l.id) {
    case "model":
      return [
        L(`${l.models.join("/")} 작업의 절반을 Sonnet으로`, `Do half of your ${l.models.join("/")} work with Sonnet`),
        // Switching inside a conversation rebuilds its whole cache.
        L("평소 작업은 새 대화를 열 때 Sonnet으로, 막히면 새 대화에서 다시 (중간에 바꾸면 캐시가 깨짐)", "start everyday conversations on Sonnet; if it gets stuck, start a new one (switching midway rebuilds the cache)"),
      ];
    case "breaks":
      return [
        L("1시간 넘게 쉬기 전에 대화 압축", "Compact before breaks longer than an hour"),
        uses("claude")
          ? L("자리를 비우기 전에 /compact 꼭 지킬 값은 남겨 줘", "/compact keep exact values and decisions, before you step away")
          : L("자리를 비우기 전에 /compact", "/compact before you step away"),
      ];
    case "window":
      return [
        L(
          `${agents.length > 1 ? `${AGENTS[l.agent]}: ` : ""}대화가 ${tokens(l.window)}를 넘으면 자동 압축`,
          `Compact automatically at ${tokens(l.window)} tokens${agents.length > 1 ? ` in ${AGENTS[l.agent]}` : ""}`,
        ),
        l.blocker === "codex"
          ? L(`~/.codex/config.toml 맨 위에 model_auto_compact_token_limit = ${l.window} (압축하면 세부 내용이 빠질 수 있음)`, `put model_auto_compact_token_limit = ${l.window} at the top of ~/.codex/config.toml (a summary can lose details)`)
          : l.blocker === "opencode"
          ? L(
              `opencode.json의 compaction.buffer = 모델 컨텍스트 크기 - ${l.window} (100만 모델이면 ${1_000_000 - l.window}). 세부 내용이 빠질 수 있음. 이미 바꿨다면 옛 기록이 빠지면서 사라짐`,
              `in opencode.json, set compaction.buffer to the model's context size minus ${l.window} (${1_000_000 - l.window} for a 1M model); a summary can lose details. Already set? This fades as old logs drop out`,
            )
          : l.blocker === "off"
          ? L("자동 압축이 꺼져 있음: /config에서 먼저 켜기 (압축하면 세부 내용이 빠질 수 있음)", "auto-compact is off: turn it on in /config first (a summary can lose details)")
          : l.blocker === "env"
          ? L(`환경 변수 CLAUDE_CODE_AUTO_COMPACT_WINDOW를 ${l.window}로 (압축하면 세부 내용이 빠질 수 있음)`, `set the variable CLAUDE_CODE_AUTO_COMPACT_WINDOW to ${l.window} (a summary can lose details)`)
          : l.blocker === null
          ? L("leakmeter fix -i 에서 켜기 (되돌릴 수 있음, 압축하면 세부 내용이 빠질 수 있음)", "turn it on in leakmeter fix -i (reversible; a summary can lose details)")
          : L(`/autocompact ${tokens(l.window)} (압축하면 세부 내용이 빠질 수 있음)`, `/autocompact ${tokens(l.window)} (a summary can lose details)`),
      ];
    case "clear":
      return [
        L("쉬었다 와서 새 주제면 새 대화로", "Start fresh when you come back to a new topic"),
        [uses("claude") && "/clear", (uses("codex") || uses("opencode")) && "/new"].filter(Boolean).join(L(" 또는 ", " or ")) +
          L(" (돌아온 횟수의 절반이 새 주제라고 가정)", " (assumes half of your returns are new topics)"),
      ];
    case "mcp":
      return [
        L("안 쓰는 MCP 서버 끄기", "Turn off MCP servers you do not use"),
        `/mcp: ${l.servers.slice(0, 4).map((name, i) => `${name} (${L(l.evidence[i].ko, l.evidence[i].en)})`).join(", ")}${l.servers.length > 4 ? ` +${l.servers.length - 4}` : ""}`,
      ];
    default:
      return [
        L("advisor 호출을 절반으로", "Call the advisor half as often"),
        L(`${l.calls}번 호출, 매번 대화 전체를 다시 읽음`, `${l.calls} calls, each one rereads the whole conversation`),
      ];
  }
}

export function formatAdvice(advice, { lang = "en", color = false, max = 3 } = {}) {
  const L = (ko, en) => (lang === "ko" ? ko : en);
  const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const [bold, green, dim] = [paint(1), paint(32), paint(2)];
  const lines = [];
  const few = advice.tooFew.map((f) => `${AGENTS[f.agent]} ${f.requests}`).join(", ");
  if (advice.status !== "ok") {
    lines.push(
      L(
        `아직 조언하기엔 기록이 적습니다 (최근 ${advice.days}일: ${few || "요청 0개"}, 에이전트마다 ${MIN_REQUESTS}개부터 가능).`,
        `Not enough history for advice yet (requests in ${advice.days} days: ${few || "0"}; needs ${MIN_REQUESTS} from one agent).`,
      ),
    );
  } else {
    const all = max >= advice.levers.length;
    const row = (l, n) => {
      const [title, how] = describeLever(l, L, advice.agents);
      return [`  ${n} ${bold(title)}  ${green(L(`약 -${l.savedPct}%`, `about -${l.savedPct}%`))} ${dim(`[${l.id}]`)}`, `     ${how}`];
    };
    const keep = advice.levers.filter((l) => !l.optional);
    const optional = advice.levers.filter((l) => l.optional);
    if (keep.length === 0) {
      lines.push(green(L("지금 방식에서 크게 줄일 곳은 없습니다.", "Nothing big to save in the way you work now.")));
    } else {
      lines.push(bold(L("같은 모델을 쓰면서 가장 많이 줄이는 방법", "What would save you the most, on the same model")));
      keep.slice(0, max).forEach((l, i) => lines.push(...row(l, `${i + 1}.`)));
      if (keep.length > max) lines.push(dim(L(`  외 ${keep.length - max}개: leakmeter fix`, `  ${keep.length - max} more: leakmeter fix`)));
      if (all && advice.combinedPct > 0) {
        lines.push(L(`  · 새 주제로 새로 시작하기를 빼고 모두 함께 하면: 약 -${advice.combinedPct}%`, `  · All of them together, without the fresh starts: about -${advice.combinedPct}%`));
      }
    }
    const effort = all && advice.highEffortSharePct >= 10;
    if (optional.length > 0 || effort) {
      lines.push(bold(L("원하면 (답의 품질이 달라질 수 있음)", "Only if you want to (answers may change)")));
      for (const l of optional) lines.push(...row(l, "·"));
      if (effort) {
        lines.push(
          L(
            `  · 비용의 ${advice.highEffortSharePct}%가 xhigh/max 강도입니다. 평소 작업은 /effort medium도 있습니다.`,
            `  · ${advice.highEffortSharePct}% of your cost ran at xhigh/max effort. /effort medium is there for everyday work.`,
          ) + dim(" [effort]"),
        );
      }
    }
    if (advice.agents.length > 1) {
      const shares = advice.agents.map((a) => `${AGENTS[a.agent]} ${a.sharePct}%`).join(" · ");
      lines.push(L(`  에이전트별 비용: ${shares}`, `  Cost by agent: ${shares}`));
    }
    if (advice.levers.length > 0) {
      lines.push(
        dim(
          L(
            `  최근 ${advice.days}일 요청 ${advice.requests.toLocaleString()}개로 다시 계산한 추정치(API 가격 기준). 서로 겹치므로 더하지 마세요.`,
            `  Estimates: your last ${advice.days} days (${advice.requests.toLocaleString()} requests) replayed at API prices. They overlap, so don't add them up.`,
          ),
        ),
        dim(L(`  원하지 않는 조언 숨기기: leakmeter --hide ${advice.levers.at(-1).id}`, `  Not for you? Hide it for good: leakmeter --hide ${advice.levers.at(-1).id}`)),
      );
    }
  }
  if (few && advice.status === "ok") {
    lines.push(dim(L(`  요청이 ${MIN_REQUESTS}개보다 적어 뺀 에이전트: ${few}`, `  Left out, fewer than ${MIN_REQUESTS} requests: ${few}`)));
  }
  if (advice.unpriced > 0) {
    lines.push(dim(L(`  공식 가격을 확인하지 못해 뺀 요청: ${advice.unpriced.toLocaleString()}개`, `  Left out, no official price: ${advice.unpriced.toLocaleString()} requests`)));
  }
  if (advice.hidden?.length > 0) {
    lines.push(dim(L(`  숨긴 조언: ${advice.hidden.join(", ")} (다시 보기: leakmeter --hide none)`, `  Hidden: ${advice.hidden.join(", ")} (show all: leakmeter --hide none)`)));
  }
  const ba = advice.beforeAfter;
  if (ba) {
    const day = new Date(ba.since).toLocaleDateString("en-CA");
    lines.push("", bold(L(`자동 압축을 켠 뒤 (${day})`, `Since you turned on auto-compact (${day})`)));
    if (ba.costChangePct === null) {
      lines.push(
        L(
          `  아직 비교하기엔 적습니다 (전 ${ba.before.requests}개, 후 ${ba.after.requests}개, 각각 ${MIN_REQUESTS}개 필요).`,
          `  Too early to compare (${ba.before.requests} requests before, ${ba.after.requests} after; needs ${MIN_REQUESTS} each).`,
        ),
      );
    } else {
      const c = ba.costChangePct;
      const verdict =
        c <= -3
          ? green(L(`${-c}% 줄었습니다`, `down ${-c}%`))
          : c >= 3
            ? L(`${c}% 늘었습니다. 도움이 안 되면 leakmeter fix --undo --global`, `up ${c}%. If it does not help: leakmeter fix --undo --global`)
            : L("거의 그대로입니다", "about the same");
      lines.push(
        L(`  요청당 비용: ${verdict}`, `  Cost per request: ${verdict}`),
        L(
          `  대화 크기(중앙값): ${tokens(ba.before.medianContext)} → ${tokens(ba.after.medianContext)} (요청 ${ba.before.requests}개 → ${ba.after.requests}개)`,
          `  Conversation size (median): ${tokens(ba.before.medianContext)} -> ${tokens(ba.after.medianContext)} (${ba.before.requests} -> ${ba.after.requests} requests)`,
        ),
        dim(L("  관찰한 값입니다. 하는 일이 달라져서 바뀌었을 수도 있습니다.", "  Observed only: a change in the work itself can also move this.")),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
