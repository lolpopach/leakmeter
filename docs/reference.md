# Leakmeter reference

[← README](../README.md)

- [Commands](#commands)
- [How the numbers work](#how-the-numbers-work)
- [Supported agents](#supported-agents)
- [Subagent cache lifetime](#subagent-cache-lifetime)
- [Orca plugin](#orca-plugin)
- [Website and deployment](#website-and-deployment)
- [Comparison details](#comparison-details)
- [Sources](#sources)

## Commands

Run any command with `--help` for the complete list of options.

### `init`

Connects the status line and the `/leakmeter-doctor` skill, then reviews project fixes one by one.

| Flag | Effect |
| :-- | :-- |
| `--yes` | Connect without asking. Fixes are only previewed |
| `--yes --apply` | Also apply the safe project fixes |
| `--no-statusline`, `--no-skill` | Skip that part |

Without a terminal and without `--yes`, `init` changes nothing.

### `statusline`

Prints one line from the data Claude Code sends it. `--install` adds it to `~/.claude/settings.json` after making a backup, and never replaces another tool's status line.

### `watch`

| Key | Action |
| :-- | :-- |
| `f` | Preview fixes |
| `s` | Skills |
| `u` | Undo the last fix |
| `r` | Refresh |
| `q` | Quit |

Useful flags: `--days <N>`, `--once` to print one frame and exit, `--mode subscriber` or `--mode api`.

### `fix`

| Flag | Effect |
| :-- | :-- |
| `-i` | Review each change with a diff |
| `--plan` | Show the plan, change nothing |
| `--apply` | Apply the safe project fixes. Moving other long sections or `.mcp.json` secrets needs `-i` |
| `--global` | Also allow changes under `~/.claude` and `~/.claude.json` |
| `--prune-unused-skills` | Move skills unused for 3 months to `skills.disabled/`, and show when each was last used. New skills and skills that other config mentions stay |
| `--include-low-impact` | Also move header lines that contain only a date |
| `--undo` | Restore the latest backup. Add `--global` for global changes, including the status line and skills Leakmeter installed |

`--undo` stops if you edited a file after the fix, so your edits are not lost. For global JSON files it reverts only the keys Leakmeter changed. Your original files stay in the backup folder.

What `--apply` guarantees:

- Text is moved, never deleted. If any line would go missing, everything is rolled back.
- Only dated history sections and timestamps move. A history section stays if any line in it looks like a rule or an `@import`.
- The undo record is saved before each change, so an interrupted run can be undone.
- Text never moves from a file git ignores to one it tracks.

Unknown or contradictory options stop the command with exit code 2 before anything changes.

### `open`

`leakmeter open [path]` saves one HTML page in `~/.cache/leakmeter/leakmeter.html`, readable only by you, and opens it in your default browser. It covers what was wasted, the savings ranking and unused skills (all 30 days), and config problems in the project.

**Wasted** is the share of your cost, at API prices, that went to text the request before had in the cache and that had to be paid for again. It counts only the difference to the cached price. Text that is new, and the re-read after `/compact` or a rewind, is not waste. The `report` command's older "cache bust" numbers also include those, so they are higher.

The page is a snapshot: run the command again to refresh it. It only shows things; fixes stay in `leakmeter fix -i`.

| Option | Meaning |
| :-- | :-- |
| `--no-open` | Only save the page and print its path, for example over SSH |
| `--lang <en\|ko>` | Page language (default `en`) |

A browser installed as a Snap cannot read `~/.cache`. Use `--cache-dir` with a folder that is not hidden.

### `skills`, `doctor`, `report`

- `skills` lists skills, MCP servers and plugins with no recorded use in the last 14 days. `--init <template>` creates a small starter skill.
- **Where the dates come from.** For skills: the record Claude Code keeps in `~/.claude.json`, which goes back further than its logs. Without that record, Leakmeter uses the last 30 days of logs and says so. For MCP servers there is no such record, so Leakmeter saves the dates it sees each time you run `leakmeter` or `fix`. The first run can prove 30 days at most, and it grows from there. If you do not run it for a month, the count starts again. All dates are for this computer only.
- `doctor --install-skill` adds `/leakmeter-doctor` to Claude Code. `--project` installs it in the current project only.
- `report --json` prints cache data per agent and project. `--cwd <path>` limits it to one project. `--hide-paths` replaces project paths with `project 1`, `project 2` and so on, so you can share the output.

### Savings ranking

`leakmeter` shows the top three and `leakmeter fix` shows all of them. It reads Claude Code, Codex and OpenCode logs, and names any agent it leaves out for having fewer than 100 requests in the last 30 days. `--agent codex` looks at one agent only.

Each percentage comes from replaying your real requests with one habit changed, at API prices. With nothing changed, the replay of Claude Code logs gives exactly the audited cost.

| Suggestion | What the replay assumes |
| :-- | :-- |
| Half of your Opus work with Sonnet | The same number of tokens at Sonnet prices, chosen when a conversation starts: switching midway rebuilds the cache. It does not measure quality |
| Compact before breaks over an hour | You do it every time the conversation is over 120k tokens |
| Compact automatically | At 300k tokens, or 200k if that saves at least 5 points more |
| `/clear` or `/new` when you come back | Half of your returns are new topics |
| Turn off unused MCP servers | Servers with no call in about 30 days, with estimated tool sizes. Needs that many days of logs |
| Call the advisor half as often | Half of the recorded advisor cost |

- The size of a conversation after compacting comes from your own compactions. With fewer than three, it is a typical first request plus 45k tokens. Every compaction also pays for a 5k-token summary and 20k tokens of reading files again.
- The rows overlap, so they do not add up. `leakmeter fix` also replays the ones that keep your model and advisor together, without the fresh starts.
- With several agents, percentages are of their total cost. Each agent gets its own auto-compact row, because each has its own setting: `fix -i` for Claude Code, `model_auto_compact_token_limit` in `~/.codex/config.toml`, `compaction.buffer` in `opencode.json`. Leakmeter does not edit the last two.
- Unused MCP servers, the advisor, effort and the before/after comparison are Claude Code only.
- Requests to models without an official price are left out and counted. Codex and OpenCode compactions are recognised by a lasting drop in conversation size.
- Sonnet, the advisor and effort can change the answers you get, so they are listed apart under "Only if you want to".
- `--hide <names>` stops showing advice for good: `model`, `breaks`, `window`, `clear`, `mcp`, `advisor`, `effort`. Hidden advice is not offered in `fix -i` either. `--hide none` shows everything again. The choice is stored in `~/.config/leakmeter`.
- Subscriptions: Anthropic does not publish how limits are weighted, so your limits may move differently.

`leakmeter fix -i` can set `autoCompactWindow` in `~/.claude/settings.json`. It never happens with `--apply` or `--yes`. It is not offered if another setting would override it. `leakmeter fix --undo --global` reverts it. Afterwards, `leakmeter` compares the cost per request before and after once each side has 100 requests, and tells you if it did not help.

### Project scan

`leakmeter [path]` grades the startup context of a project. `--project-only` skips your global config, and `--sessions 7d` adds a cache audit from your logs.

## How the numbers work

- **The first turn is excluded.** It always starts with an empty cache, so counting it would hide the real problem. Conversations with only one turn are left out too.
- **Small samples are marked.** With fewer than 5 subagent turns, the status line shows `Sub --` instead of a percentage.
- **Misses are split by cause.** *TTL* means the cache expired during a pause. *Prefix* means something early in the prompt changed. *Model* means you switched models.
- **Missed savings** is the read discount you did not get on input that could have been cached.
- **Write surcharge** is shown only for providers that charge extra to write to the cache.
- **Unknown prices stay unknown.** If a price is not in the provider's documentation, Leakmeter shows tokens instead of guessing.
- **Limit changes are observations, not causes.** Your limits are shared with claude.ai and other devices, so a rise after a miss does not prove the miss caused it.

## Supported agents

| Agent | Logs | Status line | Cache write price |
| :-- | :-- | :-: | :-- |
| Claude Code | `~/.claude/projects/**/*.jsonl` | ✅ | 1.25x for 5 minutes, 2x for 1 hour |
| Codex CLI | `~/.codex/sessions/**/rollout-*.jsonl` | – | GPT-5.6 and later: 1.25x for 30 minutes, 2.5x for 12 hours. Earlier: no surcharge |
| OpenCode | `~/.local/share/opencode/` | – | Depends on the provider |

- Sessions started from T3 Code or Orca are included when the agent writes to its usual log folder. Use `--opencode-dir <path>` for a custom OpenCode location.
- In T3 Code, which does not run the Claude Code status line, limits are read from T3 Code's local cache.
- Older Codex versions do not log token counts. Leakmeter tells you when that is the case.
- Some providers do not promise how long a cache lasts. For those, Leakmeter reports a possible eviction instead of an expiry.

## Subagent cache lifetime

On a Claude subscription, the main conversation's cache lasts 1 hour and a subagent's lasts 5 minutes by default. With an API key, both default to 5 minutes.

Leakmeter suggests `subagentPromptCacheTtl: "1h"` only when many of your subagent pauses are longer than 5 minutes. A 1-hour write costs 2x instead of 1.25x (60% more), so it pays off only if the cache gets reused after that 5-minute mark.

## Orca plugin

The [plugin](../packages/orca-plugin) shows cache data per worktree in Orca's sidebar. It runs your local `leakmeter report --json` and asks for two permissions, `workspace:read` and `agent:read`. It has not been tested inside the Orca app yet.

To install it, open **Settings → Plugins → Add plugin → From a folder…** and choose `packages/orca-plugin`.

## Website and deployment

The website scans files in your browser and creates share cards. Your files are not uploaded. The only server endpoint is an optional waitlist form.

```bash
npm run dev              # local site
npm run build            # static build in packages/web/out/
npm run preview:worker   # site plus Cloudflare Worker (Node 22.19+)
npm run deploy           # deploy to Cloudflare
```

For the waitlist, create a KV namespace with `npx wrangler kv namespace create ERA_KV` and add its ID to `packages/web/wrangler.jsonc`.

## Comparison details

Checked 2026-12-19. cacheburn checked 2026-12-21 by reading its source and running it on made-up logs.

| | Claude Code `/usage` and status line | ccusage 20.1.3 | ccstatusline 2.2.34 | claude-powerline 1.34.0 | cacheburn 0.2.6 | Leakmeter |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| 5h and 7d limits | Yes | Estimates the 5h block | Yes, with forecast | Yes, with pace | Yes | Yes |
| Main cache hits and misses | Yes (2.1.251+) | No | Yes | Cache timer only | Yes | Yes |
| Usage by day or week | Yes | Yes | Yes | Yes | Per day | 7-day cache trend |
| Savings estimated from your own logs | Flags habits above 10% of usage, no estimate | No | No | No | Cache misses, in dollars (from its README, 2026-12-22) | Yes, including long conversations, model and advisor |
| Subagent cache hit rate | No | No | No | No | Tracks subagents, but shows one combined rate | Yes |
| Fixes with backup and undo | General tips and a prompt | No | No | No | Preview, no backup or undo | Yes |
| Limit change after a miss | No | No | No | No | No | Yes, observed only |

cacheburn also reads logs from Gemini CLI, Antigravity and DeepSeek Harness, which Leakmeter does not. context-hygiene (not in the table, described from its README on 2026-12-22) targets first-turn size and very long sessions, and has a preview and rollback.

## Sources

- Claude Code: [status line](https://code.claude.com/docs/en/statusline.md), [costs](https://code.claude.com/docs/en/costs.md), [prompt caching](https://code.claude.com/docs/en/prompt-caching.md), [subagents](https://code.claude.com/docs/en/sub-agents.md), [changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Anthropic: [pricing](https://platform.claude.com/docs/en/about-claude/pricing), [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- OpenAI: [pricing](https://developers.openai.com/api/docs/pricing), [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- Google: [pricing](https://aistudio.google.com/docs/pricing), [caching](https://aistudio.google.com/docs/caching)
- xAI: [pricing](https://docs.grok.com/developers/pricing)
- Other tools: [ccusage](https://github.com/ryoppippi/ccusage/blob/main/docs/guide/statusline.md), [ccstatusline](https://github.com/sirmalloc/ccstatusline), [claude-powerline](https://github.com/Owloops/claude-powerline), [cacheburn](https://www.npmjs.com/package/cacheburn), [context-hygiene](https://github.com/epoko77-ai/context-hygiene)
