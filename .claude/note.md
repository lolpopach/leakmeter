---
path: ~/.t3/projects/era
updated: 2026-12-19
---
# era
Leakmeter by ERA — Claude Code의 캐시 누수·서브에이전트 5분 TTL 만료·세션 누수 금액을 `statusLine` 훅과 로컬 CLI로 계측하고, `#report=` URL 해시 기반 공유 카드로 시각화하는 0-upload 유틸리티.

## 어디에 뭐가 있나
- `packages/cli/src/`: 무의존성 Node 22+ CLI (`statusline.mjs`, `limitLog.mjs`, `fix.mjs`, `watch.mjs`, `sessionAudit.mjs`, `scanner.mjs`, `applyDiet.mjs`, `pricing.mjs`)
- `src/app/`: Next.js 정적 export 셸 (`layout.tsx` self-hosted Google Fonts, `globals.css` 계량기·도면 토큰/격자, `page.tsx`)
- `src/components/`: 랜딩(`StatuslineLanding.tsx`), 자체 SVG 마크(`MeterMark.tsx`), 헤더/푸터(`Header.tsx`, `Footer.tsx`), 앱 조립(`ContextDietApp.tsx`), 보조 분석/공유 패널(`InputZone.tsx`, `CacheXrayDashboard.tsx`, `ReportOverview.tsx`, `AuditFindings.tsx`, `DietSimulator.tsx`, `RefactorOutputs.tsx`, `ShareCardStudio.tsx`, `EraWaitlist.tsx`)
- `src/lib/`: 브라우저 엔진(`engine/`), 다국어 사전(`i18n.ts`), Canvas 공유 카드(`shareCard.ts`), API 클라이언트(`api.ts`)
- `tests/` & `worker/`: Vitest 테스트 19개 스위트와 Cloudflare Worker 얼리 액세스/통계 핸들러

## 결정과 이유
- 이름 변경(ContextDiet → Leakmeter): npm의 `contextdiet` 이름이 다른 유사 제품에 선점되어 있어 비어 있는 `leakmeter`로 리브랜딩(`wrangler.jsonc`는 `era-leakmeter`, 하위호환으로 `--undo`의 `.contextdiet-backup`과 기존 `contextdiet` statusLine 감지만 유지).
- 주력 제품: `leakmeter statusline`·`watch`·`fix` — 공식 `rate_limits`/`prompt_cache`를 1순위로 읽고(미제공·API는 transcript 폴백), 공식이 빠뜨리는 서브에이전트 캐시·원인별 처방·7일 관찰 기록을 제공함(달러 누수 `$`는 API 사용자에게만 기본 표시). 한도 변화는 관찰값(인과 아님)으로만 표기.
- 웹 역할: 상태줄 설치 랜딩 + 로컬 CLI `#report=` 해시 공유 카드 뷰어. 브라우저 파일 드롭/붙여넣기는 보조 진입점으로 유지함.
- 메뉴바 앱: 보류 — macOS 메뉴바 래퍼보다 Claude Code 하단 상태줄과 `watch`의 설치 마찰이 훨씬 낮아 핵심 검증 우선.
- 디자인 방향: "계량기 / 엔지니어링 도면" — AI 템플릿 탈피를 위해 따뜻한 종이(`#F1ECE2`)·잉크(`#16140F`)·단일 신호 빨강(`#D9412B`) 팔레트, 8px/40px 도면 격자, 자체 계량기+물방울 SVG, Instrument Serif + IBM Plex Sans KR + IBM Plex Mono 적용.

## 지금 상태
- Anthropic 공식 단가/캐시 배율(`docs.claude.com/en/docs/about-claude/pricing`, `anthropic.com/pricing`) 대조 완료; 미확인·타사·레거시 fallback 모델은 `verified: false` 및 `"미확인"` 표기.
- 랜딩·헤더·푸터·공유 카드·보조 패널까지 도면 디자인 리디자인 및 정적 빌드/테스트 검증 진행.

- `packages/cli` 리브랜딩(`leakmeter` v0.1.0, `bin/leakmeter.mjs`, README 추가) 및 구독 한도 중심 개편 완료: `statusline` 공식 필드 우선+폴백, `limitLog.mjs` 7일 관찰 기록, `leakmeter fix [--apply|--undo]`, `watch` 한도·관찰·처방 요약, 웹 히어로/5세그먼트 데모/범례, README 3열 비교표(Claude Code 기본 `/usage`·`statusLine` 포함) 반영.
- `npm test`(20스위트 66테스트), `typecheck`, `next build` 및 1440×900 한국어 캡처 확인 완료.
- 홍보 전 4대 마감 반영 완료: (1) 구독자용 공유 카드(`subscriber` 모드) 기본화(메인 vs 서브 적중률, 7일 미스 원인 분포 4종, 미스 직후 한도 변화 관찰값/인과 아님, 처방 1줄; 달러 카드는 API 사용자 모드로 유지), (2) 랜딩 히어로·콜아웃 01~05·설계 범례 평범한 문구화(필드명은 푸터 "측정 방법 자세히"로 이동) 및 한국어 `word-break: keep-all` 전역 적용, (3) `scanner.mjs`/`fix.mjs`/`rules.ts` 날짜만(시간 없음) 항목을 INFO "낮은 영향"으로 하향(시각·타임스탬프·동적 출력만 WARN), (4) README 상단 10줄 홍보용 개편(비교표 하단 유지).
- 최종 검증: `npm test`(20스위트 69테스트), `npm run typecheck`, `npm run build` 통과, `leakmeter fix .`에서 `.claude/note.md:3` `updated` 항목 `[INFO]`(낮은 영향·날짜만) 확인, 데스크톱/모바일/구독자 공유 카드 `-v8.png` 캡처 확인.
- 방향 전환 및 P0/P1 반영(v9): 범용 상태줄 경쟁(`ccusage`·`ccstatusline` v2.2.34·`@owloops/claude-powerline` v1.34.0) 및 Claude Code `/usage`(`d`/`w` 24h·7d 기여도·`f to fix` v2.1.305+) 반영 후 **서브에이전트 캐시 계량기**로 포지셔닝(`subagentStatusLine` v2.1.323 제거).
  - P0 성능: `--install`이 `npx -y` 대신 `node "<abs>/bin/leakmeter.mjs" statusline` 직접 실행 경로 등록(`_npx` 등 임시 경로면 전역 설치 안내). `npm pack` tarball → 임시 HOME 설치 후 20회 실측(12.9MB transcript): first 68.8ms / min 52.4ms / p50 57.7ms / **p95 59.3ms** / max 68.8ms.
  - P0 URL·로그·병렬·안전: 기본 `DEFAULT_WEB_VIEWER_URL = ""`(로컬 `#report=`만 출력, 개인 `workers.dev` 제거), `limitLog.mjs` 직전 동일 기록 중복 생략, `sessionAudit.mjs`·`sessionAudit.ts` 병렬 서브에이전트 파일/`agentId`별 체인 분리 + 5분 초과 턴 간격/만료 통계(`subagentGapStats`), `applyDiet.mjs` 미아카이브 코드블록 삭제 금지·보호 섹션 보존·`assertInsideRoot` `lstat`/`realpath` 심링크 탈출 차단·`fix --apply`는 high-impact만 이동(`--include-low-impact` 옵트인).
  - 서브에이전트 처방 강화: `fix.mjs` `subagent_low_hit`가 5분 초과 만료 비중이 높을 때만 `subagentPromptCacheTtl`(v2.1.242+) / `experimental.cacheTtl: "1h"`(v2.1.248+) 제안 + `2.0x` vs `1.25x`(+60%) 비용 상충·구독/API 범위 명시. 이 Mac 7일 실측(메인 96.6%/2,445턴 vs 서브 16.5%/16턴, 5분 초과 0/8쌍 0%)에서는 TTL 변경 미권장 및 프리픽스 변경 가능성으로 안내.
  - P1 반영: 이미 설치 시 백업·수동 안내 생략(`Already installed`), TTL 60분 초과 `1h12m` 형식, 구독자 모드 `watch`에서 `$` 숨김.
  - v9 검증: `npm test`(20스위트 73테스트), `npm run typecheck`, `npm run build` 통과, 데스크톱 1440×900·모바일 390×844·공유 카드 1080×1080 `-v9.png` 캡처 확인(`.callout-reveal opacity=1`, `overflowPx=0`).
- 정직화·기준 통일(v10): 체인별 첫 턴(콜드스타트) 제외 기준으로 CLI(`sessionAudit.mjs`, `statusline.mjs`, `fix.mjs`, `watch.mjs`, `bin/leakmeter.mjs`)·웹(`sessionAudit.ts`, `types.ts`, `hashCodec.ts`, `CacheXrayDashboard.tsx`, `shareCard.ts`) 통일.
  - 첫 턴 제외 적중률(`mainCacheHitRatePct`, `subagentCacheHitRatePct`)을 기본값으로, 첫 턴 포함 값(`*InclColdPct`)·콜드스타트 토큰(`*ColdStartWriteTokens`)·1턴 체인 제외 수(`singleTurn*Chains`)를 보조로 유지. 첫 턴 쓰기만 있는 체인은 누수 0으로 처리(`statusline.mjs` 캐시 `v: 2`).
  - 표본 크기(`n`) 표시: `statusline`은 `MIN_SUB_SAMPLE_TURNS = 5` 미만이면 경고 없이 `서브 -- (n=X)` 표시; `watch`·`fix`·공유 카드·대시보드도 `n`/체인 수 및 소표본 표기.
  - 헤드라인·README 정직화: 개인 소표본 실측치(96.6% / 16.5%)와 단정 표현("조용히 무너지는") 제거, 전부 데모 예시로 표시 및 첫 턴 제외 기준 명시. 데모 프리셋(`presets.ts`)·공유 카드도 첫 턴 제외 기준(메인 94.2% vs 서브 38.4%, n=42/12체인, `-55.8%p`, "데모")으로 교체.
  - 이 Mac 최근 7일 재계산(JSONL 이벤트 timestamp 기준): 메인 첫 턴 제외 **97.7%**(n=2,345/105체인, 1턴 7 제외, 포함 96.6%, 콜드 4,518,524t) vs 서브 첫 턴 제외 **17.2%**(n=8/8체인, 1턴 0 제외, 포함 16.5%, 콜드 38,080t, 5분 초과 0/8쌍). 상위 리뷰의 16체인/35.4%와의 차이 원인: 추가 8개 파일은 파일 `mtime`만 7일 이내(2.98~5.07일 전)이고 내부 이벤트 `timestamp`는 14.68~18.18일 전.
  - v10 검증: `npm test`(20스위트 75테스트), `npm run typecheck`, `npm run build` 통과, `statusline`·`fix`·`watch --once` 실제 출력 및 `-v10.png` 캡처 확인.
- 멀티 에이전트 확장(v11): `ccusage`/`tokscale` 총량 경쟁 대신 **에이전트 캐시 누수 디버거**로 포지셔닝 유지하며 Codex CLI·OpenCode 어댑터 추가(Antigravity·Cursor 제외).
  - 공식 제공사 캐시 과금 직접 확인(2026-12-19 `.md` 원문): Anthropic(5m 1.25x / 1h 2.0x, 보장 TTL), OpenAI GPT-5.6+/6+(30m 1.25x / 12h 2.5x, 가산 아님, 최소 TTL), OpenAI GPT-5.5 이하(쓰기 할증 없음 `N/A`, best-effort), Gemini 4(현재 할증 없음 `N/A`·best-effort, **2027-01-12부터 1.25x·최소 5m TTL 예정**), Gemini 3/2.5 암시적(할증 없음 `N/A`·best-effort), xAI Grok(`docs.grok.com/developers/pricing`, 쓰기 할증·TTL 보장 미명시 → `미확인`). 미등재 모델(`gpt-5-codex`, `gpt-5.2-codex`, `gemini-2.5-pro`, `gemini-3-pro-preview`)은 `verified: false` 유지.
  - 원본 필드 의미 확인: Codex `last_token_usage.input_tokens`는 `cached_input_tokens` 포함(로컬 528/528건 검증 + 연속 동일 `total_token_usage` 중복 제거). OpenCode `tokens.input`은 `cache.read`/`cache.write` 제외(`anomalyco/opencode` `packages/schema/src/token-usage.ts` 확인), 하위 세션은 `session.parentID`로만 판별(메시지 `parentID`는 `msg_` 이전 턴 참조).
  - 지표 2층 구조: (1) 공통 **놓친 할인(Missed Savings)** = 중도 붕괴 시 반복 입력이 못 받은 읽기 할인액(미확인 단가는 토큰+`미확인`), (2) **쓰기 할증(Write Surcharge)** = `1.0x` 초과 할증 부과 모델만 계산, 아니면 `N/A (할증 없음)` 또는 `미확인`. best-effort 캐시 공백 하락은 `"캐시 축출 가능(제공사 best-effort)"`로 표기.
  - CLI·경로: `watch`·`fix`·`--sessions`에 `--agent claude|codex|opencode|all`(기본 `all`, 데이터/상태 안내가 있는 에이전트만 표시) 및 `--opencode-dir` 추가. Orca 격리 OpenCode 경로는 존재할 때만 스캔. `statusline`은 Claude Code 전용 유지. OpenCode 1.2+ `opencode.db`는 Node 22+ `node:sqlite` 내장 모듈만 사용(미지원 시 건너뛰고 안내, 무의존성 유지).
  - v11 검증: `npm test`(21스위트 81테스트), `npm run typecheck`, `npm run build` 통과. 이 Mac 7d 실측 `watch --once --agent all`·`fix . --agent all`에서 Claude(메인 97.7%/n=2352 vs 서브 17.2%/n=8, 놓친 $22.55, 쓰기 $51.00) · Codex(`이 버전은 캐시 정보 없음 — 최근 세션 로그 1개에 token_count 이벤트 없음`) · OpenCode(최근 7일 데이터 없어 숨김) 확인.
- Orca 플러그인 & 기계용 리포트(v12):
  - Orca 공식 계약 확인(`stablyai/orca` `docs/reference/plugin-*.md`, `orca-plugin.v2.schema.json`, `stablyai/orca-plugins/CONTRIBUTING.md`): `sandboxed-ui` 패널 프레임은 파일 시스템·프로세스·네트워크 차단 → 최소 `trusted-worker`(`worker/main.mjs`, 권한 `workspace:read` + `agent:read`만)가 `execFile`(셸 미사용)로 로컬 `leakmeter report --json` 실행 + CLI 미설치 시 JSON 붙여넣기 폴백. 서드파티 플러그인은 `stablyai/orca-plugins` PR이 아니라 공개 저장소 + `orca-plugin` 토픽 + `vX.Y.Z` 태그로 자동 등재.
  - CLI 추가: `packages/cli/src/report.mjs`(+`.d.mts`), `sessionAudit.mjs` `--cwd` 필터(Claude 인코딩 디렉터리+`obj.cwd`, Codex `session_meta`/`turn_context.cwd`, OpenCode `session.directory`/SQLite `directory`) 및 `includeWorktrees` 그룹핑(`~` 익명화, 원문 0), `bin/leakmeter.mjs` `report` 서브커맨드. 이 Mac `--cwd ~/.t3/projects/era` 실측 69ms.
  - 구독자 모드 일관성: `fix.mjs`(`buildFixReport` 비-Claude 처방 근거 + `formatFixReport` 에이전트 요약 줄)에서 `rate_limits` 관찰 시 `$` 숨김·토큰 표시로 통일(`watch.mjs` 에이전트별 줄은 이미 숨김 처리돼 있어 회귀 테스트 추가).
  - `packages/orca-plugin/`: `orca-plugin.json`(manifest v2, `publisher` 생략, `pluginApi: 1`, `engines.orca: ">=1.4.246"`), `LICENSE`, `worker/main.mjs`, `panel/index.html`, `panel/panel.css`(종이/잉크/신호 빨강·모노스페이스 도면 스타일 + Orca `--orca-*` 테마 연동), `panel/panel.js`, `README.md`.
  - 검증: `npm test`(22스위트 84테스트), `typecheck`, `next build`, Orca v2 JSON Schema 검증(오류 0), 단독 하네스 PNG 4종(`orca-panel-{demo-light,demo-dark,real-mac,empty-install}.png`) 캡처·육안 확인. **미검증**: 이 Mac에 Orca 미설치로 실제 Orca 내부 로딩 및 `orca plugin validate` 실행 미검증.

## 다음 할 일
- 커스텀/중립 뷰어 도메인 확정 시 `packages/cli/src/scanner.mjs`의 `DEFAULT_WEB_VIEWER_URL` 상수 교체 검토.
- npm `leakmeter@0.1.0` 배포 완료(2026-12-19). 이후 배포는 `.github/workflows/publish.yml`(Trusted Publishing, 토큰 없음): `packages/cli` 버전 올리고 `vX.Y.Z` 태그 푸시. 워크플로는 기본 브랜치(main)에 있어야 태그 푸시로 동작. Cloudflare Workers 배포 여부 결정.
- 실제 Claude Code v2.1.251+ / v2.1.260+ 구독 세션에서 `rate_limits`·`prompt_cache` 실시간 수신 및 `leakmeter fix` 실효성 검증.

## 이어받기
1) 브랜치 `leakmeter-v0.1`에서 v9 변경이 작업 트리에 반영돼 있습니다(`git commit`/`push`/`publish`/`deploy` 미실행 상태). 작업 전 `git status`로 변경 범위를 확인하세요.
2) 구독 한도 변화 문구는 반드시 "관찰값, 인과 아님"을 유지하고, 공유 카드 기본 모드는 `subscriber`(API 사용자만 `cache` 달러 모드), 랜딩 본문에는 개발자 필드명을 노출하지 않고 푸터 "측정 방법 자세히" 안에만 유지하세요.
3) 날짜만 있는 frontmatter(`updated: YYYY-MM-DD`)는 `scanner.mjs`·`rules.ts` 모두 `info`("낮은 영향") 기준을 유지하며 `fix --apply`는 기본 제외(`--include-low-impact` 옵트인)합니다.
4) `DEFAULT_WEB_VIEWER_URL`은 개인 도메인 없이 빈 문자열(로컬 `#report=` 전용)로 유지하세요.
