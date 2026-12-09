# 아임웹 Open API 앱 「궁중수라간 상품 자동등록」 (imwebAppApi)

식단표 편집기에서 만든 식단으로 아임웹 1회주문 상품을 바로 등록하려고 만든 아임웹 앱이다.
1단계(연결, 2026-12-09)와 2단계(상품 등록 · 지난 상품 정리)까지 있다.

- 연결: `functions/imwebApp.js` (`imwebAppApi`), 테스트 `functions/test/unit/imweb-app.test.js`
- 상품 등록·정리: `functions/imwebAppProducts.js` (`imwebAppApi` 의 `POST /products/*`, 매일 `imwebAppSweep`),
  테스트 `functions/test/unit/imweb-app-products.test.js`. 화면은 식단표 편집기(`editor.html`)의 [🛒 아임웹 상품 등록].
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

## 1회주문 상품 등록 (2단계)

식단표 편집기 → 📋 메뉴 목록 → 이미지 만들기 → **[🛒 아임웹 상품 등록]**. 관리자 로그인(Firebase ID 토큰)이 있어야 열린다.
규칙은 2026년 9~12월에 손으로 만든 1회주문 상품 60개를 읽어 맞췄다(2026-12-04 상품 「prodNo 226」과 이름·마감 시각이 같은지 테스트가 본다).

| 항목 | 값 |
| --- | --- |
| 이름 | `12월 4일 금요일 (5일 토요일 배송완료)`. 한 자리 날짜는 월 뒤에 빈칸 하나, 두 자리 날짜는 빈칸 없이(`12월10일 목요일 (11일 금요일 배송완료)`). 달이 바뀌면 괄호 안에도 달(`12월31일 목요일 (1월 1일 금요일 배송완료)`). 편집기에서 고칠 수 있다 |
| 판매기간 | 올리는 즉시 ~ 상품 날짜 하루 전 낮 12시(한국 시간). 마감이 지난 날짜는 만들지 않는다 |
| 카테고리 | 1회주문(이름으로 찾고, 못 찾으면 `s20260124269967da2a11f`) |
| 판매가 | 27,900원, 정가 없음, 재고 관리 안 함, 진열함 |
| 옵션 | 「선택주문 세트(3~4인분)」 한 개(단독형, 필수): A세트-메인+반찬4+국 34,900원 / B세트-메인+반찬4 27,900원 / C세트-메인+반찬4+국+샐러드 41,000원 |
| 이미지 | 🖼 메뉴 이미지와 같은 그림(1200×1200 PNG) 한 장. 상세 본문은 비워 둔다(기존 상품도 비어 있다) |
| 쿠폰·적립금·고시 | 가장 최근 1회주문 상품을 따른다. 상품정보제공고시는 빈칸 없이 적힌 경우에만 옮긴다 |
| 상태 | 늘 숨김으로 만들고 옵션 가격을 확인한 뒤에만 판매중으로 바꿀 수 있다. 기본은 숨김 그대로 두고 편집기 창의 [판매 시작]으로 판매중. 창에서 [숨김으로 올리기]를 끄면 가격 확인 뒤 바로 판매중 |

- 이름순 = 날짜순: 이름을 위 형식으로 쓰면 12월 → 다음 해 1월까지 이름순으로 놓아도 날짜순이다. **9월 → 10월은 뒤집힌다**
  (「10월」이 「9월」보다 앞). 편집기 창이 노란 안내를 띄우니 예전처럼 이름 앞에 글자(예: 빈칸 문자 `U+3164`)를 넣어 맞춘다.
- 옵션 가격: 아임웹은 옵션을 이름만 만든다. 만든 뒤 `PATCH /products/{prodNo}/option-details/{code}` 로 가격을 넣고 다시 읽는다.
  이 사이트는 옵션 가격을 판매가와 같은 「최종 가격」으로 적는다(기존 상품의 B세트가 27,900). 다시 읽은 값이 판매가만큼 크면
  차액 방식으로 보고 차액으로 고쳐 넣는다. 그래도 안 맞으면 상품을 숨기고 편집기에 빨간 글씨로 알린다([판매 시작]도 막는다).
- 같은 날짜: 1회주문 상품 중 이름의 월·일이 같고 60일 안에 만든 상품이 있으면 만들지 않는다. 만드는 중 기록(3분)이 있어도 막는다.
- 기록: Firestore `imwebAppProducts/{YYYY-MM-DD}`(상품 번호, 상태, 판매기간, 옵션 가격 확인 결과, 누가). 규칙에 `match` 가 없어 서버만 쓴다.
  [판매 시작]·[숨기기]는 이 기록이 있는 상품(이 화면에서 만든 상품)만 된다.
- 만들기 본문은 `multipart/form-data` 의 bracket notation(`productBaseInfo[unitShopProductInfo][0][productName]` 처럼)이다.
- 주소(모두 `POST`, 관리자만): `/products/preview`(날짜별 이름·마감·이미 있는 상품, 지금 끌 지난 상품),
  `/products/create`, `/products/status`, `/products/sweep`. 로그인 없이 부르면 401 이고 아임웹을 부르지 않는다.

## 지난 상품 판매기간 끄기 (매일)

`imwebAppSweep` 이 매일 **낮 12시 10분**(한국 시간)에 1회주문 상품 중 판매기간을 쓰고(`usePreSale` Y) 판매 끝이 지난 것을 찾아
판매기간을 끄고(`useSalesPeriod` N) 숨김으로 바꾼다. 손으로 하던 정리(지난 상품: 숨김, 판매기간 끔)와 같다.

- 이름에 날짜(「12월 4일」)가 없는 상품은 건드리지 않는다. 한 번에 20개까지.
- 편집기 창의 [지금 끄기]가 같은 일을 바로 한다.
- 매일 토큰을 쓰므로 Refresh Token(90일)도 저절로 이어진다.

## 배포

- `functions/imwebApp.js`, `functions/imwebAppProducts.js` → Deploy Functions → `functions:imwebAppApi,functions:imwebAppSweep`
  (둘이 같은 파일을 쓴다). `imwebAppSweep` 은 처음 배포할 때 Cloud Scheduler 작업이 생긴다.
- `editor.html` 은 머지하면 GitHub Pages 로 반영된다.
