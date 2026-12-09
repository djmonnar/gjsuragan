'use strict';

// 아임웹 Open API 앱 연결(imwebAppApi): [앱 테스트] → /connect → /callback → 토큰 → 연동완료 처리.
// 가짜 Firestore·가짜 아임웹으로 순서와 막는 자리를 본다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../../imwebApp');

function fakeDb() {
  const store = new Map();
  const doc = (collection, id) => {
    const key = `${collection}/${id}`;
    return {
      id,
      async get() { const data = store.get(key); return { exists: data !== undefined, id, data: () => (data ? { ...data } : undefined), get: field => data?.[field] }; },
      async set(value, options) { store.set(key, options?.merge ? { ...(store.get(key) || {}), ...value } : { ...value }); },
      async delete() { store.delete(key); },
    };
  };
  return { store, collection: name => ({ doc: id => doc(name, id) }) };
}
function fakeImweb(overrides = {}) {
  const calls = [];
  const reply = (data, status = 200) => new Response(JSON.stringify(status < 400 ? { statusCode: status, data } : data), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, options = {}) => {
    const { pathname } = new URL(url);
    const body = typeof options.body === 'string' ? options.body : '';
    calls.push({ path: pathname, method: options.method || 'GET', auth: options.headers?.Authorization || '', type: options.headers?.['Content-Type'] || '', body });
    if (overrides[pathname]) return overrides[pathname]({ body, options, reply });
    if (pathname === '/oauth2/token') {
      const form = new URLSearchParams(body);
      return reply({ accessToken: `access-${form.get('grantType')}-${calls.length}`, refreshToken: `refresh-${calls.length}`, scope: 'site-info:write product:write' });
    }
    if (pathname === '/site-info/integration-complete') return reply(true);
    if (pathname === '/site-info') return reply({ siteCode: 'S2026120900001', unitList: [{ unitCode: 'u2026120900001', name: '궁중수라간', currency: 'KRW' }] });
    return reply({ errorCode: '404', message: 'not found' }, 404);
  };
  return { calls, fetchImpl };
}
function setup(overrides) {
  let clock = Date.parse('2026-12-09T03:00:00Z');
  const db = fakeDb();
  const imweb = fakeImweb(overrides);
  const app = A.createImwebApp({ db, clientSecret: () => 'secret-value', fetchImpl: imweb.fetchImpl, now: () => clock, timestamp: () => 'ts' });
  return { db, imweb, app, tick: ms => { clock += ms; } };
}
async function connectAndCallback(ctx) {
  const location = new URL(await ctx.app.connect('S2026120900001'));
  const state = location.searchParams.get('state');
  return { location, state, result: await ctx.app.callback({ code: 'auth-code', state }) };
}

test('[앱 테스트] 흐름: 인가 화면 주소 → 토큰 → 연동완료 처리 → 사이트 정보, 토큰은 서버에만', async () => {
  const ctx = setup();
  const { location, result } = await connectAndCallback(ctx);
  assert.equal(location.origin + location.pathname, 'https://openapi.imweb.me/oauth2/authorize');
  assert.deepEqual(Object.fromEntries([...location.searchParams].filter(([key]) => key !== 'state')), {
    responseType: 'code', clientId: A.CLIENT_ID, redirectUri: 'https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi/callback',
    scope: 'site-info:write product:write', siteCode: 'S2026120900001' });
  assert.deepEqual(ctx.imweb.calls.map(call => `${call.method} ${call.path}`), ['POST /oauth2/token', 'PATCH /site-info/integration-complete', 'GET /site-info']);
  const token = ctx.imweb.calls[0];
  assert.equal(token.type, 'application/x-www-form-urlencoded', '토큰 요청은 form 이어야 한다(아임웹 30122)');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(token.body)), { grantType: 'authorization_code', clientId: A.CLIENT_ID, clientSecret: 'secret-value', redirectUri: A.REDIRECT_URI, code: 'auth-code' });
  assert.equal(ctx.imweb.calls[1].auth, 'Bearer access-authorization_code-1');
  assert.deepEqual(result, { siteCode: 'S2026120900001', units: [{ unitCode: 'u2026120900001', name: '궁중수라간', currency: 'KRW' }], scope: 'site-info:write product:write' });
  const status = await ctx.app.status();
  assert.equal(status.connected, true);
  assert.equal(JSON.stringify(status).includes('access-'), false, '상태에는 토큰 값을 싣지 않는다');
  assert.equal(ctx.db.store.get('imwebAppTokens/S2026120900001').integrated, true);
});

test('state 는 우리가 만든 것만, 한 번만, 10분 안에만', async () => {
  const ctx = setup();
  await assert.rejects(ctx.app.callback({ code: 'x', state: 'a'.repeat(48) }), /시간이 지났습니다/);
  await assert.rejects(ctx.app.callback({ code: 'x', state: 'not-ours' }), /올바르지 않습니다/);
  const { state } = await connectAndCallback(ctx);
  await assert.rejects(ctx.app.callback({ code: 'auth-code', state }), /시간이 지났습니다/, '같은 주소를 다시 열어도 두 번 연결하지 않는다');
  const late = new URL(await ctx.app.connect('S2026120900001')).searchParams.get('state');
  ctx.tick(A.STATE_TTL_MS + 1);
  await assert.rejects(ctx.app.callback({ code: 'auth-code', state: late }), /10분/);
  await assert.rejects(ctx.app.callback({ errorCode: '30103', message: '권한이 부족합니다.' }), /거절했습니다: 권한이 부족합니다/);
  await assert.rejects(ctx.app.connect(''), /사이트 코드가 없습니다/);
});

test('연동완료 처리가 실패하면 연결된 것으로 보지 않는다', async () => {
  const ctx = setup({ '/site-info/integration-complete': ({ reply }) => reply({ statusCode: 403, errorCode: '30103', message: '권한이 부족합니다.' }, 403) });
  await assert.rejects(connectAndCallback(ctx), err => err.status === 403 && err.code === '30103');
  await assert.rejects(ctx.app.accessToken(), /아직 연결되지 않았습니다/);
  await assert.rejects(ctx.app.accessToken('S2026120900001'), /연결이 끝나지 않았습니다/, '토큰은 받았어도 연동완료 전이면 쓰지 않는다');
  assert.equal((await ctx.app.status()).connected, false);
});

test('Access Token 은 2시간, 만료 10분 전부터 Refresh Token 으로 새로 받고, 90일 지나면 다시 연결하라고 한다', async () => {
  const ctx = setup();
  await connectAndCallback(ctx);
  assert.equal((await ctx.app.accessToken()).token, 'access-authorization_code-1');
  ctx.tick(A.ACCESS_TTL_MS - A.ACCESS_MARGIN_MS + 1000);
  const renewed = await ctx.app.accessToken();
  const refresh = ctx.imweb.calls.at(-1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(refresh.body)), { grantType: 'refresh_token', clientId: A.CLIENT_ID, clientSecret: 'secret-value', refreshToken: 'refresh-1' });
  assert.equal(renewed.token, `access-refresh_token-${ctx.imweb.calls.length}`);
  assert.equal(ctx.db.store.get('imwebAppTokens/S2026120900001').refreshToken, `refresh-${ctx.imweb.calls.length}`, '새 Refresh Token 으로 바꿔 둔다');
  ctx.tick(A.REFRESH_TTL_MS + 1);
  await assert.rejects(ctx.app.accessToken(), /90일/);
});

test('핸들러: GET 은 안내 화면, 관리자 상태는 로그인 필요, Client Secret 이 없으면 알린다', async () => {
  const ctx = setup();
  const run = async (req, authorizeAdmin = async () => ({})) => {
    let status = 0, body = '', location = '';
    const res = { set() { return this; }, status(code) { status = code; return this; }, type() { return this; }, send(value) { body = String(value); return this; },
      json(value) { body = JSON.stringify(value); return this; }, redirect(code, url) { status = code; location = url; return this; } };
    await A.createImwebAppHandler({ app: ctx.app, authorizeAdmin })({ method: 'GET', query: {}, ...req }, res);
    return { status, body, location };
  };
  const connect = await run({ path: '/connect', query: { siteCode: 'S2026120900001' } });
  assert.equal(connect.status, 302);
  const state = new URL(connect.location).searchParams.get('state');
  const done = await run({ path: '/callback', query: { code: 'auth-code', state } });
  assert.equal(done.status, 200);
  assert.match(done.body, /아임웹 연결 완료/);
  assert.match(done.body, /궁중수라간\(u2026120900001\)/);
  const failed = await run({ path: '/callback', query: { errorCode: '30099', message: '<b>scope</b>' } });
  assert.equal(failed.status, 400);
  assert.match(failed.body, /&lt;b&gt;scope&lt;\/b&gt;/, '아임웹이 보낸 글은 이스케이프');
  assert.equal((await run({ method: 'POST', path: '/status' }, async () => { throw Object.assign(new Error('no'), { status: 401 }); })).status, 401);
  // 누구나 여는 상태 화면에는 토큰·권한 값이 없다
  const open = await run({ path: '/status', query: { format: 'json' } }, async () => { throw new Error('관리자 아님'); });
  assert.equal(open.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(open.body)).sort(), ['connected', 'ok', 'refreshExpiresAt', 'siteCode', 'units']);
  assert.equal(JSON.parse(open.body).connected, true);
  assert.doesNotMatch(open.body, /access-|refresh-|scope|product:write/);
  assert.match((await run({ path: '/status', query: {} })).body, /아임웹 연결됨/);
  assert.match((await run({ method: 'POST', path: '/status' })).body, /"connected":true/);
  const noSecret = A.createImwebApp({ db: fakeDb(), clientSecret: () => '', fetchImpl: ctx.imweb.fetchImpl, now: () => Date.now(), timestamp: () => 'ts' });
  const s = new URL(await noSecret.connect('S2026120900001')).searchParams.get('state');
  await assert.rejects(noSecret.callback({ code: 'c', state: s }), /IMWEB_APP_CLIENT_SECRET/);
});

test('로그인 없이는 상품 정보를 못 본다: 임시 상품 요약(/snapshot)은 없어졌고, 관리자 주소는 토큰 없으면 거절한다', async () => {
  const ctx = setup();
  await connectAndCallback(ctx);
  const run = async (req, authorizeAdmin) => {
    let status = 0, body = '';
    const res = { set() { return this; }, status(code) { status = code; return this; }, type() { return this; }, send(value) { body = String(value); return this; },
      json(value) { body = JSON.stringify(value); return this; }, redirect(code) { status = code; return this; } };
    await A.createImwebAppHandler({ app: ctx.app, authorizeAdmin })({ method: 'GET', query: {}, headers: {}, ...req }, res);
    return { status, body };
  };
  const noToken = async () => { throw Object.assign(new Error('Missing Firebase ID token'), { status: 401 }); };
  const notAdmin = async () => { throw Object.assign(new Error('Admin permission required'), { status: 403 }); };
  const before = ctx.imweb.calls.length;
  assert.equal(typeof ctx.app.snapshot, 'undefined', '상품 요약 함수 자체가 없다');
  for (const query of [{}, { limit: '100' }]) {
    const res = await run({ path: '/snapshot', query }, noToken);
    assert.equal(res.status, 404);
    assert.doesNotMatch(res.body, /prodNo|27900|s2026/);
  }
  for (const route of ['/status', '/check']) {
    const res = await run({ method: 'POST', path: route }, noToken);
    assert.equal(res.status, 401);
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: '관리자 로그인이 필요합니다.' });
    assert.equal((await run({ method: 'POST', path: route }, notAdmin)).status, 403);
  }
  assert.equal(ctx.imweb.calls.length, before, '거절한 요청으로는 아임웹을 한 번도 부르지 않는다');
  const source = fs.readFileSync(path.join(__dirname, '../../imwebApp.js'), 'utf8');
  assert.doesNotMatch(source, /\/snapshot/);
});

test('index.js: imwebAppApi 는 IMWEB_APP_CLIENT_SECRET 만 묶고, 주소는 개발자센터에 적은 값과 같다', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /const imwebAppClientSecret = defineSecret\('IMWEB_APP_CLIENT_SECRET'\);/);
  assert.match(index, /exports\.imwebAppApi = onRequest\(\{ region: 'asia-northeast3', invoker: 'public', maxInstances: 2, timeoutSeconds: 120, secrets: \[imwebAppClientSecret\] \}/);
  assert.equal(A.FUNCTION_URL, 'https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/imwebAppApi');
  const doc = fs.readFileSync(path.join(__dirname, '../../../docs/imweb-app.md'), 'utf8');
  assert.ok(doc.includes(`${A.FUNCTION_URL}/connect`) && doc.includes(A.REDIRECT_URI) && doc.includes(A.CLIENT_ID));
});
