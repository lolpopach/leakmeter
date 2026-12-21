import catalogData from "@shared/mcp-catalog.json";
import type { McpCatalogEntry, McpProfileName } from "./types";

interface CatalogFile {
  version: string;
  methodologyNote: string;
  unknownDefault: {
    estimatedTools: number;
    estimatedTokens: number;
    tokenRange: [number, number];
  };
  servers: McpCatalogEntry[];
}

const CATALOG = catalogData as unknown as CatalogFile;

export const MCP_CATALOG_VERSION = CATALOG.version;
export const MCP_METHODOLOGY_NOTE = CATALOG.methodologyNote;
export const MCP_SERVERS: McpCatalogEntry[] = CATALOG.servers;
export const UNKNOWN_MCP_DEFAULT = CATALOG.unknownDefault;

export interface McpMatchResult {
  catalogId: string | null;
  displayName: string;
  category: McpCatalogEntry["category"] | "unknown";
  estimatedTools: number;
  estimatedTokens: number;
  tokenRange: [number, number];
  recommendedProfile: McpProfileName;
  isUnknown: boolean;
  noteEn: string;
  noteKo: string;
}

export function matchMcpServer(
  serverKey: string,
  rawConfig: Record<string, unknown>,
): McpMatchResult {
  const command = typeof rawConfig.command === "string" ? rawConfig.command : "";
  const args = Array.isArray(rawConfig.args)
    ? rawConfig.args.map((a) => String(a)).join(" ")
    : "";
  const url = typeof rawConfig.url === "string" ? rawConfig.url : "";
  const haystack = `${serverKey} ${command} ${args} ${url}`.toLowerCase();

  let best: McpCatalogEntry | null = null;
  let bestScore = 0;

  for (const entry of MCP_SERVERS) {
    let score = 0;
    if (serverKey.toLowerCase() === entry.id.toLowerCase()) {
      score += 100;
    }
    for (const alias of entry.aliases) {
      const normalized = alias.toLowerCase().replace(/^"|"$/g, "");
      if (!normalized) continue;
      if (haystack.includes(normalized)) {
        score += normalized.length + (serverKey.toLowerCase().includes(normalized) ? 20 : 0);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  if (best) {
    return {
      catalogId: best.id,
      displayName: `${best.displayName} (${serverKey})`,
      category: best.category,
      estimatedTools: best.estimatedTools,
      estimatedTokens: best.estimatedTokens,
      tokenRange: best.tokenRange,
      recommendedProfile: best.recommendedProfile,
      isUnknown: false,
      noteEn: best.noteEn,
      noteKo: best.noteKo,
    };
  }

  return {
    catalogId: null,
    displayName: `${serverKey} (custom MCP)`,
    category: "unknown",
    estimatedTools: UNKNOWN_MCP_DEFAULT.estimatedTools,
    estimatedTokens: UNKNOWN_MCP_DEFAULT.estimatedTokens,
    tokenRange: UNKNOWN_MCP_DEFAULT.tokenRange,
    recommendedProfile: "ops",
    isUnknown: true,
    noteEn:
      "Custom/unlisted MCP server; estimated conservatively at ~3,200 tokens (1.5k–6k range) until measured via /doctor.",
    noteKo:
      "카탈로그 외 커스텀 MCP 서버입니다. 보수적 추정치(~3,200토큰, 1.5k~6k 범위)를 적용했습니다.",
  };
}
