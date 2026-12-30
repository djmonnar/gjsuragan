'use strict';

// 1회주문 상품 자동등록(imwebAppProducts.js): 이름·판매기간 규칙, 아임웹 multipart 본문, 옵션 가격 넣고 다시 읽기,
// 같은 날짜 막기, 지난 상품 판매기간 끄기. 규칙 값은 손으로 만든 기존 상품(2026-12-04 「prodNo 226」)과 대조한다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../imwebAppProducts');
const A = require('../../imwebApp');
const R = require('../../imwebParser');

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
// unit: 유닛 설정 useRelativeOptionPrice('Y'·'N'). 안 주면 유닛 정보가 404(예전 짐작으로 넣는다).
// mode: final = 넣은 값 그대로 돌려줌, relative-final = 판매가 + 넣은 값을 돌려줌, broken = 엉뚱한 값
// ignoreWrites: 처음 이만큼의 옵션 가격 넣기는 「됐다」고 답하고 값은 안 바꾼다(2026-12-30 실제로 그랬다)
function fakeShop({ products = [], mode = 'final', unit, template = {}, createError = null, imageError = null, ignoreImages = false, listError = null, ignoreWrites = 0 } = {}) {
  const calls = [];
  let ignored = ignoreWrites;
  const made = new Map();
  const images = new Map();
  let nextNo = 300;
  const app = {
    async accessToken() { return { siteCode: 'S1', token: 'tok' }; },
    async status() { return { connected: true, units: [{ unitCode: 'u1' }] }; },
    async call(url, options = {}) {
      const method = options.method || 'GET';
      const { pathname, searchParams } = new URL(url, 'https://openapi.imweb.me');
      const fields = options.multipart ? [...options.multipart.entries()] : null;
      calls.push({ method, path: pathname, query: Object.fromEntries(searchParams), json: options.json, fields });
      if (method === 'GET' && pathname === '/site-info/unit/u1' && unit) return { unitCode: 'u1', useRelativeOptionPrice: unit };
      if (method === 'GET' && pathname === '/products/shop-categories') return [{ name: '궁중마켓', categoryCode: 'c0', children: [] }, { name: '1회주문', categoryCode: 'cat1', children: [] }];
      if (method === 'GET' && pathname === '/products') {
        if (listError) throw listError;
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
      if (m && method === 'PATCH') {
        if (ignored > 0) { ignored--; return { optionDetailCode: m[2] }; }
        made.get(Number(m[1])).find(v => v.code === m[2]).diff = options.json.price; return true;
      }
      if (method === 'POST' && pathname === '/products/images') {
        if (imageError) throw imageError;
        return { images: [{ code: 'img9', path: '/upload/img9.png', url: 'https://cdn.imweb.me/upload/img9.png' }] };
      }
      m = /^\/products\/(\d+)$/.exec(pathname);
      if (m && method === 'GET') return { prodNo: Number(m[1]), productImages: images.get(Number(m[1])) || ['https://cdn.imweb.me/upload/old.png'], ...template };
      if (m && method === 'PATCH') {
        const urls = (fields || []).filter(([key]) => /^images\[\d+\]$/.test(key)).map(([, value]) => value);
        if (urls.length && !ignoreImages) images.set(Number(m[1]), urls);
        return true;
      }
      if (/^\/products\/\d+\/status$/.test(pathname) && method === 'PATCH') return true;
      throw Object.assign(new Error(`not found ${method} ${pathname}`), { status: 404 });
    },
  };
  return { app, calls, made, ignore: n => { ignored = n; } };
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

test('보낸 날짜 확인: 마감 지난 날은 판매기간이 끝난 채로(보이기만), 기본은 숨김으로, 이미지·도착일 확인', () => {
  const item = P.createInput(body('2026-12-11'), NOW);
  assert.equal(item.status, 'nosale');
  assert.equal(item.closed, false);
  assert.equal(item.salesStart, new Date(NOW).toISOString(), '판매 시작은 보낸 즉시');
  assert.equal(item.salesEnd, '2026-12-10T03:00:00.000Z');
  // 12/10 상품: 마감 12/9 낮 12시가 지났다. 판매기간은 그대로(마감 하루 전 ~ 마감)라 주문은 안 받는다.
  const late = P.createInput(body('2026-12-10'), NOW);
  assert.deepEqual([late.closed, late.salesStart, late.salesEnd], [true, '2026-12-08T03:00:00.000Z', '2026-12-09T03:00:00.000Z']);
  assert.ok(Date.parse(late.salesEnd) <= NOW && Date.parse(late.salesStart) < Date.parse(late.salesEnd));
  // 판매가 끝나고 1주일이 지난 날짜는 올려도 바로 숨겨지므로 받지 않는다(12/4 상품: 마감 12/3 낮 12시 + 7일 = 12/10 낮 12시 전이라 된다).
  assert.equal(P.HIDE_AFTER_DAYS, 7);
  assert.equal(P.createInput(body('2026-12-04'), NOW).closed, true);
  assert.throws(() => P.createInput(body('2026-12-03'), NOW), /1주일이 지난/);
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

test('마감 지난 날짜 만들기: 판매기간이 이미 끝난 채로 보낸다(주문은 안 받음)', async () => {
  const shop = fakeShop();
  const { db, svc } = service(shop);
  const result = await svc.create(body('2026-12-10', { hidden: false }));
  assert.equal(result.closed, true);
  assert.equal(result.status, 'sale', '보이게 올리라 했으면 보인다');
  const fields = new Map(shop.calls.find(c => c.method === 'POST' && c.path === '/products').fields);
  assert.equal(fields.get('productBaseInfo[useSalesPeriod]'), 'Y');
  assert.equal(fields.get('productBaseInfo[salesStartDate]'), '2026-12-08T03:00:00.000Z');
  assert.equal(fields.get('productBaseInfo[salesEndDate]'), '2026-12-09T03:00:00.000Z');
  assert.equal(db.store.get('imwebAppProducts/2026-12-10').salesEnd, '2026-12-09T03:00:00.000Z');
});

test('휴무 안내 상품: 이름 「12월25일 금요일 성탄절 휴무」, 도착일 없이, 옵션 없이, 보이면 품절(판매중 불가)', async () => {
  assert.equal(P.holidayName('2026-12-25', '성탄절'), '12월25일 금요일 성탄절 휴무');
  assert.equal(P.holidayName('2027-01-01', '신정'), '1월 1일 금요일 신정 휴무');
  assert.equal(P.holidayName('2026-12-24', '임시 휴무'), '12월24일 목요일 임시 휴무', '「휴무」를 두 번 쓰지 않는다');
  assert.deepEqual(P.nameDate(P.holidayName('2026-12-25', '성탄절')), { month: 12, day: 25 }, '날짜 읽기(주문 연동·같은 날짜·정리)');
  const names = [P.productName('2026-12-24', '2026-12-26'), P.holidayName('2026-12-25', '성탄절'), P.productName('2026-12-28', '2026-12-29')];
  assert.deepEqual([...names].sort(), names, '이름순 = 날짜순');
  assert.throws(() => P.holidayInput('가'.repeat(P.HOLIDAY_LABEL_MAX + 1)), /20자/);
  assert.equal(P.holidayInput(''), '');
  const holidayBody = extra => ({ date: '2026-12-25', holiday: '성탄절', name: P.holidayName('2026-12-25', '성탄절'), image: PNG, ...extra });
  const input = P.createInput(holidayBody({ hidden: false }), NOW);
  assert.deepEqual([input.holiday, input.arrival, input.status, input.closed], ['성탄절', null, 'soldout', false]);
  assert.equal(P.createInput(holidayBody(), NOW).status, 'nosale');
  const fields = P.createFields({ unitCode: 'u1', categoryCode: 'cat1', item: input, template: null }).map(([key]) => key);
  assert.ok(!fields.some(key => key.startsWith('productOptionInfo')), '옵션 없이');
  assert.ok(fields.includes('productBaseInfo[useSalesPeriod]'), '판매기간은 다른 상품과 같다(1주일 뒤 숨김)');

  const shop = fakeShop();
  const { db, svc } = service(shop);
  const made = await svc.create(holidayBody({ hidden: false }));
  assert.deepEqual([made.status, made.holiday, made.warnings], ['soldout', '성탄절', []]);
  assert.ok(!shop.calls.some(c => c.path.includes('/option-details')), '옵션 가격을 넣지 않는다');
  assert.deepEqual(shop.calls.at(-1).json, { status: 'soldout' });
  assert.equal(db.store.get('imwebAppProducts/2026-12-25').holiday, '성탄절');
  await assert.rejects(svc.setStatus({ date: '2026-12-25', prodNo: made.prodNo, status: 'sale' }), /판매중으로 바꿀 수 없습니다/);
  assert.equal((await svc.setStatus({ date: '2026-12-25', prodNo: made.prodNo, status: 'nosale' })).status, 'nosale');
  assert.equal((await svc.setStatus({ date: '2026-12-25', prodNo: made.prodNo, status: 'soldout' })).status, 'soldout');
  // 보통 상품은 품절로 못 바꾼다(이 화면은 판매중·숨김만)
  const normal = await svc.create(body('2026-12-11'));
  await assert.rejects(svc.setStatus({ date: '2026-12-11', prodNo: normal.prodNo, status: 'soldout' }), /판매중 또는 숨김/);

  const view = await svc.preview({ items: [{ date: '2026-12-25', holiday: '성탄절' }, { date: '2026-12-24', arrival: '2026-12-26' }] });
  const row = view.items.find(i => i.date === '2026-12-25');
  assert.deepEqual([row.name, row.holiday, row.arrival, row.closed, row.error], ['12월25일 금요일 성탄절 휴무', '성탄절', '', false, undefined]);
  // 판매가 끝나고 1주일이 지나면 품절이어도 숨긴다
  const ended = { prodNo: 9, name: P.holidayName('2026-11-27', '임시'), usePreSale: 'Y', preSaleEndDate: P.saleEnd('2026-11-27'), prodStatus: 'soldout' };
  const sweepShop = fakeShop({ products: [ended] });
  await service(sweepShop).svc.sweep();
  assert.deepEqual(sweepShop.calls.filter(c => c.method === 'PATCH').map(c => c.json?.status || 'period'), ['nosale', 'period']);
});

test('옵션 가격은 사이트 설정(useRelativeOptionPrice)을 읽고 그 방식으로 넣는다', async () => {
  const optionWrites = shop => shop.calls.filter(c => c.method === 'PATCH' && c.path.includes('/option-details/')).map(c => c.json.price);
  const finals = P.OPTION_VALUES.map(o => o.price);
  const diffs = P.OPTION_VALUES.map(o => o.price - P.PRICE);
  assert.deepEqual(diffs, [7000, 0, 13100]);
  // 실제 결제 금액 방식(N): 34,900 · 27,900 · 41,000 그대로
  const absolute = fakeShop({ unit: 'N' });
  const a = await service(absolute).svc.create(body('2026-12-11'));
  assert.deepEqual(optionWrites(absolute), finals);
  assert.deepEqual([a.warnings, a.prices.map(p => p.final)], [[], finals]);
  // 차액 방식(Y)에서 아임웹이 차액을 그대로 돌려주는 경우: 차액만 넣고, 다시 읽은 차액 + 판매가로 확인한다.
  // 예전 짐작은 여기서 34,900 을 차액으로 넣고(손님 62,800) 「맞다」고 봤다.
  const raw = fakeShop({ unit: 'Y' });
  const r = await service(raw).svc.create(body('2026-12-11'));
  assert.deepEqual(optionWrites(raw), diffs);
  assert.deepEqual([r.warnings, r.prices.map(p => p.price), r.prices.map(p => p.final)], [[], diffs, finals]);
  // 차액 방식(Y)에서 최종 금액을 돌려주는 경우도 맞다고 본다
  const relFinal = fakeShop({ unit: 'Y', mode: 'relative-final' });
  const f = await service(relFinal).svc.create(body('2026-12-11'));
  assert.deepEqual(optionWrites(relFinal), diffs);
  assert.deepEqual([f.warnings, f.prices.map(p => p.final)], [[], finals]);
  // 기록에 방식이 남는다
  const { db, svc } = service(fakeShop({ unit: 'Y' }));
  await svc.create(body('2026-12-11'));
  assert.deepEqual([db.store.get('imwebAppProducts/2026-12-11').optionMode, db.store.get('imwebAppProducts/2026-12-11').optionReadAs], ['relative', 'diff']);
});

test('옵션 가격이 안 남으면 기다렸다가 한 번 더 넣고, 넣은 값·아임웹 답을 남긴다', async () => {
  const shop = fakeShop({ unit: 'N', ignoreWrites: 3 });
  const made = await service(shop).svc.create(body('2026-12-11'));
  assert.deepEqual(made.warnings, [], '두 번째에 남았다');
  assert.equal(P.RETRY_PAUSE_MS, 3000);
  const writes = shop.calls.filter(c => c.method === 'PATCH' && c.path.includes('/option-details/')).map(c => c.json.price);
  assert.deepEqual(writes, [...P.OPTION_VALUES.map(o => o.price), ...P.OPTION_VALUES.map(o => o.price)]);
  // 두 번 넣어도 안 남으면 숨겨 두고 알린다
  const stubborn = fakeShop({ unit: 'N', ignoreWrites: 99 });
  const { db, svc } = service(stubborn);
  const failed = await svc.create(body('2026-12-11'));
  assert.equal(failed.status, 'nosale');
  assert.match(failed.warnings.join(' '), /옵션 가격이 맞지 않아/);
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').pricesOk, false);
});

test('옵션 가격 다시 넣기: 이 화면에서 만든 상품만, 맞으면 [판매 시작]이 열린다. 아임웹 답을 보인다', async () => {
  const shop = fakeShop({ unit: 'N', ignoreWrites: 6 });
  const { db, svc } = service(shop);
  const made = await svc.create(body('2026-12-11'));
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').pricesOk, false);
  const again = await svc.reprice({ date: '2026-12-11', prodNo: made.prodNo });
  assert.equal(again.ok, true);
  assert.deepEqual(again.rows.map(r => r.final), P.OPTION_VALUES.map(o => o.price));
  assert.deepEqual(again.log.map(l => [l.wrote, l.answer]), P.OPTION_VALUES.map(o => [o.price, 'true']));
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').pricesOk, true);
  assert.deepEqual(await svc.setStatus({ date: '2026-12-11', prodNo: made.prodNo, status: 'sale' }), { ok: true, prodNo: made.prodNo, status: 'sale' });
  await assert.rejects(svc.reprice({ date: '2026-12-11', prodNo: 226 }), /이 화면에서 만든 상품만/);
  await assert.rejects(svc.reprice({ date: 'x', prodNo: 1 }), /상품 번호/);
});

test('옵션 가격 확인: 이 화면에서 만든 상품이 세 세트 모두 맞으면 [판매 시작]을 연다(아임웹에서 손으로 고친 뒤)', async () => {
  const products = [];
  const shop = fakeShop({ unit: 'N', ignoreWrites: 99, products });
  const { db, svc } = service(shop);
  const made = await svc.create(body('2026-12-11'));
  products.push({ prodNo: made.prodNo, name: made.name, price: P.PRICE, prodStatus: 'nosale' });
  const wrong = await svc.inspectOptions({ prodNo: made.prodNo, date: '2026-12-11' });
  assert.equal(wrong.pricesOk, false);
  // 아임웹에서 손으로 고쳤다
  shop.made.get(made.prodNo).forEach((v, i) => { v.diff = P.OPTION_VALUES[i].price; });
  const fixed = await svc.inspectOptions({ prodNo: made.prodNo, date: '2026-12-11' });
  assert.equal(fixed.pricesOk, true);
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').pricesOk, true);
  assert.equal((await svc.inspectOptions({ prodNo: made.prodNo })).pricesOk, null, '날짜 없이 읽기만 하면 기록은 그대로');
});

test('옵션 가격 확인: 아임웹에서 다시 읽어 손님이 내는 금액으로 보인다(1회주문 상품만)', async () => {
  const editor = fs.readFileSync(path.join(__dirname, '../../../editor.html'), 'utf8');
  assert.match(editor, /imwebPost\('\/products\/options', \{prodNo, date:item\.date\}\)/);
  assert.match(editor, /imwebPost\('\/products\/reprice', \{date:item\.date, prodNo:item\.own\.prodNo\}\)/);
  const manual = fs.readFileSync(path.join(__dirname, '../../../imwebmanual.html'), 'utf8');
  assert.ok(manual.includes('<b>[옵션 가격 다시 넣기]</b>'), '매뉴얼: 다시 넣기');
  const doc = fs.readFileSync(path.join(__dirname, '../../../docs/imweb-app.md'), 'utf8');
  assert.ok(doc.includes('useRelativeOptionPrice') && doc.includes(`A ${(P.OPTION_VALUES[0].price - P.PRICE).toLocaleString('en-US')}`), '문서: 설정과 차액');
  const products = [];
  const shop = fakeShop({ unit: 'Y', products });
  const { svc } = service(shop);
  const made = await svc.create(body('2026-12-11'));
  products.push({ prodNo: made.prodNo, name: made.name, price: P.PRICE, prodStatus: 'nosale' });
  const view = await svc.inspectOptions({ prodNo: made.prodNo });
  assert.deepEqual([view.mode, view.readAs, view.price], ['relative', 'diff', P.PRICE]);
  assert.deepEqual(view.options.map(o => [o.name, o.price, o.final, o.target]), P.OPTION_VALUES.map(o => [o.name, o.price - P.PRICE, o.price, o.price]));
  await assert.rejects(svc.inspectOptions({ prodNo: 9999 }), /찾지 못했습니다/);
  await assert.rejects(svc.inspectOptions({ prodNo: 'x' }), /상품 번호/);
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

test('미리보기: 날짜별 이름·마감·이미 있는 상품, 지금 숨길 지난 상품(판매 끝 + 1주일)', async () => {
  const shop = fakeShop({ products: [
    { prodNo: 220, name: '12월 2일 수요일 (3일 목요일 배송완료)', addTime: '2026-11-30T03:00:00Z', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 226, name: '12월 4일 금요일 (5일 토요일 배송완료)', addTime: '2026-12-02T03:26:27Z', usePreSale: 'Y', preSaleEndDate: '2026-12-03T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 291, name: '12월14일 월요일 (15일 화요일 배송완료)', addTime: '2026-12-09T01:00:00Z', usePreSale: 'Y', preSaleEndDate: '2026-12-13T03:00:00Z', prodStatus: 'sale' },
  ] });
  const view = await service(shop).svc.preview({ items: [{ date: '2026-12-10', arrival: '2026-12-11' }, { date: '2026-12-11', arrival: '2026-12-12' }, { date: '2026-12-14', arrival: '2026-12-15' }] });
  assert.deepEqual(view.items.map(i => [i.date, i.closed, i.existing.map(p => p.prodNo)]), [['2026-12-10', true, []], ['2026-12-11', false, []], ['2026-12-14', false, [291]]]);
  // 마감이 지난 12/10 도 올릴 수 있으므로 이름을 정해 준다
  assert.equal(view.items[0].name, '12월10일 목요일 (11일 금요일 배송완료)');
  assert.equal(view.items[1].name, '12월11일 금요일 (12일 토요일 배송완료)');
  // 12/2 상품은 판매가 끝나고 1주일이 지나 숨길 차례, 12/4 상품은 아직 1주일이 안 돼 보이는 상품(이름순에도 같이 본다)
  assert.deepEqual(view.ended.map(p => p.prodNo), [220]);
  assert.deepEqual(view.active.map(p => p.date), ['2026-12-04', '2026-12-14']);
  assert.equal(view.price, P.PRICE);
});

test('지난 상품 정리: 판매가 끝나고 1주일이 지난 1회주문 상품만 숨기고 판매기간을 끈다(숨김 먼저)', async () => {
  const shop = fakeShop({ products: [
    { prodNo: 223, name: '12월 1일 화요일 (2일 수요일 배송완료) ', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'sale' },
    { prodNo: 224, name: '12월 2일 수요일 (3일 목요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'nosale' },
    // 판매는 끝났지만 1주일이 안 됐다(12/3 낮 12시 + 7일 = 12/10 낮 12시): 그대로 보이게 둔다
    { prodNo: 226, name: '12월 4일 금요일 (5일 토요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-03T03:00:00Z', prodStatus: 'sale' },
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
    ['/products/223/status', 'nosale'], ['/products/223', { unitCode: 'u1', useSalesPeriod: 'N' }],
    ['/products/224', { unitCode: 'u1', useSalesPeriod: 'N' }], // 이미 숨김이면 상태는 그대로
  ]);
  // 1주일 경계: 판매 끝 + 7일 바로 전에는 남기고, 그때가 되면 숨긴다
  const edge = { prodNo: 226, name: '12월 4일 금요일 (5일 토요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-03T03:00:00Z' };
  const hideAt = Date.parse('2026-12-10T03:00:00Z');
  assert.deepEqual([P.endedProducts([edge], hideAt - 1).length, P.endedProducts([edge], hideAt).length], [0, 1]);
  assert.deepEqual([P.activeProducts([edge], hideAt - 1).length, P.activeProducts([edge], hideAt).length], [1, 0]);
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
  for (const route of ['/products/preview', '/products/create', '/products/status', '/products/image', '/products/sweep', '/products/options', '/products/reprice']) {
    assert.ok(A.ADMIN_ROUTES.includes(route));
    assert.equal((await run(route, noToken)).status, 401);
  }
  assert.equal(shop.calls.length, 0);
  const ok = await run('/products/create', async () => ({ email: 'boss@example.com' }), body('2026-12-11'));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.prodNo, 300);
  // [옵션 가격 확인]은 정리(sweep)가 아니라 다시 읽기로 간다
  const inspected = await run('/products/options', async () => ({}), { prodNo: 'x' });
  assert.deepEqual([inspected.status, inspected.body.error], [400, '상품 번호가 올바르지 않습니다.']);
  const bad = await run('/products/create', async () => ({}), body('2026-12-01'));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /1주일이 지난/);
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
    assert.ok(P.HIDE_AFTER_DAYS === 7 && doc.includes('1주일'), `${file}: 판매가 끝나고 1주일 뒤 숨긴다`);
    assert.ok(doc.includes(P.holidayName('2026-12-25', '성탄절')) && doc.includes('품절') && doc.includes('옵션'), `${file}: 휴무 안내 이름·품절·옵션 없음`);
    assert.ok(doc.includes('옵션 가격 확인'), `${file}: [옵션 가격 확인]`);
    assert.ok(doc.includes('옵션 가격 확인 N개 · 다시 넣음 N개 · 못 고쳐 숨김 N개'), `${file}: 매일 옵션 가격 다시 보기`);
    assert.ok(doc.includes('다음 달 상품까지만') && P.AHEAD_MONTHS_MAX === 1, `${file}: 다음 달까지만`);
    assert.ok(doc.includes('이미지 다시 올리기'), `${file}: 이미지 다시 올리기`);
  }
  const doc = fs.readFileSync(path.join(__dirname, '../../../docs/imweb-app.md'), 'utf8');
  assert.ok(doc.includes(`${P.ORDER_PREFIX_MAX}개까지`) && doc.includes(`U+${P.ORDER_PREFIX.codePointAt(0).toString(16).toUpperCase()}`), '빈 글자 종류·개수');
});

test('편집기: 숨김으로 올려 둔 날짜 줄에 「이미 올라가 있어요 … [판매 시작]」 안내, 매뉴얼에도 같은 말', () => {
  const editor = fs.readFileSync(path.join(__dirname, '../../../editor.html'), 'utf8');
  const manual = fs.readFileSync(path.join(__dirname, '../../../imwebmanual.html'), 'utf8');
  const hint = '이미 올라가 있어요. 숨김이라 손님에게 안 보여요';
  assert.ok(editor.includes(`${hint}. 보이게 하려면 [판매 시작]을 누르세요(다시 올릴 필요 없음).`));
  assert.match(editor, /result \+= imwebHiddenHint\(item\);/);
  assert.ok(manual.includes(`「${hint}」`) && manual.includes('<b>[판매 시작]</b>을 누르세요'));
});

// 9월 → 10월처럼 이름순이 뒤집히는 자리: 지금 팔고 있는 상품을 보고 이름 앞에 빈 글자를 붙인다(손으로 하던 U+3164).
const named = (date, prefix = 0) => ({ date, name: P.ORDER_PREFIX.repeat(prefix) + P.productName(date, nextDay(date)) });
test('이름순 맞추기: 9월을 팔고 있으면 10월 앞에 빈 글자, 그 뒤로도 이어 붙이고, 비면 다시 뺀다', () => {
  assert.equal(P.ORDER_PREFIX, 'ㅤ');
  // 9월 28~30일을 팔고 있을 때 10월 1일
  const sep = ['2026-09-28', '2026-09-29', '2026-09-30'].map(d => named(d));
  const oct1 = P.orderedName(P.productName('2026-10-01', '2026-10-02'), '2026-10-01', sep);
  assert.deepEqual([oct1.prefix, oct1.conflict], [1, false]);
  assert.ok(oct1.name.startsWith('ㅤ') && oct1.name.endsWith('10월 1일 목요일 (2일 금요일 배송완료)'));
  // 9월이 끝나고 빈 글자 붙은 10월만 남아도, 뒤 날짜는 그보다 뒤에 와야 하므로 계속 붙는다.
  assert.equal(P.orderedName(P.productName('2026-10-20', '2026-10-21'), '2026-10-20', [named('2026-10-16', 1)]).prefix, 1);
  // 10월 → 11월, 12월 → 1월도 빈 글자를 그대로 이어 받는다.
  assert.equal(P.orderedName(P.productName('2026-11-02', '2026-11-03'), '2026-11-02', [named('2026-10-30', 1)]).prefix, 1);
  assert.equal(P.orderedName(P.productName('2027-01-04', '2027-01-05'), '2027-01-04', [named('2026-12-31', 1)]).prefix, 1);
  // 다음 해 9월 → 10월이면 하나 더
  assert.equal(P.orderedName(P.productName('2027-10-01', '2027-10-02'), '2027-10-01', [named('2027-09-30', 1)]).prefix, 2);
  // 팔고 있는 상품이 없으면(쉬는 기간) 다시 붙이지 않는다. 12월 → 1월은 원래 맞다.
  assert.equal(P.orderedName(P.productName('2027-10-05', '2027-10-06'), '2027-10-05', []).prefix, 0);
  assert.equal(P.orderedName(P.productName('2027-01-04', '2027-01-05'), '2027-01-04', [named('2026-12-31')]).prefix, 0);
  // 늦은 날짜 상품보다 앞에도 와야 한다(빠진 날을 나중에 채울 때)
  assert.equal(P.orderedName(P.productName('2026-12-15', '2026-12-16'), '2026-12-15', [named('2026-12-14'), named('2026-12-16')]).prefix, 0);
  const stuck = P.orderedName(P.productName('2026-10-05', '2026-10-06'), '2026-10-05', [named('2026-09-30'), named('2026-10-06')]);
  assert.deepEqual([stuck.prefix, stuck.conflict], [1, true], '둘 다 못 맞추면 앞 날짜보다 뒤에 오는 쪽을 고르고 알린다');
  // 1년치를 날마다 이어서 만들어도(앞 2주를 팔고 있다고 치고) 이름순 = 날짜순
  const made = [];
  for (let t = Date.parse('2026-09-01T00:00:00Z'); t <= Date.parse('2027-12-31T00:00:00Z'); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const others = made.filter(row => Date.parse(row.date) > t - 14 * 86400000);
    made.push({ date, name: P.orderedName(P.productName(date, nextDay(date)), date, others).name });
    assert.deepEqual(P.orderFlips(made.filter(row => Date.parse(row.date) > t - 14 * 86400000)), [], date);
  }
  assert.ok(made.every(row => P.nameDate(row.name)), '빈 글자가 붙어도 날짜를 읽는다');
});

test('주문 연동(imwebParser)이 자동 상품 이름·옵션을 그대로 읽는다: 날짜 = 상품 날짜, A·B·C 세트, 12월 주문의 1월 상품은 다음 해', () => {
  for (let t = Date.parse('2026-09-20T00:00:00Z'); t <= Date.parse('2027-01-31T00:00:00Z'); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    for (const prefix of [0, 1, 2]) {
      const name = P.ORDER_PREFIX.repeat(prefix) + P.productName(date, nextDay(date));
      // 주문은 올린 뒤 마감 전에 들어온다: 상품 날짜 이틀 전 낮
      const orderAt = new Date(t - 2 * 86400000 + 3 * 3600000);
      assert.equal(R.parseDateFromProdName(name, Math.floor(orderAt.getTime() / 1000), orderAt).date, date, name);
      for (const option of P.OPTION_VALUES) assert.equal(R.parseProd(`${name} ${option.name}`), option.name[0]);
    }
  }
  // 다음 달까지만 만들게 막는 까닭: 11월 주문의 1월 상품은 연도를 한 해 앞으로 읽는다.
  const novOrder = new Date('2026-11-25T03:00:00Z');
  assert.equal(R.parseDateFromProdName(P.productName('2027-01-04', '2027-01-05'), Math.floor(novOrder.getTime() / 1000), novOrder).date, '2026-01-04');
  assert.equal(P.monthsAhead('2027-01-04', Date.parse('2026-12-09T06:00:00Z')), 1);
  assert.equal(P.monthsAhead('2027-02-01', Date.parse('2026-12-09T06:00:00Z')), 2);
  assert.throws(() => P.createInput(body('2027-02-01'), NOW), /다음 달 상품까지만/);
  assert.equal(P.createInput(body('2027-01-29'), NOW).date.key, '2027-01-29');
  // 한국 시간 기준: 12/31 밤 11시(UTC 14시)는 이미 12월 말이므로 2월은 안 된다
  assert.equal(P.monthsAhead('2027-02-01', Date.parse('2026-12-31T14:00:00Z')), 2);
  assert.equal(P.monthsAhead('2027-02-01', Date.parse('2026-12-31T15:00:00Z')), 1);
});

test('미리보기: 판매 중인 9월 상품을 보고 같이 올릴 10월 이름에 빈 글자를 붙인다. 이 화면에서 만든 상품·마지막 정리도 알려 준다', async () => {
  const at = Date.parse('2026-09-25T06:00:00Z');
  const sep30 = { prodNo: 181, name: P.productName('2026-09-30', '2026-10-01'), usePreSale: 'Y', preSaleEndDate: P.saleEnd('2026-09-30'), addTime: '2026-09-10T00:00:00Z', prodStatus: 'sale' };
  const oct2 = { prodNo: 182, name: P.productName('2026-10-02', '2026-10-03'), usePreSale: 'Y', preSaleEndDate: P.saleEnd('2026-10-02'), addTime: '2026-09-20T00:00:00Z', prodStatus: 'nosale' };
  const shop = fakeShop({ products: [sep30, oct2] });
  const db = fakeDb();
  await db.collection(P.RECORDS).doc('2026-10-02').set({ state: 'created', prodNo: 182, pricesOk: true, menuText: '{"main1":"갈비찜"}' });
  await db.collection('imwebAppConfig').doc(P.SWEEP_DOC).set({ at: Date.parse('2026-09-25T03:10:00Z'), by: 'schedule', ok: true, done: [{ prodNo: 170, name: '9월 22일' }], failed: [] });
  const view = await service(shop, db, at).svc.preview({ items: ['2026-10-01', '2026-10-02', '2026-10-05', '2026-11-30'].map(date => ({ date, arrival: nextDay(date) })) });
  const byDate = Object.fromEntries(view.items.map(item => [item.date, item]));
  assert.equal(byDate['2026-10-01'].prefix, 1);
  assert.equal(byDate['2026-10-05'].prefix, 1, '같이 올릴 앞 날짜(빈 글자 붙은 10/1)보다 뒤에 오게');
  assert.deepEqual(byDate['2026-10-02'].existing, [{ prodNo: 182, name: oct2.name, status: 'nosale', usePreSale: 'Y', salesEnd: oct2.preSaleEndDate, isDisplay: '', own: true, pricesOk: true, menuText: '{"main1":"갈비찜"}', holiday: '' }]);
  assert.equal(byDate['2026-11-30'].tooEarly, true, '9월에 11월 상품은 안 된다');
  assert.deepEqual(view.active.map(row => row.date), ['2026-09-30', '2026-10-02']);
  assert.deepEqual([view.lastSweep.at, view.lastSweep.by, view.lastSweep.done.length], ['2026-09-25T03:10:00.000Z', 'schedule', 1]);
});

test('식단을 고친 날: 이미지만 새로 올려 상품 이미지를 그 한 장으로 바꾸고 다시 읽어 본다. 이 화면에서 만든 상품만', async () => {
  const shop = fakeShop();
  const { db, svc } = service(shop);
  await db.collection(P.RECORDS).doc('2026-12-11').set({ state: 'created', prodNo: 300, pricesOk: true, menuText: 'old' });
  const result = await svc.replaceImage({ date: '2026-12-11', prodNo: 300, image: PNG, menu: 'new menu' });
  assert.deepEqual(result, { ok: true, prodNo: 300, image: 'https://cdn.imweb.me/upload/img9.png', warnings: [] });
  const upload = shop.calls.find(c => c.path === '/products/images');
  assert.equal(upload.fields[0][0], 'images');
  assert.equal(upload.fields[0][1].name, 'menu-2026-12-11.png');
  const patch = shop.calls.find(c => c.method === 'PATCH' && c.path === '/products/300');
  assert.deepEqual(patch.fields.map(([key, value]) => [key, value]), [['unitCode', 'u1'], ['images[0]', 'https://cdn.imweb.me/upload/img9.png']]);
  assert.equal(db.store.get('imwebAppProducts/2026-12-11').menuText, 'new menu');
  await assert.rejects(svc.replaceImage({ date: '2026-12-11', prodNo: 226, image: PNG }), /이 화면에서 만든 상품만/);
  await assert.rejects(svc.replaceImage({ date: '2026-12-11', prodNo: 300, image: '' }), /이미지가 없습니다/);
  // 아임웹이 목록을 안 바꿨으면 알린다
  const stubborn = fakeShop({ ignoreImages: true });
  const s2 = service(stubborn);
  await s2.db.collection(P.RECORDS).doc('2026-12-11').set({ state: 'created', prodNo: 300 });
  assert.match((await s2.svc.replaceImage({ date: '2026-12-11', prodNo: 300, image: PNG })).warnings.join(' '), /확인하지 못했습니다/);
});

test('매일 정리 때 옵션 가격도 본다: 틀리면 다시 넣고, 그래도 틀리면 숨긴다(이 화면에서 만든, 판매 중인 상품만)', async () => {
  const products = [];
  const shop = fakeShop({ unit: 'N', products });
  const { db, svc } = service(shop);
  const listed = (made, date) => ({ prodNo: made.prodNo, name: made.name, usePreSale: 'Y', preSaleEndDate: P.saleEnd(date), prodStatus: 'sale' });
  const good = await svc.create(body('2026-12-11'));
  const reset = await svc.create(body('2026-12-14'));
  const stuck = await svc.create(body('2026-12-15'));
  products.push(listed(good, '2026-12-11'), listed(reset, '2026-12-14'), listed(stuck, '2026-12-15'),
    // 손으로 만든 상품(기록 없음)은 건드리지 않는다
    { prodNo: 226, name: '12월16일 수요일 (17일 목요일 배송완료)', usePreSale: 'Y', preSaleEndDate: P.saleEnd('2026-12-16'), prodStatus: 'sale' });
  // 아임웹이 나중에 판매가로 덮어썼다
  for (const made of [reset, stuck]) shop.made.get(made.prodNo).forEach(v => { v.diff = P.PRICE; });
  const before = shop.calls.length;
  // stuck 만 넣기가 안 남게: reset 은 첫 넣기 3번이 남고, stuck 의 6번(넣기 + 다시 넣기)은 무시
  let writes = 0;
  const realCall = shop.app.call;
  shop.app.call = async (url, options = {}) => {
    if (options.method === 'PATCH' && url.includes(`/products/${stuck.prodNo}/option-details/`)) { writes++; return { ignored: true }; }
    return realCall(url, options);
  };
  const result = await svc.sweep('schedule');
  assert.equal(writes, 6);
  assert.deepEqual([result.prices.checked, result.prices.fixed.map(p => p.prodNo), result.prices.failed.map(p => p.prodNo)], [3, [reset.prodNo], [stuck.prodNo]]);
  assert.match(result.prices.failed[0].error, /숨겼습니다/);
  assert.equal(result.ok, false, '숨긴 상품이 있으면 노란/빨간 글씨');
  const patches = shop.calls.slice(before).filter(c => c.method === 'PATCH');
  assert.deepEqual(patches.filter(c => c.path.endsWith('/status')).map(c => [c.path, c.json.status]), [[`/products/${stuck.prodNo}/status`, 'nosale']]);
  assert.ok(!shop.calls.slice(before).some(c => c.path.includes('/products/226/')), '손으로 만든 상품은 읽지도 않는다');
  assert.deepEqual([db.store.get('imwebAppProducts/2026-12-14').pricesOk, db.store.get('imwebAppProducts/2026-12-15').pricesOk, db.store.get('imwebAppProducts/2026-12-15').status],
    [true, false, 'nosale']);
  const saved = (await svc.lastSweep()).prices;
  assert.deepEqual([saved.checked, saved.fixed.length, saved.failed.length], [3, 1, 1]);
  assert.equal(P.PRICE_FIX_MAX, 5);
  const doc = fs.readFileSync(path.join(__dirname, '../../../docs/imweb-app.md'), 'utf8');
  assert.ok(doc.includes(`${P.PRICE_CHECK_MAX}개까지`) && doc.includes(`하루 ${P.PRICE_FIX_MAX}개까지`), '문서의 개수는 코드와 같다');
  const editor = fs.readFileSync(path.join(__dirname, '../../../editor.html'), 'utf8');
  assert.ok(editor.includes("' · 옵션 가격 확인 ' + p.checked + '개'"), '편집기 정리 줄');
});

test('매일 정리 결과를 남긴다: 끈 상품·실패, 아예 못 돌면 그 이유', async () => {
  const shop = fakeShop({ products: [{ prodNo: 223, name: '12월 1일 화요일 (2일 수요일 배송완료)', usePreSale: 'Y', preSaleEndDate: '2026-12-01T03:00:00Z', prodStatus: 'sale' }] });
  const { db, svc } = service(shop);
  await svc.sweep('schedule');
  const saved = db.store.get('imwebAppConfig/sweep');
  assert.deepEqual([saved.at, saved.by, saved.ok, saved.done, saved.failed], [NOW, 'schedule', true, [{ prodNo: 223, name: '12월 1일 화요일 (2일 수요일 배송완료)' }], []]);
  const broken = fakeShop({ listError: Object.assign(new Error('아임웹 응답 503'), { status: 503 }) });
  const b = service(broken);
  await assert.rejects(b.svc.sweep('schedule'), /503/);
  assert.deepEqual([b.db.store.get('imwebAppConfig/sweep').ok, b.db.store.get('imwebAppConfig/sweep').error], [false, '아임웹 응답 503']);
  assert.equal((await b.svc.lastSweep()).error, '아임웹 응답 503');
});
