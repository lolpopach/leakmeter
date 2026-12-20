import { matchMcpServer } from "./mcpCatalog";
import { anonymizePath, scanSecrets } from "./secrets";
import { countBytes, countLines, countTokens } from "./tokenizer";
import type {
  ConfigFileInput,
  ConfigFileKind,
  FileLoadMode,
  FrontmatterInfo,
  ParsedFile,
  ParsedMcpServer,
  ParsedSection,
  SecretFinding,
} from "./types";

export const MEMORY_MAX_LINES = 200;
export const MEMORY_MAX_BYTES = 25_600;

const POINTER_RE =
  /(?:@[a-zA-Z0-9_./-]+\.(?:md|txt|json|ya?ml|ts|tsx|js|py)|(?:\bdocs\/|\b\.claude\/)[a-zA-Z0-9_./-]+)/;

const IMPORT_PATH_RE = /(?:^|\s)@([a-zA-Z0-9_./-]+\.(?:md|txt))/g;

const CHANGELOG_HEADING_RE =
  /\b(changelog|history|progress|session\s*log|diary|decision\s*log|updates?|recent\s*changes)\b|변경|이력|로그|일지|히스토리|진행\s*기록|이어받기/i;

const BULLET_DATE_LINE_RE =
  /^\s*[-*•]\s*(?:\*\*)?(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\/\d{1,2}\s*[:\-–])/;

const CORE_HEADING_RE =
  /\b(core|invariant|security|rules?|commands?|stack|verify|verification|contract|architecture|constraints?|setup|decisions?|current\s+status|active\s+state)\b|보안|필수|핵심|명령|규칙|원칙|검증|결정|지금\s*상태|현재\s*상태/i;

const INVARIANT_LINE_RE =
  /\b(never|always|must\s+not|do\s+not|critical|secret|rls|typecheck|security)\b|절대|반드시|금지/gi;

export function classifyFile(name: string, content: string): ConfigFileKind {
  const lower = name.replace(/\\/g, "/").toLowerCase();
  const base = lower.split("/").pop() ?? lower;

  if (
    base === ".mcp.json" ||
    base === "mcp.json" ||
    base === "mcp_config.json" ||
    base === "claude_desktop_config.json" ||
    base === ".claude.json" ||
    base === "settings.json" ||
    base === "settings.local.json" ||
    base === "hooks.json" ||
    base.endsWith("-mcp.json")
  ) {
    return "mcp_config";
  }

  if (base === "skill.md" || (lower.includes("/skills/") && base.endsWith(".md"))) {
    return "skill_md";
  }

  if (lower.includes(".claude/rules/") && base.endsWith(".md")) {
    return "claude_rule";
  }

  if (
    base === ".cursorrules" ||
    base.endsWith(".mdc") ||
    lower.includes(".cursor/rules/")
  ) {
    return "cursor_rules";
  }

  if (base === "memory.md" || base === "note.md" || lower.endsWith("/.claude/note.md")) {
    return "memory_md";
  }

  if (
    base === "agents.md" ||
    base === "gemini.md" ||
    base === "copilot-instructions.md"
  ) {
    return "agents_md";
  }

  if (base === "claude.md" || base.includes("claude.md")) {
    return "claude_md";
  }

  if (base.endsWith(".json") || base.endsWith(".jsonc")) {
    if (/"mcpServers"|"mcp_servers"|"hooks"/i.test(content)) {
      return "mcp_config";
    }
  }

  const trimmed = content.trim();
  if (trimmed.startsWith("{") && /"mcpServers"|"mcp_servers"/i.test(trimmed)) {
    return "mcp_config";
  }

  return "other_config";
}

export function parseFrontmatter(content: string): FrontmatterInfo | undefined {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return undefined;

  const body = match[1];
  const info: FrontmatterInfo = {};
  for (const line of body.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const rawVal = kv[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name") info.name = rawVal;
    if (key === "description") info.description = rawVal;
    if (key === "globs") info.globs = rawVal;
    if (key === "paths") info.paths = rawVal;
    if (key === "alwaysApply") info.alwaysApply = rawVal.toLowerCase() === "true";
  }
  return info;
}

export function stripJsonCommentsAndTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      } else if (ch === "\n") {
        out += ch;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    out += ch;
  }

  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return cleaned;
}

function finalizeSection(
  fileId: string,
  fileName: string,
  index: number,
  heading: string,
  level: number,
  startLine: number,
  endLine: number,
  linesArr: string[],
): ParsedSection {
  const text = linesArr.join("\n");
  let inFence = false;
  let fenceLen = 0;
  let maxSingleFence = 0;
  let totalCodeLines = 0;
  let consecutiveTableRows = 0;
  let maxTableRows = 0;
  let bulletDateLines = 0;

  for (const line of linesArr) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      if (inFence) {
        maxSingleFence = Math.max(maxSingleFence, fenceLen);
        inFence = false;
        fenceLen = 0;
      } else {
        inFence = true;
        fenceLen = 0;
      }
      continue;
    }
    if (inFence) {
      fenceLen++;
      totalCodeLines++;
      continue;
    }
    if (BULLET_DATE_LINE_RE.test(line)) {
      bulletDateLines++;
    }
    if (/^\|.+\|$/.test(trimmed)) {
      consecutiveTableRows++;
      maxTableRows = Math.max(maxTableRows, consecutiveTableRows);
    } else {
      consecutiveTableRows = 0;
    }
  }

  if (inFence) {
    maxSingleFence = Math.max(maxSingleFence, fenceLen);
  }

  const looksLikeChangelog =
    CHANGELOG_HEADING_RE.test(heading) || bulletDateLines >= 3;

  const invariantMatches = (text.match(INVARIANT_LINE_RE) ?? []).length;
  const isProtectedCore =
    !looksLikeChangelog &&
    (CORE_HEADING_RE.test(heading) || invariantMatches >= 2);

  return {
    id: `${fileId}::sec-${index}`,
    fileId,
    fileName,
    heading,
    level,
    startLine,
    endLine,
    tokens: countTokens(text),
    lines: linesArr.length,
    codeBlockLines: totalCodeLines,
    hasLargeCodeBlock: maxSingleFence > 20 || maxTableRows > 15,
    looksLikeChangelog,
    hasModularPointers: POINTER_RE.test(text),
    isProtectedCore,
    text,
  };
}

export function parseMarkdownSections(
  content: string,
  fileId: string,
  fileName: string,
): ParsedSection[] {
  const rawLines = content.split(/\r?\n/);
  if (rawLines.length === 0 || content.trim().length === 0) return [];

  const sections: ParsedSection[] = [];
  let inFence = false;
  let currentHeading = "(Preamble)";
  let currentLevel = 0;
  let currentStart = 1;
  let currentLines: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      currentLines.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        if (currentLines.some((l) => l.trim().length > 0)) {
          sections.push(
            finalizeSection(
              fileId,
              fileName,
              sections.length,
              currentHeading,
              currentLevel,
              currentStart,
              i,
              currentLines,
            ),
          );
        }
        currentHeading = headingMatch[2].trim();
        currentLevel = headingMatch[1].length;
        currentStart = i + 1;
        currentLines = [line];
        continue;
      }
    }

    currentLines.push(line);
  }

  if (currentLines.some((l) => l.trim().length > 0)) {
    sections.push(
      finalizeSection(
        fileId,
        fileName,
        sections.length,
        currentHeading,
        currentLevel,
        currentStart,
        rawLines.length,
        currentLines,
      ),
    );
  }

  return sections;
}

function collectMcpMaps(
  root: Record<string, unknown>,
): Array<{ scopeLabel: string; servers: Record<string, unknown> }> {
  const maps: Array<{ scopeLabel: string; servers: Record<string, unknown> }> = [];

  const directKeys = ["mcpServers", "mcp_servers", "servers"] as const;
  for (const key of directKeys) {
    const candidate = root[key];
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      maps.push({
        scopeLabel: "global",
        servers: candidate as Record<string, unknown>,
      });
    }
  }

  const mcpNested = root.mcp;
  if (mcpNested && typeof mcpNested === "object" && !Array.isArray(mcpNested)) {
    const nestedServers = (mcpNested as Record<string, unknown>).servers;
    if (
      nestedServers &&
      typeof nestedServers === "object" &&
      !Array.isArray(nestedServers)
    ) {
      maps.push({
        scopeLabel: "mcp",
        servers: nestedServers as Record<string, unknown>,
      });
    }
  }

  const projects = root.projects;
  if (projects && typeof projects === "object" && !Array.isArray(projects)) {
    for (const [projPath, projVal] of Object.entries(
      projects as Record<string, unknown>,
    )) {
      if (projVal && typeof projVal === "object" && !Array.isArray(projVal)) {
        const projMcp = (projVal as Record<string, unknown>).mcpServers;
        if (projMcp && typeof projMcp === "object" && !Array.isArray(projMcp)) {
          maps.push({
            scopeLabel: anonymizePath(projPath),
            servers: projMcp as Record<string, unknown>,
          });
        }
      }
    }
  }

  return maps;
}

export function parseMcpConfig(
  content: string,
  fileId: string,
  fileName: string,
): {
  servers: ParsedMcpServer[];
  hooksCount: number;
  parseError?: string;
} {
  try {
    const cleaned = stripJsonCommentsAndTrailingCommas(content);
    const parsed = JSON.parse(cleaned) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { servers: [], hooksCount: 0, parseError: "Expected JSON object" };
    }

    const root = parsed as Record<string, unknown>;
    const maps = collectMcpMaps(root);
    const servers: ParsedMcpServer[] = [];
    const seenIds = new Set<string>();

    for (const { scopeLabel, servers: map } of maps) {
      for (const [serverKey, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const rawObj = raw as Record<string, unknown>;
        if (rawObj.disabled === true) continue;

        const match = matchMcpServer(serverKey, rawObj);
        const scopedName =
          scopeLabel === "global" || scopeLabel === "mcp"
            ? serverKey
            : `${serverKey} (${scopeLabel})`;

        let id = `mcp-${fileId}-${serverKey}`.replace(/[^a-zA-Z0-9_-]/g, "_");
        while (seenIds.has(id)) {
          id = `${id}_${seenIds.size}`;
        }
        seenIds.add(id);

        servers.push({
          id,
          name: scopedName,
          fileId,
          fileName,
          catalogId: match.catalogId,
          displayName: match.displayName,
          category: match.category,
          estimatedTools: match.estimatedTools,
          estimatedTokens: match.estimatedTokens,
          tokenRange: match.tokenRange,
          recommendedProfile: match.recommendedProfile,
          isUnknown: match.isUnknown,
          isEstimate: true,
          noteEn: match.noteEn,
          noteKo: match.noteKo,
          rawConfig: rawObj,
        });
      }
    }

    let hooksCount = 0;
    if (root.hooks && typeof root.hooks === "object") {
      for (const val of Object.values(root.hooks as Record<string, unknown>)) {
        if (Array.isArray(val)) hooksCount += val.length;
        else if (val) hooksCount += 1;
      }
    }

    return { servers, hooksCount };
  } catch (err) {
    return {
      servers: [],
      hooksCount: 0,
      parseError: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
}

function extractImports(content: string): string[] {
  const imports = new Set<string>();
  let inFence = false;

  for (const line of content.split(/\r?\n/)) {
    if (/^(?:```|~~~)/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    IMPORT_PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IMPORT_PATH_RE.exec(line)) !== null) {
      if (m[1]) imports.add(m[1].replace(/^\.\//, ""));
    }
  }
  return Array.from(imports);
}

function computeFileLoadProfile(params: {
  kind: ConfigFileKind;
  name: string;
  content: string;
  tokens: number;
  lines: number;
  frontmatter?: FrontmatterInfo;
}): {
  loadMode: FileLoadMode;
  startupTokens: number;
  onDemandTokens: number;
  truncatedLines: number;
} {
  const { kind, name, content, tokens, lines, frontmatter } = params;
  const lower = name.toLowerCase();

  if (kind === "skill_md") {
    const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
    const startupTokens = fmMatch
      ? countTokens(fmMatch[0])
      : Math.min(80, tokens);
    return {
      loadMode: "frontmatter_only",
      startupTokens,
      onDemandTokens: Math.max(0, tokens - startupTokens),
      truncatedLines: 0,
    };
  }

  if (kind === "cursor_rules") {
    const isAlways =
      lower.endsWith(".cursorrules") || frontmatter?.alwaysApply === true;
    return isAlways
      ? {
          loadMode: "always",
          startupTokens: tokens,
          onDemandTokens: 0,
          truncatedLines: 0,
        }
      : {
          loadMode: "on_demand",
          startupTokens: 0,
          onDemandTokens: tokens,
          truncatedLines: 0,
        };
  }

  if (kind === "claude_rule") {
    const hasScopedGlobs = Boolean(frontmatter?.globs || frontmatter?.paths);
    return hasScopedGlobs
      ? {
          loadMode: "on_demand",
          startupTokens: 0,
          onDemandTokens: tokens,
          truncatedLines: 0,
        }
      : {
          loadMode: "always",
          startupTokens: tokens,
          onDemandTokens: 0,
          truncatedLines: 0,
        };
  }

  if (kind === "memory_md") {
    const rawLines = content.split(/\r?\n/);
    const activeLines: string[] = [];
    let activeBytes = 0;
    let truncatedLines = 0;

    for (let i = 0; i < rawLines.length; i++) {
      const lineBytes = countBytes(`${rawLines[i]}\n`);
      if (i < MEMORY_MAX_LINES && activeBytes + lineBytes <= MEMORY_MAX_BYTES) {
        activeLines.push(rawLines[i]);
        activeBytes += lineBytes;
      } else {
        truncatedLines = rawLines.length - i;
        break;
      }
    }

    const activeTokens =
      truncatedLines > 0 ? countTokens(activeLines.join("\n")) : tokens;
    return {
      loadMode: "always",
      startupTokens: activeTokens,
      onDemandTokens: 0,
      truncatedLines: Math.max(0, truncatedLines),
    };
  }

  return {
    loadMode: "always",
    startupTokens: tokens,
    onDemandTokens: 0,
    truncatedLines: 0,
  };
}

export function parseConfigFiles(inputs: ConfigFileInput[]): {
  files: ParsedFile[];
  mcpServers: ParsedMcpServer[];
  secrets: SecretFinding[];
} {
  const files: ParsedFile[] = [];
  const mcpServers: ParsedMcpServer[] = [];
  const secrets: SecretFinding[] = [];

  inputs.forEach((input, idx) => {
    const cleanName = anonymizePath(input.name || `config-${idx + 1}.md`);
    const cleanPath = anonymizePath(input.path || cleanName);
    const id =
      input.id || `file-${idx}-${cleanName.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const kind = classifyFile(cleanName, input.content);
    const content = input.content ?? "";

    secrets.push(...scanSecrets(content, cleanName));

    if (kind === "mcp_config") {
      const mcpResult = parseMcpConfig(content, id, cleanName);
      mcpServers.push(...mcpResult.servers);
      files.push({
        id,
        name: cleanName,
        path: cleanPath,
        kind,
        loadMode: "mcp_config",
        tokens: 0,
        startupTokens: 0,
        onDemandTokens: 0,
        lines: countLines(content),
        bytes: countBytes(content),
        truncatedLines: 0,
        imports: [],
        unresolvedImports: [],
        sections: [],
        hasModularPointers: false,
        hooksCount: mcpResult.hooksCount,
        parseError: mcpResult.parseError,
        content,
      });
      return;
    }

    const frontmatter = parseFrontmatter(content);
    const sections = parseMarkdownSections(content, id, cleanName);
    const hasModularPointers = POINTER_RE.test(content);
    const tokens = countTokens(content);
    const lines = countLines(content);
    const bytes = countBytes(content);
    const imports = extractImports(content);

    const loadProfile = computeFileLoadProfile({
      kind,
      name: cleanName,
      content,
      tokens,
      lines,
      frontmatter,
    });

    files.push({
      id,
      name: cleanName,
      path: cleanPath,
      kind,
      loadMode: loadProfile.loadMode,
      tokens,
      startupTokens: loadProfile.startupTokens,
      onDemandTokens: loadProfile.onDemandTokens,
      lines,
      bytes,
      truncatedLines: loadProfile.truncatedLines,
      imports,
      unresolvedImports: [],
      sections,
      frontmatter,
      hasModularPointers,
      hooksCount: 0,
      content,
    });
  });

  // Resolve @imports against loaded files
  const knownNames = new Set(
    files.flatMap((f) => {
      const norm = f.name.replace(/\\/g, "/").replace(/^\.\//, "");
      const base = norm.split("/").pop() ?? norm;
      return [norm, base];
    }),
  );

  for (const f of files) {
    f.unresolvedImports = f.imports.filter(
      (imp) => !knownNames.has(imp) && !knownNames.has(imp.split("/").pop() ?? imp),
    );
  }

  return { files, mcpServers, secrets };
}
