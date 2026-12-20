# leakmeter

**Leakmeter by ERA** — 서브에이전트 캐시 적중률은 공식 화면에 안 나옵니다. 한 줄로 보여 드립니다. Zero-dependency Claude Code statusline meter & local prompt-cache leak X-Ray.

```text
› 5h 42% ↺2:10 · 캐시 94% · 서브 38% (n=18) ⚠ · 미스 2 도구변경 · TTL 47:12
```
*(위 수치는 전부 데모 예시 · 메인·서브 모두 체인별 첫 턴(콜드스타트) 제외 기준, 1턴 체인은 분모 제외, 표본 n<5면 `서브 --` 표시)*

Official `prompt_cache` and `/usage` track the **main conversation only** (and `subagentStatusLine` was removed in v2.1.323). Leakmeter separates subagent 5m-TTL cache hit rates and >5m expiry ratios in real time alongside main cache, subscriber 5h/7d limits, active TTL countdown, and 7-day observations. Runs 100% locally on Node.js 22+ with **0 bytes uploaded** and **no prompt text read or printed**. Dollar leak (`$`) is shown by default only for API users (when `rate_limits` is absent).

> Observed post-miss limit `%` deltas are **observational only (not causal)** — subscription limits are shared with `claude.ai` and other devices.

## Quick Start

```bash
# Recommended: global install + unified setup (connects statusLine + /leakmeter-doctor + interactive diet with diff & approval)
npm i -g leakmeter && leakmeter init

# Or connect only the direct-path Claude Code statusLine hook (avoids npx startup latency; backs up ~/.claude/settings.json)
leakmeter statusline --install

# Live terminal dashboard (limits, observed deltas, 7-day trend, Main vs Sub, fix summary; hides $ in subscriber mode)
leakmeter watch

# Cause-by-cause cache-miss prescriptions & remediation (backup + --undo)
leakmeter fix
leakmeter fix -i                             # review diff & approve item-by-item
leakmeter fix --apply
leakmeter fix --apply --include-low-impact   # opt-in for date-only header lines

# One-shot 7-day cache X-Ray + startup config audit (emits local #report= hash by default)
leakmeter --sessions 7d
leakmeter --sessions 7d --base-url https://your-viewer.example
```

*(Note: `p95 < 100ms` applies to direct execution via the installed absolute path, not `npx -y`.)*

## Commands

- `leakmeter init [path] [--yes] [--apply] [--lang en|ko] [--no-statusline] [--no-skill]`
  - One-command onboarding: connects `statusLine` and the approval-first `/leakmeter-doctor` skill, then walks through the project context diet item-by-item with diff preview and `.leakmeter-backup` rollback.
  - Non-interactive mode without `--yes` is read-only; `--yes` connects integrations and previews the diet unless `--apply` is also passed.
- `leakmeter statusline [--install] [--lang en|ko] [--transcript <path>]`
  - Reads Claude Code hook stdin JSON (`rate_limits` & `prompt_cache` prioritized when present; falls back to incremental byte-offset JSONL tail reads for older versions/API and always for subagents).
  - Formats TTL >60 minutes as `1h12m`.
  - Deduplicates consecutive identical rate-limit observations `(sid, h5Pct, d7Pct, misses, missRecacheTokens, missCauses)` before appending to the 7-day temp cache log.
  - `--install` writes `node "<abs>/bin/leakmeter.mjs" statusline` to `~/.claude/settings.json` (warns if running from an ephemeral `_npx` cache path). Prints `Already installed` without creating a backup when Leakmeter is already configured. Foreign and legacy `contextdiet` entries are backed up and preserved.
- `leakmeter watch [path] [--days 7] [--interval 3000] [--once]`
  - Live terminal dashboard with 5h/7d limits, observed post-miss deltas ("observational, not causal"), miss cause distribution, prescription summary, 7-day trend, Main vs Subagent split, and config diagnostics. Hides `$` figures in subscriber mode.
- `leakmeter fix [path] [-i|--interactive] [--days 7] [--apply] [--include-low-impact] [--undo] [--json]`
  - `-i` / `--interactive` reviews each action with a read-only, secret-redacted diff preview (`[y]es / [n]o / [d]iff / [a]ll safe / [q]uit`); global and skill-prune actions stay opt-in and default to `N`.
  - Prints cause-by-cause prescriptions (`system_prompt_changed`, `tools_changed`, `ttl_expired_5m`, `subagent_low_hit`, `likely_server_side`) with evidence numbers, line numbers/rule names only (no raw text), and official doc links.
  - For `subagent_low_hit`: measures how often subagent gaps/busts exceeded 5 minutes. Suggests `subagentPromptCacheTtl: "1h"` (v2.1.242+) or per-agent `experimental.cacheTtl: "1h"` (v2.1.248+) **only** when >5m expiry share is high, with the `2.0x` vs `1.25x` (+60%) write cost trade-off and official subscription/API scope. When gaps are short, honestly points to possible prefix changes instead.
  - `--apply` safely moves **high-impact** volatile header lines from `CLAUDE.md` top 35 lines to `docs/volatile-metadata.md` with `.leakmeter-backup` rollback (`--undo`). Date-only (low-impact) lines require `--include-low-impact`.
- `leakmeter [path] [options]`
  - `--project-only`: Skip `~/.claude` and desktop MCP configs.
  - `--sessions [days]`: Audit `~/.claude/projects` JSONL 3-bucket cache anatomy (default: `7d`). Parallel subagents are tracked per agent/file chain.
  - `--apply` / `--undo`: Safely slim `CLAUDE.md` / `AGENTS.md` with `.leakmeter-backup/<timestamp>/` rollback (never deletes unarchived code blocks or protected core sections; validates symlinks stay inside project root; `--undo` also reads legacy `.contextdiet-backup`).
  - `--json` / `--url` / `--base-url <url>`: Emit sanitized JSON or a local `#report=` hash (prepend a viewer URL only when `--base-url` is provided).

## Comparison (verified 2026-12-19)

| Feature | Claude Code `/usage`·`statusLine` | `ccusage statusline` (v20.1.3) | `ccstatusline` (v2.2.34) | `@owloops/claude-powerline` (v1.34.0) | Leakmeter |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `5h`/`7d` limits & reset | Yes (`rate_limits`) | No *(5h billing block est.)* | Yes (with forecast timers) | Yes (`rate_limits`, pace, thresholds) | Supporting readout |
| Main cache hit / misses / causes / timer | Yes (`prompt_cache`, v2.1.251+) | No | Yes (`Cache Misses`, `Last Cache Miss`, `Cache Timer`) | `Cache Timer` (elapsed/remaining) | Supporting readout |
| 24h/7d attribution & `f to fix` | Yes (`d`/`w`, `f to fix` v2.1.305+) | Daily/monthly cost | Daily spend & forecast | Block/weekly usage | — |
| **Live subagent cache split** | **No (main only; `subagentStatusLine` removed v2.1.323)** | No | No *(relies on official `prompt_cache`)* | `--agent` name only | **Yes (`Sub XX% ⚠`)** |
| **Deterministic fix + backup/`--undo`** | General tips / `f` prompt | No | No | No | **Yes (lines, `.mcp.json`, >5m TTL trade-off, `--apply`/`--undo`)** |
| **7d post-miss limit delta log** | No *(single snapshot)* | No | No | No | **Yes (deduped, observed, not causal)** |

Sources (verified 2026-12-19):
- [statusLine docs](https://code.claude.com/docs/en/statusline.md)
- [`/usage` & `f to fix` docs](https://code.claude.com/docs/en/costs.md)
- [Prompt caching docs](https://code.claude.com/docs/en/prompt-caching.md)
- [Sub-agents (`experimental.cacheTtl`) docs](https://code.claude.com/docs/en/sub-agents.md)
- [Claude Code CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- [`ryoppippi/ccusage`](https://github.com/ryoppippi/ccusage/blob/main/docs/guide/statusline.md)
- [`sirmalloc/ccstatusline`](https://github.com/sirmalloc/ccstatusline)
- [`Owloops/claude-powerline`](https://github.com/Owloops/claude-powerline)

## Privacy

- Zero runtime dependencies.
- Reads only numeric `usage` metadata and timestamps from `.jsonl` transcripts.
- Never stores, logs, or transmits prompt text, secrets, or home paths.

## License

MIT
