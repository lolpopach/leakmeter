# Leakmeter

**See which habits use up your coding agent's limits, ranked from your own logs, and fix them.** Works with Claude Code, Codex CLI and OpenCode. If you use more than one, the savings ranking covers them together.

```text
5h 42% ↺2:10 · Cache 94% · Sub 48% (n=18) ⚠ · Miss 2 tools · TTL 47:11 → fix
```

Claude Code shows the cache hit rate of your main conversation, but leaves out your subagents. Leakmeter measures both, names the cause of each miss, and helps you fix the ones you can.

- **Local only.** No uploads, no telemetry, no runtime dependencies.
- **Asks first.** `fix -i` can show the exact change before each step, and one command undoes it.

## Quick start

Needs Node.js 22 or newer. Try it without installing:

```bash
npx leakmeter
```

It reads your last 30 days of logs on your machine and shows what would have saved the most. Made-up demo data:

```text
What would save you the most, on the same model
  1. Compact before breaks longer than an hour  about -33% [breaks]
     /compact keep exact values and decisions, before you step away
  2. Start fresh when you come back to a new topic  about -23% [clear]
     /clear (assumes half of your returns are new topics)
  3. Compact automatically at 300k tokens  about -18% [window]
     turn it on in leakmeter fix -i (reversible; a summary can lose details)
Only if you want to (answers may change)
  · Do half of your Opus work with Sonnet  about -25% [model]
     start everyday conversations on Sonnet; if it gets stuck, start a new one (switching midway rebuilds the cache)
  Estimates: your last 30 days (2,200 requests) replayed at API prices. They overlap, so don't add them up.
  Not for you? Hide it for good: leakmeter --hide window
```

Like it? Install it and connect the live status line:

```bash
npm i -g leakmeter
leakmeter init
```

`init` connects the Claude Code status line, then walks you through suggested fixes one at a time. It asks before every change. For the status line and the `/leakmeter-doctor` skill, Enter means yes; for fixes, Enter means no.

## Is it safe to run?

- **Looking changes nothing.** Changes need your approval, or a flag such as `--apply`.
- **Your text is never deleted.** Sections move to `docs/` or a skill. Every line is checked afterwards, and everything is put back if one is missing.
- **Your code is never touched.** Only `CLAUDE.md`, `AGENTS.md`, `docs/`, `.claude/` and, if you approve it, tokens in `.mcp.json`. With your approval or `--global`, also Claude Code's settings and skills in your home folder.
- **It shows why something counts as unused,** such as "last used 10 months ago (5 uses in total)". Skills are set aside in a folder, never deleted.
- **Undo is exact.** `leakmeter fix --undo` restores the original files byte for byte, and stops if you edited one since.

Don't take our word for it: [paste this prompt into your own agent](https://github.com/lolpopach/leakmeter#ask-your-own-agent) and let it look for problems.

## Commands

| Command | What it does |
| :-- | :-- |
| `leakmeter init` | Set up the status line and review fixes, step by step |
| `leakmeter open` | What was wasted, the ranking, unused skills and config problems as a page in your browser |
| `leakmeter watch` | Live dashboard |
| `leakmeter fix` | Rank what would save you the most and explain cache misses. Add `-i` to review fixes, `--undo` to revert |
| `leakmeter skills` | Find skills and MCP servers you have not used lately |
| `leakmeter doctor` | Print a checkup prompt for Claude. Add `--install-skill` to get `/leakmeter-doctor` |
| `leakmeter report` | Cache report per agent and project. Add `--json` for scripts, `--hide-paths` to share it |
| `leakmeter .` | Your top three savings, then a scan of the current project |

Run any command with `--help` for its options. Add `--lang ko` for Korean.

## Privacy

Leakmeter makes no network requests. It reads session logs and config files on your machine, and keeps token counts, timestamps, IDs, project paths, the names of models, tools, skills and shell commands, and file extensions in `~/.cache/leakmeter`. It never saves or prints your prompts or the model's replies.

If `~/.claude.json` holds a GitHub token in plain text, Leakmeter runs `gh auth token` to see if the two match. It never saves or sends the result.

`fix` saves full copies of the files it changes in `.leakmeter-backup/`, which git ignores. If a file held a token, so does its backup.

[Screenshots, FAQ and full reference on GitHub](https://github.com/lolpopach/leakmeter) · MIT
