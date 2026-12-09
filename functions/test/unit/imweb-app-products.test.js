'use strict';

// 1회주문 상품 자동등록(imwebAppProducts.js): 이름·판매기간 규칙, 아임웹 multipart 본문, 옵션 가격 넣고 다시 읽기,
// 같은 날짜 막기, 지난 상품 판매기간 끄기. 규칙 값은 손으로 만든 기존 상품(2026-12-04 「prodNo 226」)과 대조한다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../imwebAppProducts');
const A = require('../../imwebApp');

const NOW = Date.parse('2026-12-09T06:00:00Z'); // 12/9 15:00 KST
const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64')}`;
const nextDay = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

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

// 아임웹 흉내: 상품 목록, 카테고리, 상품 상세, 만들기, 옵션 상세(가격 방식 고를 수 있음), 상태·판매기간 바꾸기.
function fakeShop({ products = [], mode = 'final', template = {}, createError = null } = {}) {
  const calls = [];
  const made = new Map();
  let nextNo = 300;
  const app = {
    async accessToken() { return { siteCode: 'S1', token: 'tok' }; },
    async status() { return { connected: true, units: [{ unitCode: 'u1' }] }; },
    async call(url, options = {}) {
      const method = options.method || 'GET';
      const { pathname, searchParams } = new URL(url, 'https://openapi.imweb.me');
      const fields = options.multipart ? [...options.multipart.entries()] : null;
      calls.push({ method, path: pathname, query: Object.fromEntries(searchParams), json: options.json, fields });
      if (method === 'GET' && pathname === '/products/shop-categories') return [{ name: '궁중마켓', categoryCode: 'c0', children: [] }, { name: '1회주문', categoryCode: 'cat1', children: [] }];
      if (method === 'GET' && pathname === '/products') {
        let list = products;
        if (searchParams.get('usePreSale')) list = list.filter(p => p.usePreSale === searchParams.get('usePreSale'));
        return { totalCount: list.length, list };
      }
      if (method === 'POST' && pathname === '/products') {
        if (createError) throw createError;
        const prodNo = nextNo++;
        const values = P.OPTION_VALUES.map((option, index) => ({ code: `od${prodNo}${index}`, name: option.name, diff: 0 }));
        made.set(prodNo, values);
        return { prodNo, prodCode: `s${prodNo}`, failUploadImages: [] };
      }
      let m = /^\/products\/(\d+)\/option-details$/.exec(pathname);
      if (m && method === 'GET') {
        return { list: made.get(Number(m[1])).map(v => ({ optionDetailCode: v.code, price: mode === 'relative-final' ? P.PRICE + v.diff : mode === 'broken' ? 1 : v.diff,
          optionDetailInfoList: [{ name: P.OPTION_NAME, optionValue: { optionValueName: v.name } }] })) };
      }
      m = /^\/products\/(\d+)\/option-details\/(.+)$/.exec(pathname);
      if (m && method === 'PATCH') { made.get(Number(m[1])).find(v => v.code === m[2]).diff = options.json.price; return true; }
      m = /^\/products\/(\d+)$/.exec(pathname);
      if (m && method === 'GET') return { prodNo: Number(m[1]), ...template };
      if (m && method === 'PATCH') return true;
      if (/^\/products\/\d+\/status$/.test(pathname) && method === 'PATCH') return true;
      throw Object.assign(new Error(`not found ${method} ${pathname}`), { status: 404 });
    },
  };
  return { app, calls, made };
}
function service(shop, db = fakeDb(), now = NOW) {
  return { db, svc: P.createProductService({ app: shop.app, db, now: () => now, timestamp: () => 'ts', pause: async () => {} }) };
}
const body = (date, extra = {}) => ({ date, arrival: nextDay(date), name: P.productName(date, nextDay(date)), image: PNG, ...extra });

test('이름·판매 끝: 손으로 만든 12/4 상품과 같고, 이름순으로 놓아도 날짜순이다', () => {
  // prodNo 226: "12월 4일 금요일 (5일 토요일 배송완료)", preSaleEndDate 2026-12-03T03:00:00.000Z
  assert.equal(P.productName('2026-12-04', '2026-12-05'), '12월 4일 금요일 (5일 토요일 배송완료)');
  assert.equal(P.saleEnd('2026-12-04'), '2026-12-03T03:00:00.000Z');
  assert.equal(P.productName('2026-12-10', '2026-12-11'), '12월10일 목요일 (11일 금요일 배송완료)');
  assert.equal(P.productName('2026-12-31', '2027-01-01'), '12월31일 목요일 (1월 1일 금요일 배송완료)');
  // 12월 1일 ~ 다음 해 1월 31일: 이름순 = 날짜순(12월 → 1월도 그대로)
  const dates = [];
  for (let t = Date.parse('2026-12-01T00:00:00Z'); t <= Date.parse('2027-01-31T00:00:00Z'); t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
  const names = dates.map(date => P.productName(date, nextDay(date)));
  assert.deepEqual([...names].sort(), names);
  // 9월 → 10월은 이름순이 뒤집힌다(문서에 적어 둔 예외).
  assert.ok(P.productName('2026-10-01', '2026-10-02') < P.productName('2026-09-30', '2026-10-01'));
  const doc = fs.readFileSync(path.join(__dirname, '../../../docs/imweb-app.md'), 'utf8');
  assert.ok(doc.includes('9월') && doc.includes('10월'), '9월→10월 예외를 문서에 적는다');
});

test('예전 상품 이름의 날짜도 읽고, 같은 날짜는 60일 안에 만든 것만 같은 상품으로 본다', () => {
  assert.deepEqual(P.nameDate('11월.19일목요일 (20금요일 배송완료)       '), { month: 11, day: 19 });
  assert.deepEqual(P.nameDate('   11월 9일 월요일 (11월10일 화요일 배송완료)'), { month: 11, day: 9 });
  assert.deepEqual(P.nameDate('ㅤㅤ10월 5일 월요일'), { month: 10, day: 5 });
  assert.equal(P.nameDate('궁중 반찬 세트'), null);
  const products = [
    { prodNo: 1, name: '12월11일 금요일 (12일 토요일 배송완료)', addTime: '2026-12-08T00:00:00Z' },
    { prodNo: 2, name: '12월11일 목요일', addTime: '2025-12-01T00:00:00Z' }, // 작년
    { prodNo: 3, name: '12월12일 토요일', addTime: '2026-12-08T00:00:00Z' },
  ];
  assert.deepEqual(P.sameDay(products, '2026-12-11').map(p => p.prodNo), [1]);
});

test('보낸 날짜 확인: 마감 지난 날은 거절, 기본은 숨김으로, 이미지·도착일 확인', () => {
  assert.throws(() => P.createInput(body('2026-12-10'), NOW), /주문 마감\(12\/9 낮 12시\)이 지나/);
  const item = P.createInput(body('2026-12-11'), NOW);
  assert.equal(item.status, 'nosale');
  assert.equal(item.salesStart, new Date(NOW).toISOString(), '판매 시작은 보낸 즉시');
  assert.equal(item.salesEnd, '2026-12-10T03:00:00.000Z');
  assert.equal(P.createInput(body('2026-12-11', { hidden: false }), NOW).status, 'sale');
  assert.throws(() => P.createInput(body('2026-12-11', { image: 'data:image/png;base64,AAAA' }), NOW), /형식/);
  assert.throws(() => P.createInput(body('2026-12-11', { image: '' }), NOW), /이미지가 없습니다/);
  assert.throws(() => P.createInput(body('2026-12-11', { arrival: '2026-12-11' }), NOW), /배송 날짜/);
  assert.throws(() => P.createInput(body('2026-12-11', { name: '  ' }), NOW), /비어/);
  assert.throws(() => P.createInput(body('2026-12-11', { name: 'x'.repeat(P.NAME_MAX + 1) }), NOW), /100자/);
});

test('만들기 본문: bracket notation, 가격 27,900, 옵션 A·B·C, 1회주문, 재고 안 씀, 진열', () => {
  const item = P.createInput(body('2026-12-11'), NOW);
  const fields = Object.fromEntries(P.createFields({ unitCode: 'u1', categoryCode: 'cat1', item, template: null }));
  assert.equal(fields['productBaseInfo[unitShopProductInfo][0][productName]'], '12월11일 금요일 (12일 토요일 배송완료)');
  assert.equal(fields['productBaseInfo[useSalesPeriod]'], 'Y');
  assert.equal(fields['productBaseInfo[salesEndDate]'], '2026-12-10T03:00:00.000Z');
  assert.equal(fields['productBaseInfo[isUseStock]'], 'N');
  assert.equal(fields['productClassificationInfo[categories][0]'], 'cat1');
  assert.equal(fields['productPriceInfo[0][price]'], String(P.PRICE));
  assert.equal(fields['productOptionInfo[optionMixType]'], 'SINGLE');
  assert.equal(fields['productOptionInfo[optionList][0][optionData][0][name]'], P.OPTION_NAME);
  assert.deepEqual([0, 1, 2].map(i => fields[`productOptionInfo[optionList][0][optionData][0][valueList][${i}][valueName]`]), P.OPTION_VALUES.map(o => o.name));
  assert.equal(fields['productExhibitionInfo[0][isDisplay]'], 'Y');
  assert.equal(fields['productDiscountInfo[0][coupon]'], 'Y');
  // 최근 상품의 할인 설정·고시를 따른다. 고시에 빈칸이 있으면 옮기지 않는다.
  const template = { discountOptions: { coupon: 'Y', point: 'N', shopping_group_dc: 'N' }, productInfoNoticeType: 'food', productInfoNotice: { productName: '반찬', capacity: '상세페이지 참조' } };
  const copied = Object.fromEntries(P.createFields({ unitCode: 'u1', categoryCode: 'cat1', item, template }));
  assert.equal(copied['productDiscountInfo[0][point]'], 'N');
  assert.equal(copied['productDiscountInfo[0][shoppingGroup]'], 'N');
  assert.equal(copied['productBaseInfo[productInfoNoticeType]'], 'food');
  assert.equal(copied['productBaseInfo[productInfoNotice][capacity]'], '상세페이지 참조');
  const blank = Object.fromEntries(P.createFields({ unitCode: 'u1', categoryCode: 'cat1', item, template: { ...template, productInfoNotice: { productName: '', capacity: 'x' } } }));
  assert.equal(blank['productBaseInfo[productInfoNoticeType]'], undefined);
});

test('만들기: 상품 → 옵션 가격 넣기 → 다시 읽어 맞으면 끝. 기록을 남기고, 이 화면에서 만든 것만 판매 시작할 수 있다', async () => {
  const shop = fakeShop({ products: [{ prodNo: 226, name: '12월 4일 금요일 (5일 토요일 배송완료)', addTime: '2026-12-02T03:26:27Z', usePreSale: 'Y', preSaleEndDate: '2026-12-03T03:00:00Z', prodStatus: 'sale' }] });
  const { db, svc } = service(shop);
  const result = await svc.create(body('2026-12-11'), 'boss@example.com');
  assert.equal(result.prodNo, 300);
  assert.equal(result.status, 'nosale');
  assert.deepEqual(result.prices.map(p => p.price), P.OPTION_VALUES.map(o => o.price));
  assert.deepEqual(result.warnings, []);
  const post = shop.calls.find(c => c.method === 'POST' && c.path === '/products');
  const image = post.fields.find(([key]) => key === 'productImages')[1];
  assert.equal(image.type, 'image/png');
  assert.equal(image.name, 'menu-2026-12-11.png');
  assert.equal(new Map(post.fields).get('productClassificationInfo[categories][0]'), 'cat1', '카테고리는 이름 「1회주문」으로 찾는다');
  assert.deepEqual(shop.calls.filter(c => c.method === 'PATCH').map(c => c.json.price), P.OPTION_VALUES.map(o => o.price));
  assert.equal(new Map(post.fields).get('productBaseInfo[status]'), 'nosale');
  const record = db.store.get('imwebAppProducts/2026-12-11');
  assert.equal(record.state, 'created');
  assert.equal(record.pricesOk, true);
  assert.equal(record.by, 'boss@example.com');
  // 판매 시작: 이 화면에서 만든 상품만
  assert.deepEqual(await svc.setStatus({ date: '2026-12-11', prodNo: 300, status: 'sale' }), { ok: true, prodNo: 300, status: 'sale' });
  assert.equal(shop.calls.at(-1).path, '/products/300/status');
  await assert.rejects(svc.setStatus({ date: '2026-12-04', prodNo: 226, status: 'sale' }), /이 화면에서 만든 상품만/);
  await assert.rejects(svc.setStatus({ date: '2026-12-11', prodNo: 300, status: 'soldout' }), /판매중 또는 숨김/);
});

test('같은 날짜 상품이 있으면 만들지 않는다(두 번 눌러도 하나)', async () => {
  const shop = fakeShop({ products: [{ prodNo: 290, name: '12월11일 금요일 (12일 토요일 배송완료)', addTime: '2026-12-08T00:00:00Z', prodStatus: 'sale' }] });
  const { svc } = service(shop);
  const result = await svc.create(body('2026-12-11'));
  assert.equal(result.skipped, true);
  assert.deepEqual(result.existing.map(p => p.prodNo), [290]);
  assert.ok(!shop.calls.some(c => c.method === 'POST'));
  // 만드는 중 기록이 있으면 기다리게 한다
  const busy = fakeShop();
  const db = fakeDb();
  await db.collection(P.RECORDS).doc('2026-12-14').set({ state: 'creating', startedAt: NOW - 1000 });
  await assert.rejects(service(busy, db).svc.create(body('2026-12-14')), /만드는 중/);
});

test('옵션 가격: 사이트가 차액 방식이면 고쳐 넣고, 그래도 안 맞으면 숨기고 알린다. 만들다 실패하면 기록을 지운다', async () => {
  const relative = fakeShop({ mode: 'relative-final' });
  const r = await service(relative).svc.create(body('2026-12-11', { hidden: false }));
  assert.deepEqual(r.prices.map(p => p.price), P.OPTION_VALUES.map(o => o.price));
  assert.equal(r.status, 'sale');
  const optionPatches = relative.calls.filter(c => c.method === 'PATCH' && c.path.includes('/option-details/'));
  assert.deepEqual(optionPatches.slice(3).map(c => c.json.price), P.OPTION_VALUES.map(o => o.price - P.PRICE));
  // 늘 숨김으로 만들고, 가격을 확인한 뒤에야 판매중으로 바꾼다
  assert.equal(new Map(relative.calls.find(c => c.method === 'POST').fields).get('productBaseInfo[status]'), 'nosale');
  assert.deepEqual(relative.calls.at(-1), { method: 'PATCH', path: `/products/${r.prodNo}/status`, query: {}, json: { status: 'sale' }, fields: null });

  const broken = fakeShop({ mode: 'broken' });
  const { db, svc } = service(broken);
  const b = await svc.create(body('2026-12-11', { hidden: false }));
  assert.equal(b.status, 'nosale');
  assert.match(b.warnings.join(' '), /옵션 가격이 맞지 않아 숨겨/);
  assert.ok(!broken.calls.some(c => c.path.endsWith('/status')), '가격이 틀리면 판매중으로 바꾸지 않는다(처음부터 숨김)');
  await assert.rejects(svc.setStatus({ date: '2026-12-11', prodNo: b.prodNo, status: 'sale' }), /옵션 가격이 확인되지 않은/);
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').pricesOk, false);

  const failing = fakeShop({ createError: Object.assign(new Error('잘못된 요청'), { status: 400 }) });
  const f = service(failing);
  await assert.rejects(f.svc.create(body('2026-12-11')), /잘못된 요청/);
  assert.equal(f.db.store.has('imwebAppProducts/2026-12-11'), false, '다시 시도할 수 있게 기록을 지운다');
});

test('미리보기: 날짜별 이름·마감·이미 있는 상품, 지금 끌 지난 상품', async () => {
  const shop = fakeShop({ products: [
    { prodNo: 226, name: '12월 4일 금요일 (5일 토요일 배송완료)', addTime: '2026-12-02T03:26:27Z', usePreSale: 'Y', preSaleEndDate: '2026-12-03T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 291, name: '12월14일 월요일 (15일 화요일 배송완료)', addTime: '2026-12-09T01:00:00Z', usePreSale: 'Y', preSaleEndDate: '2026-12-13T03:00:00Z', prodStatus: 'sale' },
  ] });
  const view = await service(shop).svc.preview({ items: [{ date: '2026-12-10', arrival: '2026-12-11' }, { date: '2026-12-11', arrival: '2026-12-12' }, { date: '2026-12-14', arrival: '2026-12-15' }] });
  assert.deepEqual(view.items.map(i => [i.date, i.closed, i.existing.map(p => p.prodNo)]), [['2026-12-10', true, []], ['2026-12-11', false, []], ['2026-12-14', false, [291]]]);
  assert.equal(view.items[1].name, '12월11일 금요일 (12일 토요일 배송완료)');
  assert.deepEqual(view.ended.map(p => p.prodNo), [226]);
  assert.equal(view.price, P.PRICE);
});

test('지난 상품 정리: 판매기간이 끝난 1회주문 상품만 판매기간을 끄고 숨긴다', async () => {
  const shop = fakeShop({ products: [
    { prodNo: 223, name: '12월 1일 화요일 (2일 수요일 배송완료) ', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 224, name: '12월 2일 수요일 (3일 목요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'nosale' },
    { prodNo: 299, name: '12월11일 금요일 (12일 토요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-10T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 200, name: '10월 5일 월요일', usePreSale: 'N', preSaleEndDate: '2026-10-04T03:00:00Z', prodStatus: 'nosale' },
    { prodNo: 150, name: '반찬 세트', usePreSale: 'Y', preSaleEndDate: '2026-11-01T03:00:00Z', prodStatus: 'sale' },
  ] });
  const result = await service(shop).svc.sweep();
  assert.deepEqual(result.done.map(p => p.prodNo), [223, 224]);
  assert.deepEqual(result.failed, []);
  const list = shop.calls.find(c => c.path === '/products');
  assert.equal(list.query.usePreSale, 'Y');
  assert.equal(list.query.categoryCode, 'cat1');
  const changes = shop.calls.filter(c => c.method === 'PATCH').map(c => [c.path, c.json?.status || Object.fromEntries(c.fields)]);
  assert.deepEqual(changes, [
    ['/products/223', { unitCode: 'u1', useSalesPeriod: 'N' }], ['/products/223/status', 'nosale'],
    ['/products/224', { unitCode: 'u1', useSalesPeriod: 'N' }], // 이미 숨김이면 상태는 그대로
  ]);
});

test('핸들러: 상품 주소는 모두 관리자만. 로그인 없으면 아임웹을 부르지 않는다', async () => {
  const shop = fakeShop();
  const { svc } = service(shop);
  const run = async (route, authorizeAdmin, reqBody = {}) => {
    let status = 0, out = '';
    const res = { set() { return this; }, status(code) { status = code; return this; }, type() { return this; }, send(value) { out = String(value); return this; },
      json(value) { out = JSON.stringify(value); return this; }, redirect(code) { status = code; return this; } };
    await A.createImwebAppHandler({ app: shop.app, products: svc, authorizeAdmin })({ method: 'POST', path: route, query: {}, headers: {}, body: reqBody }, res);
    return { status, body: JSON.parse(out) };
  };
  const noToken = async () => { throw Object.assign(new Error('Missing'), { status: 401 }); };
  for (const route of ['/products/preview', '/products/create', '/products/status', '/products/sweep']) {
    assert.ok(A.ADMIN_ROUTES.includes(route));
    assert.equal((await run(route, noToken)).status, 401);
  }
  assert.equal(shop.calls.length, 0);
  const ok = await run('/products/create', async () => ({ email: 'boss@example.com' }), body('2026-12-11'));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.prodNo, 300);
  const bad = await run('/products/create', async () => ({}), body('2026-12-10'));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /주문 마감/);
});

test('실제 연결(createImwebApp)로 multipart 가 그대로 간다: Content-Type 은 fetch 가 붙인다', async () => {
  const seen = [];
  const db = fakeDb();
  const fetchImpl = async (url, options = {}) => {
    seen.push({ url, options });
    return new Response(JSON.stringify({ statusCode: 200, data: { prodNo: 1 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const app = A.createImwebApp({ db, clientSecret: () => 's', fetchImpl, now: () => NOW, timestamp: () => 'ts' });
  const form = new FormData();
  form.append('unitCode', 'u1');
  await app.call('/products/1', { method: 'PATCH', token: 't', multipart: form });
  assert.equal(seen[0].options.body, form);
  assert.equal(seen[0].options.headers['Content-Type'], undefined);
  assert.equal(seen[0].options.headers.Authorization, 'Bearer t');
});

test('index.js: imwebAppSweep 은 매일 낮 12시 10분(한국 시간), 같은 비밀값만 쓴다. 문서의 가격·옵션은 코드와 같다', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /exports\.imwebAppSweep = onSchedule\(\{ region: 'asia-northeast3', schedule: imwebAppProducts\.SWEEP_SCHEDULE, timeZone: 'Asia\/Seoul', maxInstances: 1,\s+timeoutSeconds: 120, secrets: \[imwebAppClientSecret\] \}/);
  assert.equal(P.SWEEP_SCHEDULE, '10 12 * * *');
  assert.match(index, /products: imwebProducts, authorizeAdmin: req => verifyAdminRequest\(req\)/);
  const won = n => n.toLocaleString('en-US');
  for (const file of ['../../../docs/imweb-app.md', '../../../imwebmanual.html']) {
    const doc = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.ok(doc.includes(won(P.PRICE)), `${file}: 판매가`);
    for (const option of P.OPTION_VALUES) assert.ok(doc.includes(option.name) && doc.includes(won(option.price)), `${file}: ${option.name} ${won(option.price)}`);
    assert.ok(doc.includes(`낮 ${P.CLOSE_HOUR_KST}시`), `${file}: 마감 시각`);
    assert.ok(doc.includes('12시 10분'), `${file}: 지난 상품 정리 시각`);
  }
});
