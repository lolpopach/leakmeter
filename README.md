# Leakmeter — 한도가 왜 빨리 닳는지, 한 줄로.

```text
› 5h 42% ↺2:10 · 캐시 91% · 서브 18% ⚠ · 미스 2 도구변경 · TTL 47:12  (데모 예시)
```
설치: `npx -y leakmeter statusline --install`

- **서브에이전트 캐시 분리**: 공식 `/usage`·`statusLine`에 없는 서브에이전트(5분 TTL) 적중률을 따로 표시
- **원인별 처방 (`leakmeter fix`)**: 일반 권고 대신 줄 번호·`.mcp.json` 목록·안전 `--apply`/`--undo` 제공
- **7일 관찰 기록 (`leakmeter watch`)**: 미스 직후 한도 변화(관찰값, 인과 아님)와 원인 분포를 로컬에 7일 누적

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
# Install Claude Code statusLine hook (backs up ~/.claude/settings.json; never overwrites existing)
npx -y leakmeter statusline --install

# Live terminal dashboard (5h/7d limits, observed miss deltas, 7d trend, Main vs Sub, fix summary)
npx -y leakmeter watch

# Cause-by-cause cache-miss prescriptions (--apply safely moves CLAUDE.md volatile header lines)
npx -y leakmeter fix
npx -y leakmeter fix --apply
npx -y leakmeter fix --undo

# Scan current repo + ~/.claude configs + 7-day 3-bucket JSONL X-Ray
npx -y leakmeter --sessions 7d

# Scan a specific project folder only
npx -y leakmeter /path/to/repo --project-only

# Safely apply slimmed CLAUDE.md + docs/INDEX.md + MCP profiles (with .leakmeter-backup)
npx -y leakmeter /path/to/repo --project-only --apply

# Restore originals byte-for-byte (also reads legacy .contextdiet-backup)
npx -y leakmeter /path/to/repo --undo
```

## 비교 (vs Claude Code 기본 `/usage`·`statusLine` · `ccusage statusline` · 확인일: 2026-12-19)

공식 Claude Code `/usage`·`statusLine`은 **메인 대화**의 캐시 상태·적중률·구독 한도(`rate_limits`)와 일반 권고(CLAUDE.md 줄이기, `/effort` 낮추기, 자리 비우기 전 `/compact`)를 제공합니다. `ccusage` v20.1.3은 모델명·세션/일간/5시간 블록 비용·burn rate·컨텍스트 사용량(%)에 집중합니다. Leakmeter는 공식이 보지 않는 **서브에이전트 캐시·원인별 구체 처방(`leakmeter fix`)·며칠치 관찰 기록**을 한 줄로 묶어 줍니다.

| 항목 | Claude Code 기본 `/usage`·`statusLine` | `ccusage statusline` (v20.1.3) | Leakmeter (`leakmeter statusline` / `watch` / `fix`) |
| :--- | :--- | :--- | :--- |
| 구독 한도 (`5h`/`7d` % · 리셋) | 제공 (`rate_limits`, Pro/Max/Ultra) | 미표시 *(5시간 결제 블록 추정)* | 표시 (공식 필드 1순위 · 달러는 API 사용자에게만 기본 표시) |
| 메인 대화 캐시 적중률 · TTL | 제공 (`prompt_cache`, v2.1.251+) | 미표시 | 표시 (공식 필드 1순위, 없으면 JSONL 폴백) |
| 미스 직후 한도 변화 기록 *(관찰값, 인과 아님)* | 미제공 *(단일 시점)* | 미표시 | 7일치 JSONL 관찰 기록 *(창 변경·타 기기 혼재 단서 표기)* |
| **서브에이전트 캐시 적중률** | **미포함 (메인 대화만)** | 미표시 | **분리 표시 (`서브 XX% ⚠`)** |
| **미스 원인별 구체 처방 (`fix`)** | 일반 권고만 (`/usage`, 10%+ 시) | 미제공 | **원인별 줄 번호·`.mcp.json`·안전 `--apply`/`--undo`** |
| **며칠치 캐시·미스 기록** | 미제공 *(현재 세션 위주)* | 일간/월간 비용 집계 | **7일 추세·원인 분포 (`watch` / `--sessions 7d`)** |
| API 누수 달러 분리 *(콜드스타트·정상 증가 제외)* | 미제공 | 총비용 표시 | API 사용자(no `rate_limits`) 기본 표시 |

※ 구독 한도 % 환산 공식은 비공개이며 `claude.ai`·다른 기기 사용과 공유됩니다. 따라서 Leakmeter는 "한도의 X%를 캐시 미스로 날렸다"고 단정하지 않고 **"미스 직후 한도 변화(관찰값, 인과 아님)"**로만 표기합니다.

출처 (확인일 2026-12-19):
- [Claude Code `statusLine` 공식 문서](https://code.claude.com/docs/en/statusline.md)
- [Claude Code `/usage` · 비용 권고 공식 문서](https://code.claude.com/docs/en/costs.md)
- [Claude Code prompt caching 공식 문서](https://code.claude.com/docs/en/prompt-caching.md)
- [`ryoppippi/ccusage` statusline 공식 문서](https://github.com/ryoppippi/ccusage/blob/main/docs/guide/statusline.md)
- 로컬 검증: `npx -y ccusage@latest statusline --help` 및 샘플 stdin 실행 (`ccusage 20.1.3`)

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
