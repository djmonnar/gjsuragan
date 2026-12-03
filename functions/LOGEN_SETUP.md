# Logen Open API setup

This project calls Logen from Firebase Functions only. Do not put `secretKey`
in `admin.html` or any public frontend file.

## Current integration mode

- Output mode: iLOGEN output
- Order registration: `/lrm02b-edi/edi/registerOrderData`
- Slip number inquiry: `/lrm02b-edi/edi/inquirySlipNoMulti`
- Customer order number field: `fixTakeNo`
- Default fare type: `030` credit
- Sender fields: fixed GJSURAGAN business information

## Where registered orders show up in Logen

`registerOrderData` feeds Logen's **"주문등록출력(복수건)"** screen (per Logen's
spec: 로젠시스템의 "주문등록출력(복수건)" 화면에서 출력하기 위한 주문데이터를
전송한다). Orders sent by API do **not** appear under 주문등록/출력 → 단건, which
is for manually keyed single orders. Waybill numbers are issued when the label is
printed on Logen's side, so `slipNo` comes back `null` until then — that is normal,
not an error.

## userId vs custCd

Logen spec: `userId` = 연동업체코드, 비고 "연동업체코드가 아닌 경우 거래처코드
입력". So setting both `LOGEN_USER_ID` and `LOGEN_CUST_CD` to the 거래처코드
(`58020072`) is valid per spec.

Note that authentication is IP + secretKey only — `userId` is not part of auth,
so a wrong `userId` would not return 401.

## Spec table vs sample JSON

The doc's field table and its JSON sample disagree on two fields. The table is
authoritative here:

| field | table | sample |
|---|---|---|
| `inQty` | `inQty`, Integer | `inqty`, string |
| `goodsAmt` | Integer | string |

## Function environment variables

Set these in the Functions environment. For local Firebase deploys, put them in
the ignored file `functions/.env.gjsuragan-60505`.

```env
LOGEN_ENV=test
LOGEN_SECRET_KEY=...
LOGEN_USER_ID=58020072
LOGEN_CUST_CD=58020072
LOGEN_SENDER_PHONE=01035071278
LOGEN_FARE_TY=030
LOGEN_DLV_FARE=...
LOGEN_DRY_RUN=false
```

**Do not put Korean text in the env file.** `LOGEN_SENDER_NAME` and
`LOGEN_SENDER_ADDRESS` were previously set there and got mangled during deploy
(UTF-8 bytes read as CP949), so `궁중수라간` reached Logen as `沅곸쨷...` and
would have printed on real waybills. The correct values are hard-coded as
defaults in `logenClient.js`; leave both variables unset. If either is set to a
value containing CJK ideographs, `logenClient.js` now treats it as corrupted,
logs a warning, and falls back to the built-in default.

Optional:

```env
LOGEN_API_BASE_URL=https://topenapi.ilogen.com/lrm02b-edi/edi
LOGEN_SENDER_CELL_PHONE=01035071278
LOGEN_BOX_TY_CD=...
```

## API endpoints

Development:

- `https://topenapi.ilogen.com/lrm02b-edi/edi/registerOrderData`
- `https://topenapi.ilogen.com/lrm02b-edi/edi/inquirySlipNoMulti`
- `https://topenapi.ilogen.com/lrm02b-edi/edi/contPickFares`

Production:

- `https://openapi.ilogen.com/lrm02b-edi/edi/registerOrderData`
- `https://openapi.ilogen.com/lrm02b-edi/edi/inquirySlipNoMulti`
- `https://openapi.ilogen.com/lrm02b-edi/edi/contPickFares`

## Whitelist IP

Logen checks both the caller IP and `secretKey`. Default Firebase Functions
egress IPs are not static, so the `api` function (asia-northeast3) leaves
through a fixed IP:

- `api` uses **Direct VPC egress** (`networkInterface` network/subnet
  `default`, `vpcEgress: 'ALL_TRAFFIC'` in `functions/index.js`).
- Cloud Router `gjsuragan-seoul-router` + Cloud NAT `gjsuragan-seoul-nat`
  (MANUAL_ONLY, all subnets) translate it to the static IP.
- Static IP: `34.50.34.252` (`gjs-logen-nat-ip`). This is the IP Logen has
  whitelisted. Releasing or changing it means re-registering with Logen.

Until 2026-12 the function used a Serverless VPC Access connector
(`gjsuragan-seoul-connector`). It kept two e2-micro VMs running at all times
and was most of the monthly bill, so it was replaced. The one-time switch, the
connector removal, rollback, and status checks are in `docs/logen-egress.md`
(GitHub Actions → **Logen Egress**).

To check the connection, use **🔌 로젠 연결 확인** in the employee screen's
courier section (admin login; calls `/api/logen/check`, read-only Logen
contract-fare lookup). It shows the egress IP and whether Logen accepted it.

Until the IP is whitelisted, real calls can fail with `401 Unauthorized` even
when the `secretKey` is correct.

## Security note

If a Logen TEST or LIVE key is exposed in chat, screenshots, commits, or logs,
reissue it from Logen Open API before production use.
