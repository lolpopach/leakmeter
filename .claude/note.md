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

## 다음 할 일
- `packages/cli`에서 `npm publish` 실행 및 Cloudflare Workers(`era-leakmeter`) 배포(`wrangler deploy`).
- 실제 Claude Code v2.1.251+ / v2.1.260+ 구독 세션에서 `rate_limits`·`prompt_cache` 실시간 수신 및 `leakmeter fix` 실효성 검증.

## 이어받기
1) 브랜치 `leakmeter-v0.1`에서 홍보 전 4대 수정 사항이 작업 트리에 반영돼 있습니다(`git commit`/`push`/`publish`/`deploy` 미실행 상태). 작업 전 `git status`로 변경 범위를 확인하세요.
2) 구독 한도 변화 문구는 반드시 "관찰값, 인과 아님"을 유지하고, 공유 카드 기본 모드는 `subscriber`(API 사용자만 `cache` 달러 모드), 랜딩 본문에는 개발자 필드명을 노출하지 않고 푸터 "측정 방법 자세히" 안에만 유지하세요.
3) 날짜만 있는 frontmatter(`updated: YYYY-MM-DD`)는 `scanner.mjs`·`rules.ts` 모두 `info`("낮은 영향") 기준을 유지하세요.
