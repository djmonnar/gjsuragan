'use strict';

// 아임웹 Open API 앱 「궁중수라간 상품 자동등록」 연결 (imwebAppApi). docs/imweb-app.md
//
// 아임웹 개발자센터의 [앱 테스트]에서 궁중수라간 사이트를 고르고 [동의]를 누르면:
//   1. 아임웹 → GET /connect?siteCode=S…           (앱의 「서비스 URL」)
//   2. 우리 → 아임웹 인가 화면(/oauth2/authorize) 으로 보낸다. state 는 우리가 만들어 10분 보관.
//   3. 아임웹 → GET /callback?code=…&state=…       (앱의 「리다이렉트 URI」)
//   4. 우리 → code 로 토큰 받기(/oauth2/token) → 연동완료 처리(PATCH /site-info/integration-complete)
//      → 사이트 정보(GET /site-info) → Firestore imwebAppTokens/{siteCode} 에 보관.
// 연동완료 처리를 하기 전에는 아임웹이 다른 API 를 막는다(「연동중」 상태).
//
// 토큰은 서버에만 둔다. Access Token 2시간, Refresh Token 90일. 쓸 때 만료가 가까우면 새로 받는다.
// Firestore 규칙에 imwebApp* 컬렉션의 match 가 없어 브라우저는 관리자라도 직접 못 연다.

const crypto = require('node:crypto');

const API = 'https://openapi.imweb.me';
const CLIENT_ID = '19574e99-c938-44ed-aa5e-e91b2c8dfb36';
const FUNCTION_URL = 'https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi';
const REDIRECT_URI = `${FUNCTION_URL}/callback`;
// 앱에 고른 권한과 같아야 한다(개발자센터 → API 설정: 사이트 정보 읽기·쓰기, 상품 읽기·쓰기).
const SCOPES = ['site-info:write', 'product:write'];
const TOKENS = 'imwebAppTokens';
const CONFIG = 'imwebAppConfig';
const STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_MS = 2 * 3600 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 3600 * 1000;
// 만료 이만큼 전에 미리 새로 받는다.
const ACCESS_MARGIN_MS = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 20000;

function fail(status, message, code = '') { return Object.assign(new Error(message), { status, code }); }
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isSiteCode = value => typeof value === 'string' && /^S[0-9A-Za-z]{6,40}$/.test(value);

// 아임웹 응답: { statusCode, data } 또는 오류 { statusCode, errorCode, message }.
async function readJson(response) {
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
  const errorCode = String(body?.errorCode ?? body?.data?.errorCode ?? '');
  const message = String(body?.message ?? body?.data?.message ?? '').slice(0, 200);
  if (!response.ok || (body && Number(body.statusCode) >= 400)) {
    throw fail(response.status >= 400 ? response.status : Number(body?.statusCode) || 502, message || `아임웹 응답 ${response.status}`, errorCode);
  }
  return body?.data ?? body;
}

function createImwebApp({ db, clientSecret, fetchImpl = fetch, now = () => Date.now(), timestamp, logError = () => {} }) {
  const tokens = () => db.collection(TOKENS);
  const config = () => db.collection(CONFIG);

  async function call(path, { method = 'GET', token, form, json } = {}) {
    const headers = { Accept: 'application/json' };
    let body;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    const response = await fetchImpl(`${API}${path}`, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    return readJson(response);
  }
  function secret() {
    const value = String(clientSecret() || '').trim();
    if (!value) throw fail(503, 'Secret Manager 의 IMWEB_APP_CLIENT_SECRET 이 비어 있습니다.');
    return value;
  }
  function tokenDoc(data, extra = {}) {
    if (!data?.accessToken || !data?.refreshToken) throw fail(502, '아임웹이 토큰을 주지 않았습니다.');
    const at = now();
    return { accessToken: String(data.accessToken), refreshToken: String(data.refreshToken),
      scope: Array.isArray(data.scope) ? data.scope.join(' ') : String(data.scope || ''),
      accessExpiresAt: at + ACCESS_TTL_MS, refreshExpiresAt: at + REFRESH_TTL_MS, refreshedAt: at, ...extra };
  }

  // 1. 서비스 URL: 아임웹이 siteCode 를 붙여 보낸다. 인가 화면으로 넘긴다.
  async function connect(siteCode) {
    if (!isSiteCode(siteCode)) throw fail(400, '아임웹 사이트 코드가 없습니다. 개발자센터의 [앱 테스트]에서 다시 시작해 주세요.');
    const state = crypto.randomBytes(24).toString('hex');
    await config().doc(`state_${state}`).set({ siteCode, expiresAt: now() + STATE_TTL_MS, createdAt: timestamp() });
    const query = new URLSearchParams({ responseType: 'code', clientId: CLIENT_ID, redirectUri: REDIRECT_URI, scope: SCOPES.join(' '), state, siteCode });
    return `${API}/oauth2/authorize?${query}`;
  }
  // 2. 리다이렉트 URI: code 로 토큰을 받고 연동완료 처리까지 한다.
  async function callback({ code, state, errorCode, message }) {
    if (errorCode) throw fail(400, `아임웹이 연결을 거절했습니다: ${String(message || errorCode).slice(0, 200)}`);
    if (typeof state !== 'string' || !/^[a-f0-9]{48}$/.test(state)) throw fail(400, '연결 요청이 올바르지 않습니다. [앱 테스트]에서 다시 시작해 주세요.');
    const stateRef = config().doc(`state_${state}`);
    const saved = await stateRef.get();
    // 한 번 쓴 state 는 바로 지운다(같은 주소를 다시 열어도 두 번 연결되지 않게).
    if (saved.exists) await stateRef.delete();
    if (!saved.exists || Number(saved.get('expiresAt')) < now()) throw fail(400, '연결 시간이 지났습니다(10분). [앱 테스트]에서 다시 시작해 주세요.');
    if (typeof code !== 'string' || !code) throw fail(400, '아임웹 인가 코드가 없습니다. [앱 테스트]에서 다시 시작해 주세요.');
    const siteCode = String(saved.get('siteCode'));
    const issued = tokenDoc(await call('/oauth2/token', { method: 'POST', form: { grantType: 'authorization_code', clientId: CLIENT_ID, clientSecret: secret(), redirectUri: REDIRECT_URI, code } }));
    await tokens().doc(siteCode).set({ ...issued, siteCode, integrated: false, connectedAt: timestamp(), updatedAt: timestamp() });
    // 연동완료 처리 전에는 다른 API 가 막힌다.
    await call('/site-info/integration-complete', { method: 'PATCH', token: issued.accessToken, json: {} });
    let site = {};
    try { site = await call('/site-info', { token: issued.accessToken }); } catch (err) { logError('Imweb site-info failed', { message: String(err.message).slice(0, 200) }); }
    const units = (Array.isArray(site?.unitList) ? site.unitList : []).map(unit => ({ unitCode: String(unit?.unitCode || ''), name: String(unit?.name || ''), currency: String(unit?.currency || '') })).filter(unit => unit.unitCode);
    await tokens().doc(siteCode).set({ integrated: true, integratedAt: timestamp(), units, updatedAt: timestamp() }, { merge: true });
    await config().doc('site').set({ siteCode, units, connectedAt: timestamp() });
    return { siteCode, units, scope: issued.scope };
  }

  // 상품 등록 등에서 쓸 토큰. 만료 10분 전부터 Refresh Token 으로 새로 받는다(새 Refresh Token 도 같이 바뀐다).
  async function accessToken(siteCode) {
    const code = siteCode || String((await config().doc('site').get()).get('siteCode') || '');
    if (!isSiteCode(code)) throw fail(409, '아임웹 앱이 아직 연결되지 않았습니다. 개발자센터 [앱 테스트]로 연결해 주세요.');
    const ref = tokens().doc(code);
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.get('integrated') !== true) throw fail(409, '아임웹 앱 연결이 끝나지 않았습니다. 개발자센터 [앱 테스트]로 다시 연결해 주세요.');
    const data = snapshot.data();
    if (Number(data.accessExpiresAt) - ACCESS_MARGIN_MS > now()) return { siteCode: code, token: data.accessToken };
    if (Number(data.refreshExpiresAt) <= now()) throw fail(409, '아임웹 연결이 90일 넘게 쓰이지 않아 끊겼습니다. 개발자센터 [앱 테스트]로 다시 연결해 주세요.');
    const renewed = tokenDoc(await call('/oauth2/token', { method: 'POST', form: { grantType: 'refresh_token', clientId: CLIENT_ID, clientSecret: secret(), refreshToken: data.refreshToken } }));
    await ref.set({ ...renewed, updatedAt: timestamp() }, { merge: true });
    return { siteCode: code, token: renewed.accessToken };
  }

  // 관리자 화면용 상태. 토큰 값은 내보내지 않는다.
  async function status() {
    const site = await config().doc('site').get();
    const siteCode = site.exists ? String(site.get('siteCode') || '') : '';
    if (!siteCode) return { connected: false };
    const snapshot = await tokens().doc(siteCode).get();
    const data = snapshot.exists ? snapshot.data() : {};
    return { connected: snapshot.exists && data.integrated === true, siteCode, units: data.units || [], scope: String(data.scope || ''),
      accessExpiresAt: new Date(Number(data.accessExpiresAt) || 0).toISOString(), refreshExpiresAt: new Date(Number(data.refreshExpiresAt) || 0).toISOString() };
  }
  // 연결이 살아 있는지 실제로 불러 본다(사이트 정보). 필요하면 토큰을 새로 받는다.
  async function check() {
    const { siteCode, token } = await accessToken();
    const site = await call('/site-info', { token });
    return { ...(await status()), siteCode, ok: site?.siteCode === siteCode || !site?.siteCode };
  }

  // ── 기존 상품 요약(GET /snapshot) ──
  // 1회주문 상품을 어떤 규칙으로 만들어 왔는지(이름 앞 글자, 판매기간, 옵션·가격, 카테고리) 알아보려고 잠깐 여는
  // 읽기 전용 요약이다. 아무것도 바꾸지 않는다. 분석이 끝나면 이 경로를 뺀다(docs/imweb-app.md).
  let snapshotCache = { at: 0, limit: 0, value: null };
  const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
  const list = data => (Array.isArray(data?.list) ? data.list : Array.isArray(data) ? (Array.isArray(data[0]?.list) ? data[0].list : data) : []);
  // 이름의 글자 중 한글·숫자·영문·흔한 기호가 아닌 것(순서 맞추기용 특수문자 등)을 글자 코드로 보인다.
  const oddChars = name => [...String(name || '')].map((ch, index) => ({ index, ch, code: `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` }))
    .filter(({ ch }) => !/[가-힣0-9A-Za-z()\[\]~,.:/\- ]/.test(ch));
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function snapshot({ limit = 40 } = {}) {
    if (snapshotCache.value && snapshotCache.limit === limit && now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.value;
    const { siteCode, token } = await accessToken();
    const units = (await tokens().doc(siteCode).get()).get('units') || [];
    const unitCode = String(units[0]?.unitCode || '');
    if (!unitCode) throw fail(409, '아임웹 유닛 코드가 없습니다. [앱 테스트]로 다시 연결해 주세요.');
    const products = list(await call(`/products?${new URLSearchParams({ page: '1', limit: String(limit), unitCode })}`, { token }));
    const categories = await call(`/products/shop-categories?${new URLSearchParams({ unitCode })}`, { token }).catch(err => ({ error: err.message }));
    const prodNos = products.map(product => product.prodNo).filter(Boolean);
    const options = prodNos.length ? await call(`/products/options?${new URLSearchParams({ unitCode, prodNos: prodNos.join(',') })}`, { token }).catch(err => ({ error: err.message })) : [];
    // 최근 상품 몇 개는 옵션별 가격과 상세 본문까지(요청 수 제한 때문에 천천히).
    const details = [];
    for (const product of products.slice(0, 3)) {
      await pause(600);
      const detail = await call(`/products/${product.prodNo}?${new URLSearchParams({ unitCode })}`, { token }).catch(err => ({ error: err.message }));
      await pause(600);
      const optionDetails = await call(`/products/${product.prodNo}/option-details?${new URLSearchParams({ page: '1', limit: '50', unitCode })}`, { token }).catch(err => ({ error: err.message }));
      const cut = (value, max) => (typeof value === 'string' ? value.slice(0, max) : value);
      details.push({ prodNo: product.prodNo, content: cut(detail?.content, 6000), simpleContent: cut(detail?.simpleContent, 2000), description: cut(detail?.description, 2000),
        mobileContent: cut(detail?.mobileContent, 2000), optionDetails: list(optionDetails), error: detail?.error || optionDetails?.error || '' });
    }
    const pickKeys = ['prodNo', 'prodCode', 'name', 'prodStatus', 'prodType', 'isDisplay', 'sortNo', 'categories', 'showcases', 'price', 'priceOrg', 'priceNone',
      'usePreSale', 'preSaleStartDate', 'preSaleEndDate', 'addTime', 'editTime', 'stockUse', 'stockUnlimit', 'stockNoOption', 'optionMixType',
      'minimumPurchaseQuantity', 'maximumPurchaseQuantity', 'maximumPurchaseQuantityType', 'memberMaximumPurchaseQuantity', 'delivType', 'delivPriceType',
      'delivPriceFix', 'payProductName', 'eventWords', 'customProdCode', 'isBadgeNew', 'isBadgeBest', 'isBadgeMd', 'isBadgeHot', 'useApplyCoupon', 'enableGift'];
    const value = { siteCode, unitCode, takenAt: new Date(now()).toISOString(), count: products.length,
      products: products.map(product => ({ ...Object.fromEntries(pickKeys.map(key => [key, product[key]])), nameJson: JSON.stringify(product.name),
        nameOddChars: oddChars(product.name), imageCount: Array.isArray(product.productImages) ? product.productImages.length : 0,
        options: Array.isArray(options) ? options.filter(option => option.prodNo === product.prodNo).map(option => ({ name: option.name, type: option.type, isRequire: option.isRequire,
          values: (option.optionValueList || []).map(item => item.optionValueName) })) : [] })),
      categories, optionsError: options?.error || '', details };
    snapshotCache = { at: now(), limit, value };
    return value;
  }

  return { connect, callback, accessToken, status, check, call, snapshot };
}

function page(title, lines, ok) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#f7f5ef;color:#2f2521;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;word-break:keep-all}
main{width:min(440px,100%);background:#fff;border:1px solid #e7dfd4;border-radius:18px;padding:28px 22px;text-align:center}
.i{font-size:42px}h1{font-size:20px;margin:8px 0 12px;color:${ok ? '#1f7a45' : '#b4442f'}}p{margin:6px 0;font-size:15px;line-height:1.6;color:#4c403a}small{color:#7c7068}</style></head>
<body><main><div class="i">${ok ? '✅' : '⚠️'}</div><h1>${esc(title)}</h1>${lines.map(line => `<p>${esc(line)}</p>`).join('')}</main></body></html>`;
}

function createImwebAppHandler({ app, authorizeAdmin, logError = () => {} }) {
  return async (req, res) => {
    const route = String(req.path || '/').replace(/\/+$/, '') || '/';
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    try {
      if (req.method === 'GET' && route === '/connect') {
        return res.redirect(302, await app.connect(String(req.query.siteCode || '')));
      }
      if (req.method === 'GET' && route === '/callback') {
        const result = await app.callback({ code: req.query.code, state: req.query.state, errorCode: req.query.errorCode, message: req.query.message });
        const units = result.units.map(unit => `${unit.name || '이름 없음'}(${unit.unitCode})`).join(', ');
        return res.status(200).type('html').send(page('아임웹 연결 완료', [`사이트 ${result.siteCode}${units ? ` · ${units}` : ''}`,
          '궁중수라간 상품 자동등록 앱이 연결됐습니다. 이 창은 닫아도 됩니다.'], true));
      }
      // 누구나: 연결됐는지만 본다(토큰·권한 값은 없다). /status?format=json 은 같은 내용을 JSON 으로.
      if (req.method === 'GET' && route === '/status') {
        const state = await app.status();
        const view = { connected: state.connected === true, siteCode: state.siteCode || '', units: (state.units || []).map(unit => ({ unitCode: unit.unitCode, name: unit.name })),
          refreshExpiresAt: state.connected ? state.refreshExpiresAt : '' };
        if (req.query.format === 'json') return res.status(200).json({ ok: true, ...view });
        const units = view.units.map(unit => `${unit.name || '이름 없음'}(${unit.unitCode})`).join(', ');
        return res.status(200).type('html').send(view.connected
          ? page('아임웹 연결됨', [`사이트 ${view.siteCode}${units ? ` · ${units}` : ''}`, `다시 연결해야 하는 날: ${view.refreshExpiresAt.slice(0, 10)} (상품을 등록할 때마다 미뤄집니다)`], true)
          : page('아임웹 연결 안 됨', ['아임웹 개발자센터 → 앱 → [앱 테스트] → 궁중수라간 옆 [바로가기]를 눌러 연결해 주세요.'], false));
      }
      // 기존 상품 요약(읽기 전용, 잠깐 연다). 10분 동안 같은 결과를 돌려준다.
      if (req.method === 'GET' && route === '/snapshot') {
        const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
        return res.status(200).json({ ok: true, ...(await app.snapshot({ limit })) });
      }
      // 관리자: 연결 상태 보기, 실제로 불러 보기
      if (req.method === 'OPTIONS') {
        res.set('Access-Control-Allow-Origin', '*'); res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        return res.status(204).send('');
      }
      if (req.method === 'POST' && (route === '/status' || route === '/check')) {
        res.set('Access-Control-Allow-Origin', '*');
        try { await authorizeAdmin(req); } catch (err) { throw fail(err?.status === 403 ? 403 : 401, err?.status === 403 ? '관리자만 이용할 수 있습니다.' : '관리자 로그인이 필요합니다.'); }
        return res.status(200).json({ ok: true, ...(route === '/check' ? await app.check() : await app.status()) });
      }
      throw fail(404, '없는 주소입니다.');
    } catch (err) {
      if (!err.status || err.status >= 500) logError('Imweb app request failed', { route, status: err.status || 0, code: err.code || '', message: String(err?.message || '').slice(0, 200) });
      const status = err.status && err.status < 600 ? err.status : 500;
      const message = err.status ? err.message : '아임웹 연결을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
      if (req.method === 'GET') return res.status(status).type('html').send(page('아임웹 연결 실패', [message, err.code ? `오류 코드 ${err.code}` : ''].filter(Boolean), false));
      return res.status(status).json({ ok: false, error: message });
    }
  };
}

module.exports = { API, CLIENT_ID, FUNCTION_URL, REDIRECT_URI, SCOPES, TOKENS, CONFIG, STATE_TTL_MS, ACCESS_TTL_MS, REFRESH_TTL_MS, ACCESS_MARGIN_MS,
  readJson, createImwebApp, createImwebAppHandler };
