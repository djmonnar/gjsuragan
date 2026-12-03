# 로젠 고정 IP 통로 (Direct VPC + Cloud NAT)

로젠택배 API 는 화이트리스트에 등록된 고정 IP(`34.50.34.252`)에서 온 요청만
받는다. 서버 함수 `api`(asia-northeast3)가 로젠을 부를 때 이 IP 로 나가야 한다.

```
api 함수 ──Direct VPC(default/default, 모든 트래픽)──▶ VPC default
        ──Cloud Router gjsuragan-seoul-router / Cloud NAT gjsuragan-seoul-nat──▶ 34.50.34.252 ──▶ 로젠
```

- 함수 설정: `functions/index.js` 의 `api` 옵션
  `networkInterface: { network: 'default', subnetwork: 'default' }`, `vpcEgress: 'ALL_TRAFFIC'`.
- 고정 IP: `gjs-logen-nat-ip` = `34.50.34.252`. **반납하거나 바꾸면 로젠에 다시 등록해야 한다.**
- Cloud NAT: `gjsuragan-seoul-nat` / MANUAL_ONLY / 전체 서브넷 / natIps `gjs-logen-nat-ip`.
- `api` 의 모든 바깥 요청(카카오 챗봇, 네이버 경로, OCR 포함)이 이 NAT 로 나간다.

## 왜 바꿨나 (2026-12)

예전에는 서버리스 VPC 커넥터(`gjsuragan-seoul-connector`, e2-micro 최소 2대)를
거쳤다. 커넥터는 택배를 한 건도 안 보내도 서버 2대가 늘 켜져 있어 **월 약 2.5만원**,
궁중수라간 서버비(월 약 3.5만원) 대부분이 여기서 나갔다.
Direct VPC 는 상시 서버가 없다. 남는 값은 고정 IP 와 NAT(월 5천~8천원 정도)다.

커넥터와 Direct VPC 는 같이 쓸 수 없다(Cloud Functions API:
`DirectVpcNetworkInterface ... mutually exclusive with VPC Connector`).
`firebase deploy` 는 바뀐 칸만 고치는데, 커넥터 칸은 비우지 않는다.
그래서 커넥터가 붙은 채로 Direct VPC 코드를 배포하면 거절된다.
처음 한 번은 「Logen Egress」 워크플로가 함수 설정 하나로 커넥터를 떼고
Direct VPC 를 붙인다. 새 버전이 뜰 때까지는 기존 버전이 요청을 받는다.

## 옮기는 순서 (한 번만)

1. **Actions → Logen Egress → mode `switch`**: 커넥터 → Direct VPC.
   NAT 가 `default` 서브넷을 고정 IP 로 내보내는지 먼저 확인하고, 아니면 멈춘다.
2. **Actions → Deploy Functions → `functions:api`**: 코드도 같은 설정으로 맞춘다.
   「로젠 연결 확인」 경로(`/api/logen/check`)도 이때 올라간다.
3. **관리자 화면(index.html) → 배송 관리 → 택배 → 🔌 로젠 연결 확인**:
   `✅ 로젠 연결 정상`, 나가는 IP `34.50.34.252` 면 끝.
4. **Actions → Logen Egress → mode `delete-connector`**: 옛 커넥터를 지운다.
   아직 커넥터를 쓰는 함수가 있거나 `api` 가 Direct VPC 가 아니면 지우지 않는다.
   배포용 계정에 권한이 없으면 콘솔(VPC 네트워크 → 서버리스 VPC 액세스)에서 지운다.

1번이 끝나기 전에 2번을 누르면 배포가 거절된다. 함수는 그대로 커넥터로 돈다.

### 문제가 생기면

- 3번에서 IP 가 다르거나 로젠이 거절하면: **Logen Egress → `rollback`**
  (커넥터를 지우기 전에만 된다). 그다음 `functions/index.js` 의 `api` 옵션을
  `vpcConnector` 로 되돌리는 PR 을 머지하기 전에는 `functions:api` 를 배포하지 않는다.
- 1번이 권한 오류로 멈추면: 오류에 나온 계정에 IAM 「Compute 네트워크 사용자」
  (`roles/compute.networkUser`)를 넣고 다시 누른다.
- 상태만 보려면: **Logen Egress → `status`** (아무것도 바꾸지 않음).

## 평소

- `functions:api` 는 다른 함수처럼 Deploy Functions 로 배포하면 된다.
  예전 커넥터 시절의 「끄면 배포하지 말 것」 같은 주의는 없다.
- 로젠 401 이 나면 먼저 「🔌 로젠 연결 확인」. 나가는 IP 가 `34.50.34.252` 가
  아니면 NAT·고정 IP 를 `status` 로 본다. IP 가 맞는데 거절이면 로젠 쪽
  (화이트리스트·secretKey)을 확인한다.
- 토큰으로 직접 확인하는 `/api/logen/health`(헤더 `x-logen-health-token`)도 그대로 있다.

## 관련 파일

- `functions/index.js` — `api` 옵션, `LOGEN_EGRESS_IP`, `/api/logen/check`
- `assets/js/logen.js` — `checkLogenConnection`, `logenCheckMessage`
- `.github/workflows/logen-egress.yml`, `scripts/logen-egress.py`
- `functions/test/unit/logen-egress.test.js` — 위 값들이 서로 같은지 대조
