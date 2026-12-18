<img src="assets/icon.svg" width="64" height="64" alt="ERA icon">

# Leakmeter (by ERA) — Dec 2026 Cache-Leak X-Ray & Context Auditor (`v4.0`)

**100% local Claude Code statusline meter, 7-day cache-leak X-Ray, startup context & MCP auditor, Cross-Agent Sync tool, interactive diet simulator, and high-res PNG share-card studio.**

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

# Live terminal dashboard (7d trend, Main vs Sub, Top 5 worst sessions)
npx -y leakmeter watch

# Scan current repo + ~/.claude configs + 7-day 3-bucket JSONL X-Ray
npx -y leakmeter --sessions 7d

# Scan a specific project folder only
npx -y leakmeter /path/to/repo --project-only

# Safely apply slimmed CLAUDE.md + docs/INDEX.md + MCP profiles (with .leakmeter-backup)
npx -y leakmeter /path/to/repo --project-only --apply

# Restore originals byte-for-byte (also reads legacy .contextdiet-backup)
npx -y leakmeter /path/to/repo --undo
```

## ccusage와 차이 (vs `ccusage statusline` · 확인일: 2026-12-19)

`ccusage` v20.1.3의 `statusline`은 모델명·세션/일간/5시간 블록 비용(블록 남은 시간)·시간당 burn rate·컨텍스트 사용량(%)을 보여 줍니다. Leakmeter는 청구 블록 추적을 대체하지 않고, 프롬프트 캐시 누수 계측에 집중합니다.

| 항목 | `ccusage statusline` (v20.1.3) | Leakmeter (`leakmeter statusline`) |
| :--- | :--- | :--- |
| 캐시 적중률 (%) | 미표시 | 표시 (매 턴 증분 tail 읽기) |
| 메인 vs 서브에이전트 분리 적중률 | 미표시 | 분리 표시 (`서브 XX% ⚠`) |
| 프롬프트 캐시 TTL 카운트다운 (5m/1h) | 미표시 *(5시간 결제 블록 남은 시간만 표시)* | 표시 (`TTL M:SS` / `만료`) |
| 콜드스타트·정상 증가 vs 중도 붕괴 누수액 분리 | 미표시 *(세션·일간·블록 총비용 표시)* | 표시 (첫 턴 콜드스타트·정상 증가 제외) |

출처 (확인일 2026-12-19):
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
