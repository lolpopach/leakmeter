---
path: ~/.t3/projects/era
updated: 2026-12-19
---
# era
Leakmeter by ERA — Claude Code의 캐시 누수·서브에이전트 5분 TTL 만료·세션 누수 금액을 `statusLine` 훅과 로컬 CLI로 계측하고, `#report=` URL 해시 기반 공유 카드로 시각화하는 0-upload 유틸리티.

## 어디에 뭐가 있나
- `packages/cli/src/`: 무의존성 Node 22+ CLI (`statusline.mjs`, `watch.mjs`, `sessionAudit.mjs`, `scanner.mjs`, `applyDiet.mjs`, `pricing.mjs`)
- `src/app/`: Next.js 정적 export 셸 (`layout.tsx` self-hosted Google Fonts, `globals.css` 계량기·도면 토큰/격자, `page.tsx`)
- `src/components/`: 랜딩(`StatuslineLanding.tsx`), 자체 SVG 마크(`MeterMark.tsx`), 헤더/푸터(`Header.tsx`, `Footer.tsx`), 앱 조립(`ContextDietApp.tsx`), 보조 분석/공유 패널(`InputZone.tsx`, `CacheXrayDashboard.tsx`, `ReportOverview.tsx`, `AuditFindings.tsx`, `DietSimulator.tsx`, `RefactorOutputs.tsx`, `ShareCardStudio.tsx`, `EraWaitlist.tsx`)
- `src/lib/`: 브라우저 엔진(`engine/`), 다국어 사전(`i18n.ts`), Canvas 공유 카드(`shareCard.ts`), API 클라이언트(`api.ts`)
- `tests/` & `worker/`: Vitest 테스트 19개 스위트와 Cloudflare Worker 얼리 액세스/통계 핸들러

## 결정과 이유
- 이름 변경(ContextDiet → Leakmeter): npm의 `contextdiet` 이름이 다른 유사 제품에 선점되어 있어 비어 있는 `leakmeter`로 리브랜딩(`wrangler.jsonc`는 `era-leakmeter`, 하위호환으로 `--undo`의 `.contextdiet-backup`과 기존 `contextdiet` statusLine 감지만 유지).
- 주력 제품: `leakmeter statusline` 및 `leakmeter watch` — 매 턴 JSONL 끝부분 숫자 `usage`만 증분 tail 읽기로 p95 < 100ms, 원문 전송 0바이트로 실사용 가치를 바로 전달함.
- 웹 역할: 상태줄 설치 랜딩 + 로컬 CLI `#report=` 해시 공유 카드 뷰어. 브라우저 파일 드롭/붙여넣기는 보조 진입점으로 유지함.
- 메뉴바 앱: 보류 — macOS 메뉴바 래퍼보다 Claude Code 하단 상태줄과 `watch`의 설치 마찰이 훨씬 낮아 핵심 검증 우선.
- 디자인 방향: "계량기 / 엔지니어링 도면" — AI 템플릿 탈피를 위해 따뜻한 종이(`#F1ECE2`)·잉크(`#16140F`)·단일 신호 빨강(`#D9412B`) 팔레트, 8px/40px 도면 격자, 자체 계량기+물방울 SVG, Instrument Serif + IBM Plex Sans KR + IBM Plex Mono 적용.

## 지금 상태
- Anthropic 공식 단가/캐시 배율(`docs.claude.com/en/docs/about-claude/pricing`, `anthropic.com/pricing`) 대조 완료; 미확인·타사·레거시 fallback 모델은 `verified: false` 및 `"미확인"` 표기.
- 랜딩·헤더·푸터·공유 카드·보조 패널까지 도면 디자인 리디자인 및 정적 빌드/테스트 검증 진행.

- `packages/cli` 리브랜딩(`leakmeter` v0.1.0, `bin/leakmeter.mjs`, README 추가), 웹/공유카드/테스트/ccusage 비교 표(2026-12-19 확인) 반영.

## 다음 할 일
- `packages/cli`에서 `npm publish` 실행 및 Cloudflare Workers(`era-leakmeter`) 배포(`wrangler deploy`).
- 실제 Claude Code 사용자 세션 JSONL에서 statusLine 출력 가독성과 5분 TTL 경보 실효성 피드백 수집.

## 이어받기
1) 현재 작업은 미커밋 상태이므로 작업 시작 전 `git status`와 `npm test`로 변경 범위를 먼저 확인하세요.
2) 설치 안내는 `npx -y leakmeter statusline --install`과 `npx -y leakmeter watch` 기준으로 유지하세요.
