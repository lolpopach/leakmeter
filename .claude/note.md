# era
Leakmeter by ERA — Claude Code·Codex·OpenCode의 프롬프트 캐시 누수(중도 붕괴, 서브에이전트 적중률, TTL 만료)와 구독 한도 관찰값을 로컬 로그로 계측하는 0-upload CLI(`npm i -g leakmeter`) + 공유 카드 웹 + Orca 플러그인.

## 어디에 뭐가 있나
- `packages/cli/src/`: 무의존성 Node 22+ CLI — `statusline`, `watch`, `fix`, `report`, `sessionAudit`(파싱·캐시), `scanner`(설정 진단), `applyDiet`(백업·`--undo`·섹션 이동 규칙), `globalJournal`(전역 되돌리기 기록), `remediate`(`fix --plan/--apply/--global`, 계획·미리보기·적용이 같은 `planInstructionFiles` 사용), `cliArgs`(엄격한 옵션 검사), `skills`(+`data/skill-catalog.json`), `limitLog`, `pricing`, `page`(`leakmeter open`: 브라우저용 HTML 한 장을 `~/.cache/leakmeter/leakmeter.html`에 저장하고 엶), `levers`(30일 기록을 다시 계산해 절약 순위·전후 비교). 캐시·한도 로그는 `~/.cache/leakmeter`(XDG)
- `packages/cli`는 Claude Code 플러그인이기도 함: `hooks/register.tsx`(입력창 위 띠: 이 대화에서 낭비된 비율·가장 큰 원인·낭비까지 남은 시간·Report 버튼), `.claude-plugin/plugin.json`, `types/`, `tests/band.test.tsx`. 루트 `.claude-plugin/marketplace.json`으로 설치. 검사: `claude plugin validate packages/cli` + `claude plugin test packages/cli`(CI에는 claude가 없어 로컬에서만)
- `packages/orca-plugin/`: Orca v2 플러그인(trusted-worker가 `leakmeter report --json` 실행)
- `packages/web/`: Next.js 정적 웹(`src/`, 랜딩 + `#report=` 공유 카드 뷰어) + Cloudflare Worker(`worker/`). 의존성·명령은 루트 `package.json`에서 실행. `tests/`: Vitest
- 루트는 깔끔하게 유지(사용자 요청): 웹 파일은 `packages/web`, 그림은 `docs/assets`, `SECURITY.md`는 `.github`
- `.github/workflows/`: `publish.yml`(`v*` 태그 → npm Trusted Publishing), `ci.yml`(PR·main 테스트)
- 문서: `README.md`(영어, 짧게) · `docs/reference.md`(상세) · `packages/cli/README.md`(npm용). 효과 수치는 `node scripts/benchmark-public.mjs`(인기 저장소 1,000개)로 재측정. 스크린샷은 `node scripts/readme-screens.mjs`로 데모 데이터에서 재생성

## 결정과 이유
- 이름: npm `contextdiet` 선점 → `leakmeter`. 하위호환으로 `.contextdiet-backup`만 유지
- 수치는 "모두가 인정하는 값"만: 공식 `rate_limits`/`prompt_cache` 우선, 첫 턴 제외 적중률 + 표본 n 표시, 한도 변화는 "관찰값, 인과 아님". 미확인 단가는 `미확인`
- 지표 2층: 놓친 할인(공통) + 쓰기 할증(할증 모델만, 아니면 N/A)
- 출력 기본 언어는 영어(사용자 결정, 2026-12-20), 한국어는 `--lang ko`
- 구독자면 `$` 숨김, 공유 카드 기본 `subscriber` 모드. 랜딩 본문에 필드명 노출 금지(푸터 "측정 방법"에만)
- 날짜만 있는 frontmatter는 INFO(낮은 영향), `fix --apply` 기본 제외
- `DEFAULT_WEB_VIEWER_URL = ""`(개인 도메인 없음). 홈 디렉터리는 프로젝트로 걸지 않음
- 디자인: 종이 `#F1ECE2`·잉크 `#16140F`·신호 빨강 `#D9412B`, 도면 격자, Instrument Serif + IBM Plex
- 자동 보완 안전장치: 쓰기 전에 되돌리기 기록부터 저장(동일 ms 순번·전역 손상/오판 차단·매니페스트 해시 강제·잠금 경로 정규화), 한 줄이라도 사라지면 전체 롤백, `--apply`는 날짜 붙은 변경 이력·시각 줄만 자동 이동(단어 목록으로는 규칙을 다 못 가려서) 나머지 긴 섹션·절차 스킬화는 `fix -i`에서 전문을 보고 승인, 저장소 `MEMORY.md`는 안 건드림(200줄 제한은 자동 메모리 전용), 규칙·명령·`@import`·페어 마커·참조 링크·하위 섹션은 안 옮김, git check-ignore 실패 시 fail-closed(심볼릭/서브모듈 포함), `$HOME`·`~/.claude`와 그 아래 프로젝트 쓰기 차단, 미리보기 후 변경(stale plan) 차단, 하드링크/`AGENTS.md` 심볼릭 보호, `--undo`는 적용 뒤 바뀐 파일이 있으면 거부(전역 JSON은 leakmeter 키만·비정상 큰 정수/오버플로 거부), `.mcp.json` 시크릿 치환은 `fix -i` + env 값이 똑같을 때만(긴 값 우선), MCP 프로파일은 프로젝트 서버만·시크릿/URL토큰/헤더 마스킹·`0600`, 전역 수정은 `--global` 옵트인, 스킬 정리는 로그 스팬 30일 이상 + 마지막 사용 90일 이상 전 + `SKILL.md` mtime + 심볼릭 루트 제외 + 다른 설정이 언급 안 할 때만
- 안심 장치(사용자: "함부로 지우거나 바꾸는 게 제일 무섭다"): 검사만 한 화면엔 "안 바뀜", 적용 뒤엔 실제로 센 줄 수와 삭제 0줄을 표시. README "Is it safe to run?"의 약속은 `tests/trust.test.ts`가 모든 파일을 바이트로 비교해 확인하니, 명령을 추가하면 이 테스트에도 넣기. README "Ask your own agent"에 사용자가 자기 에이전트에게 붙여 넣는 점검 프롬프트 2개(쓰기 전·고친 뒤). 읽기·쓰기·실행하는 것이 늘면 README Privacy에도 적기. 새 에이전트로 실측(2026-12-22, 0.2.7): 심은 문제 3개 모두 발견, 패키지 판정은 "주의하며 안전". 거기서 나온 비밀값 일부 노출은 전부 가리기로 수정(0.2.8)
- "안 쓴다"는 날짜로 증명(`usageEvidence.mjs`): 스킬은 Claude Code의 `skillUsage`(로그 22개와 대조해 일치, 90일 이상 안 쓴 것만 옮기기 제안), MCP는 장기 기록이 없어 `~/.cache/leakmeter/mcp-usage-*.json`에 직접 쌓음(실행을 30일 쉬면 다시 셈). 기록이 증명하는 기간보다 길게 말하지 않기
- 절약 순위는 Claude Code·Codex·OpenCode를 합친 비용 기준(에이전트마다 100요청 이상, 가격 미확인 모델 제외, 0.2.6, 테스트 202개). 자동 압축만 에이전트별 줄, Codex·OpenCode 설정 파일은 안 고치고 안내만. Codex·OpenCode는 공식 소스 형식 + 만든 기록으로만 검증(사용자가 안 씀)
- 절약 조언은 각자 기록의 재계산 값만 %로 표시(`levers.mjs`, 바꾼 게 없으면 실제 비용과 정확히 같아야 함). 답 품질에 영향 주는 것(모델·advisor·effort)은 "원하면"으로 분리하고, `--hide <이름>`으로 영구히 숨김(사용자 결정: Opus만 쓰려는 사람 존중). xhigh 비중은 절감률 없이 비중만. 스킬 정리는 목록 상한 때문에 절감 0으로 표시. `autoCompactWindow`는 `fix -i`에서 직접 고를 때만 씀, 전역 설정 변경은 한 번의 `editJson`으로 묶어야 되돌리기가 됨
- 안 쓰는 목록 아래에 "AI에게 확인 맡기기" 요청문(사용자 요청: AI가 다시 확인한 뒤 치우기). 삭제 대신 `skills.disabled`로 옮기기, 고르기 전엔 변경 금지, 평범한 이름만 넣음(이름이 프롬프트에 들어가므로)
- 브라우저 화면(`open`)은 보기만: 고치기는 터미널·에이전트에서 허락받고. 서버 없이 파일 하나, CSP로 외부 연결·남의 코드 실행 차단. 이름은 남이 만든 저장소에서 오니 전부 `esc()`로 출력
- 웹은 사용 통계를 받지 않음(`/api/stats` 삭제)
- 띠와 브라우저 화면은 **낭비 비율** 중심(사용자 결정: 한도 사용량·적중률은 뜻을 알기 어려움). 계산은 `src/waste.mjs` 하나를 같이 씀(띠에서도 돌아서 Node import 금지): 직전 요청이 캐시에 갖고 있던 글을 다시 낸 차액만, 압축·되감기 뒤와 새 글은 제외. 그래서 `report`의 옛 bust 값(20%)보다 작음(16%). 띠의 "대화 정리"는 누르면 바로 압축(사용자 요청), 12만 토큰부터 보이고 30만(작은 창은 70%)부터 권장. 새 주제 추천은 Haiku 대신 낱말 비교(외부 전송·사용량 0 약속 때문): 실제 기록에서 긴 글 오경보 7%·포착 57%라 추천만 함. "새 대화로"는 쓰던 글을 옮겨 줌(터미널만, 그 외엔 안내)
- 메뉴바 앱 보류. T3 Code는 상태줄·띠를 못 그려서 프로젝트 스크립트 버튼(`leakmeter watch .`) + 질문을 보낼 때마다 대화에 한 줄. 길: 모듈의 `classic.UserPromptSubmit` → 환경 변수 `LEAKMETER_NOTICE` → `hooks.json`의 `printf`가 `systemMessage`로 출력(모듈은 직접 못 보냄, T3는 답이 끝난 뒤 알림과 `Stop says:`를 버림). `T3CODE_THREAD_ID`가 있을 때만

## 지금 상태
- npm `leakmeter` 0.2.12 배포(CI, `open` 브라우저 화면과 Claude Code 띠 포함, `report --hide-paths`로 프로젝트 경로를 가려 공유 가능). 1·2차 병렬 안전성 감사(10개 에이전트: Claude + Gemini 교차 점검) 결함 전량 수정, MVP 1단계(`init`·`fix -i`), T3 Code 구독자 텔레메트리(`~/.t3/caches/claudeAgent.json` 비-PII `usageLimits` 폴백 + JSONL `login` 인증 감지 + `message.diagnostics.cache_miss_reason`, 파싱 캐시 v7), 테스트 34개 파일 175/175 통과 포함. 0.2.2: 이력만 자동 이동(테스트 181개)
- GitHub 기록은 2026-12-21에 개인정보를 지우고 새 저장소 `lolpopach/leakmeter`로 다시 올림(로컬 폴더 이름은 `era` 그대로). GitHub 병합 버튼은 병합 커밋에 개인 이메일을 남길 수 있으니 로컬에서 병합해 푸시. 커밋은 GitHub noreply 주소로(이 저장소 git config에 설정). 저장소는 2026-12-21에 공개함, 취약점 비공개 신고 켜짐. 저장소를 새로 만들거나 이름을 바꾸면 npm Trusted Publisher도 다시 등록해야 배포됨(안 하면 E404)
- 0.2.5: `watch`는 파일이 바뀔 때만 다시 계산(전체 재확인 60초), 7일·30일 읽기가 파싱 캐시를 서로 지우던 버그 수정(`MAX_WINDOW_MS`), `--cache-dir`가 파싱 캐시에도 적용
- 0.2.5: 절약 순위(기본 화면 맨 위·`fix`), 자동 압축 설정과 전후 비교, Opus/Sonnet 5.6 단가, advisor 비용 집계, 공유 해시에서 시크릿 위치 제거, 날짜를 현지 시간으로 (테스트 196개)
- `watch` 설정 진단은 항목마다 쉬운 설명 + "→ 할 일" 표시
- T3 Code 실측 완료(2026-12-21): `claudeAgent`(`claude-haiku-5-5`) 라이브 1턴 기준 `5h 27% · 7d 7%`, 구독자 모드(`$` 숨김), 서버측 `messages_changed`(1건, 44,127t) 출력 확인
- 미검증: 실제 Orca 앱 내 플러그인 로딩, 터미널 TUI `statusLine` 훅 직접 호출 수신(`rate_limits`/`prompt_cache`)

## 다음 할 일
- 배포: `packages/cli/package.json` + `packages/cli/.claude-plugin/plugin.json` + `bin/leakmeter.mjs` `VERSION` 올리고 커밋 → `vX.Y.Z` 태그 푸시
- Orca 등재: `orca-plugin` 토픽 + 실제 Orca 스크린샷(사용자 결정)
- Cloudflare 배포는 요청 시에만
