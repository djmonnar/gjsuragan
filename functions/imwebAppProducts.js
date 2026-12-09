'use strict';

// 1회주문 상품 자동등록(imwebAppApi 의 POST /products/*). docs/imweb-app.md
//
// 식단표 편집기 [🛒 아임웹 상품]에서 날짜를 고르면 그 날 메뉴 이미지로 1회주문 상품을 만든다.
// 규칙은 2026년 9~12월에 손으로 만든 상품 60개를 읽어 맞췄다.
//   - 이름  「12월 4일 금요일 (5일 토요일 배송완료)」. 한 자리 날짜는 월 뒤에 빈칸 하나(「12월 4일」, 「12월10일」)를 넣어
//           이름순으로 놓아도 날짜순이 되게 한다.
//   - 판매기간 보낸 즉시 ~ 상품 날짜 하루 전 낮 12시(한국 시간).
//   - 가격  27,900원. 옵션 「선택주문 세트(3~4인분)」 A 34,900 · B 27,900 · C 41,000 (옵션 가격은 판매가와 같은 「최종 가격」으로 적는다).
//   - 카테고리 1회주문, 재고 관리 안 함, 진열함.
// 판매기간이 끝난 상품은 매일 낮 12시 10분에 판매기간을 끄고 숨긴다(imwebAppSweep). 손으로 하던 정리와 같다.

const CATEGORY_NAME = '1회주문';
const CATEGORY_CODE = 's20260124269967da2a11f';
const PRICE = 27900;
const OPTION_NAME = '선택주문 세트(3~4인분)';
const OPTION_VALUES = Object.freeze([
  Object.freeze({ name: 'A세트-메인+반찬4+국', price: 34900 }),
  Object.freeze({ name: 'B세트-메인+반찬4', price: 27900 }),
  Object.freeze({ name: 'C세트-메인+반찬4+국+샐러드', price: 41000 }),
]);
// 상품 날짜 하루 전 낮 12시(한국 시간)에 판매가 끝난다.
const CLOSE_DAYS_BEFORE = 1;
const CLOSE_HOUR_KST = 12;
const KST_HOURS = 9;
const NAME_MAX = 100;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
// 같은 날짜 상품이 이 기간 안에 만들어져 있으면 또 만들지 않는다(작년 같은 날짜는 상관없다).
const SAME_WINDOW_DAYS = 60;
// 한 번에 다루는 날짜 수, 한 번에 끄는 지난 상품 수
const LIST_MAX = 31;
const SWEEP_MAX = 20;
// 매일 판매기간 끄기(Cloud Scheduler)
const SWEEP_SCHEDULE = '10 12 * * *';
const RECORDS = 'imwebAppProducts';
const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const DAY_MS = 24 * 3600 * 1000;
// 아임웹 요청 수 제한(버킷 25, 초당 2 회복) 때문에 연달아 부를 때 조금씩 쉰다.
const PAUSE_MS = 400;

function fail(status, message, code = '') { return Object.assign(new Error(message), { status, code }); }

// 'YYYY-MM-DD' → { year, month, day }
function ymd(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day, key: `${match[1]}-${match[2]}-${match[3]}`, weekday: date.getUTCDay(), utc: date.getTime() };
}

// 「12월 4일 금요일 (5일 토요일 배송완료)」. 달이 바뀌면 괄호 안에도 달을 쓴다.
function productName(date, arrival) {
  const d = typeof date === 'string' ? ymd(date) : date;
  const a = typeof arrival === 'string' ? ymd(arrival) : arrival;
  if (!d || !a) throw fail(400, '날짜를 읽지 못했습니다.');
  const pad = d.day < 10 ? ' ' : '';
  const arrivalMonth = a.month !== d.month ? `${a.month}월 ` : '';
  return `${d.month}월${pad}${d.day}일 ${WEEKDAYS[d.weekday]} (${arrivalMonth}${a.day}일 ${WEEKDAYS[a.weekday]} 배송완료)`;
}

// 판매 끝: 상품 날짜 하루 전 낮 12시(한국 시간) → ISO(UTC)
function saleEnd(date) {
  const d = typeof date === 'string' ? ymd(date) : date;
  if (!d) throw fail(400, '날짜를 읽지 못했습니다.');
  return new Date(Date.UTC(d.year, d.month - 1, d.day - CLOSE_DAYS_BEFORE, CLOSE_HOUR_KST - KST_HOURS)).toISOString();
}

// 상품 이름의 날짜(월·일). 예전 상품은 「11월.16일」, 「   11월 9일」, 「ㅤ…10월」처럼 적혀 있어 넉넉히 읽는다.
function nameDate(name) {
  const match = /(\d{1,2})\s*월\s*\.?\s*(\d{1,2})\s*일/.exec(String(name || ''));
  if (!match) return null;
  const month = Number(match[1]), day = Number(match[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { month, day } : null;
}

// 같은 날짜 상품: 이름의 월·일이 같고, 그 상품을 만든 때(없으면 판매 끝)가 이 날짜 판매 끝에서 60일 안.
function sameDay(products, date) {
  const d = typeof date === 'string' ? ymd(date) : date;
  const end = Date.parse(saleEnd(d));
  return (products || []).filter(product => {
    const nd = nameDate(product?.name);
    if (!nd || nd.month !== d.month || nd.day !== d.day) return false;
    const at = Date.parse(product.addTime || product.preSaleEndDate || '');
    return !Number.isFinite(at) || Math.abs(at - end) <= SAME_WINDOW_DAYS * DAY_MS;
  });
}

const productView = product => ({ prodNo: Number(product.prodNo), name: String(product.name || '').trim(), status: String(product.prodStatus || ''),
  usePreSale: String(product.usePreSale || ''), salesEnd: String(product.preSaleEndDate || ''), isDisplay: String(product.isDisplay || '') });

// 판매기간이 끝났는데 아직 켜져 있는 1회주문 상품(매일 끈다)
function endedProducts(products, now) {
  return (products || []).filter(product => product?.usePreSale === 'Y' && nameDate(product.name)
    && Number.isFinite(Date.parse(product.preSaleEndDate || '')) && Date.parse(product.preSaleEndDate) <= now)
    .sort((a, b) => Number(a.prodNo) - Number(b.prodNo));
}

// 편집기에서 보낸 한 날짜를 확인한다.
function createInput(body, now) {
  const date = ymd(body?.date);
  const arrival = ymd(body?.arrival);
  if (!date) throw fail(400, '상품 날짜가 올바르지 않습니다.');
  if (!arrival || arrival.utc <= date.utc || arrival.utc - date.utc > 7 * DAY_MS) throw fail(400, '배송 날짜가 올바르지 않습니다. 식단표의 도착일을 확인해 주세요.');
  const name = String(body?.name ?? '').replace(/[\r\n\t]/g, ' ');
  if (!name.trim()) throw fail(400, '상품 이름이 비어 있습니다.');
  if (name.length > NAME_MAX) throw fail(400, `상품 이름은 ${NAME_MAX}자까지입니다.`);
  const end = saleEnd(date);
  if (Date.parse(end) <= now) {
    const close = new Date(Date.parse(end) + KST_HOURS * 3600 * 1000);
    throw fail(400, `주문 마감(${close.getUTCMonth() + 1}/${close.getUTCDate()} 낮 ${CLOSE_HOUR_KST}시)이 지나 만들 수 없습니다.`);
  }
  const image = imageInput(body?.image);
  return { date, arrival, name, status: body?.hidden === false ? 'sale' : 'nosale', salesStart: new Date(now).toISOString(), salesEnd: end, image };
}

// data:image/png;base64,… → { bytes, type, ext }
function imageInput(value) {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  if (!match) throw fail(400, '메뉴 이미지가 없습니다.');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES) throw fail(400, '메뉴 이미지가 너무 큽니다.');
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if ((match[1] === 'image/png' && !png) || (match[1] === 'image/jpeg' && !jpeg)) throw fail(400, '메뉴 이미지 형식이 올바르지 않습니다.');
  return { bytes, type: match[1], ext: png ? 'png' : 'jpg' };
}

// 중첩 값을 아임웹 multipart 의 bracket notation 으로 편다: a[b][0][c]=…
function flatten(value, prefix = '', out = []) {
  if (value === undefined || value === null) return out;
  if (Array.isArray(value)) { value.forEach((item, index) => flatten(item, `${prefix}[${index}]`, out)); return out; }
  if (typeof value === 'object') { Object.entries(value).forEach(([key, item]) => flatten(item, prefix ? `${prefix}[${key}]` : key, out)); return out; }
  out.push([prefix, String(value)]);
  return out;
}

// 할인·적립금 설정은 가장 최근 1회주문 상품을 따른다(없으면 아임웹 기본값과 같은 Y).
function discountFrom(template) {
  const options = template?.discountOptions && typeof template.discountOptions === 'object' ? template.discountOptions : {};
  const yn = (value, fallback) => (value === 'Y' || value === 'N' ? value : fallback);
  const coupon = yn(options.coupon, yn(template?.useApplyCoupon, 'Y'));
  const discount = { coupon, point: yn(options.point, coupon), shoppingGroup: yn(options.shopping_group_dc ?? options.shoppingGroup, 'Y'), givePointType: 'common', period: 'N' };
  if (template?.givePointType === 'individual' && ['percent', 'price'].includes(template.givePointValueType) && Number.isFinite(Number(template.givePointValue))) {
    discount.givePointType = 'individual';
    discount.pointCriteria = { givePointValueType: template.givePointValueType, givePointValue: Number(template.givePointValue) };
  }
  return discount;
}

// 상품정보제공고시: 최근 상품에 빈칸 없이 적혀 있을 때만 그대로 옮긴다(하나라도 비면 아임웹이 거절할 수 있다).
function noticeFrom(template) {
  const type = String(template?.productInfoNoticeType || '');
  const notice = template?.productInfoNotice;
  if (!type || !notice || typeof notice !== 'object' || Array.isArray(notice)) return null;
  const values = Object.values(notice);
  if (!values.length || values.some(value => typeof value !== 'string' || !value.trim())) return null;
  return { type, notice };
}

// POST /products 본문(필드 목록). 이미지는 따로 붙인다.
function createFields({ unitCode, categoryCode, item, template }) {
  const notice = noticeFrom(template);
  return flatten({
    productBaseInfo: {
      status: item.status, productType: 'normal', useSalesPeriod: 'Y', salesStartDate: item.salesStart, salesEndDate: item.salesEnd,
      unitShopProductInfo: [{ unitCode, productName: item.name }], isUseStock: 'N',
      ...(notice ? { productInfoNoticeType: notice.type, productInfoNotice: notice.notice } : {}),
    },
    productClassificationInfo: { categories: [categoryCode] },
    productPriceInfo: [{ unitCode, price: PRICE, originalPrice: 0 }],
    productDiscountInfo: [{ unitCode, ...discountFrom(template) }],
    productExhibitionInfo: [{ unitCode, isDisplay: 'Y' }],
    productOptionInfo: { optionMixType: 'SINGLE', optionList: [{ type: 'default', isRequire: 'Y',
      optionData: [{ unitCode, name: OPTION_NAME, valueList: OPTION_VALUES.map(option => ({ valueName: option.name })) }] }] },
  });
}

// 옵션 상세 목록 → 값별 목표 가격. 이름이 하나라도 안 맞으면 멈춘다.
function optionPlan(details) {
  const list = Array.isArray(details?.list) ? details.list : Array.isArray(details) ? details : [];
  const plan = OPTION_VALUES.map(option => {
    const found = list.find(detail => (detail?.optionDetailInfoList || []).some(info => info?.optionValue?.optionValueName === option.name));
    return { name: option.name, target: option.price, code: found ? String(found.optionDetailCode || '') : '', price: found ? Number(found.price) : NaN };
  });
  const missing = plan.filter(row => !row.code).map(row => row.name);
  if (missing.length) throw fail(502, `옵션을 찾지 못했습니다: ${missing.join(', ')}`);
  return plan;
}

const pauseFor = ms => new Promise(resolve => setTimeout(resolve, ms));

function createProductService({ app, db, now = () => Date.now(), timestamp, pause = pauseFor, logError = () => {} }) {
  const records = () => db.collection(RECORDS);
  let categoryCache = { at: 0, code: '' };
  let templateCache = { at: 0, value: null };
  const CACHE_MS = 10 * 60 * 1000;
  const list = data => (Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : []);

  async function context() {
    const { siteCode, token } = await app.accessToken();
    const status = await app.status();
    const unitCode = String((status.units || [])[0]?.unitCode || '');
    if (!unitCode) throw fail(409, '아임웹 유닛 코드가 없습니다. [앱 테스트]로 다시 연결해 주세요.');
    return { siteCode, token, unitCode, categoryCode: await category(token, unitCode) };
  }
  // 1회주문 카테고리 코드. 이름으로 찾고, 못 찾으면 지금 쓰는 코드.
  async function category(token, unitCode) {
    if (categoryCache.code && now() - categoryCache.at < CACHE_MS) return categoryCache.code;
    let code = CATEGORY_CODE;
    try {
      const tree = list(await app.call(`/products/shop-categories?${new URLSearchParams({ unitCode })}`, { token }));
      const walk = nodes => nodes.flatMap(node => [node, ...walk(Array.isArray(node?.children) ? node.children : [])]);
      code = String(walk(tree).find(node => String(node?.name || '').trim() === CATEGORY_NAME)?.categoryCode || CATEGORY_CODE);
    } catch (err) { logError('Imweb categories failed', { message: String(err?.message || '').slice(0, 200) }); }
    categoryCache = { at: now(), code };
    return code;
  }
  // 1회주문 상품 최근 100개(새 상품부터)
  async function recent(ctx, extra = {}) {
    const query = new URLSearchParams({ page: '1', limit: '100', unitCode: ctx.unitCode, categoryCode: ctx.categoryCode, ...extra });
    return list(await app.call(`/products?${query}`, { token: ctx.token })).filter(product => product && product.prodNo);
  }
  // 할인·적립금·고시 설정을 따라 할 최근 상품 상세
  async function template(ctx, products) {
    if (templateCache.value && now() - templateCache.at < CACHE_MS) return templateCache.value;
    const latest = [...products].sort((a, b) => Number(b.prodNo) - Number(a.prodNo))[0];
    let value = null;
    if (latest) {
      try { value = await app.call(`/products/${Number(latest.prodNo)}?${new URLSearchParams({ unitCode: ctx.unitCode })}`, { token: ctx.token }); } catch (err) {
        logError('Imweb template product failed', { message: String(err?.message || '').slice(0, 200) });
      }
    }
    templateCache = { at: now(), value };
    return value;
  }

  // 편집기가 고른 날짜들: 이름 제안, 판매 끝, 이미 있는 상품, 지금 끌 지난 상품.
  async function preview(body) {
    const items = Array.isArray(body?.items) ? body.items.slice(0, LIST_MAX) : [];
    const ctx = await context();
    const products = await recent(ctx);
    const at = now();
    return {
      items: items.map(raw => {
        const date = ymd(raw?.date), arrival = ymd(raw?.arrival);
        if (!date || !arrival) return { date: String(raw?.date || ''), error: '날짜를 읽지 못했습니다.' };
        const end = saleEnd(date);
        return { date: date.key, arrival: arrival.key, name: productName(date, arrival), salesEnd: end, closed: Date.parse(end) <= at,
          existing: sameDay(products, date).map(productView) };
      }),
      ended: endedProducts(products, at).map(productView),
      price: PRICE, options: OPTION_VALUES.map(option => ({ ...option })), category: ctx.categoryCode,
    };
  }

  // 한 날짜 상품 만들기. 같은 날짜 상품이 있으면 만들지 않는다.
  async function create(body, actor = '') {
    const item = createInput(body, now());
    const ctx = await context();
    const lockRef = records().doc(item.date.key);
    const lock = await lockRef.get();
    if (lock.exists && lock.get('state') === 'creating' && now() - Number(lock.get('startedAt') || 0) < 3 * 60 * 1000) {
      throw fail(409, '이 날짜 상품을 만드는 중입니다. 잠시 뒤 목록을 다시 열어 확인해 주세요.');
    }
    const products = await recent(ctx);
    const same = sameDay(products, item.date);
    if (same.length) return { ok: true, skipped: true, date: item.date.key, existing: same.map(productView) };
    await lockRef.set({ state: 'creating', date: item.date.key, name: item.name, startedAt: now(), by: String(actor || ''), updatedAt: timestamp() });
    try {
      const base = await template(ctx, products);
      const form = new FormData();
      // 옵션 가격을 넣고 확인하기 전에는 늘 숨김으로 만든다(가격이 빈 채로 팔리지 않게). 판매중으로 올리라 했으면 확인 뒤에 바꾼다.
      for (const [key, value] of createFields({ unitCode: ctx.unitCode, categoryCode: ctx.categoryCode, item: { ...item, status: 'nosale' }, template: base })) form.append(key, value);
      form.append('productImages', new Blob([item.image.bytes], { type: item.image.type }), `menu-${item.date.key}.${item.image.ext}`);
      const made = await app.call('/products', { method: 'POST', token: ctx.token, multipart: form });
      const prodNo = Number(made?.prodNo);
      if (!Number.isInteger(prodNo) || prodNo <= 0) throw fail(502, '아임웹이 상품 번호를 주지 않았습니다.');
      const warnings = [];
      if (Array.isArray(made?.failUploadImages) && made.failUploadImages.length) warnings.push('이미지가 올라가지 않았습니다. 아임웹에서 이미지를 넣어 주세요.');
      await lockRef.set({ state: 'created', prodNo, prodCode: String(made?.prodCode || ''), status: 'nosale', salesStart: item.salesStart, salesEnd: item.salesEnd,
        createdAt: timestamp(), updatedAt: timestamp() }, { merge: true });
      const prices = await setOptionPrices(ctx, prodNo);
      let status = 'nosale';
      if (!prices.ok) {
        warnings.push('옵션 가격이 맞지 않아 숨겨 두었습니다. 아임웹에서 옵션 가격을 확인해 주세요.');
      } else if (item.status === 'sale') {
        await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token: ctx.token, json: { status: 'sale' } });
        status = 'sale';
      }
      await lockRef.set({ status, prices: prices.rows, pricesOk: prices.ok, warnings, updatedAt: timestamp() }, { merge: true });
      return { ok: true, date: item.date.key, prodNo, prodCode: String(made?.prodCode || ''), name: item.name, status, salesEnd: item.salesEnd, prices: prices.rows, warnings };
    } catch (err) {
      const created = (await lockRef.get()).get('state') === 'created';
      if (!created) await lockRef.delete();
      throw err;
    }
  }

  // 옵션은 이름만 만들어지므로 가격을 따로 넣고 다시 읽어 맞는지 본다.
  // 옵션 가격은 「최종 가격」(B = 판매가)으로 적는다. 사이트가 차액 방식이면 다시 읽은 값이 판매가만큼 크게 나오므로 차액으로 고쳐 넣는다.
  async function setOptionPrices(ctx, prodNo) {
    const path = `/products/${prodNo}/option-details`;
    const read = async () => optionPlan(await app.call(`${path}?${new URLSearchParams({ page: '1', limit: '50', unitCode: ctx.unitCode })}`, { token: ctx.token }));
    const write = async (rows, price) => {
      for (const row of rows) {
        await pause(PAUSE_MS);
        await app.call(`${path}/${encodeURIComponent(row.code)}`, { method: 'PATCH', token: ctx.token, json: { unitCode: ctx.unitCode, price: price(row) } });
      }
    };
    await pause(PAUSE_MS);
    let rows = await read();
    await write(rows, row => row.target);
    rows = await read();
    if (rows.every(row => row.price === row.target + PRICE) && rows.some(row => row.target !== 0)) {
      await write(rows, row => row.target - PRICE);
      rows = await read();
    }
    const view = rows.map(row => ({ name: row.name, price: row.price, target: row.target }));
    return { ok: rows.every(row => row.price === row.target), rows: view };
  }

  // 이 기능으로 만든 상품만 판매중·숨김을 바꾼다.
  async function setStatus(body) {
    const prodNo = Number(body?.prodNo);
    const status = String(body?.status || '');
    if (!Number.isInteger(prodNo) || prodNo <= 0) throw fail(400, '상품 번호가 올바르지 않습니다.');
    if (!['sale', 'nosale'].includes(status)) throw fail(400, '판매중 또는 숨김만 고를 수 있습니다.');
    const date = ymd(body?.date);
    const record = date ? await records().doc(date.key).get() : null;
    if (!record?.exists || Number(record.get('prodNo')) !== prodNo) throw fail(403, '이 화면에서 만든 상품만 바꿀 수 있습니다. 다른 상품은 아임웹에서 바꿔 주세요.');
    if (status === 'sale' && record.get('pricesOk') !== true) throw fail(409, '옵션 가격이 확인되지 않은 상품입니다. 아임웹에서 확인한 뒤 판매해 주세요.');
    const { token } = await app.accessToken();
    await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token, json: { status } });
    await records().doc(date.key).set({ status, updatedAt: timestamp() }, { merge: true });
    return { ok: true, prodNo, status };
  }

  // 판매기간이 끝난 1회주문 상품: 판매기간을 끄고 숨긴다. 한 번에 20개까지.
  async function sweep() {
    const ctx = await context();
    const targets = endedProducts(await recent(ctx, { usePreSale: 'Y' }), now()).slice(0, SWEEP_MAX);
    const done = [], failed = [];
    for (const product of targets) {
      const prodNo = Number(product.prodNo);
      try {
        await pause(PAUSE_MS);
        const form = new FormData();
        form.append('unitCode', ctx.unitCode);
        form.append('useSalesPeriod', 'N');
        await app.call(`/products/${prodNo}`, { method: 'PATCH', token: ctx.token, multipart: form });
        if (product.prodStatus !== 'nosale') {
          await pause(PAUSE_MS);
          await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token: ctx.token, json: { status: 'nosale' } });
        }
        done.push(productView(product));
      } catch (err) {
        failed.push({ ...productView(product), error: String(err?.message || '').slice(0, 200) });
        logError('Imweb sweep failed', { prodNo, message: String(err?.message || '').slice(0, 200) });
      }
    }
    return { ok: failed.length === 0, done, failed };
  }

  return { preview, create, setStatus, sweep };
}

module.exports = { CATEGORY_NAME, CATEGORY_CODE, PRICE, OPTION_NAME, OPTION_VALUES, CLOSE_DAYS_BEFORE, CLOSE_HOUR_KST, NAME_MAX, IMAGE_MAX_BYTES,
  SAME_WINDOW_DAYS, LIST_MAX, SWEEP_MAX, SWEEP_SCHEDULE, RECORDS, ymd, productName, saleEnd, nameDate, sameDay, endedProducts, createInput, imageInput,
  flatten, discountFrom, noticeFrom, createFields, optionPlan, createProductService };
