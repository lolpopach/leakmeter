import { redactSensitiveText } from "./secrets";
import type {
  AuditReport,
  CrossAgentDirective,
  CrossAgentDriftFinding,
  CrossAgentSyncResult,
} from "./types";

type AgentFamily = "claude" | "agents" | "cursor";

const DIRECTIVE_SIGNAL_RE =
  /\b(always|never|must|avoid|prefer|use|run|do\s+not|strictly|keep|ensure)\b|반드시|절대|금지|사용|유지/i;
const NEVER_RE = /\b(never|must\s+not|do\s+not|avoid)\b|절대\s*금지|하지\s*말|금지/i;
const ALWAYS_RE = /\b(always|must|ensure)\b|반드시|항상/i;

function mapKindToFamily(kind: string): AgentFamily | null {
  if (kind === "claude_md" || kind === "claude_rule") return "claude";
  if (kind === "agents_md") return "agents";
  if (kind === "cursor_rules") return "cursor";
  return null;
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

function normalizeDirective(line: string): string {
  return line
    .trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function wordSet(norm: string): Set<string> {
  return new Set(
    norm
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z0-9가-힣_-]/g, ""))
      .filter((w) => w.length >= 3 && !/^(always|never|must|not|the|and|for|with|this|that|use)$/.test(w)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

function detectDomainConflictTopic(norm: string): { topic: string; value: string } | null {
  if (/\b(?:use|with|prefer|run)\s+pnpm\b|\bpnpm\s+(?:test|run|install)\b/.test(norm)) {
    return { topic: "package-manager", value: "pnpm" };
  }
  if (/\b(?:use|with|prefer|run)\s+bun\b|\bbun\s+(?:test|run|install)\b/.test(norm)) {
    return { topic: "package-manager", value: "bun" };
  }
  if (/\b(?:use|with|prefer|run)\s+yarn\b|\byarn\s+(?:test|run|install)\b/.test(norm)) {
    return { topic: "package-manager", value: "yarn" };
  }
  if (/\b(?:use|with|prefer|run)\s+npm\b|\bnpm\s+(?:test|run|install)\b/.test(norm)) {
    return { topic: "package-manager", value: "npm" };
  }
  if (/\bdark\s*(?:mode|theme)\s*(?:by\s*default|default)|\b다크\s*모드\s*기본/.test(norm)) {
    return { topic: "default-theme", value: "dark" };
  }
  if (/\blight\s*(?:mode|theme)\s*(?:by\s*default|default)|\b라이트\s*모드\s*기본/.test(norm)) {
    return { topic: "default-theme", value: "light" };
  }
  return null;
}

/**
 * Analyzes instruction parity & contradictions across Claude Code (CLAUDE.md),
 * Codex/OpenCode (AGENTS.md), and Cursor (.cursorrules / .mdc), generating
 * synchronized canonical outputs from unified core directives.
 */
export function analyzeCrossAgentSync(report: AuditReport): CrossAgentSyncResult {
  const directives: CrossAgentDirective[] = [];
  const familiesSet = new Set<AgentFamily>();
  const rawSeenNorms = new Set<string>();
  const canonicalRawRules: string[] = [];

  for (const file of report.files) {
    const family = mapKindToFamily(file.kind);
    if (!family) continue;
    familiesSet.add(family);

    const body = stripFrontmatter(file.content ?? "");
    let inFence = false;
    let inChangelogSection = false;
    let idx = 0;

    for (const rawLine of body.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (/^(?:```|~~~)/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (/^#{1,3}\s+/.test(trimmed)) {
        inChangelogSection =
          /\b(changelog|history|progress|session\s*log)\b|변경|이력|로그/i.test(trimmed);
        continue;
      }
      if (inChangelogSection) continue;
      if (
        trimmed.length < 18 ||
        trimmed.endsWith(":") ||
        !DIRECTIVE_SIGNAL_RE.test(trimmed)
      ) {
        continue;
      }

      const cleanedRaw = redactSensitiveText(trimmed.replace(/^[-*•]\s+/, ""));
      const norm = normalizeDirective(cleanedRaw);
      const polarity: CrossAgentDirective["polarity"] = NEVER_RE.test(norm)
        ? "never"
        : ALWAYS_RE.test(norm)
          ? "always"
          : "neutral";

      const domain = detectDomainConflictTopic(norm);
      directives.push({
        id: `${file.name}:${++idx}`,
        normalized: norm,
        raw: cleanedRaw,
        sourceFile: file.name,
        family,
        polarity,
        topic: domain?.topic,
      });

      if (!rawSeenNorms.has(norm)) {
        rawSeenNorms.add(norm);
        canonicalRawRules.push(cleanedRaw);
      }
    }
  }

  const familiesPresent = Array.from(familiesSet);
  const findings: CrossAgentDriftFinding[] = [];
  const conflictPairKeys = new Set<string>();

  // 1. Domain contradictions (package manager, default theme, always vs never opposites)
  for (let i = 0; i < directives.length; i++) {
    const a = directives[i];
    const domA = detectDomainConflictTopic(a.normalized);
    const wordsA = wordSet(a.normalized);

    for (let j = i + 1; j < directives.length; j++) {
      const b = directives[j];
      const domB = detectDomainConflictTopic(b.normalized);

      if (domA && domB && domA.topic === domB.topic && domA.value !== domB.value) {
        const pairKey = `${domA.topic}:${[domA.value, domB.value].sort().join(":")}`;
        if (!conflictPairKeys.has(pairKey)) {
          conflictPairKeys.add(pairKey);
          findings.push({
            id: `conflict-${findings.length + 1}`,
            kind: "contradiction",
            severity: "critical",
            titleEn: `Conflicting ${domA.topic} directive (${domA.value} vs ${domB.value})`,
            titleKo: `${domA.topic} 지침 충돌 (${domA.value} vs ${domB.value})`,
            detailEn: `"${a.sourceFile}" specifies ${domA.value}, while "${b.sourceFile}" specifies ${domB.value}. Agents will oscillate on commands/output.`,
            detailKo: `"${a.sourceFile}"는 ${domA.value}, "${b.sourceFile}"는 ${domB.value}을 지시하여 에이전트가 일관성 없이 동작할 수 있습니다.`,
            affectedFiles: Array.from(new Set([a.sourceFile, b.sourceFile])),
          });
        }
        continue;
      }

      if (
        ((a.polarity === "always" && b.polarity === "never") ||
          (a.polarity === "never" && b.polarity === "always")) &&
        jaccard(wordsA, wordSet(b.normalized)) >= 0.48
      ) {
        const key = [a.id, b.id].sort().join("|");
        if (!conflictPairKeys.has(key)) {
          conflictPairKeys.add(key);
          findings.push({
            id: `opposite-${findings.length + 1}`,
            kind: "contradiction",
            severity: "critical",
            titleEn: `Opposite polarity rules across agent configs`,
            titleKo: `에이전트 지침 간 정반대 규칙 충돌 감지`,
            detailEn: `"${a.raw.slice(0, 70)}" (${a.sourceFile}) conflicts with "${b.raw.slice(0, 70)}" (${b.sourceFile}).`,
            detailKo: `"${a.raw.slice(0, 60)}" (${a.sourceFile}) 규칙이 "${b.raw.slice(0, 60)}" (${b.sourceFile})와 상충합니다.`,
            affectedFiles: Array.from(new Set([a.sourceFile, b.sourceFile])),
          });
        }
      }
    }
  }

  // 2. Multi-agent coverage drift
  const missingByFamily: Record<AgentFamily, CrossAgentDirective[]> = {
    claude: [],
    agents: [],
    cursor: [],
  };

  if (familiesPresent.length >= 2) {
    const familyWordSets = new Map<AgentFamily, Set<string>[]>();
    for (const fam of familiesPresent) {
      familyWordSets.set(
        fam,
        directives.filter((d) => d.family === fam).map((d) => wordSet(d.normalized)),
      );
    }

    const coreDirectives = directives.filter(
      (d) => d.polarity === "always" || d.polarity === "never",
    );
    const seenMissingNorms = new Set<string>();

    for (const d of coreDirectives) {
      const w = wordSet(d.normalized);
      if (w.size < 2) continue;
      for (const fam of familiesPresent) {
        if (fam === d.family) continue;
        const peerSets = familyWordSets.get(fam) ?? [];
        const matched = peerSets.some((pw) => jaccard(w, pw) >= 0.45);
        if (!matched) {
          const mKey = `${fam}:${d.normalized}`;
          if (!seenMissingNorms.has(mKey)) {
            seenMissingNorms.add(mKey);
            missingByFamily[fam].push(d);
          }
        }
      }
    }

    for (const fam of familiesPresent) {
      const missed = missingByFamily[fam];
      if (missed.length > 0) {
        const targetLabel =
          fam === "claude" ? "CLAUDE.md" : fam === "agents" ? "AGENTS.md" : ".cursor/rules/*.mdc";
        findings.push({
          id: `drift-${fam}`,
          kind: "drift",
          severity: missed.length >= 3 ? "warning" : "info",
          titleEn: `${missed.length} invariant rule(s) missing from ${targetLabel}`,
          titleKo: `${targetLabel}에 핵심 불변 규칙 ${missed.length}건 누락됨`,
          detailEn: `Rules declared in ${Array.from(new Set(missed.map((m) => m.sourceFile))).join(", ")} are absent in ${targetLabel} (e.g., "${missed[0].raw.slice(0, 68)}").`,
          detailKo: `${Array.from(new Set(missed.map((m) => m.sourceFile))).join(", ")}의 규칙이 ${targetLabel}에 빠져 있습니다 (예: "${missed[0].raw.slice(0, 56)}").`,
          affectedFiles: Array.from(new Set([targetLabel, ...missed.map((m) => m.sourceFile)])),
        });
      }
    }
  }

  const contradictionCount = findings.filter((f) => f.kind === "contradiction").length;
  const totalMissingCount =
    missingByFamily.claude.length +
    missingByFamily.agents.length +
    missingByFamily.cursor.length;

  const parityScore = Math.max(
    0,
    Math.min(100, 100 - contradictionCount * 18 - totalMissingCount * 6),
  );

  const syncedRules =
    canonicalRawRules.length > 0
      ? canonicalRawRules.slice(0, 24)
      : [
          "Always run project verification (`npm test && npm run typecheck && npm run build`) before declaring work done.",
          "Never commit secrets, API keys, or personal paths into repository files.",
          "Keep core startup instructions under 100 lines and offload detailed references to `@docs/`.",
        ];

  const ruleBullets = syncedRules.map((r) => `- ${r}`).join("\n");

  const canonicalClaudeMd = [
    "# CLAUDE.md — Synced Core Invariants (Prompt-Cache Safe)",
    "# Keep this prefix static. Move deep specs to @docs/ and scoped rules to .claude/rules/.",
    "",
    "## Core Invariants",
    ruleBullets,
    "",
    "## On-Demand Context",
    "- Detailed architecture, schemas & history → `@docs/INDEX.md`",
    "",
  ].join("\n");

  const canonicalAgentsMd = [
    "# AGENTS.md — Synchronized Cross-Agent Contract",
    "<!-- Generated by Leakmeter Cross-Agent Sync for Codex / Antigravity / OpenCode -->",
    "",
    "## Non-Negotiable Directives",
    ruleBullets,
    "",
    "## References",
    "- Load subsystem docs only on demand from `docs/INDEX.md`.",
    "",
  ].join("\n");

  const canonicalCursorMdc = [
    "---",
    "description: Core project invariants synchronized across CLAUDE.md and AGENTS.md",
    "alwaysApply: true",
    "---",
    "# Core Project Contract",
    "",
    ruleBullets,
    "",
  ].join("\n");

  return {
    familiesPresent,
    parityScore,
    totalDirectives: canonicalRawRules.length,
    findings,
    canonicalClaudeMd,
    canonicalAgentsMd,
    canonicalCursorMdc,
  };
}
