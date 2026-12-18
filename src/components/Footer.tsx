import {
  ANTHROPIC_PRICING_SOURCE_URL,
  CACHE_WRITE_1H_MULTIPLIER,
  MODEL_PRICINGS,
} from "@/lib/engine/pricing";
import { DICT, type Lang } from "@/lib/i18n";
import { ChevronGlyph } from "./MeterMark";

function fmtUsd(n: number): string {
  const rounded = Math.round(n * 10000) / 10000;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-6) {
    return `$${Math.round(rounded)}`;
  }
  if (Math.abs(rounded * 100 - Math.round(rounded * 100)) < 1e-6) {
    return `$${rounded.toFixed(2)}`;
  }
  return `$${rounded.toFixed(3)}`;
}

function fmtMult(n: number): string {
  if (n >= 1) {
    return Number.isInteger(n) ? `${n.toFixed(1)}×` : `${n}×`;
  }
  return `${n.toFixed(2)}×`;
}

export function Footer({ lang }: { lang: Lang }) {
  const t = DICT[lang];
  const verifiedModels = MODEL_PRICINGS.filter(
    (m) => m.provider === "Anthropic" && m.verified,
  );
  const haikuCliffModel = verifiedModels.find(
    (m) => m.longContextThresholdTokens && m.longContextInputPerMillionUsd,
  );

  return (
    <footer className="mt-10 border-t border-[var(--rule-strong)] bg-[var(--paper)] py-8">
      <div className="mx-auto max-w-6xl space-y-3 px-4 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--ink)]">
            {t.methodologyTitle}
          </h3>
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--ink-muted)]">
            DWG NO. LM-2026-12
          </span>
        </div>

        <p className="max-w-4xl break-keep text-xs leading-relaxed text-[var(--ink-secondary)]">
          {t.methodologySummary}
        </p>

        <details className="group border border-[var(--rule)] bg-[var(--paper-elevated)]">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 font-mono text-[11px] font-semibold text-[var(--ink)] select-none hover:text-[var(--leak-text)] [&::-webkit-details-marker]:hidden">
            <span>{t.methodologyDetailsLabel}</span>
            <ChevronGlyph className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
          </summary>

          <div className="space-y-4 border-t border-[var(--rule)] px-3.5 py-3.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
            <ul className="list-disc space-y-1 pl-4">
              {lang === "ko" ? (
                <>
                  <li>
                    JSONL X-Ray는 4MB 청크 스트리밍으로 숫자형 usage 필드만 로컬 판독합니다.
                  </li>
                  <li>
                    첫 턴 콜드스타트와 정상 대화 증가분은 절감 가능 누수액에서 제외합니다.
                  </li>
                  <li>
                    지침 파일은 지연 로드 cl100k_base BPE로 계산하며 SKILL.md 1단계 및 MEMORY.md 200줄/25KB 상한을 준수합니다.
                  </li>
                </>
              ) : (
                <>
                  <li>
                    JSONL X-Ray streams in 4MB chunks, reading only numeric token usage fields locally.
                  </li>
                  <li>
                    Turn-1 cold starts and normal incremental writes are excluded from avoidable cache-bust totals.
                  </li>
                  <li>
                    Instruction files use lazy-loaded cl100k_base BPE with SKILL.md Level 1 disclosure and MEMORY.md 200-line/25KB truncation.
                  </li>
                </>
              )}
            </ul>

            <div className="overflow-x-auto border border-[var(--rule)]">
              <table className="w-full min-w-[560px] border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--rule-strong)] bg-[var(--paper-recessed)] text-[10px] uppercase tracking-[0.06em] text-[var(--ink)]">
                    <th className="px-3 py-2 font-bold">
                      {lang === "ko" ? "모델" : "Model"}
                    </th>
                    <th className="px-3 py-2 font-bold">
                      {lang === "ko" ? "입력" : "Input"}
                    </th>
                    <th className="px-3 py-2 font-bold">
                      {lang === "ko" ? "5m 쓰기" : "5m Write"}
                    </th>
                    <th className="px-3 py-2 font-bold">
                      {lang === "ko" ? "1h 쓰기" : "1h Write"}
                    </th>
                    <th className="px-3 py-2 font-bold">
                      {lang === "ko" ? "캐시 읽기" : "Cache Read"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {verifiedModels.map((m) => {
                    const modelName = m.label.replace(/\s*\(.*\)$/, "");
                    const write5mUsd = m.inputPerMillionUsd * m.cacheWriteMultiplier;
                    const write1hUsd = m.inputPerMillionUsd * CACHE_WRITE_1H_MULTIPLIER;
                    const readUsd = m.inputPerMillionUsd * m.cachedReadMultiplier;

                    return (
                      <tr key={m.id} className="text-[var(--ink-secondary)]">
                        <td className="px-3 py-1.5 font-sans font-semibold text-[var(--ink)]">
                          {modelName}
                        </td>
                        <td className="px-3 py-1.5">
                          {fmtUsd(m.inputPerMillionUsd)}/M
                        </td>
                        <td className="px-3 py-1.5">
                          {fmtUsd(write5mUsd)}/M ({fmtMult(m.cacheWriteMultiplier)})
                        </td>
                        <td className="px-3 py-1.5">
                          {fmtUsd(write1hUsd)}/M ({fmtMult(CACHE_WRITE_1H_MULTIPLIER)})
                        </td>
                        <td className="px-3 py-1.5">
                          {fmtUsd(readUsd)}/M ({fmtMult(m.cachedReadMultiplier)})
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
              {haikuCliffModel?.longContextThresholdTokens &&
              haikuCliffModel.longContextInputPerMillionUsd ? (
                <span>
                  {lang === "ko"
                    ? `* ${haikuCliffModel.label.replace(/\s*\(.*\)$/, "")} ${haikuCliffModel.longContextThresholdTokens / 1000}K 초과 시 입력 ${fmtUsd(haikuCliffModel.longContextInputPerMillionUsd)}/M (${Math.round(haikuCliffModel.longContextInputPerMillionUsd / haikuCliffModel.inputPerMillionUsd)}×)`
                    : `* ${haikuCliffModel.label.replace(/\s*\(.*\)$/, "")} >${haikuCliffModel.longContextThresholdTokens / 1000}K long-context tier: ${fmtUsd(haikuCliffModel.longContextInputPerMillionUsd)}/M (${Math.round(haikuCliffModel.longContextInputPerMillionUsd / haikuCliffModel.inputPerMillionUsd)}×)`}
                </span>
              ) : null}
              <a
                href={ANTHROPIC_PRICING_SOURCE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono underline underline-offset-4 hover:text-[var(--leak-text)]"
              >
                {lang === "ko" ? "공식 단가 출처: " : "Source: "}
                {ANTHROPIC_PRICING_SOURCE_URL}
              </a>
            </div>
          </div>
        </details>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule)] pt-3 font-mono text-[11px] text-[var(--ink-muted)]">
          <span>Leakmeter by ERA · Zero-upload architecture · MCP catalog v2026.12</span>
          <span>LOCAL CLIENT-SIDE ENGINE · 0 BYTES UPLOADED</span>
        </div>
      </div>
    </footer>
  );
}
