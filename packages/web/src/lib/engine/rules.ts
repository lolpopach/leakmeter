import { MEMORY_MAX_BYTES, MEMORY_MAX_LINES } from "./parser";
import { DEFAULT_TARGET_AGENT, getTargetAgent } from "./pricing";
import { countTokens } from "./tokenizer";
import type {
  AuditFinding,
  ParsedFile,
  ParsedMcpServer,
  SecretFinding,
  TargetAgentId,
} from "./types";

const ALWAYS_ON_INSTRUCTION_KINDS = new Set([
  "claude_md",
  "claude_rule",
  "memory_md",
  "agents_md",
  "cursor_rules",
  "other_config",
]);

const VOLATILE_CACHE_BREAKER_RE =
  /^(updated|last[_\s-]?updated|date|timestamp|git[_\s-]?branch|current[_\s-]?time)\s*[:=]\s*(.*)$/i;
const DATE_ONLY_VALUE_RE =
  /^(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|20\d{2}[-/.]\d{1,2}|20\d{2}년\s*\d{1,2}월(?:\s*\d{1,2}일)?|\d{1,2}[-/.]\d{1,2}[-/.]20\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+20\d{2})$/i;
const ALWAYS_HIGH_IMPACT_KEYS = new Set([
  "timestamp",
  "git_branch",
  "git-branch",
  "git branch",
  "current_time",
  "current-time",
  "current time",
]);

function classifyVolatileImpact(rawKey: string, rawValue: string): "high" | "low" {
  if (ALWAYS_HIGH_IMPACT_KEYS.has(rawKey.toLowerCase())) return "high";
  const cleaned = rawValue
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .replace(/\s+#.*$/, "")
    .trim();
  if (!cleaned) return "high";
  if (
    /\b\d{1,2}:\d{2}(?::\d{2})?\b|T\d{2}:\d{2}|\b\d{9,13}\b|\$\(|\$\{|`|%Y|%H|%M|now\(\)/i.test(
      cleaned,
    )
  ) {
    return "high";
  }
  return DATE_ONLY_VALUE_RE.test(cleaned) ? "low" : "high";
}

function scanTopVolatileImpact(content: string, headLimit = 35): {
  hasHigh: boolean;
  hasLow: boolean;
} {
  let hasHigh = false;
  let hasLow = false;
  let inFence = false;
  const lines = content.split(/\r?\n/).slice(0, headLimit);
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || trimmed.startsWith("<!--")) continue;
    const m = trimmed.match(VOLATILE_CACHE_BREAKER_RE);
    if (!m) continue;
    if (classifyVolatileImpact(m[1], m[2]) === "high") {
      hasHigh = true;
    } else {
      hasLow = true;
    }
  }
  return { hasHigh, hasLow };
}

function normalizeLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function tokenSet(s: string): Set<string> {
  return new Set(
    s
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z0-9가-힣_-]/g, ""))
      .filter((w) => w.length >= 2),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function evaluateAuditRules(params: {
  files: ParsedFile[];
  mcpServers: ParsedMcpServer[];
  secrets: SecretFinding[];
  targetAgent?: TargetAgentId;
}): AuditFinding[] {
  const {
    files,
    mcpServers,
    secrets,
    targetAgent = DEFAULT_TARGET_AGENT,
  } = params;
  const findings: AuditFinding[] = [];
  const agent = getTargetAgent(targetAgent);

  const fullMcpTokens = mcpServers.reduce(
    (sum, srv) => sum + srv.estimatedTokens,
    0,
  );
  const startupMcpTokens = Math.round(fullMcpTokens * agent.mcpStartupMultiplier);

  // 1. MCP_TOKEN_OVERLOAD
  if (startupMcpTokens > 12_000) {
    const severity = startupMcpTokens > 25_000 ? "critical" : "warning";
    const nonCodingTokens = Math.round(
      mcpServers
        .filter((s) => s.recommendedProfile !== "coding")
        .reduce((sum, s) => sum + s.estimatedTokens, 0) *
        agent.mcpStartupMultiplier,
    );
    const saveable =
      nonCodingTokens > 0
        ? nonCodingTokens
        : Math.round(startupMcpTokens * 0.65);

    findings.push({
      ruleId: "MCP_TOKEN_OVERLOAD",
      severity,
      titleEn: `MCP tool schemas consume ~${startupMcpTokens.toLocaleString()} startup tokens (${agent.shortLabel})`,
      titleKo: `MCP 도구 스키마가 시작마다 약 ${startupMcpTokens.toLocaleString()}토큰을 점유합니다 (${agent.shortLabel})`,
      detailEn: `Your ${mcpServers.length} active MCP servers carry ~${fullMcpTokens.toLocaleString()} full schema tokens (~${startupMcpTokens.toLocaleString()}t at startup under ${agent.shortLabel}).`,
      detailKo: `${mcpServers.length}개 MCP 서버의 전체 스키마는 약 ${fullMcpTokens.toLocaleString()}토큰이며, ${agent.shortLabel} 기준 시작 시 약 ${startupMcpTokens.toLocaleString()}토큰이 로드됩니다.`,
      recommendationEn:
        "Split heavy servers into task-specific profiles (--strict-mcp-config) or enable Tool Search / lazy discovery.",
      recommendationKo:
        "무거운 MCP 서버는 --strict-mcp-config 프로필로 분리하거나 Tool Search 지연 로드를 활용하세요.",
      affected: mcpServers
        .slice()
        .sort((a, b) => b.estimatedTokens - a.estimatedTokens)
        .slice(0, 5)
        .map((s) => `${s.name} (~${s.estimatedTokens.toLocaleString()}t full)`),
      saveableTokens: saveable,
    });
  } else if (agent.id === "claude-code-tool-search" && fullMcpTokens > 30_000) {
    findings.push({
      ruleId: "MCP_TOKEN_OVERLOAD",
      severity: "info",
      titleEn: `Tool Search defers ~${(fullMcpTokens - startupMcpTokens).toLocaleString()}t, but ${fullMcpTokens.toLocaleString()}t full MCPs tax Cursor/subagents`,
      titleKo: `Tool Search가 ~${(fullMcpTokens - startupMcpTokens).toLocaleString()}t를 지연 로드하지만 전체 ${fullMcpTokens.toLocaleString()}t는 Cursor/서브에이전트 부담이 됩니다`,
      detailEn:
        "Claude Code's Tool Search keeps startup lean (~15% schema overhead), yet Cursor, Claude Desktop, or Tool-Search-OFF workflows still inject the full catalog.",
      detailKo:
        "Claude Code 기본 Tool Search는 시작 시 ~15%만 로드하지만, Cursor·데스크탑·Tool Search 해제 환경에서는 전체 스키마가 그대로 주입됩니다.",
      recommendationEn:
        "Keep a slim coding-mcp.json profile so your setup stays fast across every agent.",
      recommendationKo:
        "다른 에이전트 호환성을 위해서도 coding-mcp.json으로 경량 프로필을 유지하는 것이 좋습니다.",
      affected: mcpServers
        .slice()
        .sort((a, b) => b.estimatedTokens - a.estimatedTokens)
        .slice(0, 4)
        .map((s) => `${s.name} (~${s.estimatedTokens.toLocaleString()}t full)`),
      saveableTokens: 0,
    });
  }

  // 2. MCP_SERVER_COUNT
  if (mcpServers.length > 5) {
    const severity =
      agent.id === "claude-code-tool-search"
        ? "info"
        : mcpServers.length > 10
          ? "critical"
          : "warning";
    findings.push({
      ruleId: "MCP_SERVER_COUNT",
      severity,
      titleEn: `${mcpServers.length} concurrent MCP servers complicate tool discovery`,
      titleKo: `동시 연결된 MCP 서버 ${mcpServers.length}개가 도구 탐색을 복잡하게 합니다`,
      detailEn:
        "Keeping more than 5 MCP servers connected increases wrong-tool invocation odds and expands Tool Search discovery summaries.",
      detailKo:
        "5개 초과 MCP 서버가 연결되면 오호출 위험과 도구 검색 인덱스 크기가 함께 커집니다.",
      recommendationEn:
        "Keep ≤3 lean coding servers globally; enable browser/database/ops MCPs only per project or profile.",
      recommendationKo:
        "전역 코딩 프로필에는 3개 이하만 남기고, 브라우저·DB·운영 MCP는 필요 시에만 켜세요.",
      affected: mcpServers.map((s) => s.name),
      saveableTokens: 0,
    });
  }

  // 3. MCP_HEAVY_OUTLIER
  const heavyMcps = mcpServers.filter((s) => s.estimatedTokens >= 5_000);
  if (heavyMcps.length > 0) {
    const maxMcp = heavyMcps.reduce((a, b) =>
      a.estimatedTokens >= b.estimatedTokens ? a : b,
    );
    const effectiveMax = Math.round(
      maxMcp.estimatedTokens * agent.mcpStartupMultiplier,
    );
    const severity =
      agent.id === "claude-code-tool-search"
        ? "info"
        : maxMcp.estimatedTokens >= 12_000
          ? "critical"
          : "warning";
    findings.push({
      ruleId: "MCP_HEAVY_OUTLIER",
      severity,
      titleEn: `${heavyMcps.length} heavy-schema MCP server${heavyMcps.length > 1 ? "s" : ""} (~${effectiveMax.toLocaleString()}t startup / ~${maxMcp.estimatedTokens.toLocaleString()}t full)`,
      titleKo: `초대형 스키마 MCP 서버 ${heavyMcps.length}개 (시작 약 ${effectiveMax.toLocaleString()}t / 전체 약 ${maxMcp.estimatedTokens.toLocaleString()}t)`,
      detailEn: `${maxMcp.displayName} carries ~${maxMcp.estimatedTokens.toLocaleString()} full tokens (${maxMcp.estimatedTools} estimated tools) when invoked or run without Tool Search.`,
      detailKo: `${maxMcp.displayName}는 전체 스키마 기준 약 ${maxMcp.estimatedTokens.toLocaleString()}토큰(${maxMcp.estimatedTools}개 도구 추정) 규모입니다.`,
      recommendationEn:
        "Prefer native CLI equivalents (gh, psql, wrangler) or isolate heavy MCPs into scoped profiles.",
      recommendationKo:
        "gh·psql·wrangler처럼 Bash CLI로 바로 쓸 수 있는 도구는 MCP 대신 CLI 사용을 권장합니다.",
      affected: heavyMcps.map(
        (s) => `${s.name} (~${s.estimatedTokens.toLocaleString()}t full)`,
      ),
      saveableTokens:
        startupMcpTokens > 12_000
          ? 0
          : Math.round(
              heavyMcps.reduce((sum, s) => sum + s.estimatedTokens, 0) *
                agent.mcpStartupMultiplier,
            ),
    });
  }

  // 4. CLAUDE_MD_BLOAT
  const mainInstructionFiles = files.filter(
    (f) =>
      f.kind === "claude_md" ||
      f.kind === "agents_md" ||
      f.kind === "memory_md" ||
      (f.kind === "claude_rule" && f.loadMode === "always"),
  );
  const bloatedMains = mainInstructionFiles.filter(
    (f) => f.lines > 100 || f.startupTokens > 1_500,
  );
  if (bloatedMains.length > 0) {
    const isCritical = bloatedMains.some(
      (f) => f.lines > 250 || f.startupTokens > 3_000,
    );
    const totalTokens = bloatedMains.reduce(
      (s, f) => s + f.startupTokens,
      0,
    );
    const saveable = bloatedMains.reduce(
      (s, f) => s + Math.max(0, f.startupTokens - 900),
      0,
    );
    findings.push({
      ruleId: "CLAUDE_MD_BLOAT",
      severity: isCritical ? "critical" : "warning",
      titleEn: `Always-loaded instruction file exceeds the lean 100-line / 1.5k-token target`,
      titleKo: `상시 로드 지침 파일이 권장 한도(100줄 / 1,500토큰)를 초과했습니다`,
      detailEn: `Detected ${totalTokens.toLocaleString()} startup tokens across ${bloatedMains.map((f) => `${f.name} (${f.lines} lines, ${f.startupTokens.toLocaleString()}t)`).join(", ")}.`,
      detailKo: `${bloatedMains.map((f) => `${f.name} (${f.lines}줄, ${f.startupTokens.toLocaleString()}토큰)`).join(", ")}가 매 턴 상시 컨텍스트에 포함됩니다.`,
      recommendationEn:
        "Keep core invariants under 100 lines and move scoped rules to .claude/rules/ (with paths:) or @docs/.",
      recommendationKo:
        "핵심 불변 규칙만 100줄 이내로 남기고 세부 규칙은 .claude/rules/(paths: 지정)나 @docs/로 분리하세요.",
      affected: bloatedMains.map((f) => f.name),
      saveableTokens: saveable,
    });
  }

  // 5. APPEND_ONLY_LOG_DRIFT
  const alwaysFiles = files.filter(
    (f) =>
      ALWAYS_ON_INSTRUCTION_KINDS.has(f.kind) && f.loadMode === "always",
  );
  const logSections = alwaysFiles.flatMap((f) =>
    f.sections.filter((s) => s.looksLikeChangelog),
  );
  if (logSections.length > 0) {
    const logTokens = logSections.reduce((sum, s) => sum + s.tokens, 0);
    findings.push({
      ruleId: "APPEND_ONLY_LOG_DRIFT",
      severity: logTokens > 1_200 ? "critical" : "warning",
      titleEn: `Append-only changelog / session logs detected in always-loaded instructions`,
      titleKo: `상시 로드 지침 파일 안에 날짜별 로그·히스토리가 누적되어 있습니다`,
      detailEn: `${logSections.length} section(s) contain dated changelogs or session histories (${logTokens.toLocaleString()} tokens).`,
      detailKo: `${logSections.length}개 섹션(${logTokens.toLocaleString()}토큰)에 과거 변경 이력·세션 로그가 누적되어 있습니다.`,
      recommendationEn:
        "Move dated logs to docs/CHANGELOG.md and run /clear between milestones.",
      recommendationKo:
        "날짜별 기록은 docs/CHANGELOG.md로 옮기고 CLAUDE.md에는 현재 유효한 불변 규칙만 남기세요.",
      affected: logSections.map(
        (s) => `${s.fileName} › ${s.heading} (${s.tokens}t)`,
      ),
      saveableTokens: Math.max(0, logTokens - logSections.length * 25),
    });
  }

  // 6. DUPLICATE_RULES
  interface NormCandidate {
    file: string;
    raw: string;
    norm: string;
    tokens: number;
    words: Set<string>;
  }
  const candidates: NormCandidate[] = [];
  for (const f of alwaysFiles) {
    let inFence = false;
    for (const line of f.content.split(/\r?\n/)) {
      if (/^(?:```|~~~)/.test(line.trim())) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (/^#{1,6}\s/.test(line.trim())) continue;
      const norm = normalizeLine(line);
      if (norm.length < 24) continue;
      candidates.push({
        file: f.name,
        raw: line.trim(),
        norm,
        tokens: countTokens(line),
        words: tokenSet(norm),
      });
    }
  }

  const matchedPairs: string[] = [];
  const dupTokenIds = new Set<number>();
  let dupTokens = 0;

  for (let i = 0; i < candidates.length; i++) {
    if (dupTokenIds.has(i)) continue;
    for (let j = i + 1; j < candidates.length; j++) {
      if (dupTokenIds.has(j)) continue;
      const a = candidates[i];
      const b = candidates[j];
      const sim = a.norm === b.norm ? 1 : jaccard(a.words, b.words);
      if (sim >= 0.72) {
        dupTokenIds.add(j);
        dupTokens += b.tokens;
        if (matchedPairs.length < 5) {
          matchedPairs.push(
            `"${b.raw.slice(0, 48)}${b.raw.length > 48 ? "…" : ""}" (${b.file})`,
          );
        }
      }
    }
  }

  if (dupTokenIds.size > 0) {
    findings.push({
      ruleId: "DUPLICATE_RULES",
      severity: dupTokenIds.size >= 4 ? "warning" : "info",
      titleEn: `${dupTokenIds.size} duplicate or near-duplicate rule line(s) across always-loaded rules`,
      titleKo: `상시 로드 지침 내 중복 또는 유사한 규칙 라인 ${dupTokenIds.size}건이 감지되었습니다`,
      detailEn: `Repeated constraints across CLAUDE.md, AGENTS.md, or rules add ~${dupTokens.toLocaleString()} redundant tokens.`,
      detailKo: `여러 파일이나 섹션에 반복된 규칙들이 약 ${dupTokens.toLocaleString()}토큰을 중복 점유하고 있습니다.`,
      recommendationEn:
        "Consolidate shared rules in one canonical file and reference it instead of copy-pasting.",
      recommendationKo:
        "공통 규칙은 단일 기준 파일 한 곳에만 두고 중복 문장을 제거하세요.",
      affected: matchedPairs,
      saveableTokens: dupTokens,
    });
  }

  // 7. VERBOSE_EXAMPLES_INLINE
  const verboseSections = alwaysFiles.flatMap((f) =>
    f.sections.filter((s) => s.hasLargeCodeBlock && !s.looksLikeChangelog),
  );
  if (verboseSections.length > 0) {
    const codeTokens = verboseSections.reduce(
      (sum, s) => sum + Math.round(s.tokens * 0.65),
      0,
    );
    findings.push({
      ruleId: "VERBOSE_EXAMPLES_INLINE",
      severity: codeTokens > 1_000 ? "warning" : "info",
      titleEn: `Large inline code blocks or wide tables inside always-loaded instructions`,
      titleKo: `상시 로드 파일 안에 긴 코드 블록 또는 대형 표가 직접 포함되어 있습니다`,
      detailEn: `${verboseSections.length} section(s) embed >20-line code blocks or large tables inline (~${codeTokens.toLocaleString()} tokens).`,
      detailKo: `${verboseSections.length}개 섹션에 20줄 이상의 긴 코드 예제나 대형 표가 직접 들어가 약 ${codeTokens.toLocaleString()}토큰을 소비합니다.`,
      recommendationEn:
        "Replace verbose inline snippets with a 1-line pointer like '@src/example.ts'.",
      recommendationKo:
        "긴 예제 코드 대신 '@src/example.ts 패턴 참조'처럼 1줄 포인터로 대체하세요.",
      affected: verboseSections.map(
        (s) => `${s.fileName} › ${s.heading} (${s.codeBlockLines} code lines)`,
      ),
      saveableTokens: Math.max(0, codeTokens - verboseSections.length * 25),
    });
  }

  // 8. SKILL_ALWAYS_LOADED (reflects Level 1 vs Level 2 progressive disclosure)
  const skillFiles = files.filter((f) => f.kind === "skill_md");
  const heavySkills = skillFiles.filter((f) => f.onDemandTokens > 2_500);
  const bloatedSkillFrontmatter = skillFiles.filter(
    (f) => f.startupTokens > 150,
  );
  const alwaysCursorRules = files.filter(
    (f) => f.kind === "cursor_rules" && f.loadMode === "always",
  );
  const alwaysCursorTokens = alwaysCursorRules.reduce(
    (s, f) => s + f.startupTokens,
    0,
  );

  if (
    heavySkills.length > 0 ||
    bloatedSkillFrontmatter.length > 0 ||
    alwaysCursorRules.length > 3 ||
    alwaysCursorTokens > 2_000
  ) {
    const affectedList = [
      ...heavySkills.map(
        (f) =>
          `${f.name} (L1: ${f.startupTokens}t startup / L2: ${f.onDemandTokens.toLocaleString()}t on-demand)`,
      ),
      ...bloatedSkillFrontmatter
        .filter((f) => !heavySkills.includes(f))
        .map((f) => `${f.name} (L1 frontmatter: ${f.startupTokens}t)`),
      ...alwaysCursorRules.map(
        (f) => `${f.name} (alwaysApply, ${f.startupTokens.toLocaleString()}t)`,
      ),
    ];
    const startupSaveable = Math.max(0, alwaysCursorTokens - 900);

    findings.push({
      ruleId: "SKILL_ALWAYS_LOADED",
      severity: startupSaveable > 2_000 ? "warning" : "info",
      titleEn:
        alwaysCursorTokens > 2_000
          ? `alwaysApply rule files inflate startup context (~${alwaysCursorTokens.toLocaleString()}t)`
          : `Heavy SKILL.md bodies (${heavySkills.length}) bloat context once invoked`,
      titleKo:
        alwaysCursorTokens > 2_000
          ? `alwaysApply 규칙 파일이 시작 컨텍스트(~${alwaysCursorTokens.toLocaleString()}t)를 키우고 있습니다`
          : `대형 SKILL.md 본문 ${heavySkills.length}개는 호출(Activation) 시 컨텍스트를 크게 점유합니다`,
      detailEn:
        "SKILL.md loads only YAML frontmatter (~50–100t) at startup via progressive disclosure, but bodies >2.5k tokens bloat sessions once triggered. alwaysApply .mdc rules load on every turn.",
      detailKo:
        "SKILL.md는 시작 시 프론트매터(Level 1)만 로드되지만, 본문이 2,500토큰을 넘으면 스킬 발동(Level 2) 시 컨텍스트를 급격히 소모합니다. alwaysApply .mdc 규칙은 매 턴 상시 로드됩니다.",
      recommendationEn:
        "Keep SKILL.md bodies <500 lines and move reference material to skill/references/; convert .mdc rules to globs with alwaysApply: false.",
      recommendationKo:
        "SKILL.md 본문은 500줄 이하로 줄이고 상세 자료는 references/로 분리하며, .mdc는 globs 기반 조건부 로드로 바꾸세요.",
      affected: affectedList,
      saveableTokens: startupSaveable,
    });
  }

  // 9. SECRET_EXPOSURE_RISK
  if (secrets.length > 0) {
    findings.push({
      ruleId: "SECRET_EXPOSURE_RISK",
      severity: "critical",
      titleEn: `${secrets.length} potential secret or API credential detected inside config files`,
      titleKo: `설정 파일 내부에서 민감한 API 키/토큰 의심 문자열 ${secrets.length}건이 감지되었습니다`,
      detailEn:
        "Secrets in CLAUDE.md, .mcp.json, or settings files are transmitted on prompts and risk git leaks. All inspection stayed 100% local.",
      detailKo:
        "설정 파일에 포함된 비밀키는 프롬프트 전송 및 Git 유출 위험이 매우 높습니다. (현재 분석은 100% 로컬에서만 수행되었습니다.)",
      recommendationEn:
        "Rotate exposed keys immediately and replace inline values with ${ENV_VAR} references.",
      recommendationKo:
        "감지된 키를 즉시 폐기/재발급하고 설정 파일에서는 ${ENV_VAR} 환경변수 참조로 교체하세요.",
      affected: secrets
        .slice(0, 8)
        .map((s) => `${s.fileName}:${s.line} (${s.kind}: ${s.maskedPreview})`),
      saveableTokens: 0,
    });
  }

  // 10. MISSING_MODULAR_POINTERS
  const unmodularLargeMains = mainInstructionFiles.filter(
    (f) => f.startupTokens > 1_200 && !f.hasModularPointers,
  );
  if (unmodularLargeMains.length > 0) {
    findings.push({
      ruleId: "MISSING_MODULAR_POINTERS",
      severity: unmodularLargeMains.some((f) => f.startupTokens > 2_200)
        ? "warning"
        : "info",
      titleEn: `Monolithic instruction file (${unmodularLargeMains[0].startupTokens.toLocaleString()}t) has no modular @file or .claude/rules/ pointers`,
      titleKo: `단일 지침 파일(${unmodularLargeMains[0].startupTokens.toLocaleString()}토큰)에 @file 또는 .claude/rules/ 모듈 포인터가 없습니다`,
      detailEn:
        "Putting every convention in one file forces the agent to pay full token tax even when only one subsystem is touched.",
      detailKo:
        "모든 규칙을 단일 파일에 몰아넣으면 일부 모듈만 수정할 때도 전체 문서를 매 턴 읽어야 합니다.",
      recommendationEn:
        "Add a lightweight docs/INDEX.md or .claude/rules/ files with path globs.",
      recommendationKo:
        "docs/INDEX.md 또는 경로별 .claude/rules/ 파일로 분리해 필요할 때만 읽게 하세요.",
      affected: unmodularLargeMains.map((f) => f.name),
      saveableTokens: 0,
    });
  }

  // 11. PROMPT_CACHE_BREAKER (Dec 2026 subagent 5-min TTL & prefix invalidation check)
  // Matches CLI scanner.mjs: date-only headers are low-impact INFO; timestamps/dynamic output/changelogs are WARN.
  const prefixBreakers: string[] = [];
  let hasHighImpactBreaker = false;
  for (const f of alwaysFiles) {
    const { hasHigh, hasLow } = scanTopVolatileImpact(f.content, 35);
    const hasLogsInMain =
      (f.kind === "claude_md" || f.kind === "agents_md") &&
      f.sections.some((s) => s.looksLikeChangelog);
    if (hasHigh || hasLogsInMain) {
      hasHighImpactBreaker = true;
      prefixBreakers.push(
        hasHigh
          ? `${f.name} (dynamic/timestamp metadata in top 35 lines)`
          : `${f.name} (append-only changelog mutates prefix)`,
      );
    } else if (hasLow) {
      prefixBreakers.push(`${f.name} (date-only metadata, low impact)`);
    }
  }
  if (prefixBreakers.length > 0) {
    findings.push({
      ruleId: "PROMPT_CACHE_BREAKER",
      severity: hasHighImpactBreaker ? "warning" : "info",
      titleEn: hasHighImpactBreaker
        ? "Volatile header metadata or logs risk invalidating prompt cache (0.05x → 1.25x = 25× cost spike)"
        : "Date-only header metadata detected (low impact — changes once daily vs 1h main TTL)",
      titleKo: hasHighImpactBreaker
        ? "지침 상단의 동적 값·타임스탬프·로그가 프롬프트 캐시 프리픽스를 깨뜨릴 위험이 있습니다 (0.05x → 1.25x = 25배 비용 차이)"
        : "지침 상단에 날짜만 있는 항목이 있습니다 (낮은 영향 — 하루 1회 변경, 메인 캐시 1h TTL)",
      detailEn: hasHighImpactBreaker
        ? "When timestamps, dynamic outputs, or logs in CLAUDE.md/MEMORY.md change between turns or across subagents (5-min cache TTL), cache reads (0.05x) fall back to cache writes (1.25x)."
        : "Date-only values (without HH:MM time) change at most once a day and are unlikely to be the main cause of cache misses against the 1h main-chat cache TTL.",
      detailKo: hasHighImpactBreaker
        ? "CLAUDE.md·MEMORY.md 상단의 시각·타임스탬프·동적 출력이나 로그가 바뀌면 캐시 적중(0.05x)이 깨져 캐시 재작성(1.25x) 비용으로 증가합니다."
        : "시각 정보가 없는 날짜 값은 하루에 한 번만 바뀌며 메인 대화 캐시 TTL(1h) 대비 캐시를 깨는 주원인이 아닙니다.",
      recommendationEn: hasHighImpactBreaker
        ? "Keep static invariant rules at the top of CLAUDE.md and move timestamps/dynamic outputs/handoff status to separate files."
        : "Separation is optional — move date-only metadata only if you want strictly static headers.",
      recommendationKo: hasHighImpactBreaker
        ? "상단에는 고정 규칙만 두고 시각·타임스탬프·동적 출력·로그는 별도 파일로 분리하세요."
        : "필수는 아니며, 상단을 완전히 고정하고 싶을 때만 별도 파일로 옮기세요.",
      affected: prefixBreakers,
      saveableTokens: 0,
    });
  }

  // 12. MEMORY_TRUNCATION_RISK (Claude Code 200-line / 25KB auto-memory cap)
  const truncatedMemories = files.filter(
    (f) => f.kind === "memory_md" && f.truncatedLines > 0,
  );
  if (truncatedMemories.length > 0) {
    const worst = truncatedMemories[0];
    findings.push({
      ruleId: "MEMORY_TRUNCATION_RISK",
      severity: worst.lines > 280 || worst.bytes > 32_000 ? "critical" : "warning",
      titleEn: `MEMORY.md exceeds Claude Code's 200-line / 25KB startup cap (${worst.truncatedLines} lines silently dropped)`,
      titleKo: `MEMORY.md가 Claude Code 200줄 / 25KB 상한을 초과해 하단 ${worst.truncatedLines}줄이 자동 잘림 처리됩니다`,
      detailEn: `${worst.name} is ${worst.lines} lines (${(worst.bytes / 1024).toFixed(1)}KB). Auto-memory truncates everything beyond line ${MEMORY_MAX_LINES} or ${(MEMORY_MAX_BYTES / 1024).toFixed(0)}KB at startup.`,
      detailKo: `${worst.name} 파일은 ${worst.lines}줄(${(worst.bytes / 1024).toFixed(1)}KB)입니다. Claude Code는 시작 시 ${MEMORY_MAX_LINES}줄 또는 ${(MEMORY_MAX_BYTES / 1024).toFixed(0)}KB 이후 내용을 자동으로 잘라냅니다.`,
      recommendationEn:
        "Move detailed topic memories into separate topic files under memory/ and keep MEMORY.md as a compact <150-line index.",
      recommendationKo:
        "세부 기억은 topic 파일로 빼고 MEMORY.md는 150줄 이하 인덱스 역할만 유지하세요.",
      affected: truncatedMemories.map(
        (m) => `${m.name} (${m.lines} lines, ${(m.bytes / 1024).toFixed(1)}KB)`,
      ),
      saveableTokens: 0,
    });
  }

  const severityRank = { critical: 0, warning: 1, info: 2 };
  findings.sort(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      b.saveableTokens - a.saveableTokens,
  );

  return findings;
}
