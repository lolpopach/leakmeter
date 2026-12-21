# era
Leakmeter by ERA — Claude Code·Codex·OpenCode의 프롬프트 캐시 누수(중도 붕괴, 서브에이전트 적중률, TTL 만료)와 구독 한도 관찰값을 로컬 로그로 계측하는 0-upload CLI(`npm i -g leakmeter`) + 공유 카드 웹 + Orca 플러그인.

## 어디에 뭐가 있나
- `packages/cli/src/`: 무의존성 Node 22+ CLI — `statusline`, `watch`, `fix`, `report`, `sessionAudit`(파싱·캐시), `scanner`(설정 진단), `applyDiet`(백업·`--undo`), `remediate`(`fix --plan/--apply/--global`), `skills`(+`data/skill-catalog.json`), `limitLog`, `pricing`. 캐시·한도 로그는 `~/.cache/leakmeter`(XDG)
- `packages/orca-plugin/`: Orca v2 플러그인(trusted-worker가 `leakmeter report --json` 실행)
- `src/`: Next.js 정적 웹(랜딩 + `#report=` 공유 카드 뷰어), `worker/`: Cloudflare Worker, `tests/`: Vitest
- `.github/workflows/`: `publish.yml`(`v*` 태그 → npm Trusted Publishing), `ci.yml`(PR·main 테스트)
- 문서: `README.md`(영어, 짧게) · `docs/reference.md`(상세) · `packages/cli/README.md`(npm용). 스크린샷은 `node scripts/readme-screens.mjs`로 데모 데이터에서 재생성

## 결정과 이유
- 이름: npm `contextdiet` 선점 → `leakmeter`. 하위호환으로 `.contextdiet-backup`만 유지
- 수치는 "모두가 인정하는 값"만: 공식 `rate_limits`/`prompt_cache` 우선, 첫 턴 제외 적중률 + 표본 n 표시, 한도 변화는 "관찰값, 인과 아님". 미확인 단가는 `미확인`
- 지표 2층: 놓친 할인(공통) + 쓰기 할증(할증 모델만, 아니면 N/A)
- 출력 기본 언어는 영어(사용자 결정, 2026-12-20), 한국어는 `--lang ko`
- 구독자면 `$` 숨김, 공유 카드 기본 `subscriber` 모드. 랜딩 본문에 필드명 노출 금지(푸터 "측정 방법"에만)
- 날짜만 있는 frontmatter는 INFO(낮은 영향), `fix --apply` 기본 제외
- `DEFAULT_WEB_VIEWER_URL = ""`(개인 도메인 없음). 홈 디렉터리는 프로젝트로 걸지 않음
- 디자인: 종이 `#F1ECE2`·잉크 `#16140F`·신호 빨강 `#D9412B`, 도면 격자, Instrument Serif + IBM Plex
- 자동 보완 안전장치: 백업 폴더 자동 `.gitignore`, `--undo`는 적용 뒤 바뀐 파일이 있으면 거부(전역 JSON은 leakmeter 키만 되돌림), `.mcp.json` 시크릿 치환은 env가 이미 있을 때만, 전역 수정은 `--global` 옵트인, 미사용 스킬은 `skills.disabled/`로 이동
- 웹은 사용 통계를 받지 않음(`/api/stats` 삭제)
- 메뉴바 앱 보류. T3 Code는 상태줄을 못 그려서 프로젝트 스크립트 버튼(`leakmeter watch .`)으로 연결

## 지금 상태
- npm `leakmeter` 0.1.4 배포(CI). MVP 1단계(`init`·`fix -i`), 독푸딩 정합성 수정, T3 Code 구독자 텔레메트리(`~/.t3/caches/claudeAgent.json` 비-PII `usageLimits` 폴백 + JSONL `login` 인증 감지 + `message.diagnostics.cache_miss_reason`, 파싱 캐시 v7)는 커밋됨(미배포)
- `watch` 설정 진단은 항목마다 쉬운 설명 + "→ 할 일" 표시
- T3 Code 실측 완료(2026-12-21): `claudeAgent`(`claude-haiku-5-5`) 라이브 1턴 기준 `5h 27% · 7d 7%`, 구독자 모드(`$` 숨김), 서버측 `messages_changed`(1건, 44,127t) 출력 확인
- 미검증: 실제 Orca 앱 내 플러그인 로딩, 터미널 TUI `statusLine` 훅 직접 호출 수신(`rate_limits`/`prompt_cache`)

## 다음 할 일
- 0.2.0 배포 때 README의 "after 0.1.4" 안내 상자 삭제(npm 0.1.4엔 `init`·`fix -i`·`skills`·`doctor` 없음)
- 배포: `packages/cli/package.json` + `bin/leakmeter.mjs` `VERSION` 올리고 커밋 → `vX.Y.Z` 태그 푸시
- Orca 등재: 저장소 공개 + `orca-plugin` 토픽 + 실제 Orca 스크린샷(사용자 결정)
- Cloudflare 배포는 요청 시에만
