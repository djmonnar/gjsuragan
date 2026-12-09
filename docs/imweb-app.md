# 아임웹 Open API 앱 「궁중수라간 상품 자동등록」 (imwebAppApi)

식단표 편집기에서 만든 식단으로 아임웹 1회주문 상품을 바로 등록하려고 만든 아임웹 앱이다.
지금은 **1단계(연결)** 까지다. 상품 등록(2단계)은 연결을 확인한 뒤 붙인다.

- 서버: `functions/imwebApp.js` (`imwebAppApi`), 테스트 `functions/test/unit/imweb-app.test.js`
- 예전 주문 자동연동(`syncImwebOrders`, 아임웹 v2 API 키)과는 다른 것이다. `functions/IMWEB_SYNC_SETUP.md`

## 개발자센터에 적은 값

| 칸 | 값 |
| --- | --- |
| 앱 이름 | 궁중수라간 상품 자동등록 |
| 클라이언트 ID | `d78126d0-8b16-4fde-b80f-1bed984f5f38` (코드에 둔다. 공개돼도 되는 값) |
| 클라이언트 Secret | Secret Manager `IMWEB_APP_CLIENT_SECRET` (코드·채팅에 두지 않는다) |
| 서비스 URL | `https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/connect` |
| 리다이렉트 URI | `https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/callback` |
| API | 사이트 정보 읽기·쓰기(`site-info:write`), 상품 읽기·쓰기(`product:write`) |

**승인 요청은 누르지 않는다.** 궁중수라간 한 곳만 쓰는 앱이라 아임웹이 승인해 주지 않는다(「특정 고객 또는 사이트만을 위한
서비스는 승인되지 않으며, 연동된 테스트 사이트에 한해 API 사용이 가능」). 승인 없이 [앱 테스트]로 연결한 사이트에서만 쓴다.
[앱 테스트] 목록에는 개발자센터에 로그인한 계정이 **소유자**인 사이트만 나온다.

## 연결 순서 (처음 한 번)

1. Secret Manager 에 `IMWEB_APP_CLIENT_SECRET`(개발자센터의 클라이언트 Secret)을 만든다.
2. Deploy Functions → `functions:imwebAppApi`. 배포가 이 시크릿의 읽기 권한을 함수 계정에 붙인다.
3. 개발자센터 → 앱 → **[앱 테스트]** → 궁중수라간 사이트 → **[동의]**.
4. 아임웹이 `/connect?siteCode=S…` 로 보내면 서버가 인가 화면(`/oauth2/authorize`)으로 넘긴다(state 를 만들어 10분 보관).
5. 아임웹이 `/callback?code=…&state=…` 로 돌려보내면 서버가
   - code 로 토큰을 받고(`POST /oauth2/token`, `application/x-www-form-urlencoded`),
   - **연동완료 처리**(`PATCH /site-info/integration-complete`)를 한다. 이걸 하기 전(「연동중」)에는 아임웹이 다른 API 를 막는다.
   - 사이트 정보(`GET /site-info`)로 유닛 코드를 받아 둔다(상품 등록에 쓴다).
6. 「✅ 아임웹 연결 완료」 화면이 뜨면 끝. 실패하면 이유와 아임웹 오류 코드가 뜬다. [앱 테스트]부터 다시 하면 된다.

## 토큰

| | 유효 | 보관 |
| --- | --- | --- |
| Access Token | 2시간 | `imwebAppTokens/{사이트 코드}`. 만료 10분 전부터 쓸 때 새로 받는다 |
| Refresh Token | 90일 | 새로 받을 때마다 같이 바뀐다. **90일 동안 한 번도 안 쓰면** 끊기니 [앱 테스트]로 다시 연결한다 |

- 지금 연결된 사이트는 `imwebAppConfig/site`. 토큰은 브라우저로 내보내지 않는다. Firestore 규칙에 `match` 가 없어
  관리자도 직접 못 연다(규칙 테스트가 지킨다).
- 관리자 확인: `POST /status`(저장된 상태), `POST /check`(실제로 사이트 정보를 불러 봄). 관리자 로그인 토큰이 필요하다.
- 아임웹 요청 수 제한: 버킷 25, 초당 2 회복.

## 배포

`functions/imwebApp.js` 를 고치면 Deploy Functions → `functions:imwebAppApi`.
