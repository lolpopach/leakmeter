import type { SecretFinding } from "./types";

interface SecretPattern {
  kind: string;
  regex: RegExp;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    kind: "Anthropic API Key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    kind: "Stripe Live Key",
    regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
  },
  {
    kind: "OpenAI API Key",
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    kind: "GitHub Token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  },
  {
    kind: "GitHub Fine-Grained PAT",
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    kind: "Google / Gemini API Key",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    kind: "npm Access Token",
    regex: /\bnpm_[A-Za-z0-9]{20,}\b/g,
  },
  {
    kind: "AWS Access Key ID",
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    kind: "Slack Token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    kind: "Private Key Block",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
  },
  {
    kind: "JWT Bearer Token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
];

const BEARER_HEADER_RE =
  /Authorization\s*:\s*Bearer\s+([A-Za-z0-9._-]{16,})/gi;

const INLINE_ENV_ASSIGNMENT =
  /(?:^|\s|["'])([A-Z0-9_]*(?:API_KEY|SECRET_KEY|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_KEY|NPM_TOKEN|_TOKEN|_KEY))["']?\s*[:=]\s*["']?([^\s"'`,;}{]{12,})(["']?)/g;

const IGNORED_ENV_KEY_PREFIX =
  /^(?:SHA256|SHA512|MD5|HASH|CHECKSUM|PUBLIC)_/i;

const INLINE_PLACEHOLDER_RE =
  /(?:your[_-]|example|fake|demo|sample|placeholder|dummy|changeme|replace[_-]?me|redact|process\.env|\$\{|<[a-z_]+>|x{6,}|0{8,}|123456)/i;

const STRICT_PREFIX_PLACEHOLDER_RE =
  /(?:your[_-]|example|fake|demo|sample|placeholder|dummy|changeme|replace[_-]?me|redact|process\.env|\$\{|<[a-z_]+>|x{6,})/i;

export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 2)}••••`;
  }
  return `${trimmed.slice(0, 6)}••••••${trimmed.slice(-4)}`;
}

export function scanSecrets(text: string, fileName: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seenPerLine = new Set<string>();
  const lines = text.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;

    for (const pattern of SECRET_PATTERNS) {
      pattern.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.regex.exec(lineText)) !== null) {
        const value = match[0];
        if (
          pattern.kind === "OpenAI API Key" &&
          (value.startsWith("sk-ant-") || value.startsWith("sk_live_"))
        ) {
          continue;
        }
        if (STRICT_PREFIX_PLACEHOLDER_RE.test(value)) {
          continue;
        }
        const dedupKey = `${lineNum}:${value}`;
        if (seenPerLine.has(dedupKey)) continue;
        seenPerLine.add(dedupKey);

        findings.push({
          id: `sec-${fileName}-${lineNum}-${findings.length}`,
          fileName,
          line: lineNum,
          kind: pattern.kind,
          maskedPreview: maskSecretValue(value),
        });
      }
    }

    BEARER_HEADER_RE.lastIndex = 0;
    let bearerMatch: RegExpExecArray | null;
    while ((bearerMatch = BEARER_HEADER_RE.exec(lineText)) !== null) {
      const tokenVal = bearerMatch[1] ?? "";
      if (STRICT_PREFIX_PLACEHOLDER_RE.test(tokenVal)) continue;
      const dedupKey = `${lineNum}:${tokenVal}`;
      if (seenPerLine.has(dedupKey)) continue;
      seenPerLine.add(dedupKey);

      findings.push({
        id: `sec-${fileName}-${lineNum}-${findings.length}`,
        fileName,
        line: lineNum,
        kind: "Bearer Token",
        maskedPreview: maskSecretValue(tokenVal),
      });
    }

    INLINE_ENV_ASSIGNMENT.lastIndex = 0;
    let envMatch: RegExpExecArray | null;
    while ((envMatch = INLINE_ENV_ASSIGNMENT.exec(lineText)) !== null) {
      const keyName = envMatch[1]?.replace(/["':=\s]/g, "") ?? "SECRET";
      const val = envMatch[2] ?? "";
      if (IGNORED_ENV_KEY_PREFIX.test(keyName)) continue;
      if (INLINE_PLACEHOLDER_RE.test(val)) continue;
      const dedupKey = `${lineNum}:${val}`;
      if (seenPerLine.has(dedupKey)) continue;
      seenPerLine.add(dedupKey);

      findings.push({
        id: `sec-${fileName}-${lineNum}-${findings.length}`,
        fileName,
        line: lineNum,
        kind: `Inline ${keyName}`,
        maskedPreview: maskSecretValue(val),
      });
    }
  });

  return findings;
}

export function anonymizePath(inputPath: string): string {
  return inputPath
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~");
}

export function redactSensitiveText(text: string): string {
  let out = anonymizePath(text);

  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern.regex, (m) =>
      STRICT_PREFIX_PLACEHOLDER_RE.test(m)
        ? m
        : `[REDACTED:${maskSecretValue(m)}]`,
    );
  }

  out = out.replace(BEARER_HEADER_RE, (full, tokenVal: string) => {
    if (STRICT_PREFIX_PLACEHOLDER_RE.test(tokenVal)) return full;
    return full.replace(tokenVal, `[REDACTED:${maskSecretValue(tokenVal)}]`);
  });

  out = out.replace(
    INLINE_ENV_ASSIGNMENT,
    (full, keyName: string, val: string, suffix: string) => {
      if (
        IGNORED_ENV_KEY_PREFIX.test(keyName) ||
        INLINE_PLACEHOLDER_RE.test(val)
      ) {
        return full;
      }
      const sep = full.includes("=") ? "=" : ": ";
      return `${keyName}${sep}[REDACTED:${maskSecretValue(val)}]${suffix}`;
    },
  );

  return out;
}
