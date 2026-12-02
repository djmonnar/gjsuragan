# 원산지 제품정보 → 노션 (자동)

식단표 편집기에서 **「🌐 홈페이지에 반영」** 하면, 오늘 이후 발송분 중 노션에 아직 없는 날만
날짜 순서대로 제품정보(제품유형·내용량·소비기한·원산지·섭취방법·알레르기)를 만들어
노션 「원산지 상세정보」 페이지에 발송일 토글로 올린다.

예전에는 「식단표 원산지 자동보내기」(`djmonnar/gjsuraganmenu`)에 카톡 식단표를 붙여넣으면
구글 앱스스크립트가 같은 일을 했다. 그 스크립트의 프롬프트·고정값·다시 묻기 규칙·노션 표 모양을 그대로
`functions/originNotionModel.js` 로 옮겼다. 구글 시트에 남기던 줄은 이제 남기지 않는다(식단은 Firebase 에 있다).

```
편집기 「홈페이지에 반영」 → publicMenus/current
  → originNotionOnPublish: 오늘 이후 발송분을 originJobs/{날짜} 에 줄 세우기 → 날짜 순서대로 처리
  → originNotionSweep (10분마다): 남은 날, 15분 뒤 다시 할 날, 「다시 보내기」한 날
처리: 노션에 그 발송일 토글이 있으면 건너뜀 / 없으면 Gemini(사장님 키) → 노션 토글 + 메뉴별 표
```

## 규칙

| 경우 | 하는 일 |
| --- | --- |
| 오늘(한국 시각) 이전 발송분 | 보내지 않는다 |
| 휴무일(법정·자체 휴무, 「휴무」 같은 글) | 보내지 않는다 |
| 노션에 그 발송일 토글이 이미 있음 (예전 스크립트가 올린 것 포함) | 만들지 않고 「이미 있어 건너뜀」 |
| 이미 올린 날의 메뉴가 바뀜 (메인·국·반찬·샐러드) | 새로 만들어 그 자리에 넣고 옛 토글을 지운다 |
| 도착일만 바뀜 | 다시 만들지 않는다 |
| 반영된 식단에서 빠진 날 | 아직 안 보냈으면 멈춘다. 이미 올린 노션은 지우지 않는다 |
| 실패 (Gemini·노션 오류, 원산지에 「확인 필요」가 남음) | 15분 뒤 다시, 세 번째에 멈춘다. 편집기에서 「다시 보내기」하면 다시 세 번까지 |

- 토글 제목은 날짜로 직접 만든다: `2026년 12월 2일(수) 발송 / 2026년 12월 3일(목) 수령`(수령은 다음 날).
  예전 스크립트는 프롬프트에 2026년이 박혀 있어 해가 바뀌면 틀렸다.
- 새 토글은 앞 날짜 토글 바로 뒤에 넣어 노션에서도 날짜 순서가 유지된다.
- 한 번에 한 작업자만 돈다(`originNotionLocks/worker`).
- Gemini 모델은 사장님 키로 쓸 수 있는 것을 서버가 고른다(`docs/gemini.md` 「모델은 서버가 고른다」).
- 편집기 「홈페이지에 반영」 아래 **📒 원산지 노션** 에 지난 일주일부터의 진행 상황이 보인다.

## 처음 한 번 (순서대로)

### 1. 노션 토큰을 Secret Manager 에

[Secret Manager](https://console.cloud.google.com/security/secret-manager?project=gjsuragan-60505) → **보안 비밀 만들기**

| 이름 | 값 |
| --- | --- |
| `NOTION_TOKEN` | 앱스스크립트 스크립트 속성의 `NOTION_TOKEN` 과 같은 값 (`ntn_` 으로 시작) |

노션 페이지 ID 는 코드에 들어 있다(`links.html` 의 원산지 상세정보 주소와 같은 페이지). 시트 ID 는 쓰지 않는다.

### 2. 읽기 권한

시크릿 → **권한** 탭 → **액세스 권한 부여** → `1009198450175-compute@developer.gserviceaccount.com` 에
**Secret Manager 보안 비밀 접근자**. (`docs/gemini.md` 2단계와 같다. 빠뜨리면 배포가 `setIamPolicy` 403 으로 멈춘다.)

### 3. 배포

- Actions → **Deploy Firestore Rules** (originJobs 규칙)
- Actions → **Deploy Functions** → `배포 대상`: `functions:originNotionOnPublish,functions:originNotionSweep`

### 4. 예전 방식 멈추기

새 방식이 한 번 잘 돌면 「식단표 원산지 자동보내기」 페이지로는 보내지 않는다. 같은 날을 둘이 올리면
노션에 토글이 두 개 생긴다(예전 스크립트는 중복을 확인하지 않는다). 앱스스크립트의 `GEMINI_API_KEY` 속성도 지운다.

## 노션 토큰을 바꿀 때

노션 → 설정 → 연결(통합) → 해당 통합 → 시크릿 재발급 → Secret Manager `NOTION_TOKEN` 에 **새 버전** →
Deploy Functions `functions:originNotionOnPublish,functions:originNotionSweep`.
