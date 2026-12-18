import { beforeAll, describe, expect, it } from "vitest";
import {
  countBytes,
  countLines,
  countTokens,
  ensureTokenizerLoaded,
  estimateTokensCalibrated,
  isExactBpeLoaded,
} from "@/lib/engine/tokenizer";

describe("tokenizer (lazy cl100k_base + calibrated fallback)", () => {
  beforeAll(async () => {
    const loaded = await ensureTokenizerLoaded();
    expect(loaded).toBe(true);
    expect(isExactBpeLoaded()).toBe(true);
  });

  it("returns 0 for empty string", () => {
    expect(countTokens("")).toBe(0);
    expect(estimateTokensCalibrated("")).toBe(0);
    expect(countLines("")).toBe(0);
    expect(countBytes("")).toBe(0);
  });

  it("counts English, Korean, and TypeScript consistently", () => {
    const en = "Always run npm run typecheck before finishing a task.";
    const ko = "작업이 끝나기 전에 반드시 타입 체크를 실행하세요.";
    const code = "export async function hello(x: number) { return x * 2; }";

    expect(countTokens(en)).toBeGreaterThan(6);
    expect(countTokens(ko)).toBeGreaterThan(10);
    expect(countTokens(code)).toBeGreaterThan(10);
    expect(countTokens(en)).toBe(countTokens(en));
  });

  it("keeps calibrated fallback within ±12% of cl100k_base BPE across corpora", () => {
    const corpora = [
      "Always verify TypeScript compilation and run unit tests before shipping changes to production environments. ".repeat(5),
      "모든 변경 사항은 배포 전에 반드시 타입 체크와 단위 테스트를 통과해야 합니다. 상세한 아키텍처 문서는 분리하세요. ".repeat(5),
      "export async function runAudit(files: string[]) { return files.map((f) => f.trim()); }\n".repeat(6),
    ];
    for (const sample of corpora) {
      const exact = countTokens(sample);
      const est = estimateTokensCalibrated(sample);
      const errRatio = Math.abs(est - exact) / exact;
      expect(errRatio).toBeLessThan(0.12);
    }
  });

  it("does not throw on special token substrings and counts UTF-8 bytes", () => {
    const sneaky = "Literal <|endoftext|> and <|fim_prefix|> inside markdown";
    expect(() => countTokens(sneaky)).not.toThrow();
    expect(countTokens(sneaky)).toBeGreaterThan(5);
    expect(countBytes("hello\n한글")).toBe(12);
  });
});
