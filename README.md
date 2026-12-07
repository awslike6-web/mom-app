# mom-app — 시니어 친화 개인 비서 웹앱 템플릿

어르신이 스마트폰에서 큰 글씨와 쉬운 버튼으로 매일 사용할 수 있는 개인 비서 웹앱(`mom-app`)과 Cloudflare Worker 프록시(`mom-app-api`) 템플릿입니다.  
1단계로 **영어 복습(오늘의 복습 + 듣기 + 캡처/복붙 AI 정리)**을 제공하며, 노션 `운영 설정` DB 값에 따라 추후 **주식**, **농사** 탭을 쉽게 켤 수 있습니다.

---

## 폴더 구조

```text
mom-app/
├── index.html                  # App Shell (고대비 모바일 UI, CSP, PWA 링크)
├── manifest.webmanifest        # 홈 화면 추가용 웹 앱 매니페스트
├── package.json                # Node 내장 테스트 및 로컬 개발 스크립트
├── seed.json                   # 오프라인/체험 모드용 범용 일상 영어 샘플 8건
├── icons/                      # PNG/SVG 홈 화면 아이콘 (180/192/512/maskable)
├── css/
│   ├── tokens.css              # --font-scale, 고대비 라이트 테마, 최소 터치 영역 변수
│   └── app.css                 # 시니어 카드, 하단 탭바, 캡처 업로드, 오버레이 스타일
├── js/
│   ├── config.js               # Worker URL(기본 빈 값 = 링크 온보딩/체험 모드), 상수
│   ├── storage.js              # 안전 localStorage 래퍼
│   ├── srs.js                  # KST 날짜, 망각곡선 복습 덱, 세션 상태
│   ├── onboarding.js           # #key=&api= 파싱·검증, 인앱 브라우저 감지 및 외부 열기
│   ├── router.js               # 활성 탭 필터링 및 해시 라우터
│   ├── api.js                  # mom-app-api 프록시 클라이언트
│   ├── data.js                 # 원격/캐시/체험 모드 데이터 및 오프라인 복습 큐
│   ├── tts.js                  # Web Speech API 영어 듣기 컨트롤러
│   ├── image.js                # 캡처 이미지 리사이즈/JPEG 압축
│   ├── ui.js                   # 연타 방지 잠금, 토스트, 배너, 복사 유틸
│   ├── settings.js             # 글씨 크기·소리 빠르기·홈 화면 안내·연결 해제 설정 시트
│   ├── app.js                  # 부트스트랩 및 라우팅 조율
│   └── modules/
│       ├── english.js          # 오늘의 복습 카드 화면
│       ├── english-list.js     # 표현 모음 목록
│       ├── english-add.js      # 사진 캡처/복붙 AI 분석 및 직접 입력 흐름
│       ├── stocks.js           # 주식 탭(요약, 상세 3줄 브리핑, 메모, TTS)
│       ├── stocks_modal.js     # 종목 검색·5초 안전 검문소·캡처 쉬운 풀이 모달
│       └── placeholder.js      # 향후 탭(농사) 준비 화면
├── tools/
│   ├── serve.mjs               # 로컬 정적 테스트 서버 (4173)
│   ├── mock-api.mjs            # 로컬 모의 Worker API 서버 (8787)
│   ├── mobile-check.mjs        # 헤드리스 Chrome CDP 모바일(360/390px) 자동 점검
│   ├── make-icons.mjs          # 의존성 없는 PWA 아이콘 생성기
│   └── make-link.mjs           # 가족 연결 링크 생성 및 검증 도구
├── worker/
│   ├── index.js                # Cloudflare Worker 엔트리 (CORS, X-Family-Key 인증)
│   ├── security.js             # Origin Allowlist, 상수 시간 키 비교, KST 날짜
│   ├── notion.js               # 운영 설정 / 영어 복습 DB 연동
│   ├── stocks_provider.js      # 네이버 금융/Yahoo Finance 시세·뉴스 및 안전 신호등
│   ├── stocks.js               # 주식 API 핸들러 및 노션 주식 관심종목 DB 연동
│   ├── analyzer.js             # Gemini Interactions API 캡처/텍스트 분석
│   ├── wrangler.toml           # Worker 설정 (시크릿 미포함)
│   └── .dev.vars.example       # 로컬 dev 시크릿 예시
└── tests/
    ├── worker.test.mjs         # 워커 단위 테스트
    ├── frontend-core.test.mjs  # 순수 로직 & 모듈 임포트 테스트
    ├── frontend-data.test.mjs  # API/데이터/TTS & 템플릿 위생 테스트
    └── frontend-pwa.test.mjs   # PWA 매니페스트, 아이콘, CSP 검증 테스트
```

---

## 노션 DB 준비

### 1) `운영 설정` DB
- `설정 이름` (Title) — 첫 행 권장값: `기본 설정`
- `[공통] 앱 제목` (Text)
- `[공통] 활성 탭` (Multi-select: `영어`, `주식`, `농사`)
- `[공통] 글씨 배율` (Number, 기본 `1.2`)
- `[영어] TTS 배속` (Number, 기본 `0.85`)
- `[영어] 하루 문항 수` (Number, 기본 `5`)
- `[농사] 지역` (Text)
- `[주식] 관심 종목` (Text)

### 2) `영어 복습` DB
- `표현 / 개념` (Title)
- `핵심 뜻` (Text)
- `뉘앙스` (Text)
- `예문` (Text)
- `예문 해석` (Text)
- `단원` (Select: `직접 추가`, `제미나이 회화`, `일상 표현`, `캡처 분석`)
- `출처` (Text)
- `숙련도` (Text)
- `마지막 복습일` (Date)
- `복습 횟수` (Number)

### 3) `주식 관심종목` DB
- `종목명` (Title)
- `티커` (Text)
- `시장` (Select: `국내`, `미국`)
- `구분` (Select: `보유`, `관심`)
- `한줄 메모` (Text)
- `활성` (Checkbox)
- `최근 브리핑` (Text)
- `브리핑 시각` (Text, KST ISO `+09:00`)

---

## 워커 시크릿 & 연결 온보딩

### Worker 시크릿 (`npx.cmd wrangler secret put <KEY>`)
- `NOTION_TOKEN`: Notion Integration 시크릿 토큰
- `NOTION_CONFIG_DB_ID`: `운영 설정` DB ID
- `NOTION_ENGLISH_DB_ID`: `영어 복습` DB ID
- `NOTION_STOCKS_DB_ID`: `주식 관심종목` DB ID
- `LLM_API_KEY`: Google AI Studio Gemini API Key
- `FAMILY_ACCESS_KEY`: 가족 접근 키 (**24자 이상 URL-safe 무작위 문자열 권장**)
- `ALLOWED_ORIGINS`: 허용 브라우저 Origin 목록 (쉼표 구분, 경로 제외 예: `https://<github-id>.github.io`)
- 선택 환경 변수: `LLM_MODEL` (기본 `gemini-4-hydrogen`), `LLM_FALLBACK_MODEL` (기본 `gemini-3.5-flash-lite`)

### 연결 링크 온보딩 (`#key=...&api=...`) & `API_BASE_URL` 고정 규칙
- `js/config.js`의 `API_BASE_URL`은 기본적으로 `""`(빈 문자열)입니다.
  - 비어 있으면 최초 1회 연결 링크의 `api=` 주소(`https://` 또는 로컬 개발 `http://localhost`·`http://127.0.0.1`만 허용)를 `localStorage`에 함께 저장해 사용합니다.
  - `js/config.js`에 `API_BASE_URL`을 직접 입력하면 그 주소로 고정되며, 링크에 담긴 `api=` 값은 무시됩니다.
- 가족 연결 링크 생성:
  ```powershell
  node tools/make-link.mjs https://<github-id>.github.io/<repo-name>/ <FAMILY_ACCESS_KEY> https://mom-app-api.<subdomain>.workers.dev
  ```
- 생성되는 링크 형식:
  `https://<github-id>.github.io/<repo-name>/#key=<FAMILY_ACCESS_KEY>&api=<WORKER_URL>`
- 카카오톡·네이버 등 인앱 브라우저에서 링크를 열면 키를 저장하거나 지우기 전에 먼저 **외부 브라우저(크롬/사파리) 열기**를 안내합니다.

### CSP 안내
- `index.html`의 CSP `connect-src`는 `'self' https://*.workers.dev http://localhost:* http://127.0.0.1:*`를 허용합니다.
- Cloudflare Workers 기본 도메인(`*.workers.dev`) 대신 커스텀 도메인을 연결하는 경우 `index.html`의 `connect-src`에 해당 도메인을 추가하세요.

### 홈 화면에 추가 & 아이폰 주의사항
- `manifest.webmanifest`와 `icons/`(180/192/512/maskable PNG 및 SVG)를 포함해 스마트폰 바탕화면에 바로 추가할 수 있습니다.
- **아이폰(iOS Safari) 홈 화면 앱 주의사항**: iOS는 사파리와 홈 화면 앱(`standalone`)의 `localStorage`가 서로 분리되어 있습니다. 사파리에서 링크로 연결한 뒤 홈 화면에 추가했다면, 홈 화면 앱을 처음 열 때 연결 화면의 **'받은 링크를 여기에 붙여 넣기'** 칸에 가족 링크를 1회 붙여 넣어 주세요.

---

## 로컬 개발 & 테스트

```powershell
# 정적 웹앱 실행 (http://127.0.0.1:4173)
npm.cmd run serve

# 로컬 모의 Worker API 실행 (http://127.0.0.1:8787)
npm.cmd run mock-api

# 전체 단위 테스트 실행 (워커 + 프론트 + PWA + 위생 점검)
npm.cmd test

# 헤드리스 Chrome 모바일(360/390px) 화면 및 CSP 자동 점검
npm.cmd run mobile-check
```

실배포 절차는 [`DEPLOY.md`](./DEPLOY.md)를 참고하세요.

---

## API 엔드포인트 (`mom-app-api`)
모든 요청(`OPTIONS` 제외)은 허용 `Origin`과 `X-Family-Key` 헤더를 검증합니다.

| Method & Path | 설명 |
| :--- | :--- |
| `GET /api/config` | 노션 `운영 설정` DB 첫 행 조회 |
| `GET /api/english/items` | 노션 `영어 복습` DB 전체 조회 (`has_more` 페이지네이션) |
| `POST /api/english/analyze` | 캡처 이미지(압축 Base64) 또는 텍스트 AI 구조화 분석 |
| `POST /api/english/items` | 확인한 표현 1~5건 저장 (중복 표현 방어 포함) |
| `PATCH /api/english/items/:id` | 복습 결과(`know` \| `again`) 갱신 (당일 중복 카운트 방어) |
| `GET /api/stocks/overview` | 활성 종목 시세·안전 신호등·요약 조회 |
| `GET /api/stocks/search` | 국내/미국 통합 종목 검색 (최대 5건) |
| `POST /api/stocks/check` | 규칙 기반 5초 안전 신호등(선택 AI 풀이) |
| `POST /api/stocks/items` | 종목 담기 / 비활성 종목 재활성화(메모 보존) |
| `PATCH /api/stocks/items/:id` | 한 줄 메모·구분(`보유`/`관심`) 수정 |
| `DELETE /api/stocks/items/:id` | 종목 빼기(`활성=false` soft-delete) |
| `POST /api/stocks/briefing` | 3줄 브리핑 조회 (노션 4시간 캐시) |
| `POST /api/stocks/explain` | 증권사 화면 캡처·질문 쉬운 풀이 |
