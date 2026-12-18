import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyVolatileHeaderFix } from "./applyDiet.mjs";
import {
  defaultStatuslineCacheDir,
  readLimitObservations,
  summarizeLimitObservations,
} from "./limitLog.mjs";
import {
  findVolatileCacheBreakerLines,
  scanProject,
} from "./scanner.mjs";
import { auditClaudeSessions } from "./sessionAudit.mjs";

export const DOC_URLS = {
  promptCaching: "https://code.claude.com/docs/en/prompt-caching.md",
  subAgents: "https://code.claude.com/docs/en/sub-agents.md",
  costs: "https://code.claude.com/docs/en/costs.md",
  statusline: "https://code.claude.com/docs/en/statusline.md",
};

function collectVolatileFindings(absRoot) {
  const candidates = [
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".claude/MEMORY.md",
    "MEMORY.md",
    ".claude/note.md",
  ];
  const rulesDir = path.join(absRoot, ".claude", "rules");
  if (fs.existsSync(rulesDir)) {
    try {
      for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) {
        if (ent.isFile() && ent.name.endsWith(".md")) {
          candidates.push(path.join(".claude", "rules", ent.name));
        }
      }
    } catch {
      // ignore unreadable rules dir
    }
  }

  const hits = [];
  const seen = new Set();
  for (const rel of candidates) {
    const abs = path.join(absRoot, rel);
    if (!fs.existsSync(abs)) continue;
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);

    let content = "";
    try {
      content = fs.readFileSync(real, "utf8");
    } catch {
      continue;
    }
    const matches = findVolatileCacheBreakerLines(content, 35);
    const isClaudeMd = rel === "CLAUDE.md" || rel === ".claude/CLAUDE.md";
    for (const m of matches) {
      hits.push({
        file: rel.replace(/\\/g, "/"),
        line: m.line,
        key: m.key,
        ruleId: m.ruleId,
        impact: m.impact ?? "high",
        autoFixable: isClaudeMd,
      });
    }
  }
  return hits;
}

function readMcpServerNames(absRoot) {
  const mcpCandidates = [".mcp.json", "mcp.json"];
  const names = new Set();
  for (const rel of mcpCandidates) {
    const abs = path.join(absRoot, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
      const map = parsed?.mcpServers ?? parsed?.mcp_servers ?? null;
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const k of Object.keys(map)) {
          if (k && typeof k === "string") names.add(k);
        }
      }
    } catch {
      // skip invalid JSON
    }
  }
  return Array.from(names).sort();
}

/**
 * Build honest, evidence-based cache-miss prescriptions from:
 * - current project config scan (CLAUDE.md/MEMORY.md/rules volatile lines + .mcp.json server names)
 * - recent statusline observation log (rate-limit & prompt_cache.miss_causes)
 * - recent JSONL session audit (main vs subagent hit rate, TTL expiry busts)
 * Never returns raw file or prompt contents — only file paths, line numbers, rule names, and numbers.
 */
export function buildFixReport(options = {}) {
  const targetDir = options.targetDir ?? ".";
  const absRoot = path.resolve(targetDir);
  const lang = options.lang === "en" ? "en" : "ko";
  const days = Math.max(1, Math.min(30, Number(options.days ?? 7) || 7));
  const nowMs = options.nowMs ?? Date.now();
  const homeDir = options.homeDir ?? os.homedir();
  const cacheDir = options.cacheDir ?? defaultStatuslineCacheDir();
  const claudeProjectsDir =
    options.claudeProjectsDir ?? path.join(homeDir, ".claude", "projects");

  const scan = options.scan ?? scanProject(absRoot, {
    projectOnly: Boolean(options.projectOnly),
    homeDir,
  });
  const telemetry = options.telemetry ?? auditClaudeSessions({
    days,
    nowMs,
    claudeProjectsDir,
  });
  const observations = options.observations ?? readLimitObservations({
    cacheDir,
    days,
    nowMs,
  });
  const limitSummary = summarizeLimitObservations(observations, { nowMs, days });

  const volatileHits = collectVolatileFindings(absRoot);
  const hasAutoFixableClaudeMd = volatileHits.some((h) => h.autoFixable);
  const mcpServerNames = readMcpServerNames(absRoot);
  const missCauses = limitSummary.missCauses ?? {};

  const prescriptions = [];

  // 1. system_prompt_changed
  const sysMissCount = missCauses.system_prompt_changed ?? 0;
  const breakerFindings = (scan?.findings ?? []).filter(
    (f) => f.ruleId === "PROMPT_CACHE_BREAKER",
  );
  const hasBreakerRule = breakerFindings.length > 0;
  const hasWarningBreaker = breakerFindings.some(
    (f) => f.severity === "warning" || f.severity === "critical",
  );
  const hasHighImpactVolatile = volatileHits.some((h) => h.impact === "high");
  const isHighImpact = sysMissCount > 0 || hasHighImpactVolatile || hasWarningBreaker;

  if (sysMissCount > 0 || volatileHits.length > 0 || hasBreakerRule) {
    const locSummary =
      volatileHits.length > 0
        ? volatileHits
            .slice(0, 8)
            .map(
              (h) =>
                `${h.file}:${h.line} (${h.ruleId}, key:${h.key}${h.impact === "low" ? ", 낮은 영향·날짜만" : ""})`,
            )
            .join(", ")
        : lang === "en"
          ? "PROMPT_CACHE_BREAKER rule triggered"
          : "PROMPT_CACHE_BREAKER 규칙 감지";
    const evidenceParts = [];
    if (sysMissCount > 0) {
      evidenceParts.push(
        lang === "en"
          ? `system_prompt_changed: ${sysMissCount} miss(es)`
          : `system_prompt_changed 미스 ${sysMissCount}회`,
      );
    }
    evidenceParts.push(
      lang === "en"
        ? locSummary.replace(/, 낮은 영향·날짜만/g, ", low impact·date-only")
        : locSummary,
    );

    prescriptions.push({
      cause: "system_prompt_changed",
      severity: isHighImpact ? "warning" : "info",
      title: isHighImpact
        ? lang === "en"
          ? "Dynamic header/rule content may invalidate the prompt cache prefix"
          : "지침 상단의 변동 항목(시각·타임스탬프·동적 출력)이 캐시 프리픽스를 바꿀 수 있음"
        : lang === "en"
          ? "Date-only header metadata (low impact — changes once a day vs 1h main TTL)"
          : "날짜만 있는 상단 항목 (낮은 영향 — 하루 1회 변경, 메인 캐시 1h TTL)",
      evidence: evidenceParts.join(" · "),
      action: isHighImpact
        ? hasAutoFixableClaudeMd
          ? lang === "en"
            ? "Move volatile header lines (timestamps/dynamic output) out of CLAUDE.md top 35 lines. Run `leakmeter fix --apply` to move them safely to docs/volatile-metadata.md (backup + --undo)."
            : "CLAUDE.md 상단 35줄의 변동 줄(시각·타임스탬프·동적 출력 등)을 분리하세요. `leakmeter fix --apply`로 docs/volatile-metadata.md에 안전 이동 가능(백업·--undo 지원)."
          : lang === "en"
            ? "Keep static rules at the top of CLAUDE.md/MEMORY.md/rules and move timestamps or dynamic fields out of always-loaded files."
            : "CLAUDE.md·MEMORY.md·규칙 파일 상단에는 고정 규칙만 두고, 시각·타임스탬프·동적 항목은 별도 문서로 옮기세요."
        : lang === "en"
          ? "Date-only values change once per day and are unlikely to be the main cause of cache misses against the 1h main-chat TTL. Separation is optional."
          : "날짜만(시간 없음) 있는 값은 하루에 한 번 바뀌고 메인 캐시 TTL이 1h라서 캐시를 깨는 주원인이 아닙니다. 원할 때만 분리하세요.",
      docUrl: DOC_URLS.promptCaching,
      autoFixable: hasAutoFixableClaudeMd,
      volatileHits,
    });
  }

  // 2. tools_changed
  const toolsMissCount = missCauses.tools_changed ?? 0;
  if (toolsMissCount > 0) {
    const serverText =
      mcpServerNames.length > 0
        ? mcpServerNames.join(", ")
        : lang === "en"
          ? "none in .mcp.json"
          : "없음/서버 없음";
    prescriptions.push({
      cause: "tools_changed",
      severity: "warning",
      title:
        lang === "en"
          ? "Tool list changed mid-session (e.g. MCP connect/disconnect)"
          : "세션 중 도구 목록 변경(MCP 연결·해제 등)",
      evidence:
        lang === "en"
          ? `tools_changed: ${toolsMissCount} miss(es) · .mcp.json servers: ${serverText}`
          : `tools_changed 미스 ${toolsMissCount}회 · .mcp.json: ${serverText}`,
      action:
        lang === "en"
          ? "Avoid connecting/disconnecting MCP servers or toggling tools mid-session; changes to the tool list invalidate the cached prefix."
          : "세션 도중 MCP 서버 연결·해제나 도구 변경은 캐시 프리픽스를 무효화합니다. 작업 시작 전에 .mcp.json 서버 구성을 고정하세요.",
      docUrl: DOC_URLS.promptCaching,
      autoFixable: false,
      mcpServers: mcpServerNames,
    });
  }

  // 3. ttl_expired_5m / ttl_expired_1h / long idle gap
  const ttl5mMissCount = missCauses.ttl_expired_5m ?? 0;
  const ttl1hMissCount = missCauses.ttl_expired_1h ?? 0;
  const auditTtlBusts = telemetry?.bustByReason?.ttlExpiry?.events ?? 0;
  if (ttl5mMissCount > 0 || ttl1hMissCount > 0 || auditTtlBusts > 0) {
    const parts = [];
    if (ttl5mMissCount > 0) parts.push(`ttl_expired_5m ${ttl5mMissCount}회`);
    if (ttl1hMissCount > 0) parts.push(`ttl_expired_1h ${ttl1hMissCount}회`);
    if (auditTtlBusts > 0) {
      parts.push(
        lang === "en"
          ? `JSONL TTL-gap busts: ${auditTtlBusts}`
          : `JSONL TTL 공백 붕괴 ${auditTtlBusts}회`,
      );
    }
    prescriptions.push({
      cause: "ttl_expired_5m",
      severity: "info",
      title:
        lang === "en"
          ? "Cache TTL expired during idle gap"
          : "공백 시간으로 캐시 TTL 만료",
      evidence: parts.join(" · "),
      action:
        lang === "en"
          ? "Run `/compact` before stepping away (official recommendation). Note: subscriber main chats default to 1h TTL, while subagents and compaction use 5m TTL."
          : "자리 비우기 전 `/compact`를 실행하세요(공식 권고). 참고: 구독 메인 대화 기본 캐시 TTL은 1h이며 서브에이전트·컴팩션은 5m TTL입니다.",
      docUrl: DOC_URLS.costs,
      autoFixable: false,
    });
  }

  // 4. subagent_low_hit — evaluated on Turn-1-excluded hit rates + sample size & >5m gap ratio
  const subTurns = telemetry?.subagentTurns ?? 0;
  const subWarmTurns =
    typeof telemetry?.subagentWarmTurns === "number"
      ? telemetry.subagentWarmTurns
      : telemetry?.subagentCacheHitRatePct !== null
        ? subTurns
        : 0;
  const subChains =
    telemetry?.subagentChainsCount ?? telemetry?.subagentGapStats?.chainsCount ?? 0;
  const singleTurnSubChains = telemetry?.singleTurnSubagentChains ?? 0;
  const subHit = telemetry?.subagentCacheHitRatePct ?? null;
  const subHitInclCold = telemetry?.subagentCacheHitRateInclColdPct ?? null;
  const subColdTokens = telemetry?.subagentColdStartWriteTokens ?? 0;
  const mainHit = telemetry?.mainCacheHitRatePct ?? null;
  const mainWarmTurns =
    typeof telemetry?.mainWarmTurns === "number"
      ? telemetry.mainWarmTurns
      : telemetry?.mainTurns ?? 0;
  const isSmallSubSample = subWarmTurns < 5;
  if (
    subWarmTurns > 0 &&
    subHit !== null &&
    (subHit < 50 || (mainHit !== null && mainHit - subHit >= 25))
  ) {
    const gap = telemetry?.subagentGapStats ?? null;
    const gapPairs = gap?.gapPairs ?? 0;
    const over5mPairs = gap?.over5mPairs ?? 0;
    const over5mBusts = gap?.over5mBusts ?? 0;
    const shortBusts = gap?.shortBusts ?? 0;
    const totalNonModelBusts = gap?.totalNonModelBusts ?? over5mBusts + shortBusts;
    const over5mSharePct = gap?.over5mSharePct ?? null;
    const over5mRecacheTokens = gap?.over5mRecacheTokens ?? 0;
    const write5mTokens = gap?.write5mTokens ?? 0;

    const highOver5mExpiry =
      (totalNonModelBusts > 0 && over5mBusts > 0 && (over5mSharePct ?? 0) >= 50) ||
      (totalNonModelBusts === 0 && gapPairs > 0 && over5mPairs > 0 && (over5mSharePct ?? 0) >= 50);

    const hasShortGapLowHit =
      !highOver5mExpiry &&
      ((totalNonModelBusts > 0 && shortBusts > 0) ||
        (gapPairs > 0 && over5mPairs === 0) ||
        (gapPairs > 0 && (over5mSharePct ?? 0) < 50));

    const chainPartEn = subChains > 0 ? `/${subChains} chains` : "";
    const chainPartKo = subChains > 0 ? `/${subChains}체인` : "";
    const smallSampleTagEn = isSmallSubSample ? ", small sample" : "";
    const smallSampleTagKo = isSmallSubSample ? "·소표본" : "";
    const inclPartEn =
      subHitInclCold !== null ? ` (incl. Turn 1: ${subHitInclCold}%` : "";
    const inclPartKo =
      subHitInclCold !== null ? ` (첫 턴 포함 ${subHitInclCold}%` : "";
    const coldPartEn =
      subColdTokens > 0
        ? `${inclPartEn ? ", " : " ("}cold ${subColdTokens.toLocaleString()}t`
        : "";
    const coldPartKo =
      subColdTokens > 0
        ? `${inclPartKo ? " · " : " ("}콜드 ${subColdTokens.toLocaleString()}t`
        : "";
    const singlePartEn =
      singleTurnSubChains > 0
        ? `${inclPartEn || coldPartEn ? ", " : " ("}${singleTurnSubChains} 1-turn chain(s) excl.`
        : "";
    const singlePartKo =
      singleTurnSubChains > 0
        ? `${inclPartKo || coldPartKo ? " · " : " ("}1턴 체인 ${singleTurnSubChains}개 제외`
        : "";
    const extraCloseEn = inclPartEn || coldPartEn || singlePartEn ? ")" : "";
    const extraCloseKo = inclPartKo || coldPartKo || singlePartKo ? ")" : "";

    const evidenceParts = [
      lang === "en"
        ? `Subagent hit rate ${subHit}% excl. Turn 1 (n=${subWarmTurns}${chainPartEn}${smallSampleTagEn})${inclPartEn}${coldPartEn}${singlePartEn}${extraCloseEn}` +
          (mainHit !== null ? ` vs Main ${mainHit}% excl. Turn 1 (n=${mainWarmTurns})` : "")
        : `서브에이전트 적중률 ${subHit}% (첫 턴 제외, n=${subWarmTurns}턴${chainPartKo}${smallSampleTagKo})${inclPartKo}${coldPartKo}${singlePartKo}${extraCloseKo}` +
          (mainHit !== null ? ` vs 메인 ${mainHit}% (첫 턴 제외, n=${mainWarmTurns}턴)` : ""),
    ];

    if (totalNonModelBusts > 0) {
      evidenceParts.push(
        lang === "en"
          ? `>5m TTL-expiry busts ${over5mBusts}/${totalNonModelBusts} (${over5mSharePct ?? 0}%) · <=5m busts ${shortBusts}`
          : `5분 초과 만료 붕괴 ${over5mBusts}/${totalNonModelBusts}건 (${over5mSharePct ?? 0}%) · 5분 이내 깨짐 ${shortBusts}건`,
      );
    } else if (gapPairs > 0) {
      evidenceParts.push(
        lang === "en"
          ? `turn gaps >5m: ${over5mPairs}/${gapPairs} pairs (${over5mSharePct ?? 0}%)`
          : `턴 간격 5분 초과: ${over5mPairs}/${gapPairs}쌍 (${over5mSharePct ?? 0}%)`,
      );
    }

    if (highOver5mExpiry) {
      const tokenNoteKo =
        over5mRecacheTokens > 0 || write5mTokens > 0
          ? ` (5분 초과 재작성 ${over5mRecacheTokens.toLocaleString()}t · 서브 5m 쓰기 ${write5mTokens.toLocaleString()}t 기준)`
          : "";
      const tokenNoteEn =
        over5mRecacheTokens > 0 || write5mTokens > 0
          ? ` (${over5mRecacheTokens.toLocaleString()}t rewritten after >5m gaps vs ${write5mTokens.toLocaleString()}t total subagent 5m writes)`
          : "";

      prescriptions.push({
        cause: "subagent_low_hit",
        severity: isSmallSubSample ? "info" : "warning",
        title:
          lang === "en"
            ? `Subagent cache expiring past 5m TTL (${over5mSharePct ?? 0}% of gaps/busts, excl. Turn 1)`
            : `서브에이전트 5분 TTL 만료 비중 높음 (${over5mSharePct ?? 0}%, 첫 턴 제외 기준)`,
        evidence: evidenceParts.join(" · "),
        action:
          lang === "en"
            ? `Consider setting \`subagentPromptCacheTtl: "1h"\` (v2.1.242+, applies to all non-main requests: subagents/workflows/forks/compaction) or per-agent frontmatter \`experimental.cacheTtl: "1h"\` (v2.1.248+, used when no bucket setting/env overrides it; ignored while a Claude subscription is using usage credits). Official scope: within a Claude subscription plan, main defaults to 1h and subagents to 5m; on API keys, cloud providers, or usage credits, both default to 5m. Cost trade-off: 1h cache writes cost 2.0x base input vs 1.25x for 5m (+60% per write, +0.75x base input), so 1h only pays off when reused after >5m gaps${tokenNoteEn}.`
            : `공식 설정 \`subagentPromptCacheTtl: "1h"\`(v2.1.242+, 서브에이전트·워크플로·fork·컴팩션 등 메인 외 요청 전체 적용) 또는 에이전트 frontmatter \`experimental.cacheTtl: "1h"\`(v2.1.248+, 상위 TTL 설정·환경변수가 없을 때 적용·구독 추가 크레딧 사용 중엔 1h 무시) 검토를 제안합니다. 문서 범위: 구독 기본 한도 내에서는 메인 1h·서브 5m, API 키·클라우드·추가 크레딧은 둘 다 5m가 기본입니다. 비용 상충: 1h 쓰기는 기본 입력의 2.0x로 5m 쓰기(1.25x)보다 회당 +60%(+0.75x) 비싸므로 5분 초과 재사용이 있을 때만 이득입니다${tokenNoteKo}.`,
        docUrl: DOC_URLS.promptCaching,
        autoFixable: false,
      });
    } else if (hasShortGapLowHit) {
      prescriptions.push({
        cause: "subagent_low_hit",
        severity: "info",
        title:
          lang === "en"
            ? "Low subagent hit rate with short gaps (excl. Turn 1, possible prefix change)"
            : "짧은 간격인데 서브에이전트 적중률 낮음 (첫 턴 제외, 프리픽스 변경 가능성)",
        evidence: evidenceParts.join(" · "),
        action:
          lang === "en"
            ? "Gaps are mostly <=5m, so TTL settings (`subagentPromptCacheTtl` / `experimental.cacheTtl`) are NOT recommended. Switching to 1h would raise write cost from 1.25x to 2.0x (+60%) without fixing short-gap misses. Investigate possible prefix changes (system prompt/tool list differences, model changes, or isolated subagent prompts)."
            : "턴 간격이 대부분 5분 이내이므로 1h TTL 설정을 권하지 않습니다. 1h 쓰기는 1.25x → 2.0x(+60%)로 비싸질 뿐 짧은 간격 미스를 막지 못합니다. 프리픽스 변경 가능성(서브에이전트별 도구/시스템 프롬프트 차이·모델 변경 등)을 먼저 확인하세요.",
        docUrl: DOC_URLS.promptCaching,
        autoFixable: false,
      });
    } else {
      prescriptions.push({
        cause: "subagent_low_hit",
        severity: "info",
        title:
          lang === "en"
            ? "Observed low subagent cache hit rate (excl. Turn 1, facts only)"
            : "서브에이전트 캐시 적중률 낮음 (첫 턴 제외, 관찰 사실)",
        evidence: evidenceParts.join(" · "),
        action:
          lang === "en"
            ? "Documented facts only: subagents use a 5m cache TTL (subscriber main chats default to 1h; API key/cloud provider/usage credits default both to 5m), and official /usage & default statusLine report the main conversation only. Not enough multi-turn timestamp gaps to judge TTL expiry — do not switch to 1h blindly (2.0x vs 1.25x write, +60%)."
            : "공식 문서 기준 사실: 구독 기본 한도 내 메인 대화는 1h, 서브에이전트는 5m이며 API 키·클라우드·추가 크레딧은 둘 다 5m가 기본입니다. /usage·statusLine 기본 표시는 메인 대화만 포함합니다. 턴 간격 표본이 부족해 TTL 만료 여부를 단정할 수 없어 1h 전환(2.0x vs 1.25x, +60%)은 권하지 않습니다.",
        docUrl: DOC_URLS.promptCaching,
        autoFixable: false,
      });
    }
  }

  // 5. likely_server_side
  const serverMissCount = missCauses.likely_server_side ?? 0;
  if (serverMissCount > 0) {
    prescriptions.push({
      cause: "likely_server_side",
      severity: "info",
      title:
        lang === "en"
          ? "Likely server-side cache miss"
          : "서버 측 원인 추정 캐시 미스",
      evidence:
        lang === "en"
          ? `likely_server_side: ${serverMissCount} miss(es)`
          : `likely_server_side 미스 ${serverMissCount}회`,
      action:
        lang === "en"
          ? "No user action needed."
          : "사용자가 할 일 없음.",
      docUrl: DOC_URLS.statusline,
      autoFixable: false,
    });
  }

  return {
    targetDir: absRoot,
    days,
    lang,
    observedDisclaimer:
      lang === "en"
        ? "Rate-limit deltas are observational, not causal (shared with claude.ai and other devices)."
        : "한도 변화 수치는 관찰값이며 인과가 아닙니다(claude.ai·다른 기기 사용과 섞일 수 있음).",
    limitSummary,
    mcpServerNames,
    volatileHits,
    prescriptions,
  };
}

export function formatFixReport(report, options = {}) {
  const lang = options.lang ?? report.lang ?? "ko";
  const color = Boolean(options.color);
  const c = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (color ? `\x1b[36m${s}\x1b[0m` : s),
    yellow: (s) => (color ? `\x1b[33m${s}\x1b[0m` : s),
    green: (s) => (color ? `\x1b[32m${s}\x1b[0m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[0m` : s),
  };

  const lines = [];
  lines.push(
    `${c.bold(c.cyan("Leakmeter Fix"))} ${c.dim(`(${report.days}d · 0-Upload Local)`)}`,
  );
  lines.push(c.dim("─".repeat(72)));

  if (report.limitSummary.missIntervals > 0) {
    lines.push(
      lang === "en"
        ? `Observed 5h limit delta after misses: +${report.limitSummary.missWindowDeltaPct}%p (${report.limitSummary.missEvents} misses) — ${report.observedDisclaimer}`
        : `미스 직후 한도 변화(관찰값, 인과 아님): +${report.limitSummary.missWindowDeltaPct}%p (${report.limitSummary.missEvents}회 미스)`,
    );
  }

  if (report.prescriptions.length === 0) {
    lines.push(
      c.green(
        lang === "en"
          ? "No cache-miss prescriptions triggered for this project and window."
          : "현재 프로젝트와 최근 기록에서 감지된 처방 항목이 없습니다.",
      ),
    );
    return `${lines.join("\n")}\n`;
  }

  report.prescriptions.forEach((p, idx) => {
    const tag = p.severity === "warning" ? c.yellow("[WARN]") : c.dim("[INFO]");
    const fixTag =
      p.autoFixable && p.severity === "warning" ? c.green(" [--apply 가능]") : "";
    lines.push(`${idx + 1}. ${tag} ${c.bold(p.cause)} — ${p.title}${fixTag}`);
    lines.push(`   ${lang === "en" ? "Evidence" : "근거"}: ${p.evidence}`);
    lines.push(`   ${lang === "en" ? "Action" : "할 일"}: ${p.action}`);
    lines.push(`   ${lang === "en" ? "Docs" : "문서"}: ${p.docUrl}`);
  });

  if (report.prescriptions.some((p) => p.autoFixable && p.severity === "warning")) {
    lines.push("");
    lines.push(
      c.dim(
        lang === "en"
          ? "Tip: Run `leakmeter fix --apply` to safely move volatile CLAUDE.md header lines (rollback with `--undo`)."
          : "참고: `leakmeter fix --apply`로 CLAUDE.md 상단 변동 줄만 안전하게 이동할 수 있습니다(`--undo`로 복구).",
      ),
    );
  }

  return `${lines.join("\n")}\n`;
}

export function applyFixToProject(targetDir = ".", options = {}) {
  return applyVolatileHeaderFix(targetDir, options);
}
