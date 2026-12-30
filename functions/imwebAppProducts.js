'use strict';

// 1회주문 상품 자동등록(imwebAppApi 의 POST /products/*). docs/imweb-app.md
//
// 식단표 편집기 [🛒 아임웹 상품]에서 날짜를 고르면 그 날 메뉴 이미지로 1회주문 상품을 만든다.
// 규칙은 2026년 9~12월에 손으로 만든 상품 60개를 읽어 맞췄다.
//   - 이름  「12월 4일 금요일 (5일 토요일 배송완료)」. 한 자리 날짜는 월 뒤에 빈칸 하나(「12월 4일」, 「12월10일」)를 넣어
//           이름순으로 놓아도 날짜순이 되게 한다.
//   - 판매기간 보낸 즉시 ~ 상품 날짜 하루 전 낮 12시(한국 시간). 마감이 지난 날짜도 올릴 수 있다: 판매기간이 이미 끝난 채로
//           만들어져 보이기만 하고 주문은 받지 않는다(쇼핑몰이 비어 보이지 않게).
//   - 가격  27,900원. 옵션 「선택주문 세트(3~4인분)」 A 34,900 · B 27,900 · C 41,000 (옵션 가격은 판매가와 같은 「최종 가격」으로 적는다).
//   - 카테고리 1회주문, 재고 관리 안 함, 진열함.
// 휴무 안내: 식단표에 휴무 카드가 그려지는 날(12/25 성탄절 등)은 「12월25일 금요일 성탄절 휴무」 상품을 휴무 그림으로 올릴 수 있다.
// 옵션 없이 만들고, 보일 때도 「품절」이라 주문이 들어오지 않는다(판매중으로는 못 바꾼다). 판매기간·숨김은 다른 상품과 같다.
//
// 판매가 끝난 상품은 1주일 동안 그대로 보이게 두고(주문은 판매기간이 끝나 안 받는다), 그 뒤 매일 낮 12시 10분에 숨기고
// 판매기간을 끈다(imwebAppSweep). 쇼핑몰에 보이는 상품이 하나도 없으면 손님이 문 닫은 줄 안다.
//
// 이름순 맞추기: 쇼핑몰은 1회주문 상품을 이름순(글자 코드 순)으로 보인다. 「10월」은 「9월」보다 앞에 오므로, 아직 팔고 있는
// 상품보다 날짜가 늦은데 이름이 앞에 오면 이름 앞에 순서용 빈 글자(U+3164)를 붙여 뒤로 보낸다. 손으로 하던 방법과 같다.
// 날짜는 이름에서 「M월 D일」을 찾아 읽으므로(주문 연동 imwebParser·같은 날짜 막기·매일 정리) 앞 글자는 날짜 읽기에 영향이 없다.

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
// 판매가 끝나고 이만큼 지나야 숨긴다. 그동안은 「판매기간 끝」으로 보이기만 한다.
const HIDE_AFTER_DAYS = 7;
const KST_HOURS = 9;
const NAME_MAX = 100;
// 휴무 이름(「성탄절」, 「여름휴가」) 길이
const HOLIDAY_LABEL_MAX = 20;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
// 같은 날짜 상품이 이 기간 안에 만들어져 있으면 또 만들지 않는다(작년 같은 날짜는 상관없다).
const SAME_WINDOW_DAYS = 60;
// 한 번에 다루는 날짜 수, 한 번에 끄는 지난 상품 수
const LIST_MAX = 31;
const SWEEP_MAX = 20;
// 매일 정리 때 옵션 가격을 다시 볼 상품 수, 그중 다시 넣을 수(넘으면 숨긴다. 정리 함수는 120초 안에 끝나야 한다)
const PRICE_CHECK_MAX = 31;
const PRICE_FIX_MAX = 5;
// 매일 판매기간 끄기(Cloud Scheduler)
const SWEEP_SCHEDULE = '10 12 * * *';
const RECORDS = 'imwebAppProducts';
const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const DAY_MS = 24 * 3600 * 1000;
// 아임웹 요청 수 제한(버킷 25, 초당 2 회복) 때문에 연달아 부를 때 조금씩 쉰다.
const PAUSE_MS = 400;
// 옵션 가격이 다시 읽어 안 맞으면 이만큼 기다렸다가 한 번 더 넣는다(2026-12-30 넣은 값이 안 남은 일)
const RETRY_PAUSE_MS = 3000;
// 이름순 맞추기용 빈 글자(손으로 하던 것과 같은 HANGUL FILLER). 9월 → 10월마다 하나씩 늘 수 있어 5개까지 둔다.
// 팔고 있는 상품이 하나도 없는 틈이 생기면 다시 0개부터 시작한다.
const ORDER_PREFIX = '\u3164';
const ORDER_PREFIX_MAX = 5;
// 주문 연동(imwebParser)은 상품 이름에 연도가 없어 주문한 달 기준으로 연도를 정한다(12월 주문의 1월 상품만 다음 해로 본다).
// 그래서 다음 달 상품까지만 만든다. 11월에 1월 상품을 올리면 주문 날짜가 한 해 앞으로 잡힌다.
const AHEAD_MONTHS_MAX = 1;
// 올릴 때의 식단 글자(나중에 식단이 바뀌었는지 보려고)
const MENU_TEXT_MAX = 3000;
// 매일 정리 결과(imwebAppConfig/sweep)
const CONFIG = 'imwebAppConfig';
const SWEEP_DOC = 'sweep';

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

// 휴무 안내 상품 이름: 「12월25일 금요일 성탄절 휴무」. 날짜 쓰는 법은 productName 과 같아 이름순·날짜 읽기가 그대로 맞다.
function holidayName(date, label) {
  const d = typeof date === 'string' ? ymd(date) : date;
  if (!d) throw fail(400, '날짜를 읽지 못했습니다.');
  const pad = d.day < 10 ? ' ' : '';
  // 「임시 휴무」처럼 이미 「휴무」로 끝나면 한 번만
  return `${d.month}월${pad}${d.day}일 ${WEEKDAYS[d.weekday]} ${/휴무$/.test(label) ? label : `${label} 휴무`}`;
}

// 편집기가 보낸 휴무 이름. 없으면 ''(보통 상품)
function holidayInput(value) {
  if (value === undefined || value === null || value === '' || value === false) return '';
  const label = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) return '';
  if (label.length > HOLIDAY_LABEL_MAX) throw fail(400, `휴무 이름은 ${HOLIDAY_LABEL_MAX}자까지입니다.`);
  return label;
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

// 판매가 끝나고 1주일(HIDE_AFTER_DAYS)이 지났는데 아직 켜져 있는 1회주문 상품(매일 숨긴다)
function hideAt(salesEnd) { return Date.parse(salesEnd || '') + HIDE_AFTER_DAYS * DAY_MS; }
function endedProducts(products, now) {
  return (products || []).filter(product => product?.usePreSale === 'Y' && nameDate(product.name)
    && Number.isFinite(hideAt(product.preSaleEndDate)) && hideAt(product.preSaleEndDate) <= now)
    .sort((a, b) => Number(a.prodNo) - Number(b.prodNo));
}

// 판매기간으로 상품 날짜를 거꾸로 읽는다(판매 끝 = 상품 날짜 하루 전 낮 12시). 판매기간을 안 쓰면 null.
function productDate(product) {
  if (product?.usePreSale !== 'Y') return null;
  const end = Date.parse(product.preSaleEndDate || '');
  if (!Number.isFinite(end)) return null;
  const kst = new Date(end + KST_HOURS * 3600 * 1000 + CLOSE_DAYS_BEFORE * DAY_MS);
  return kst.toISOString().slice(0, 10);
}

// 쇼핑몰에 아직 보이는 1회주문 상품(팔고 있거나, 판매가 끝나고 1주일이 안 된 것): 이름순을 맞출 때 같이 본다.
function activeProducts(products, now) {
  return (products || []).filter(product => nameDate(product?.name) && productDate(product) && hideAt(product.preSaleEndDate) > now)
    .map(product => ({ prodNo: Number(product.prodNo), date: productDate(product), name: String(product.name) }));
}

// 이름 앞에 빈 글자를 몇 개 붙여야 이름순 = 날짜순이 되는지. others: [{ date, name }] (지금 팔고 있는 상품, 같이 올릴 앞 날짜)
// 날짜가 앞선 상품보다 뒤에, 늦은 상품보다 앞에 와야 한다. 둘 다 맞출 수 없으면 앞선 상품보다 뒤에 오는 쪽을 고르고 conflict 로 알린다.
function orderedName(baseName, date, others) {
  const key = typeof date === 'string' ? date : date.key;
  const before = (others || []).filter(other => other.date < key);
  const after = (others || []).filter(other => other.date > key);
  let fallback = null;
  for (let count = 0; count <= ORDER_PREFIX_MAX; count++) {
    const name = ORDER_PREFIX.repeat(count) + baseName;
    const afterBefore = before.every(other => other.name < name);
    if (afterBefore && after.every(other => other.name > name)) return { name, prefix: count, conflict: false };
    if (afterBefore && !fallback) fallback = { name, prefix: count, conflict: true };
  }
  return fallback || { name: baseName, prefix: 0, conflict: true };
}

// 날짜순으로 놓았을 때 이름이 거꾸로 가는 자리(편집기 노란 안내, 테스트)
function orderFlips(rows) {
  const sorted = [...(rows || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const flips = [];
  for (let i = 1; i < sorted.length; i++) if (sorted[i].date !== sorted[i - 1].date && !(sorted[i - 1].name < sorted[i].name)) flips.push([sorted[i - 1], sorted[i]]);
  return flips;
}

// 지금(한국 시간) 달보다 몇 달 뒤 상품인지
function monthsAhead(date, now) {
  const d = typeof date === 'string' ? ymd(date) : date;
  const kst = new Date(now + KST_HOURS * 3600 * 1000);
  return (d.year * 12 + d.month) - (kst.getUTCFullYear() * 12 + kst.getUTCMonth() + 1);
}

function menuTextInput(value) {
  const text = typeof value === 'string' ? value : '';
  return text.length <= MENU_TEXT_MAX ? text : '';
}

// 편집기에서 보낸 한 날짜를 확인한다.
function createInput(body, now) {
  const date = ymd(body?.date);
  const holiday = holidayInput(body?.holiday);
  const arrival = holiday ? null : ymd(body?.arrival);
  if (!date) throw fail(400, '상품 날짜가 올바르지 않습니다.');
  if (!holiday && (!arrival || arrival.utc <= date.utc || arrival.utc - date.utc > 7 * DAY_MS)) throw fail(400, '배송 날짜가 올바르지 않습니다. 식단표의 도착일을 확인해 주세요.');
  const name = String(body?.name ?? '').replace(/[\r\n\t]/g, ' ');
  if (!name.trim()) throw fail(400, '상품 이름이 비어 있습니다.');
  if (name.length > NAME_MAX) throw fail(400, `상품 이름은 ${NAME_MAX}자까지입니다.`);
  const end = saleEnd(date);
  if (hideAt(end) <= now) throw fail(400, '판매가 끝난 지 1주일이 지난 날짜라 올려도 바로 숨겨집니다.');
  if (monthsAhead(date, now) > AHEAD_MONTHS_MAX) throw fail(400, '다음 달 상품까지만 올릴 수 있습니다. 더 앞선 달은 주문 연동이 연도를 잘못 읽습니다.');
  const image = imageInput(body?.image);
  // 주문 마감이 지났으면 판매기간이 이미 끝난 채로 만든다(마감 하루 전 ~ 마감). 보이기만 하고 주문은 안 받는다.
  const closed = Date.parse(end) <= now;
  const salesStart = new Date(closed ? Date.parse(end) - DAY_MS : now).toISOString();
  // 휴무 안내는 보이게 올려도 「품절」(주문 안 받음)
  const shown = holiday ? 'soldout' : 'sale';
  return { date, arrival, name, holiday, status: body?.hidden === false ? shown : 'nosale', salesStart, salesEnd: end, closed: !holiday && closed, image,
    menuText: menuTextInput(body?.menu) };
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
    // 휴무 안내는 옵션 없이(고를 세트가 없다)
    ...(item.holiday ? {} : { productOptionInfo: { optionMixType: 'SINGLE', optionList: [{ type: 'default', isRequire: 'Y',
      optionData: [{ unitCode, name: OPTION_NAME, valueList: OPTION_VALUES.map(option => ({ valueName: option.name })) }] }] } }),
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
  const records_ = () => db.collection(RECORDS);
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

  // 매일 정리 결과(편집기 창에 보인다)
  async function lastSweep() {
    const snapshot = await db.collection(CONFIG).doc(SWEEP_DOC).get();
    if (!snapshot.exists) return null;
    const data = snapshot.data();
    const prices = data.prices && typeof data.prices === 'object' ? data.prices : null;
    return { at: new Date(Number(data.at) || 0).toISOString(), by: String(data.by || ''), ok: data.ok === true, error: String(data.error || ''),
      done: (data.done || []).map(product => ({ prodNo: product.prodNo, name: product.name })), failed: (data.failed || []).map(product => ({ prodNo: product.prodNo, name: product.name, error: product.error })),
      prices: prices ? { checked: Number(prices.checked) || 0, fixed: (prices.fixed || []).map(product => ({ prodNo: product.prodNo, name: product.name })),
        failed: (prices.failed || []).map(product => ({ prodNo: product.prodNo, name: product.name, error: product.error })) } : null };
  }

  // 편집기가 고른 날짜들: 이름 제안(이름순 맞춤 포함), 판매 끝, 이미 있는 상품(이 화면에서 만든 것인지), 지금 끌 지난 상품, 마지막 정리.
  async function preview(body) {
    const raws = Array.isArray(body?.items) ? body.items.slice(0, LIST_MAX) : [];
    const ctx = await context();
    const products = await recent(ctx);
    const at = now();
    const active = activeProducts(products, at);
    const parsed = raws.map(raw => {
      let holiday = '';
      try { holiday = holidayInput(raw?.holiday); } catch (_) { holiday = ''; }
      return { raw, holiday, date: ymd(raw?.date), arrival: holiday ? null : ymd(raw?.arrival) };
    });
    const records = new Map(await Promise.all(parsed.filter(row => row.date).map(async row => [row.date.key, await records_().doc(row.date.key).get()])));
    // 앞 날짜부터 이름을 정한다. 같이 올릴 앞 날짜의 이름도 「팔고 있는 상품」처럼 본다.
    const planned = [];
    const items = parsed.sort((a, b) => String(a.date?.key || '').localeCompare(String(b.date?.key || ''))).map(({ raw, holiday, date, arrival }) => {
      if (!date || (!holiday && !arrival)) return { date: String(raw?.date || ''), error: '날짜를 읽지 못했습니다.' };
      const end = saleEnd(date);
      const record = records.get(date.key);
      const existing = sameDay(products, date).map(product => {
        const view = productView(product);
        const own = record?.exists && Number(record.get('prodNo')) === view.prodNo;
        return own ? { ...view, own: true, pricesOk: record.get('pricesOk') === true, menuText: String(record.get('menuText') || ''), holiday: String(record.get('holiday') || '') } : view;
      });
      // 휴무 안내는 주문을 받지 않으므로 「마감 지남」이 없다
      const closed = !holiday && Date.parse(end) <= at;
      const tooEarly = monthsAhead(date, at) > AHEAD_MONTHS_MAX;
      let name = holiday ? holidayName(date, holiday) : productName(date, arrival), prefix = 0, conflict = false;
      if (!tooEarly && !existing.length) {
        ({ name, prefix, conflict } = orderedName(name, date, [...active.filter(other => other.date !== date.key), ...planned]));
        planned.push({ date: date.key, name });
      }
      return { date: date.key, arrival: arrival ? arrival.key : '', holiday, name, prefix, conflict, salesEnd: end, closed, tooEarly, existing };
    });
    return {
      items, active: active.map(({ date, name }) => ({ date, name })),
      ended: endedProducts(products, at).map(productView), lastSweep: await lastSweep(),
      price: PRICE, options: OPTION_VALUES.map(option => ({ ...option })), category: ctx.categoryCode,
    };
  }

  // 한 날짜 상품 만들기. 같은 날짜 상품이 있으면 만들지 않는다.
  async function create(body, actor = '') {
    const item = createInput(body, now());
    const ctx = await context();
    const lockRef = records_().doc(item.date.key);
    const lock = await lockRef.get();
    if (lock.exists && lock.get('state') === 'creating' && now() - Number(lock.get('startedAt') || 0) < 3 * 60 * 1000) {
      throw fail(409, '이 날짜 상품을 만드는 중입니다. 잠시 뒤 목록을 다시 열어 확인해 주세요.');
    }
    const products = await recent(ctx);
    const same = sameDay(products, item.date);
    if (same.length) return { ok: true, skipped: true, date: item.date.key, existing: same.map(productView) };
    await lockRef.set({ state: 'creating', date: item.date.key, name: item.name, holiday: item.holiday, startedAt: now(), by: String(actor || ''), menuText: item.menuText,
      updatedAt: timestamp() });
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
      // 휴무 안내는 옵션이 없어 가격을 넣지 않는다. 보이게 하면 「품절」.
      const prices = item.holiday ? { ok: true, rows: [] } : await setOptionPrices(ctx, prodNo);
      let status = 'nosale';
      if (!prices.ok) {
        warnings.push('옵션 가격이 맞지 않아 숨겨 두었습니다. 아임웹에서 옵션 가격을 확인해 주세요.');
      } else if (item.status !== 'nosale') {
        await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token: ctx.token, json: { status: item.status } });
        status = item.status;
      }
      await lockRef.set({ status, prices: prices.rows, pricesOk: prices.ok, optionMode: prices.mode || '', optionReadAs: prices.readAs || '', warnings, updatedAt: timestamp() },
        { merge: true });
      return { ok: true, date: item.date.key, prodNo, prodCode: String(made?.prodCode || ''), name: item.name, status, salesEnd: item.salesEnd, closed: item.closed,
        holiday: item.holiday, prices: prices.rows, warnings };
    } catch (err) {
      const created = (await lockRef.get()).get('state') === 'created';
      if (!created) await lockRef.delete();
      throw err;
    }
  }

  // 옵션은 이름만 만들어지므로 가격을 따로 넣고 다시 읽어 맞는지 본다.
  // 옵션 가격은 「최종 가격」(B = 판매가)으로 적는다. 사이트가 차액 방식이면 다시 읽은 값이 판매가만큼 크게 나오므로 차액으로 고쳐 넣는다.
  // 사이트의 옵션 가격 방식(유닛 설정 useRelativeOptionPrice). relative: 판매가에 더할 차액, absolute: 손님이 내는 금액, '': 못 읽음.
  // 2026-12-28 A·B·C 세트가 같은 가격으로 보인 일: 이 설정을 읽지 않고 다시 읽은 값으로 짐작했다.
  let modeCache = { at: 0, unitCode: '', mode: '' };
  async function optionMode(ctx) {
    if (modeCache.unitCode === ctx.unitCode && modeCache.mode && now() - modeCache.at < CACHE_MS) return modeCache.mode;
    let mode = '';
    try {
      const unit = await app.call(`/site-info/unit/${encodeURIComponent(ctx.unitCode)}`, { token: ctx.token });
      const flag = String(unit?.useRelativeOptionPrice || '').toUpperCase();
      mode = flag === 'Y' ? 'relative' : flag === 'N' ? 'absolute' : '';
    } catch (err) { logError('Imweb unit info failed', { message: String(err?.message || '').slice(0, 200) }); }
    modeCache = { at: now(), unitCode: ctx.unitCode, mode };
    return mode;
  }
  // 다시 읽은 옵션 값 → 손님이 내는 금액. 차액 방식에서 아임웹이 차액(7,000)을 돌려주는지 최종 금액(34,900)을 돌려주는지
  // 문서에 없어, 세 값이 모두 한쪽으로 맞을 때만 그쪽으로 읽는다.
  function finalPrices(rows, mode) {
    if (mode === 'relative') {
      if (rows.every(row => row.price === row.target - PRICE)) return { readAs: 'diff', finals: rows.map(row => row.price + PRICE) };
      return { readAs: 'final', finals: rows.map(row => row.price) };
    }
    return { readAs: 'final', finals: rows.map(row => row.price) };
  }
  // 옵션 상세 → 세트별 목표 가격과 지금 값
  async function readPlan(ctx, prodNo) {
    return optionPlan(await app.call(`/products/${prodNo}/option-details?${new URLSearchParams({ page: '1', limit: '50', unitCode: ctx.unitCode })}`, { token: ctx.token }));
  }
  // log: 넣은 값과 아임웹의 답(편집기에 보여 무엇이 안 되는지 본다)
  async function setOptionPrices(ctx, prodNo) {
    const path = `/products/${prodNo}/option-details`;
    const log = [];
    const read = () => readPlan(ctx, prodNo);
    const write = async (rows, price) => {
      for (const row of rows) {
        await pause(PAUSE_MS);
        const answer = await app.call(`${path}/${encodeURIComponent(row.code)}`, { method: 'PATCH', token: ctx.token, json: { unitCode: ctx.unitCode, price: price(row) } });
        let text = '';
        try { text = JSON.stringify(answer ?? null); } catch (_) { text = String(answer); }
        log.push({ name: row.name, before: row.price, wrote: price(row), answer: String(text).slice(0, 160) });
      }
    };
    const mode = await optionMode(ctx);
    const wanted = row => (mode === 'relative' ? row.target - PRICE : row.target);
    const matches = rows => { const { finals } = finalPrices(rows, mode); return rows.every((row, i) => finals[i] === row.target); };
    await pause(PAUSE_MS);
    let rows = await read();
    if (mode) {
      // 차액 방식이면 판매가에서 뺀 값(A 7,000 · B 0 · C 13,100), 아니면 손님이 내는 금액 그대로
      await write(rows, wanted);
      rows = await read();
      if (!matches(rows)) {
        // 안 남았으면 잠깐 기다렸다가 다시 읽고, 그래도 아니면 한 번 더 넣는다
        await pause(RETRY_PAUSE_MS);
        rows = await read();
        if (!matches(rows)) {
          await write(rows, wanted);
          rows = await read();
        }
      }
    } else {
      // 설정을 못 읽으면 예전처럼: 최종 금액으로 넣고, 다시 읽은 값이 판매가만큼 크면 차액 방식으로 보고 고쳐 넣는다
      await write(rows, row => row.target);
      rows = await read();
      if (rows.every(row => row.price === row.target + PRICE) && rows.some(row => row.target !== 0)) {
        await write(rows, row => row.target - PRICE);
        rows = await read();
      }
    }
    const { readAs, finals } = finalPrices(rows, mode);
    const view = rows.map((row, i) => ({ name: row.name, price: row.price, final: finals[i], target: row.target }));
    return { ok: rows.every((row, i) => finals[i] === row.target), rows: view, mode, readAs, log };
  }

  // [옵션 가격 다시 넣기]: 이 화면에서 만든 상품의 옵션 가격을 다시 넣고 다시 읽는다. 맞으면 [판매 시작]이 열린다.
  async function reprice(body) {
    const date = ymd(body?.date);
    const prodNo = Number(body?.prodNo);
    if (!date || !Number.isInteger(prodNo) || prodNo <= 0) throw fail(400, '상품 번호가 올바르지 않습니다.');
    const record = await records_().doc(date.key).get();
    if (!record.exists || Number(record.get('prodNo')) !== prodNo) throw fail(403, '이 화면에서 만든 상품만 다시 넣을 수 있습니다. 다른 상품은 아임웹에서 고쳐 주세요.');
    if (record.get('holiday')) throw fail(400, '휴무 안내 상품은 옵션이 없습니다.');
    const ctx = await context();
    const result = await setOptionPrices(ctx, prodNo);
    await records_().doc(date.key).set({ prices: result.rows, pricesOk: result.ok, optionMode: result.mode || '', optionReadAs: result.readAs || '',
      repricedAt: now(), updatedAt: timestamp() }, { merge: true });
    return { prodNo, price: PRICE, ...result };
  }

  // 아임웹에서 상품의 옵션 가격을 다시 읽는다(편집기 [옵션 가격 확인]). 1회주문 상품만.
  async function inspectOptions(body) {
    const prodNo = Number(body?.prodNo);
    if (!Number.isInteger(prodNo) || prodNo <= 0) throw fail(400, '상품 번호가 올바르지 않습니다.');
    const ctx = await context();
    const product = (await recent(ctx)).find(item => Number(item.prodNo) === prodNo);
    if (!product) throw fail(404, '최근 1회주문 상품에서 찾지 못했습니다.');
    const mode = await optionMode(ctx);
    const data = await app.call(`/products/${prodNo}/option-details?${new URLSearchParams({ page: '1', limit: '50', unitCode: ctx.unitCode })}`, { token: ctx.token });
    const options = list(data).map(detail => ({
      name: String((detail?.optionDetailInfoList || []).map(info => info?.optionValue?.optionValueName || '').filter(Boolean).join(' / ')),
      price: Number(detail?.price), status: String(detail?.status || ''), combine: String(detail?.isCombine || ''),
    }));
    const target = new Map(OPTION_VALUES.map(option => [option.name, option.price]));
    const known = options.filter(option => target.has(option.name));
    let readAs = 'final';
    if (mode === 'relative' && known.length && known.every(option => option.price === target.get(option.name) - PRICE)) readAs = 'diff';
    const view = options.map(option => ({ ...option, final: readAs === 'diff' ? option.price + PRICE : option.price, target: target.has(option.name) ? target.get(option.name) : null }));
    // 이 화면에서 만든 상품이 세 세트 모두 맞으면(아임웹에서 손으로 고친 뒤 등) [판매 시작]을 연다
    let pricesOk = null;
    const date = ymd(body?.date);
    if (date) {
      const record = await records_().doc(date.key).get();
      if (record.exists && Number(record.get('prodNo')) === prodNo && !record.get('holiday')) {
        pricesOk = OPTION_VALUES.every(option => view.some(row => row.name === option.name && row.final === option.price));
        if (pricesOk) await records_().doc(date.key).set({ pricesOk: true, checkedAt: now(), updatedAt: timestamp() }, { merge: true });
      }
    }
    return { prodNo, name: String(product.name || ''), price: Number(product.price), status: String(product.prodStatus || ''), mode, readAs, unitCode: ctx.unitCode,
      options: view, pricesOk };
  }

  // 이 기능으로 만든 상품만 판매중·숨김을 바꾼다.
  async function setStatus(body) {
    const prodNo = Number(body?.prodNo);
    const status = String(body?.status || '');
    if (!Number.isInteger(prodNo) || prodNo <= 0) throw fail(400, '상품 번호가 올바르지 않습니다.');
    if (!['sale', 'nosale', 'soldout'].includes(status)) throw fail(400, '판매중 또는 숨김만 고를 수 있습니다.');
    const date = ymd(body?.date);
    const record = date ? await records_().doc(date.key).get() : null;
    if (!record?.exists || Number(record.get('prodNo')) !== prodNo) throw fail(403, '이 화면에서 만든 상품만 바꿀 수 있습니다. 다른 상품은 아임웹에서 바꿔 주세요.');
    // 휴무 안내는 「품절」(보이기)·숨김만. 판매중이면 옵션 없이 주문이 들어온다.
    const holiday = !!record.get('holiday');
    if (holiday && status === 'sale') throw fail(409, '휴무 안내 상품은 판매중으로 바꿀 수 없습니다. [보이기]는 품절로 보입니다.');
    if (!holiday && status === 'soldout') throw fail(400, '판매중 또는 숨김만 고를 수 있습니다.');
    if (status === 'sale' && record.get('pricesOk') !== true) throw fail(409, '옵션 가격이 확인되지 않은 상품입니다. 아임웹에서 확인한 뒤 판매해 주세요.');
    const { token } = await app.accessToken();
    await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token, json: { status } });
    await records_().doc(date.key).set({ status, updatedAt: timestamp() }, { merge: true });
    return { ok: true, prodNo, status };
  }

  // 식단을 고친 날: 상품 이미지를 새 메뉴 이미지 한 장으로 바꾼다. 이 화면에서 만든 상품만.
  // 아임웹에 이미지만 올리고(POST /products/images) 상품 이미지 목록을 그 한 장으로 바꾼 뒤(PATCH /products/{prodNo}) 다시 읽어 본다.
  async function replaceImage(body) {
    const date = ymd(body?.date);
    const prodNo = Number(body?.prodNo);
    if (!date || !Number.isInteger(prodNo) || prodNo <= 0) throw fail(400, '상품 번호가 올바르지 않습니다.');
    const record = await records_().doc(date.key).get();
    if (!record.exists || Number(record.get('prodNo')) !== prodNo) throw fail(403, '이 화면에서 만든 상품만 바꿀 수 있습니다. 다른 상품은 아임웹에서 바꿔 주세요.');
    const image = imageInput(body?.image);
    const ctx = await context();
    const upload = new FormData();
    upload.append('images', new Blob([image.bytes], { type: image.type }), `menu-${date.key}.${image.ext}`);
    const uploaded = await app.call('/products/images', { method: 'POST', token: ctx.token, multipart: upload });
    const url = String((Array.isArray(uploaded?.images) ? uploaded.images : [])[0]?.url || '');
    if (!url) throw fail(502, '아임웹이 이미지를 받지 않았습니다.');
    await pause(PAUSE_MS);
    const form = new FormData();
    form.append('unitCode', ctx.unitCode);
    form.append('images[0]', url);
    await app.call(`/products/${prodNo}`, { method: 'PATCH', token: ctx.token, multipart: form });
    await pause(PAUSE_MS);
    const detail = await app.call(`/products/${prodNo}?${new URLSearchParams({ unitCode: ctx.unitCode })}`, { token: ctx.token }).catch(() => null);
    const images = Array.isArray(detail?.productImages) ? detail.productImages.map(String) : null;
    const code = String(uploaded.images[0]?.code || '');
    const verified = !!images && images.length === 1 && (images[0] === url || (!!code && images[0].includes(code)));
    await records_().doc(date.key).set({ menuText: menuTextInput(body?.menu), imageUrl: url, imageUpdatedAt: now(), updatedAt: timestamp() }, { merge: true });
    return { ok: true, prodNo, image: url, warnings: verified ? [] : ['이미지를 바꿨지만 아임웹에서 다시 읽어 확인하지 못했습니다. 아임웹에서 이미지를 한 번 확인해 주세요.'] };
  }

  // 판매가 끝나고 1주일이 지난 1회주문 상품: 숨기고 판매기간을 끈다. 한 번에 20개까지. 결과는 imwebAppConfig/sweep 에 남겨 편집기 창에 보인다.
  // 숨김을 먼저 한다. 판매기간만 꺼지고 숨김이 실패하면 마감 없이 주문이 들어온다(숨김만 되고 판매기간이 남으면 다음 날 다시 찾는다).
  async function sweep(by = 'manual') {
    const record = value => db.collection(CONFIG).doc(SWEEP_DOC).set({ at: now(), by, ...value, updatedAt: timestamp() });
    let result;
    try { result = await sweepOnce(); } catch (err) {
      await record({ ok: false, error: String(err?.message || err).slice(0, 300), done: [], failed: [] });
      throw err;
    }
    const short = list => list.map(({ prodNo, name, error }) => ({ prodNo, name, ...(error === undefined ? {} : { error }) }));
    await record({ ok: result.ok, error: '', done: short(result.done), failed: short(result.failed),
      prices: { checked: result.prices.checked, fixed: short(result.prices.fixed), failed: short(result.prices.failed) } });
    return result;
  }
  // 매일 정리 때 옵션 가격도 다시 본다(2026-12-30: 아임웹이 상품을 만든 뒤 얼마 동안 옵션 가격을 판매가로 덮어썼다. 만든 직후 확인은 맞았는데
  // 나중에 쇼핑몰은 A·B·C 가 같은 가격이었다). 이 화면에서 만든, 아직 판매가 안 끝난 상품만 본다. 틀리면 다시 넣고,
  // 그래도 틀리면 숨긴다(A·C 세트가 27,900원에 팔리지 않게).
  async function checkPrices(ctx, products) {
    const at = now();
    const result = { checked: 0, fixed: [], failed: [] };
    const targets = (products || []).filter(product => productDate(product) && Date.parse(product.preSaleEndDate) > at).slice(0, PRICE_CHECK_MAX);
    let mode = null;
    let fixes = 0;
    const hide = async (product, key, error) => {
      if (product.prodStatus !== 'nosale') {
        await pause(PAUSE_MS);
        await app.call(`/products/${Number(product.prodNo)}/status`, { method: 'PATCH', token: ctx.token, json: { status: 'nosale' } });
        await records_().doc(key).set({ status: 'nosale', updatedAt: timestamp() }, { merge: true });
      }
      result.failed.push({ ...productView(product), error });
    };
    for (const product of targets) {
      const prodNo = Number(product.prodNo);
      const key = productDate(product);
      try {
        const record = await records_().doc(key).get();
        if (!record.exists || Number(record.get('prodNo')) !== prodNo || record.get('holiday')) continue;
        if (mode === null) mode = await optionMode(ctx);
        result.checked++;
        await pause(PAUSE_MS);
        const rows = await readPlan(ctx, prodNo);
        const { finals } = finalPrices(rows, mode);
        if (rows.every((row, i) => finals[i] === row.target)) {
          if (record.get('pricesOk') !== true) await records_().doc(key).set({ pricesOk: true, checkedAt: at, updatedAt: timestamp() }, { merge: true });
          continue;
        }
        if (fixes >= PRICE_FIX_MAX) {
          await records_().doc(key).set({ pricesOk: false, checkedAt: at, updatedAt: timestamp() }, { merge: true });
          await hide(product, key, '옵션 가격이 틀린 상품이 많아 숨겼습니다. 편집기 [옵션 가격 다시 넣기]로 고쳐 주세요.');
          continue;
        }
        fixes++;
        const fixed = await setOptionPrices(ctx, prodNo);
        await records_().doc(key).set({ prices: fixed.rows, pricesOk: fixed.ok, optionMode: fixed.mode || '', optionReadAs: fixed.readAs || '', checkedAt: at,
          updatedAt: timestamp() }, { merge: true });
        if (fixed.ok) result.fixed.push(productView(product));
        else await hide(product, key, '옵션 가격을 다시 넣어도 맞지 않아 숨겼습니다. 아임웹에서 옵션 가격을 고쳐 주세요.');
      } catch (err) {
        result.failed.push({ ...productView(product), error: String(err?.message || '').slice(0, 200) });
        logError('Imweb price check failed', { prodNo, message: String(err?.message || '').slice(0, 200) });
      }
    }
    return result;
  }
  async function sweepOnce() {
    const ctx = await context();
    const products = await recent(ctx, { usePreSale: 'Y' });
    const targets = endedProducts(products, now()).slice(0, SWEEP_MAX);
    const done = [], failed = [];
    for (const product of targets) {
      const prodNo = Number(product.prodNo);
      try {
        if (product.prodStatus !== 'nosale') {
          await pause(PAUSE_MS);
          await app.call(`/products/${prodNo}/status`, { method: 'PATCH', token: ctx.token, json: { status: 'nosale' } });
        }
        await pause(PAUSE_MS);
        const form = new FormData();
        form.append('unitCode', ctx.unitCode);
        form.append('useSalesPeriod', 'N');
        await app.call(`/products/${prodNo}`, { method: 'PATCH', token: ctx.token, multipart: form });
        done.push(productView(product));
      } catch (err) {
        failed.push({ ...productView(product), error: String(err?.message || '').slice(0, 200) });
        logError('Imweb sweep failed', { prodNo, message: String(err?.message || '').slice(0, 200) });
      }
    }
    const prices = await checkPrices(ctx, products);
    return { ok: failed.length === 0 && prices.failed.length === 0, done, failed, prices };
  }

  return { preview, create, setStatus, replaceImage, sweep, lastSweep, inspectOptions, reprice };
}

module.exports = { CATEGORY_NAME, CATEGORY_CODE, PRICE, OPTION_NAME, OPTION_VALUES, CLOSE_DAYS_BEFORE, CLOSE_HOUR_KST, HIDE_AFTER_DAYS, NAME_MAX, HOLIDAY_LABEL_MAX, IMAGE_MAX_BYTES,
  RETRY_PAUSE_MS, SAME_WINDOW_DAYS, LIST_MAX, SWEEP_MAX, PRICE_CHECK_MAX, PRICE_FIX_MAX, SWEEP_SCHEDULE, RECORDS, ORDER_PREFIX, ORDER_PREFIX_MAX, AHEAD_MONTHS_MAX, MENU_TEXT_MAX, SWEEP_DOC,
  ymd, productName, holidayName, holidayInput, saleEnd, nameDate, sameDay, endedProducts, productDate, activeProducts, orderedName, orderFlips, monthsAhead, createInput, imageInput,
  flatten, discountFrom, noticeFrom, createFields, optionPlan, createProductService };
