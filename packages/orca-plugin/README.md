# Leakmeter for Orca

An **agent & worktree cache-leak debugger** sidebar panel for [Orca](https://github.com/stablyai/orca). Not a total-spend dashboard — it isolates **main vs subagent Turn-1-excluded cache hit rates**, sample sizes (`--(n=X)` when `n < 5`), miss causes (`TTL expiry`, `prefix mutation`, `model switch`, `best-effort eviction`), and missed savings across parallel git worktrees and coding agents (`Claude Code`, `Codex CLI`, `OpenCode`).

## Why `trusted-worker` + minimal capabilities?

Orca's `sandboxed-ui` panel frames have **no filesystem, no Node runtime, no child process access, and no network**. Because Leakmeter reads local agent telemetry solely via your local `leakmeter report --json` CLI (0 bytes uploaded, zero prompt text), the plugin uses a minimal Node worker (`worker/main.mjs`) that:

- Runs `leakmeter report --json --agent all --days <N> [--cwd <path>]` using `execFile` (no shell).
- Matches Leakmeter's `~`-redacted worktree rows against Orca's live worktrees and active agent statuses.
- Falls back to a manual **JSON 연결** paste box if `leakmeter` is not yet installed.

| Capability | Why it is requested |
| :--- | :--- |
| `workspace:read` | Match rows with Orca's focused workspace, branch names, and worktree list (`workspace.readContext` / `workspace.list`). |
| `agent:read` | Highlight worktrees with currently active agents (`agents.list`). |

No `terminal:send`, `secrets:own`, or network access is requested.

## Display Rules

- **Turn-1 cold start excluded** for both main and subagent hit rates (`1-turn` chains excluded from denominator).
- **Small sample guard**: when subagent warm turns `n < 5`, renders `--(n=X)` with no warning accent.
- **Subscriber mode hides `$`**: when `rate_limits` observations exist, shows token counts and observed 5h/7d limit deltas only (`관찰값 · 인과 아님`). API mode shows `$` (and `N/A (할증 없음)` / `미확인` where providers do not charge or document write surcharges).

## Install (Local Folder)

Verified against Orca plugin documentation (`docs/site/content/docs/plugins/overview.mdx`):

1. Install the local CLI:
   ```sh
   npm i -g leakmeter
   ```
2. In Orca, open **Settings → Plugins → Add plugin → From a folder…**.
3. Enter the path to this folder (the directory containing `orca-plugin.json`) and click **Install**.

*(Note: Live behavior inside the Orca desktop app has not yet been tested on a machine with Orca installed.)*

## Publishing to the Orca Community Directory

Per [`stablyai/orca-plugins/CONTRIBUTING.md`](https://github.com/stablyai/orca-plugins/blob/main/CONTRIBUTING.md), third-party plugins are **not** submitted as PRs to `stablyai/orca-plugins`. Instead:

1. Host this plugin folder as a **public GitHub repository** (with `orca-plugin.json` at the repo root and `LICENSE`).
2. Add the `orca-plugin` topic to the repository.
3. Push a semver tag such as `v0.1.0`.
4. Verify listing status at `https://www.onorca.dev/plugins/<owner>/<repo>`.

## License

MIT
