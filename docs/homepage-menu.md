# 홈페이지 식단표 (아임웹 고정 코드)

홈페이지(gjsuragan.co.kr, 아임웹)의 반찬배송 식단표는 아임웹에 넣어 둔 고정 코드가
Firebase 에서 읽어 그린다. 식단을 바꿀 때 아임웹 디자인 모드는 건드리지 않는다.

```
식단표 편집기(editor.html) ── 「🌐 홈페이지에 반영」 ──▶ Firestore publicMenus/current
                                                         │  (로그인 없이 get 가능)
아임웹 고정 코드 ── assets/js/menu-widget.js ── fetch ◀────┘
```

- 편집기에서 고치면 `editorStates/current` 에 저절로 저장된다(관리자만 읽음). 홈페이지는 그대로다.
- 「홈페이지에 반영」을 누를 때만 `publicMenus/current` 를 덮어쓴다. 확인 창에 달과 날짜 수, 빠지는 달을 보여 준다.
- 식단이 하나도 없으면 반영하지 않는다(편집기와 `firestore.rules` 둘 다 막는다).
- 첫 식단표: 고정 코드로 바꾸기 전 아임웹에 있던 식단표(2026년 12월 1~4일)를 `assets/data/homepage-menu-initial.json` 에 두었다.
  `publicMenus/current` 가 없으면 편집기가 처음 열릴 때 이것을 그대로 넣는다(있으면 덮지 않는다).
  그 전(규칙 배포 전 403, 문서 없음 404)에는 위젯이 이 파일을 직접 읽어 보여 준다. 인터넷이 끊긴 때는 쓰지 않는다.
- 편집기 버튼 아래에 홈페이지와 같은지 표시한다. `publicMenus/current` 를 onSnapshot 으로 받아 비교한다.
- 되살리기: 편집기 설정의 「🏠 홈페이지 식단표를 편집기로 가져오기」가 `publicMenus/current`(없으면 첫 식단표 파일)를
  편집기로 가져온다. 같은 달만 바꾸고 나머지 달은 둔다. 확인 창을 거친다.

## 문서 모양

`publicMenus/current`

| 필드 | 내용 |
| --- | --- |
| `payloadJson` | 문자열. `{version, months[], sharedSettings, closedFixed, closedDated}` 를 JSON 으로. 최대 300000자 |
| `publishedAt` | 서버 시각 |
| `monthCount`, `entryCount` | 1 이상 |

`months[].menuData[]` 는 `{date, arrival, main, soup, sides[], salad}`. `closedFixed`(매년 같은 날)와
`closedDated`(날짜별, 관리자 페이지의 자체 휴무일 포함)는 휴무 카드에 쓴다. 로그인 없이 읽히는 문서라
원래 홈페이지에 보이던 것만 넣는다. 관리자 이메일 같은 것은 넣지 않는다(규칙이 키를 막는다).

## 위젯

`assets/js/menu-widget.js`

- Firestore REST(`.../documents/publicMenus/current`)를 API 키 없이 GET 한다. 응답이 늦으면 10초에 끊는다.
- 못 받으면 그 손님 브라우저에 남은 마지막 식단표(localStorage)를 보여 주고, 그것도 없으면 「다시 불러오기」.
- 화면은 예전 편집기가 만들어 주던 아임웹 코드와 같은 HTML 을 그린다(클래스·CSS 그대로).
- 처음 보이는 달: 오늘 이후 가장 가까운 식단(휴무 제외)이 있는 달 → 이번 달 → 마지막 달.
- 아임웹 코드에 `?v=` 를 붙이지 않는다. 위젯을 고치면 GitHub Pages 캐시(10분)가 지나 바뀐다.

고정 코드 전문과 설치 순서는 `imwebmanual.html` 의 「홈페이지 식단표」 부록에 있다.

## 배포

`firestore.rules` 를 고쳤으면 Actions → Deploy Firestore Rules. 규칙이 배포되기 전에는 위젯이 읽지 못하고
편집기 버튼 아래에 「홈페이지 식단표를 읽지 못했습니다」가 뜬다.
