# 아임웹 Open API 앱 「궁중수라간 상품 자동등록」 (imwebAppApi)

식단표 편집기에서 만든 식단으로 아임웹 1회주문 상품을 바로 등록하려고 만든 아임웹 앱이다.
지금은 **1단계(연결)** 까지다. 상품 등록(2단계)은 연결을 확인한 뒤 붙인다.

- 서버: `functions/imwebApp.js` (`imwebAppApi`), 테스트 `functions/test/unit/imweb-app.test.js`
- 예전 주문 자동연동(`syncImwebOrders`, 아임웹 v2 API 키)과는 다른 것이다. `functions/IMWEB_SYNC_SETUP.md`

## 개발자센터에 적은 값

| 칸 | 값 |
| --- | --- |
| 앱 이름 | 궁중수라간 상품등록 (2026-12-09 새로 만듦. 처음 만든 「궁중수라간 상품 자동등록」은 사이트 정보만 켠 채 승인 심사가 걸려 API 설정을 못 고쳐 쓰지 않는다) |
| 클라이언트 ID | `19574e99-c938-44ed-aa5e-e91b2c8dfb36` (코드에 둔다. 공개돼도 되는 값) |
| 클라이언트 Secret | Secret Manager `IMWEB_APP_CLIENT_SECRET` (코드·채팅에 두지 않는다) |
| 서비스 URL | `https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/connect` |
| 리다이렉트 URI | `https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/callback` |
| API | 사이트 정보 읽기·쓰기(`site-info:write`), 상품 읽기·쓰기(`product:write`) |

**승인 요청은 누르지 않는다.** 궁중수라간 한 곳만 쓰는 앱이라 아임웹이 승인해 주지 않는다(「특정 고객 또는 사이트만을 위한
서비스는 승인되지 않으며, 연동된 테스트 사이트에 한해 API 사용이 가능」). 승인 없이 [앱 테스트]로 연결한 사이트에서만 쓴다.
[앱 테스트] 목록에는 개발자센터에 로그인한 계정이 **소유자**인 사이트만 나온다.

## 연결 순서 (처음 한 번)

1. Secret Manager 에 `IMWEB_APP_CLIENT_SECRET`(개발자센터의 클라이언트 Secret)을 만든다.
2. 그 시크릿 → **권한** 탭 → **액세스 권한 부여** → 새 주 구성원 `1009198450175-compute@developer.gserviceaccount.com`,
   역할 **Secret Manager 보안 비밀 접근자**. 배포용 계정에는 권한을 붙일 권한이 없어서 손으로 준다. 빠뜨리면 배포가
   `setIamPolicy` 403 으로 멈추고, 같이 배포한 다른 함수도 올라가지 않는다(2026-12-09 실제로 겪음). `docs/gemini.md` 2단계와 같다.
3. Deploy Functions → `functions:imwebAppApi`.
4. 개발자센터 → 앱 → **[앱 테스트]** → 궁중수라간 사이트 → **[동의]**. 이미 「연동 완료」로 보이면 **[바로가기]** 를 누른다
   (서비스 URL 로 다시 보내 준다). 우리 서버가 토큰을 받기 전에는 아임웹 화면이 「연동 완료」여도 상품 API 를 쓸 수 없다.
5. 아임웹이 `/connect?siteCode=S…` 로 보내면 서버가 인가 화면(`/oauth2/authorize`)으로 넘긴다(state 를 만들어 10분 보관).
6. 아임웹이 `/callback?code=…&state=…` 로 돌려보내면 서버가
   - code 로 토큰을 받고(`POST /oauth2/token`, `application/x-www-form-urlencoded`),
   - **연동완료 처리**(`PATCH /site-info/integration-complete`)를 한다. 이걸 하기 전(「연동중」)에는 아임웹이 다른 API 를 막는다.
   - 사이트 정보(`GET /site-info`)로 유닛 코드를 받아 둔다(상품 등록에 쓴다).
7. 「✅ 아임웹 연결 완료」 화면이 뜨면 끝. 실패하면 이유와 아임웹 오류 코드가 뜬다. [앱 테스트]부터 다시 하면 된다.

## 토큰

| | 유효 | 보관 |
| --- | --- | --- |
| Access Token | 2시간 | `imwebAppTokens/{사이트 코드}`. 만료 10분 전부터 쓸 때 새로 받는다 |
| Refresh Token | 90일 | 새로 받을 때마다 같이 바뀐다. **90일 동안 한 번도 안 쓰면** 끊기니 [앱 테스트]로 다시 연결한다 |

- 지금 연결된 사이트는 `imwebAppConfig/site`. 토큰은 브라우저로 내보내지 않는다. Firestore 규칙에 `match` 가 없어
  관리자도 직접 못 연다(규칙 테스트가 지킨다).
- 연결 확인(누구나): `GET /status` 화면, `GET /status?format=json`. 연결 여부·사이트 코드·유닛 이름·다시 연결할 날만 보인다(토큰·권한 값 없음).
  https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/status
- 기존 상품 요약 `GET /snapshot` 은 1회주문 상품 규칙을 알아보려고 잠깐 열었던 주소다(#216). 로그인 확인 없이
  상품 이름·가격·옵션·숨김 상품까지 돌려줘서 뺐다(2026-12-09). 지금은 404. 토큰·주문·고객 정보는 처음부터 담지 않았다.
  상품 정보를 돌려주는 주소는 앞으로도 관리자 로그인(`POST`, Firebase ID 토큰)으로만 연다. 유닛 테스트가 지킨다.
- 관리자 확인: `POST /status`(저장된 상태), `POST /check`(실제로 사이트 정보를 불러 봄). 관리자 로그인 토큰이 필요하다.
- 아임웹 요청 수 제한: 버킷 25, 초당 2 회복.

## 배포

`functions/imwebApp.js` 를 고치면 Deploy Functions → `functions:imwebAppApi`.
