import type { Tiktoken } from "js-tiktoken/lite";

let cachedEncoder: Tiktoken | null = null;
let loadingPromise: Promise<boolean> | null = null;

/**
 * Calibrated zero-dependency BPE approximation matching cl100k_base within ±8%
 * across EN, KO, code, JSON, YAML, and Markdown tables before BPE loads lazily.
 */
export function estimateTokensCalibrated(text: string): number {
  if (!text) return 0;

  let tokens = 0;
  const newlines = (text.match(/\r?\n/g) ?? []).length;
  const mergedNewlinePunct = (text.match(/[;,{}:]\r?\n/g) ?? []).length;
  const indentRuns = (text.match(/ {2,}/g) ?? []).reduce(
    (sum, run) => sum + Math.ceil(run.length / 4),
    0,
  );
  tokens +=
    Math.max(0, newlines * 0.76 - mergedNewlinePunct * 0.3) + indentRuns * 0.45;

  const numericSeps = (text.match(/\d[.,]\d/g) ?? []).length;
  tokens += numericSeps * 0.36;

  const inlineCodeSeps = (text.match(/`/g) ?? []).length;
  tokens += inlineCodeSeps * 0.16;

  const body = text.replace(/\r?\n/g, " ");
  const parts =
    body.match(
      /[A-Za-z]+|\d+|[\uAC00-\uD7A3]|[\u3040-\u30FF\u4E00-\u9FFF]|\s?\||\s?[^\s|A-Za-z0-9\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]+/g,
    ) ?? [];

  for (const p of parts) {
    if (p[0] === " ") {
      const sym = p.slice(1);
      if (sym === "|") tokens += 1.0;
      else if (/^(.)\1{2,}$/.test(sym)) tokens += 1.1;
      else tokens += sym.length === 1 ? 0.74 : Math.max(1, sym.length * 0.56);
      continue;
    }
    const code = p.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      tokens += 1.29;
    } else if (
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x4e00 && code <= 0x9fff)
    ) {
      tokens += 1.35;
    } else if (/^[A-Za-z]+$/.test(p)) {
      const caps = (p.slice(1).match(/[A-Z]/g) ?? []).length;
      tokens +=
        (p.length <= 10 ? 0.97 : 1 + (p.length - 8) / 5.2) + caps * 0.23;
    } else if (/^\d+$/.test(p)) {
      tokens += Math.ceil(p.length / 2.7);
    } else if (p === "|") {
      tokens += 1.0;
    } else if (/^(.)\1{2,}$/.test(p)) {
      tokens += 1.1;
    } else {
      tokens += p.length === 1 ? 0.58 : Math.max(1.0, p.length * 0.6);
    }
  }

  return Math.round(tokens);
}

/**
 * Lazily loads js-tiktoken/lite and cl100k_base rank table on demand so the
 * initial page load stays lightweight (~74% smaller First Load JS).
 */
export async function ensureTokenizerLoaded(): Promise<boolean> {
  if (cachedEncoder) return true;
  if (!loadingPromise) {
    loadingPromise = Promise.all([
      import("js-tiktoken/lite"),
      import("js-tiktoken/ranks/cl100k_base"),
    ])
      .then(([{ Tiktoken: TiktokenCtor }, rankModule]) => {
        cachedEncoder = new TiktokenCtor(rankModule.default);
        return true;
      })
      .catch(() => {
        loadingPromise = null;
        return false;
      });
  }
  return loadingPromise;
}

export function isExactBpeLoaded(): boolean {
  return cachedEncoder !== null;
}

/**
 * Counts tokens using loaded cl100k_base BPE when initialized, or calibrated
 * synchronous estimation until ensureTokenizerLoaded() resolves.
 */
export function countTokens(text: string): number {
  if (!text) return 0;
  if (cachedEncoder) {
    return cachedEncoder.encode(text, "all", []).length;
  }
  return estimateTokensCalibrated(text);
}

export function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

const utf8Encoder = new TextEncoder();

export function countBytes(text: string): number {
  if (!text) return 0;
  return utf8Encoder.encode(text).length;
}
