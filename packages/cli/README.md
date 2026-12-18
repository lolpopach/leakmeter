# leakmeter

**Leakmeter by ERA** — Zero-dependency Claude Code statusline meter & local prompt-cache leak X-Ray.

Measures subscriber 5h/7d limits alongside main cache hit rate, subagent 5m-TTL hit rate (omitted by official `/usage` & `statusLine`), miss causes, active TTL countdown, and 7-day history. Runs 100% locally on Node.js 22+ with **0 bytes uploaded** and **no prompt text read or printed**. Dollar leak (`$`) is shown by default only for API users (when `rate_limits` is absent).

> Observed post-miss limit `%` deltas are **observational only (not causal)** — subscription limits are shared with `claude.ai` and other devices.

## Quick Start

```bash
# Install into ~/.claude/settings.json (backs up; never overwrites an existing statusLine)
npx -y leakmeter statusline --install

# Live terminal dashboard (limits, observed deltas, 7-day trend, Main vs Sub, fix summary)
npx -y leakmeter watch

# Cause-by-cause cache-miss prescriptions (--apply safely moves CLAUDE.md volatile header lines)
npx -y leakmeter fix

# One-shot 7-day cache X-Ray + startup config audit
npx -y leakmeter --sessions 7d
```

## Commands

- `leakmeter statusline [--install] [--lang ko|en] [--transcript <path>]`
  - Reads Claude Code hook stdin JSON (`rate_limits` & `prompt_cache` prioritized when present; falls back to incremental byte-offset JSONL tail reads for older versions/API and always for subagents).
  - Logs compact 7-day rate-limit observations (`ts`, hashed session, `5h %`, `resets_at`, `misses`, `miss_recache_tokens`) to the temp cache folder (size-capped; never diffs across `resets_at` boundaries).
  - `--install` writes `npx -y leakmeter statusline` to `~/.claude/settings.json` after creating a timestamped backup. Existing `statusLine` entries are never overwritten; legacy `contextdiet` entries are recognized as Leakmeter's own.
- `leakmeter watch [path] [--days 7] [--interval 3000] [--once]`
  - Live terminal dashboard with 5h/7d limits, observed post-miss deltas ("observational, not causal"), miss cause distribution, prescription summary, 7-day trend, Main vs Subagent split, and config diagnostics.
- `leakmeter fix [path] [--days 7] [--apply] [--undo] [--json]`
  - Prints cause-by-cause prescriptions (`system_prompt_changed`, `tools_changed`, `ttl_expired_5m`, factual subagent stats, `likely_server_side`) with evidence numbers, line numbers/rule names only (no raw text), and official doc links.
  - `--apply` safely moves volatile header lines from `CLAUDE.md` top 35 lines to `docs/volatile-metadata.md` with `.leakmeter-backup` rollback (`--undo`).
- `leakmeter [path] [options]`
  - `--project-only`: Skip `~/.claude` and desktop MCP configs.
  - `--sessions [days]`: Audit `~/.claude/projects` JSONL 3-bucket cache anatomy (default: `7d`).
  - `--apply` / `--undo`: Safely slim `CLAUDE.md` / `AGENTS.md` with `.leakmeter-backup/<timestamp>/` rollback (`--undo` also reads legacy `.contextdiet-backup`).
  - `--json` / `--url`: Emit sanitized JSON or a local `#report=` URL hash.

## Privacy

- Zero runtime dependencies.
- Reads only numeric `usage` metadata and timestamps from `.jsonl` transcripts.
- Never stores, logs, or transmits prompt text, secrets, or home paths.

## License

MIT
