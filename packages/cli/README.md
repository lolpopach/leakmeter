# leakmeter

**Leakmeter by ERA** — Zero-dependency Claude Code statusline meter & local prompt-cache leak X-Ray.

Measures cache hit rate, main vs. sidechain subagent hit-rate gap, active 5m/1h prompt-cache TTL countdown, and avoidable mid-session cache-bust cost (excluding Turn-1 cold starts and normal incremental growth). Runs 100% locally on Node.js 22+ with **0 bytes uploaded** and **no prompt text read or printed**.

## Quick Start

```bash
# Install into ~/.claude/settings.json (backs up; never overwrites an existing statusLine)
npx -y leakmeter statusline --install

# Live terminal dashboard (7-day trend, Main vs Sub, Top 5 worst sessions, config summary)
npx -y leakmeter watch

# One-shot 7-day cache X-Ray + startup config audit
npx -y leakmeter --sessions 7d
```

## Commands

- `leakmeter statusline [--install] [--lang ko|en] [--transcript <path>]`
  - Reads Claude Code hook stdin JSON and prints a 1-line status readout using incremental byte-offset tail reads (`p95 < 100ms`).
  - `--install` writes `npx -y leakmeter statusline` to `~/.claude/settings.json` after creating a timestamped backup. Existing `statusLine` entries are never overwritten; legacy `contextdiet` entries are recognized as Leakmeter's own.
- `leakmeter watch [path] [--days 7] [--interval 3000] [--once]`
  - Live terminal dashboard with 7-day daily trend, Main vs Subagent split, anonymized Top 5 leak sessions, and config diagnostics.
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
