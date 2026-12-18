# Leakmeter — 서브에이전트 캐시 적중률은 공식 화면에 안 나옵니다. 한 줄로 보여 드립니다.

```text
› 5h 42% ↺2:10 · 캐시 94% · 서브 38% (n=18) ⚠ · 미스 2 도구변경 · TTL 47:12
```
*(위 수치는 전부 데모 예시 · 메인·서브 모두 체인별 첫 턴(콜드스타트) 제외 기준, 1턴만 있는 체인은 분모에서 제외, 표본 n<5면 `서브 --` 표시)*

설치: `npm i -g leakmeter && leakmeter statusline --install` *(직접 절대 경로 등록으로 `npx` 기동 지연 제거 · p95 < 100ms는 직접 실행 기준)*

- **서브에이전트 캐시 실시간 분리**: 공식 `prompt_cache`·`/usage`는 메인 대화만 보고(`subagentStatusLine`은 v2.1.323에서 제거), 서브에이전트(기본 5분 TTL) 적중률과 5분 초과 만료 비중을 따로 분리 표시
- **원인별 결정론적 처방 (`leakmeter fix`)**: 5분 초과 만료 비중이 높을 때만 `subagentPromptCacheTtl` / `experimental.cacheTtl`과 1h 쓰기 `2.0x` vs `1.25x`(+60%) 비용 상충을 숫자로 제안하고, 짧으면 프리픽스 변경 가능성으로 정직하게 안내 · 줄 번호·`.mcp.json` 목록·안전 `--apply`/`--undo` 제공
- **7일 관찰 기록 (`leakmeter watch`)**: 미스 직후 한도 변화(관찰값, 인과 아님)와 원인 분포를 로컬에 7일 누적(중복 기록 생략, 구독자 모드 `$` 숨김)

---

<img src="assets/icon.svg" width="48" height="48" alt="ERA icon">

Leakmeter (by ERA) is a 100% local Claude Code statusline meter, 7-day observation & cache-leak X-Ray, cause-specific `leakmeter fix` tool, startup context & MCP auditor, Cross-Agent Sync tool, and PNG share-card studio. Dollar leak (`$`) is shown by default only for API users (when `rate_limits` is absent).

> **Note on rate limits**: Subscription limit `%` weighting and formula are private, and limits are shared with `claude.ai` and other devices. Post-miss limit deltas are **observational only (not causal)**.

Drop `~/.claude/projects` `.jsonl` session logs directly in your browser (via OOM-proof 4 MB slice streaming) for an honest **3-bucket cache audit** — or inspect `CLAUDE.md`, `.claude/rules/*.md`, `MEMORY.md`, `.mcp.json`, `SKILL.md`, `AGENTS.md`, `.cursor/rules/*.mdc`, and verified `/context` outputs locally with **0 bytes uploaded**.

---

## Key Capabilities (`v4.0`)

- **Browser & CLI 3-Bucket Cache-Leak X-Ray (Zero Upload)**:
  - **Honest Attribution**: Separates unavoidable **Turn-1 Cold Starts** and **Normal Incremental Growth** from avoidable **Mid-Session Cache Busts** (plus root-cause breakdown: `TTL Expiry`, `Prefix Mutation / Compact`, `Model Switch`) and **Main vs Subagent 5m TTL Hit Gap**.
  - **Exact Dec 2026 Billing**: `ephemeral_5m` writes (`1.25x`), `ephemeral_1h` writes (`2.0x`), Claude 5.5 hits (`0.05x`), Claude 4.x (`0.10x`), and Haiku 5.5 `>100K` `5x` rate cliff.
  - **OOM-Proof Streaming**: Browser 4 MB `File.slice()` streaming + CLI 2 MB constant-memory synchronous chunked streaming handles multi-hundred-MB JSONL histories in seconds while never reading or retaining prompt text.
- **Smart Single-Box Input & Dec 2026 Config Auditor**:
  - Auto-detects `/context` outputs, `.jsonl` usage logs, MCP JSON, or Markdown rules in one paste box; ships a `⌘⇧.` + `open ~/.claude/projects` macOS finder helper and 1-click live demo.
  - Models **Claude Code (`Tool Search ON` ~15% MCP startup vs `Tool Search OFF`)**, **Cursor**, **Codex CLI**, and **Claude Desktop**, `SKILL.md` Level 1/2 disclosure, `.claude/rules/` `paths:`, and `MEMORY.md` 200-line / 25 KB limits.
- **Cross-Agent Config Sync & Safe CLI `--apply` / `--undo`**:
  - Detects package-manager/polarity contradictions and coverage drift across `CLAUDE.md`, `AGENTS.md`, and `.cursor/rules/*.mdc`, generating synchronized canonical templates.
  - CLI `--apply` writes slimmed configs + `docs/INDEX.md` + `docs/context-archive.md` after snapshotting `.leakmeter-backup/<timestamp>/`, and `--undo` restores originals byte-for-byte (also reads legacy `.contextdiet-backup`).
- **2-Mode PNG Share Card Studio (`1080×1080` & `1200×630`, Light & Dark)**:
  - **Cache X-Ray Card** (Main vs Subagent split, 3-bucket bar, avoidable bust cost, 7d daily bust trend) + **Before/After Diet Card** with zero-hype Reddit/Threads captions.
- **Zero-Cost Edge API (`worker/index.ts`)**: Cloudflare Workers Static Assets + optional `ERA_KV` (`GET/POST /api/stats`, `POST /api/waitlist` SHA-256 dedup).

---

## Quick Start (Local Development)

```bash
npm install
npm test
npm run typecheck
npm run build
```

Run Next.js dev server:

```bash
npm run dev
```

Preview the full Cloudflare Worker + static `out/` bundle locally *(requires Node `>=22.19.0` for `wrangler@4`)*:

```bash
npm run preview:worker
```

---

## Standalone Zero-Dep CLI (`packages/cli` v0.1.0)

```bash
# Global install + direct-path Claude Code statusLine hook (avoids npx latency; backs up ~/.claude/settings.json)
npm i -g leakmeter && leakmeter statusline --install

# Live terminal dashboard (5h/7d limits, observed miss deltas, 7d trend, Main vs Sub, fix summary)
leakmeter watch

# Cause-by-cause cache-miss prescriptions (subagent >5m expiry ratio + safe --apply for high-impact lines)
leakmeter fix
leakmeter fix --apply
leakmeter fix --apply --include-low-impact   # opt-in for date-only header lines
leakmeter fix --undo

# Scan current repo + ~/.claude configs + 7-day 3-bucket JSONL X-Ray (local #report= hash by default)
leakmeter --sessions 7d
leakmeter --sessions 7d --base-url https://your-viewer.example

# Scan a specific project folder only
leakmeter /path/to/repo --project-only

# Safely apply slimmed CLAUDE.md + docs/INDEX.md + MCP profiles (with .leakmeter-backup)
leakmeter /path/to/repo --project-only --apply

# Restore originals byte-for-byte (also reads legacy .contextdiet-backup)
leakmeter /path/to/repo --undo
```

## 비교 (확인일: 2026-12-19)

범용 상태줄은 이미 `ccusage`, `ccstatusline`(v2.2.34, 공식 `prompt_cache` 미스·원인·Cache Timer 위젯 포함), `@owloops/claude-powerline`(v1.34.0, 네이티브 5h/7d `rate_limits`·pace·Cache Timer)가 자리 잡았고 Claude Code 본가 `/usage`도 `d`/`w`(24h·7d) 기여도와 `f to fix`(v2.1.305+)를 제공합니다. 반면 공식 `prompt_cache`는 서브에이전트를 제외하고 `subagentStatusLine` 설정은 v2.1.323에서 제거되었습니다. Leakmeter는 **공식 화면에서 빠지는 서브에이전트 캐시 적중률(체인별 첫 턴 제외 기준)**을 한 줄로 분리 표시하는 데 집중합니다.

| 항목 | Claude Code `/usage`·`statusLine` | `ccusage statusline` (v20.1.3) | `ccstatusline` (v2.2.34) | `@owloops/claude-powerline` (v1.34.0) | Leakmeter (`statusline` / `watch` / `fix`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 구독 한도 (`5h`/`7d` % · 리셋) | 제공 (`rate_limits`) | 미표시 *(5h 결제 블록 추정)* | 제공 (예측 타이머 포함) | 제공 (`rate_limits` · pace · 임계치 색상) | 보조 표시 (공식 필드 1순위) |
| 메인 캐시 적중률 · 미스 · 원인 · 타이머 | 제공 (`prompt_cache`, v2.1.251+) | 미표시 | 제공 (`Cache Misses` · `Last Cache Miss` · `Cache Timer`) | `Cache Timer` (elapsed/remaining) | 보조 표시 (공식 1순위, JSONL 폴백) |
| `/usage` 24h·7d 기여도 / `f to fix` | 제공 (`d`/`w` 토글, `f to fix` v2.1.305+) | 일간/월간 비용 집계 | 일간 지출·예측 | 블록/주간 사용량 | — *(본가/타 도구 영역)* |
| **서브에이전트 캐시 실시간 분리** | **미포함 (메인만 · `subagentStatusLine` v2.1.323 제거)** | 미표시 | 미표시 *(공식 `prompt_cache` 의존)* | `--agent` 이름만 표시 | **실시간 분리 표시 (`서브 XX% ⚠`)** |
| **원인별 결정론적 처방 + 백업/`--undo`** | 일반 권고 · `f` 프롬프트 위임 | 미제공 | 미제공 | 미제공 | **줄 번호·`.mcp.json`·5m 초과 만료 비율 기반 TTL 상충(`2.0x` vs `1.25x`)·안전 `--apply`/`--undo`** |
| **미스 직후 한도 변화 관찰 기록** | 미제공 *(단일 시점)* | 미표시 | 미제공 | 미제공 | **7일 로컬 누적 (중복 생략 · 관찰값, 인과 아님)** |

※ 구독 한도 % 환산 공식은 비공개이며 `claude.ai`·다른 기기 사용과 공유됩니다. 따라서 Leakmeter는 "한도의 X%를 캐시 미스로 날렸다"고 단정하지 않고 **"미스 직후 한도 변화(관찰값, 인과 아님)"**로만 표기합니다.

※ `subagentPromptCacheTtl`·`promptCacheTtl`(v2.1.242+) 및 에이전트 frontmatter `experimental.cacheTtl`(v2.1.248+) 안내 범위: 구독 기본 한도 내 메인 대화 기본은 1h·서브에이전트는 5m이며, API 키·클라우드·구독 추가 크레딧은 둘 다 5m가 기본입니다(추가 크레딧 사용 중에는 frontmatter `1h` 무시). 1h 쓰기는 `2.0x`, 5m 쓰기는 `1.25x`(+60%)입니다.

출처 (확인일 2026-12-19):
- [Claude Code `statusLine` 공식 문서](https://code.claude.com/docs/en/statusline.md)
- [Claude Code `/usage` · 비용 · `f to fix` 공식 문서](https://code.claude.com/docs/en/costs.md)
- [Claude Code prompt caching 공식 문서](https://code.claude.com/docs/en/prompt-caching.md)
- [Claude Code sub-agents (`experimental.cacheTtl`) 공식 문서](https://code.claude.com/docs/en/sub-agents.md)
- [Claude Code CHANGELOG (`promptCacheTtl`, `subagentPromptCacheTtl`, `subagentStatusLine` 제거)](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- [`ryoppippi/ccusage` statusline 공식 문서](https://github.com/ryoppippi/ccusage/blob/main/docs/guide/statusline.md)
- [`sirmalloc/ccstatusline` (v2.2.34)](https://github.com/sirmalloc/ccstatusline)
- [`Owloops/claude-powerline` (v1.34.0)](https://github.com/Owloops/claude-powerline)

---

## Deploying to Cloudflare Workers ($0 Free Tier)

1. *(Optional)* Create a free KV namespace and add its ID to `wrangler.jsonc`:
   ```bash
   npx wrangler kv namespace create ERA_KV
   ```
2. Build static assets and deploy in one command *(requires Node `>=22.19.0`)*:
   ```bash
   npm run deploy
   ```

---

Created in [T3 Code](https://t3.codes).
