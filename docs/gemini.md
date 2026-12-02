# Gemini 키 고정 (geminiApi)

사장님 Gemini API 키를 Google Cloud Secret Manager 에 한 번 넣어 두고, 화면들은 서버 함수
`geminiApi` 를 거쳐 Gemini 를 부른다. 화면에는 키 입력칸이 없고, 브라우저에 키가 남지 않는다.

| 화면 | Gemini 쓰는 곳 | 로그인 |
| --- | --- | --- |
| 식단표 편집기 `editor.html` | 스크린샷 인식, AI 식단 만들기·부분 다시 만들기, AI 오타 검수 | 관리자(원래 있음) |
| 관리자 페이지 `admin.html` | 메뉴 → 식단표 이미지 AI 가져오기 「Gemini로 읽기」 | 관리자(원래 있음) |
| 상세페이지 만들기 `menu.html` | ✨ AI 자동 입력 | 관리자 로그인 칸을 새로 넣음 (AI 자동 입력에만 필요) |

```
화면 ── GjsGemini.fetch(model, init, 관리자 토큰) ──▶ geminiApi ── x-goog-api-key ──▶ Gemini
        (assets/js/gemini-proxy.js)                 (functions/gemini.js)
```

- `geminiApi` 는 관리자 이메일(`LOGEN_ADMIN_EMAILS`, 기본 `sun1562@naver.com`)의 Firebase 토큰만 받는다.
  다른 사람이 사장님 키로 Gemini 를 쓰지 못하게.
- 모델 이름은 `gemini-` 로 시작하는 것만, 보내는 내용은 `contents`·`generationConfig`·`systemInstruction`·`safetySettings` 만 넘긴다.
  요청은 20MB 까지.
- Gemini 의 응답(상태·JSON)을 그대로 돌려준다. 화면의 「404 면 다음 모델로」 같은 코드가 예전처럼 돈다.
- 키는 주소(`?key=`)가 아니라 머리글로 보낸다. 요청 본문(이미지·식단)은 로그에 남기지 않는다.
- 예전에 각 기기에 저장해 두던 개인 키(`ksura_gkey`, `gjsuraganGeminiApiKey`, `suraganGeminiApiKey`)는
  `gemini-proxy.js` 가 열릴 때 지운다.

## 처음 한 번 (순서대로)

### 1. 시크릿 만들기

[Secret Manager](https://console.cloud.google.com/security/secret-manager?project=gjsuragan-60505) → **보안 비밀 만들기**

| 이름 | 값 |
| --- | --- |
| `GEMINI_API_KEY` | 사장님 Gemini API 키 |

이름이 정확히 같아야 한다. 이 단계를 건너뛰면 3단계 배포가 실패한다.

### 2. 읽기 권한 주기

시크릿 클릭 → **권한** 탭 → **액세스 권한 부여**

| 항목 | 값 |
| --- | --- |
| 새 주 구성원 | `1009198450175-compute@developer.gserviceaccount.com` |
| 역할 | Secret Manager 보안 비밀 접근자 (`roles/secretmanager.secretAccessor`) |

배포용 계정에는 권한을 붙일 권한이 없어서 손으로 준다(`functions/IMWEB_SYNC_SETUP.md` 2단계와 같은 이유).

### 3. 함수 배포

GitHub → Actions → **Deploy Functions** → Run workflow → `배포 대상` 을 `functions:geminiApi` 로.

배포가 끝나면 세 화면 모두 키 없이 Gemini 를 쓴다. 배포 전에는 AI 버튼을 누르면 「Gemini 에 연결하지 못했습니다」가 뜬다.

## 키를 바꿀 때

Secret Manager → `GEMINI_API_KEY` → **새 버전** 으로 새 키를 넣고, Deploy Functions `functions:geminiApi` 를 한 번 더 누른다.
(함수는 배포할 때의 최신 버전을 읽는다.) 화면은 건드리지 않는다.

## 오류가 뜰 때

| 화면에 뜨는 말 | 뜻 |
| --- | --- |
| 관리자 로그인이 필요합니다 | 로그인이 풀렸다. 다시 로그인 |
| 관리자 계정으로 로그인해야 Gemini 를 쓸 수 있습니다 | 관리자 이메일이 아닌 계정 |
| Gemini API 키가 아직 등록되지 않았습니다 | 시크릿 값이 비었다 |
| Gemini 에 연결하지 못했습니다 | 함수가 아직 배포되지 않았거나 Gemini 가 잠시 안 된다 |
| 그 밖의 영어 문장 | Gemini 가 보낸 말 그대로(키가 틀림, 한도 초과 등) |
