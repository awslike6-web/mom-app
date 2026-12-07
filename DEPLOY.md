# 배포 체크리스트 (L3 실행 가이드)

이 문서는 템플릿 기준의 배포 순서입니다. 아래 명령들은 모두 로컬 확인 후 사용자 승인 하에 실행하세요.

## 0. 사전 확인
- Cloudflare 계정 이메일 인증 및 무료 `workers.dev` 서브도메인(`<subdomain>`) 개설 여부 확인
- Notion Integration 생성 후 `운영 설정` DB, `영어 복습` DB 각각에 **연결 추가(Add connections)** 완료
- Google AI Studio API 키 발급 및 한도 알림 설정
- Wrangler 로그인 확인:
  ```powershell
  cd worker
  npx.cmd wrangler login
  npx.cmd wrangler whoami
  ```

## 1. 가족 접근 키 생성
24바이트 이상의 URL-safe 무작위 문자열을 생성해 비밀번호 관리자에 보관합니다.
```powershell
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

## 2. Cloudflare Worker 배포
```powershell
cd worker
npx.cmd wrangler deploy
```
출력된 `https://mom-app-api.<subdomain>.workers.dev` 주소를 기록합니다.

## 3. Worker 시크릿 주입
```powershell
cd worker
npx.cmd wrangler secret put NOTION_TOKEN
npx.cmd wrangler secret put NOTION_CONFIG_DB_ID
npx.cmd wrangler secret put NOTION_ENGLISH_DB_ID
npx.cmd wrangler secret put NOTION_STOCKS_DB_ID
npx.cmd wrangler secret put LLM_API_KEY
npx.cmd wrangler secret put FAMILY_ACCESS_KEY
npx.cmd wrangler secret put ALLOWED_ORIGINS
npx.cmd wrangler secret list
```
- `ALLOWED_ORIGINS` 예시: `https://<github-id>.github.io` (경로·끝 슬래시 제외)

## 4. 워커 스모크 테스트
```powershell
# 1) 키 없이 호출 -> 401
curl.exe -s -o NUL -w "%{http_code}" https://mom-app-api.<subdomain>.workers.dev/api/config

# 2) 가족 키로 설정 조회 -> 200 JSON
curl.exe -s -H "X-Family-Key: <FAMILY_ACCESS_KEY>" https://mom-app-api.<subdomain>.workers.dev/api/config

# 3) 허용되지 않은 Origin -> 403
curl.exe -s -o NUL -w "%{http_code}" -H "Origin: https://evil.example.com" https://mom-app-api.<subdomain>.workers.dev/api/config

# 4) 영어 목록 조회 -> 200 JSON
curl.exe -s -H "X-Family-Key: <FAMILY_ACCESS_KEY>" https://mom-app-api.<subdomain>.workers.dev/api/english/items
```

## 5. GitHub 저장소 연결 & GitHub Pages 배포
1. GitHub에서 Public 빈 저장소(`<repo-name>`) 생성
2. 로컬 검증 및 푸시:
   ```powershell
   npm.cmd test
   git status --short
   git add -A
   git commit -m "feat: mom-app MVP (worker + senior-friendly English review)"
   git remote add origin https://github.com/<github-id>/<repo-name>.git
   git push -u origin main
   ```
3. GitHub 저장소 `Settings → Pages`에서 `Deploy from a branch` (`main` / `(root)`) 선택
4. 1~2분 후 `https://<github-id>.github.io/<repo-name>/` 접속 확인 (`체험 모드` 배지 표시 정상)

> 참고: `worker/`, `tests/`, `tools/` 폴더도 정적 Pages에 함께 올라가지만 시크릿·DB ID는 일체 포함되지 않습니다.

## 6. 가족 전용 연결 링크 생성
```powershell
node tools/make-link.mjs https://<github-id>.github.io/<repo-name>/ <FAMILY_ACCESS_KEY> https://mom-app-api.<subdomain>.workers.dev
```
생성된 링크는 반드시 1:1 대화로만 전달하세요.

## 7. 실기기 확인
- 카카오톡 링크 열기 → 외부 브라우저(크롬/사파리) 안내 화면 확인
- 외부 브라우저에서 `연결되었어요 😊` 토스트 및 상단 배지 숨김 확인
- 오늘의 복습 및 🔊 영어 듣기 동작 확인
- 사진 캡처 또는 문장 붙여넣기 AI 분석 → 저장 후 노션 DB 새 행 생성 확인
- `😊 알아요` 터치 후 노션 `복습 횟수`·`마지막 복습일` 갱신 확인
- 홈 화면에 추가(안드로이드 크롬 ⋮ 또는 설정의 📲 버튼, 아이폰 사파리 공유 → 홈 화면에 추가 후 첫 실행 시 링크 1회 붙여넣기)
- 데스크톱 크롬 DevTools(F12) Console에 CSP 오류가 없는지 확인

## 8. 운영 및 롤백
- 가족 키 교체: `npx.cmd wrangler secret put FAMILY_ACCESS_KEY` 후 새 연결 링크 재전달
- 워커 롤백: `npx.cmd wrangler rollback`
- 앱 이름 변경(선택): `manifest.webmanifest`의 `name`·`short_name`과 `index.html`의 `apple-mobile-web-app-title`·`<title>` 수정
