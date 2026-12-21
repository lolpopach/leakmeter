<div align="center">

<img src="docs/assets/icon.svg" width="72" alt="">

# Leakmeter

**See where your AI coding agent loses its prompt cache, and fix it.**

[![npm](https://img.shields.io/npm/v/leakmeter?color=D9412B)](https://www.npmjs.com/package/leakmeter)
[![CI](https://github.com/lolpopach/leakmeter/actions/workflows/ci.yml/badge.svg)](https://github.com/lolpopach/leakmeter/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/leakmeter)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#quick-start) · [What it does](#what-it-does) · [Does it help?](#how-much-does-it-help) · [Commands](#commands) · [Privacy](#privacy) · [FAQ](#faq) · [Reference](docs/reference.md)

<img src="docs/assets/statusline.svg" width="729" alt="Status line: 5h limit 42%, cache 94%, subagents 48%, 2 misses caused by tools, 47 minutes until the cache expires">

</div>

Coding agents resend the whole conversation on every turn. A prompt cache makes the repeated part cheap, until a long break or a changed tool list throws it away and you pay to rebuild it.

Claude Code shows the cache hit rate of your main conversation. It leaves out your **subagents**, whose cache expires after 5 minutes by default. Leakmeter measures both, names the cause of each miss, and helps you fix the ones you can.

- **Local only.** No uploads, no telemetry, no runtime dependencies.
- **Asks first.** You see a diff for each change, and everything can be undone.
- **Claude Code, Codex CLI and OpenCode.**

## Quick start

Needs Node.js 22 or newer.

```bash
npm i -g leakmeter
leakmeter init
```

`init` connects the Claude Code status line, then walks you through suggested fixes one at a time. Nothing changes until you say yes.

## What it does

### Watch your cache live

```bash
leakmeter watch
```

Hit rate for the main conversation and subagents, what caused each miss, a 7-day trend, and problems in your config.

<img src="docs/assets/watch.svg" width="729" alt="The watch dashboard: limits, hit rates, 7-day trend, worst sessions and config warnings">

### Fix what is wasting context

```bash
leakmeter fix -i
```

Finds long history sections in instruction files, timestamps that break the cache, and unused skills. Press `d` to see the diff and `y` to apply it. `leakmeter fix --undo` puts your files back, unless you edited them since.

<img src="docs/assets/fix.svg" width="822" alt="Interactive fix: shows a diff, asks before each change, then reports startup context going from 4,676 to 3,554 tokens">

<sub>All screenshots are real CLI output on made-up demo data. Your numbers will differ. Regenerate them with <code>node scripts/readme-screens.mjs</code>.</sub>

## How much does it help?

<img src="docs/assets/before-after.svg" width="760" alt="Before and after keeping the prompt cache. Re-reading 100,000 tokens: $0.50 to $0.02, 96% cheaper. Waiting for the first word: 11.5 to 2.4 seconds, 79% less waiting. A subagent that pauses twice: 3.75x to 2.10x, 44% cheaper.">

Each pair is the best case for one situation: the cache was lost, or it was kept. They are not an average saving, and they do not add up. Leakmeter itself saves nothing. It finds these misses and helps you avoid the ones you can.

**Waiting time.** Anthropic [measured](https://claude.com/blog/prompt-caching) 11.5 seconds to the first word without a cache and 2.4 seconds with one, for a 100,000-token prompt. That was in 2024 on an older model, so today's times will differ.

**What a miss costs.** Claude Opus 5.5 with 100,000 tokens of context, input price only:

| The same 100,000 tokens | API price | Compared with a hit |
| :-- | --: | --: |
| Read from the cache | $0.02 | 1x |
| Rebuilt with a 5-minute cache | $0.50 | 25x |
| Rebuilt with a 1-hour cache | $0.80 | 40x |

**Subagents that pause.** A subagent pauses for 5 to 60 minutes, then continues. Total cost of keeping its context cached, relative to the normal input price:

| Long pauses | 5-minute cache (default) | 1-hour cache | Difference |
| :-- | --: | --: | --: |
| 0 | 1.25x | 2.00x | **60% more** |
| 1 | 2.50x | 2.05x | 18% less |
| 2 | 3.75x | 2.10x | 44% less |

Leakmeter measures your pauses and suggests the 1-hour cache only when many are longer than 5 minutes.

**Slimming instruction files.** Most projects have nothing to gain here. We checked the 1,000 most-starred GitHub repositories on 2026-12-21:

| | Result |
| :-- | --: |
| Repositories with a `CLAUDE.md` or `AGENTS.md` | 398 |
| Median size of that file | 1,594 tokens |
| Files with a section Leakmeter offers to move | 19 (4.8%) |
| Median reduction in those 19, if you approve every move | 10% |
| Files changed by `--apply` without asking | 0 |

Many of the offered sections were still useful guidance, so read each one before you approve it. Files that collect dated logs gain more: the made-up demo above drops 24%.

<sub>Prices are from <a href="https://platform.claude.com/docs/en/about-claude/pricing">Anthropic's price list</a>, checked 2026-12-21. Subscribers pay with limits instead, and Anthropic does not publish how misses count toward them. Token counts are estimates. Repeat the check with <code>node scripts/benchmark-public.mjs</code>.</sub>

## Commands

| Command | What it does |
| :-- | :-- |
| `leakmeter init` | Set up the status line and review fixes, step by step |
| `leakmeter watch` | Live dashboard |
| `leakmeter fix` | Explain cache misses. Add `-i` to review fixes, `--undo` to revert |
| `leakmeter skills` | Find skills and MCP servers you never use |
| `leakmeter doctor` | Print a checkup prompt for Claude. Add `--install-skill` to get `/leakmeter-doctor` |
| `leakmeter report` | Cache report per agent and project. Add `--json` for scripts |
| `leakmeter .` | One-time scan of the current project |

Output is in English. Add `--lang ko` for Korean. Every flag is in the [reference](docs/reference.md).

## How it compares

These tools do different jobs. Claude Code shows one status line at a time, and `init` keeps yours if you already have one. `watch` and `fix` work either way.

| | Claude Code built-in | [ccusage](https://github.com/ryoppippi/ccusage) | [ccstatusline](https://github.com/sirmalloc/ccstatusline) | Leakmeter |
| :-- | :-: | :-: | :-: | :-: |
| Subscription limits | ✅ | – | ✅ | ✅ |
| Main conversation cache | ✅ | – | ✅ | ✅ |
| **Subagent cache hit rate** | – | – | – | ✅ |
| **Fixes with diff and undo** | – | – | – | ✅ |
| Cost over time | ✅ | ✅ | ✅ | Basic |

<sub>Checked 2026-12-19. Versions and sources are in the <a href="docs/reference.md#comparison-details">reference</a>.</sub>

## Privacy

Leakmeter makes no network requests.

- **It reads** your agents' session logs and config files, on your machine.
- **It keeps** token counts, timestamps, IDs, project paths, and the names of models, tools and skills, in `~/.cache/leakmeter`.
- **It never saves or prints** your prompts or the model's replies. Secrets in config files are masked on screen.
- **Backups are full copies.** `fix` saves the original files in `.leakmeter-backup/`, which git ignores. If a file held a token, so does its backup.

## FAQ

<details>
<summary><b>Will this make my agent less accurate?</b></summary>

Measuring changes nothing. Fixes can matter, because moving text out of `CLAUDE.md` means the agent no longer reads it at startup. Without asking, `--apply` moves only dated history and timestamps. Any other long section needs your yes in `fix -i`, where you can read all of it first. Every line is kept in `docs/` or a skill, with a pointer to moved sections.
</details>

<details>
<summary><b>Can it stop every cache miss?</b></summary>

No. Many misses come from taking a break longer than the cache lasts, and no tool can prevent that. Leakmeter shows how many of yours are that kind.
</details>

<details>
<summary><b>Why don't I see dollar amounts?</b></summary>

Subscribers pay with limits, not per token, so Leakmeter shows tokens. Use `--mode api` with `watch`, `fix` or `report` to see API prices.
</details>

<details>
<summary><b>How do I remove it?</b></summary>

Delete the `statusLine` entry from `~/.claude/settings.json` and the `~/.claude/skills/leakmeter-doctor` folder, then run `npm rm -g leakmeter`.
</details>

## Contributing

Bug reports and pull requests are welcome.

```bash
git clone https://github.com/lolpopach/leakmeter && cd leakmeter
npm install
npm test && npm run typecheck
npm run cli -- watch      # run the CLI from source
```

| Folder | Contents |
| :-- | :-- |
| `packages/cli` | The `leakmeter` CLI |
| `packages/orca-plugin` | Sidebar plugin for [Orca](https://github.com/stablyai/orca) (not yet tested inside the app) |
| `packages/web` | Website and share-card viewer |
| `tests` | Test suite |

## License

[MIT](LICENSE)
