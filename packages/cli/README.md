# Leakmeter

**See where your AI coding agent loses its prompt cache, and fix it.** Works with Claude Code, Codex CLI and OpenCode.

```text
5h 42% ↺2:10 · Cache 94% · Sub 48% (n=18) ⚠ · Miss 2 tools · TTL 47:11 → fix
```

Claude Code shows the cache hit rate of your main conversation, but leaves out your subagents. Leakmeter measures both, names the cause of each miss, and helps you fix the ones you can.

- **Local only.** No uploads, no telemetry, no runtime dependencies.
- **Asks first.** You can see a diff before each change, and undo it with one command.

## Quick start

Needs Node.js 22 or newer.

```bash
npm i -g leakmeter
leakmeter init
```

`init` connects the Claude Code status line, then walks you through suggested fixes one at a time. Nothing changes until you say yes.

## Commands

| Command | What it does |
| :-- | :-- |
| `leakmeter init` | Set up the status line and review fixes, step by step |
| `leakmeter watch` | Live dashboard |
| `leakmeter fix` | Rank what would save you the most and explain cache misses. Add `-i` to review fixes, `--undo` to revert |
| `leakmeter skills` | Find skills and MCP servers you have not used lately |
| `leakmeter doctor` | Print a checkup prompt for Claude. Add `--install-skill` to get `/leakmeter-doctor` |
| `leakmeter report` | Cache report per agent and project. Add `--json` for scripts, `--hide-paths` to share it |
| `leakmeter .` | Your top three savings, then a scan of the current project |

Run any command with `--help` for its options. Add `--lang ko` for Korean.

## Privacy

Leakmeter makes no network requests. It reads session logs and config files on your machine, and keeps token counts, timestamps, IDs, project paths, and model, tool and skill names in `~/.cache/leakmeter`. It never saves or prints your prompts or the model's replies.

If `~/.claude.json` holds a GitHub token in plain text, Leakmeter runs `gh auth token` to see if the two match. It never saves or sends the result.

`fix` saves full copies of the files it changes in `.leakmeter-backup/`, which git ignores. If a file held a token, so does its backup.

[Screenshots, FAQ and full reference on GitHub](https://github.com/lolpopach/leakmeter) · MIT
