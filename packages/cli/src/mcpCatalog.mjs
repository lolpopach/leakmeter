import fs from "node:fs";

const bundledCatalogUrl = new URL("../data/mcp-catalog.json", import.meta.url);
const repoSharedCatalogUrl = new URL(
  "../../web/shared/mcp-catalog.json",
  import.meta.url,
);

const catalogPath = fs.existsSync(bundledCatalogUrl)
  ? bundledCatalogUrl
  : repoSharedCatalogUrl;
const CATALOG = JSON.parse(fs.readFileSync(catalogPath, "utf8"));

export const UNKNOWN_MCP_DEFAULT = CATALOG.unknownDefault;
export const MCP_SERVERS = CATALOG.servers;

export function matchMcpServer(serverKey, rawConfig) {
  const command = typeof rawConfig?.command === "string" ? rawConfig.command : "";
  const args = Array.isArray(rawConfig?.args)
    ? rawConfig.args.map((a) => String(a)).join(" ")
    : "";
  const url = typeof rawConfig?.url === "string" ? rawConfig.url : "";
  const haystack = `${serverKey} ${command} ${args} ${url}`.toLowerCase();

  let best = null;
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
        score +=
          normalized.length +
          (serverKey.toLowerCase().includes(normalized) ? 20 : 0);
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
  };
}
