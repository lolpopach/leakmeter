import { beforeAll, describe, expect, it } from "vitest";
import {
  countTokens,
  ensureTokenizerLoaded,
  estimateTokensCalibrated,
} from "@/lib/engine/tokenizer";
import { estimateTokens as cliEstimateTokens } from "../packages/cli/src/scanner.mjs";

const TEN_CORPORA = [
  {
    name: "1. EN Prose",
    text: "Always verify TypeScript compilation and run unit tests before shipping changes to production environments. Never embed API keys inside checked-in config files or markdown manuals. Keep core rules short so startup context stays lean and prompt caching hits on every turn. ".repeat(
      4,
    ),
  },
  {
    name: "2. KO Prose",
    text: "모든 변경 사항은 배포 전에 반드시 타입 체크와 단위 테스트를 통과해야 합니다. 상세한 아키텍처 문서와 변경 이력은 docs 폴더로 분리하여 시작 컨텍스트 비용을 줄이고 프롬프트 캐시 적중률을 유지하세요. ".repeat(
      4,
    ),
  },
  {
    name: "3. Mixed KO+EN CLAUDE.md",
    text: `# ERA Operating Manual\n- Never expose secrets or real user paths.\n- 모든 UI는 라이트 모드 기본, 8px 그리드 정렬, tabular-nums 준수.\n- Run \`npm test && npm run typecheck && npm run build\` before final report.\n## References\n- Architecture: \`@docs/architecture.md\`\n- Deployment: \`@docs/deploy.md\`\n`.repeat(
      3,
    ),
  },
  {
    name: "4. TypeScript Code",
    text: `export async function auditJsonlFilesStreaming(files: File[], days = 7): Promise<number> {\n  const cutoff = Date.now() - days * 86_400_000;\n  let total = 0;\n  for (const file of files) {\n    if (file.lastModified && file.lastModified < cutoff) continue;\n    const chunk = await file.slice(0, Math.min(file.size, 4_194_304)).text();\n    total += chunk.split("\\n").filter((l) => l.includes("usage")).length;\n  }\n  return total;\n}\n`.repeat(
      3,
    ),
  },
  {
    name: "5. Python Code",
    text: `def compute_cache_efficiency(turns: list[dict]) -> dict[str, float]:\n    read_tokens = sum(t.get("cache_read", 0) for t in turns)\n    write_tokens = sum(t.get("cache_creation", 0) for t in turns)\n    denom = max(1, read_tokens + write_tokens)\n    return {"hit_rate": round((read_tokens / denom) * 100, 1), "writes": float(write_tokens)}\n`.repeat(
      3,
    ),
  },
  {
    name: "6. MCP JSON Config",
    text: JSON.stringify(
      {
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
          },
          playwright: {
            command: "npx",
            args: ["@playwright/mcp@latest", "--headless"],
          },
          supabase: {
            command: "npx",
            args: ["-y", "@supabase/mcp-server-supabase@latest", "--project-ref", "abcxyz"],
          },
          context7: {
            command: "npx",
            args: ["-y", "@upstash/context7-mcp"],
          },
        },
      },
      null,
      2,
    ),
  },
  {
    name: "7. Markdown Table",
    text: `| Model | Input / 1M | Cache Read | 1h Cache Write | Context Window |\n|---|---:|---:|---:|---:|\n| Claude Opus 5.5 | $4.00 | 0.05x | 2.0x | 1,000,000 |\n| Claude Sonnet 5.5 | $2.00 | 0.05x | 2.0x | 1,000,000 |\n| Claude Haiku 5.5 | $0.10 -> $0.50 | 0.05x | 2.0x | 1,000,000 |\n| Claude Opus 4.6 | $5.00 | 0.10x | 2.0x | 1,000,000 |\n`.repeat(
      3,
    ),
  },
  {
    name: "8. YAML Frontmatter + Cursor .mdc",
    text: `---\ndescription: Enforce edge worker safety and schema validation across API routes\nglobs: worker/**/*.ts, src/app/api/**/*.ts\nalwaysApply: false\n---\n# Edge Rules\n- Always validate Content-Type and parse JSON safely inside try/catch.\n- Return explicit HTTP 400 or 405 codes with minimal JSON payloads.\n- Never store plaintext emails; hash normalized lowercase addresses with SHA-256.\n`.repeat(
      3,
    ),
  },
  {
    name: "9. Shell / CLI Commands",
    text: `npm test && npm run typecheck && npm run build\nclaude --strict-mcp-config ~/.claude/coding-mcp.json\nnpx wrangler kv namespace create ERA_KV --preview\ncurl -sS -X POST https://example.workers.dev/api/waitlist -H "Content-Type: application/json" -d "{\"email\":\"dev@example.com\"}"\n`.repeat(
      3,
    ),
  },
  {
    name: "10. AGENTS.md Bilingual Checklist",
    text: [
      "# Project Rules & Conventions",
      "- 모든 응답과 문서는 한국어/영문 병기 지원.",
      "- Strict light theme default, 8px spacing, `tabular-nums` alignment.",
      "- Zero secrets, zero placeholders (`// todo` forbidden).",
      "| Route | Method | Auth | Cache |",
      "|---|---|---|---|",
      "| `/api/stats` | GET/POST | Public | KV |",
      "| `/api/waitlist` | POST | Email SHA-256 | KV |",
    ]
      .join("\n")
      .repeat(3),
  },
];

describe("10-corpus tokenizer accuracy & Web/CLI exact parity", () => {
  beforeAll(async () => {
    await ensureTokenizerLoaded();
  });

  it("keeps CLI and Web zero-dep estimators identical and within ±8% of cl100k_base across all 10 corpora", () => {
    for (const c of TEN_CORPORA) {
      const exact = countTokens(c.text);
      const webEst = estimateTokensCalibrated(c.text);
      const cliEst = cliEstimateTokens(c.text);
      expect(cliEst).toBe(webEst);
      const errPct = Math.abs(webEst - exact) / exact;
      expect(errPct, `${c.name}: exact=${exact} est=${webEst}`).toBeLessThanOrEqual(
        0.08,
      );
    }
  });
});
