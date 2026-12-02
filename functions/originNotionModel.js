'use strict';

// 원산지 제품정보 → 노션: 계산과 글자 만들기만 한다(바깥 호출 없음).
//
// 예전에는 「식단표 원산지 자동보내기」(gjsuraganmenu) 페이지에 카톡 식단표를 붙여넣으면 구글 앱스스크립트가
// 하루치씩 받아 Gemini 로 제품정보(제품유형·내용량·소비기한·원산지·섭취방법·알레르기)를 만들고 노션에 토글로 올렸다.
// 이제 식단표 편집기의 「홈페이지에 반영」(publicMenus/current)에서 오늘 이후 발송분을 골라 서버가 같은 일을 한다.
// 프롬프트·고정값·다시 묻기 규칙·노션 표 모양은 그 스크립트(AUTOMATION_VERSION 2026-07-20-origin-allergy-guard-v1)를 옮겼다.

const crypto = require('node:crypto');

const AUTOMATION_VERSION = '2026-12-02-server-v1';
const FORBIDDEN_PRODUCT_INFO_PATTERN = /별도\s*확인(?:\s*필요)?|확인\s*필요|미상|알\s*수\s*없|추정\s*불가|정보\s*없|원산지\s*불명|국내산\s*또는\s*수입산/i;
// 휴무 판단: 홈페이지 위젯과 같은 낱말 + 예전 스크립트의 「운영하지 않습니다」
const CLOSED_WORDS = /공휴일|휴무|휴일|휴가|어린이날|부처님|석가탄신|현충일|광복절|개천절|한글날|성탄절|크리스마스|설날|추석|선거일|근로자의날|노동절|운영하지\s*않습니다/;
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

const MENU_FIXED_VALUES = {
  storage_method: '냉장보관 (0~10도)',
  packaging_material: '용기(PP) 폴리프로필렌',
  manufacturer: '궁중수라간 / 진주시 동진로107번길 8 2층',
  customer_service: '010-3507-1278',
  caution: '본 제품은 알류, 우유, 메밀, 땅콩, 대두, 밀, 고등어, 게, 새우, 돼지고기, 복숭아, 토마토, 아황산류, 호두, 닭고기, 쇠고기, 오징어, 조개류를 사용한 제품과 같은 제조시설에서 제조하고 있습니다.'
};

function safeText(value) {
  if (value === null || value === undefined) return '-';
  const text = String(value).trim();
  return text || '-';
}
function plain(value) {
  return value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim();
}

function parseDateParts(str, fallbackYear, fallbackMonth) {
  const raw = plain(str).replace(/ /g, ' ');
  if (!raw) return null;
  let year = fallbackYear;
  let month = fallbackMonth;
  let day = null;
  let m = raw.match(/(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
  if (m) { year = +m[1]; month = +m[2]; day = +m[3]; } else {
    m = raw.match(/(\d{1,2})[/.-](\d{1,2})/);
    if (m) { month = +m[1]; day = +m[2]; } else {
      m = raw.match(/(\d{1,2})월\s*(\d{1,2})일/);
      if (m) { month = +m[1]; day = +m[2]; }
    }
  }
  if (!year || !month || !day) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return { year, month, day };
}
function dateKeyOf(p) {
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
function partsOf(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return { year, month, day };
}
function dowOf(p) {
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}
function addDays(p, days) {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
function kstTodayKey(nowMs) {
  const d = new Date(nowMs + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function koreanDate(p) {
  return `${p.year}년 ${p.month}월 ${p.day}일(${DOW[dowOf(p)]})`;
}

// 노션 토글 제목. 예전에는 Gemini 가 만들었고 프롬프트에 2026년이 박혀 있었다. 이제 날짜로 직접 만든다.
// 수령일은 예전 규칙 그대로 발송 다음 날.
function shipmentTitle(dateKey) {
  const p = partsOf(dateKey);
  return `${koreanDate(p)} 발송 / ${koreanDate(addDays(p, 1))} 수령`;
}
// 노션에 이미 있는 토글 제목에서 발송일을 읽는다(예전 스크립트가 만든 것도). 제목 맨 앞의 날짜가 발송일이다.
function toggleDateKey(title) {
  const m = plain(title).match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일[^/]*발송/);
  if (!m) return '';
  const p = { year: +m[1], month: +m[2], day: +m[3] };
  return parseDateParts(`${p.year}-${p.month}-${p.day}`) ? dateKeyOf(p) : '';
}

function isClosedEntry(entry, p, closedFixed, closedDated) {
  if (p) {
    const md = `${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    if ((closedFixed && Object.hasOwn(closedFixed, md)) || (closedDated && Object.hasOwn(closedDated, dateKeyOf(p)))) return true;
  }
  const text = [entry?.date, entry?.main, entry?.soup, entry?.salad, ...(Array.isArray(entry?.sides) ? entry.sides : [])].map(plain).join(' ');
  return CLOSED_WORDS.test(text);
}

function menuHash(day) {
  return crypto.createHash('sha256').update(JSON.stringify([day.main, day.soup, day.sides, day.salad])).digest('hex').slice(0, 32);
}

// 홈페이지에 반영된 식단(publicMenus payload)에서 노션으로 보낼 날: 오늘(한국 시각) 이후, 휴무 아님, 날짜를 읽을 수 있는 날.
function daysFromPayload(payload, todayKey) {
  const byDate = new Map();
  const closedFixed = payload?.closedFixed || {};
  const closedDated = payload?.closedDated || {};
  for (const month of Array.isArray(payload?.months) ? payload.months : []) {
    for (const entry of Array.isArray(month?.menuData) ? month.menuData : []) {
      const p = parseDateParts(entry?.date, Number(month.year), Number(month.month));
      if (!p) continue;
      const dateKey = dateKeyOf(p);
      if (dateKey < todayKey || isClosedEntry(entry, p, closedFixed, closedDated)) continue;
      const sides = (Array.isArray(entry.sides) ? entry.sides : []).map(plain).filter(Boolean).slice(0, 4);
      while (sides.length < 4) sides.push('');
      const day = { dateKey, label: plain(entry.date), main: plain(entry.main), soup: plain(entry.soup), sides, salad: plain(entry.salad) };
      if (!day.main && !day.soup && !day.salad && !sides.some(Boolean)) continue;
      day.hash = menuHash(day);
      byDate.set(dateKey, day);
    }
  }
  return [...byDate.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

// ── Gemini 프롬프트 (예전 스크립트 그대로, 날짜·제목만 계산해서 넣는다) ──
function productPrompt(day) {
  const p = partsOf(day.dateKey);
  const title = shipmentTitle(day.dateKey);
  const [s1, s2, s3, s4] = day.sides.map(safeText);
  return '너는 궁중수라간 제품정보 JSON 생성기다.\n' +
    '설명, 인사말, 마크다운, HTML 없이 반드시 순수 JSON만 출력해라.\n\n' +
    '[입력값]\n' +
    '발송일: ' + koreanDate(p) + '\n' +
    '수령일: ' + koreanDate(addDays(p, 1)) + '\n' +
    '메인메뉴: ' + safeText(day.main) + '\n' +
    '국: ' + safeText(day.soup) + '\n' +
    '반찬1: ' + s1 + '\n' +
    '반찬2: ' + s2 + '\n' +
    '반찬3: ' + s3 + '\n' +
    '반찬4: ' + s4 + '\n' +
    '샐러드: ' + safeText(day.salad) + '\n\n' +
    '[출력 규칙]\n' +
    '1. 최상위 키는 shipment_title, items만 사용한다.\n' +
    "2. items는 메뉴별 객체 배열이다. 값이 없거나 '-'인 메뉴는 제외한다.\n" +
    '3. 각 객체는 product_name, food_type, quantity, expiration_date, main_ingredients_origin, how_to_eat, allergy_info 키만 포함한다.\n' +
    '4. 수령일은 발송일의 다음 날이다.\n' +
    '5. shipment_title은 반드시 "' + title + '" 그대로 쓴다.\n' +
    '6. 소비기한은 발송일 기준 2일 후를 기본으로 한다.\n' +
    '7. 내용량은 반찬 160g / 국 800g / 메인 500g / 샐러드 1팩 기준으로 작성한다.\n' +
    '8. food_type은 메뉴명이 아니라 소비자의 최종 섭취방법 기준으로 판단한다.\n' +
    '9. 고객이 개봉 후 그대로 먹는 반찬류, 볶음류, 조림류, 무침류, 장아찌류, 김치류, 전류, 잡채류는 즉석섭취식품으로 작성한다.\n' +
    '10. 국, 탕, 찌개, 수프, 카레, 짜장, 짬뽕탕처럼 고객이 단순가열 후 섭취해야 하는 메뉴만 즉석조리식품으로 작성한다.\n' +
    '11. 샐러드, 드레싱 포함 샐러드, 세척·절단 채소류는 신선편의식품으로 작성한다.\n' +
    '12. how_to_eat은 food_type과 모순되면 안 되며, 모든 메뉴에 같은 문구를 반복하지 말고 메뉴 특성에 맞게 구체적으로 작성한다.\n' +
    '   - 즉석섭취식품: 이미 조리된 반찬이므로 기본은 그대로 섭취 문구를 쓰되 메뉴 특성에 따라 다르게 쓴다.\n' +
    '   - 무침류: "개봉 후 차가운 상태로 그대로 섭취하십시오."\n' +
    '   - 볶음·조림류: "개봉 후 그대로 섭취하거나 기호에 따라 살짝 데워 드십시오."\n' +
    '   - 전류·튀김류: "개봉 후 그대로 섭취하거나 에어프라이어 또는 프라이팬에 살짝 데워 드십시오."\n' +
    '   - 김치·장아찌류: "개봉 후 차가운 상태로 반찬으로 곁들여 드십시오."\n' +
    '   - 즉석조리식품: 냄비 또는 전자레인지에 충분히 가열하여 섭취하도록 작성한다.\n' +
    '   - 신선편의식품: 드레싱을 곁들여 차갑게 섭취하도록 작성한다.\n' +
    '13. main_ingredients_origin은 실제 원산지 자료가 없더라도 반드시 메뉴명을 분석하여 추정해서 작성한다.\n' +
    '   - 대한민국의 일반적인 반찬가게, 급식업체, 식자재마트에서 가장 흔히 유통·사용되는 원산지를 기준으로 판단한다.\n' +
    '   - 메뉴의 핵심 원재료 2~5개와 각각의 원산지를 작성한다.\n' +
    '   - 육류, 수산물, 쌀, 배추, 고춧가루, 콩·두부 등 원산지 표시가 중요한 재료를 우선한다.\n' +
    '   - 원산지는 가장 가능성이 높은 국가 하나로 결정하며 여러 후보를 나열하지 않는다.\n' +
    "   - '별도 확인 필요', '확인 필요', '미상', '알 수 없음', '추정 불가', '정보 없음', '국내산 또는 수입산' 같은 회피 표현을 절대 사용하지 않는다.\n" +
    "   - 결과 문구에는 'AI 추정', '추정값', '일반적 기준' 같은 설명을 붙이지 않고 원재료명(원산지) 형식만 쓴다.\n" +
    "   - 작성 예시: 제육볶음은 '돼지고기(국내산), 양파(국내산), 대파(국내산)'.\n" +
    "   - 작성 예시: 소고기무국은 '쇠고기(호주산), 무(국내산), 대파(국내산)'.\n" +
    "   - 작성 예시: 코다리조림은 '명태(러시아산), 무(국내산), 고춧가루(국내산)'.\n" +
    "   - 작성 예시: 두부조림은 '대두(외국산), 고춧가루(국내산), 대파(국내산)'.\n" +
    "   - 작성 예시: 배추김치는 '배추(국내산), 고춧가루(국내산)'.\n" +
    '14. allergy_info도 메뉴의 통상적인 조리법과 재료를 기준으로 추정하여 작성하며 확인 필요라는 표현을 쓰지 않는다.\n' +
    '15. how_to_eat에 "개봉 후 그대로 섭취하십시오."를 2개 이상 반복하지 마라. 메뉴별로 다른 섭취 문구를 작성하라.\n' +
    '16. storage_method, packaging_material, manufacturer, customer_service, caution은 출력하지 마라. 이 값들은 서버 코드가 추가한다.\n' +
    '17. JSON을 불필요하게 장황하게 쓰지 말고 모든 배열과 객체를 반드시 정상적으로 닫아라.\n\n' +
    '주의: 반찬류를 습관적으로 즉석조리식품으로 쓰지 마라. 무침, 볶음, 조림 반찬은 기본적으로 즉석섭취식품이다.';
}

function hasForbiddenProductInfo(value) {
  const text = safeText(value);
  if (!text || text === '-') return true;
  return FORBIDDEN_PRODUCT_INFO_PATTERN.test(text);
}
function normalizeMenuKey(value) {
  return safeText(value).toLowerCase().replace(/\s+/g, '').replace(/[()[\]{}.,·/\\_-]/g, '');
}

function repairPrompt(day, uncertainItems) {
  return '너는 한국 반찬·식품의 원산지와 알레르기 정보 JSON 생성기다.\n' +
    '아래 메뉴는 실제 납품 원산지 자료가 없으므로, 대한민국의 일반적인 반찬가게·급식업체·식자재 유통 관행과 통상 조리법을 기준으로 반드시 하나의 결과를 작성해야 한다.\n' +
    '설명이나 마크다운 없이 순수 JSON만 출력한다.\n\n' +
    '[식단 정보]\n' +
    '발송일: ' + koreanDate(partsOf(day.dateKey)) + '\n' +
    '전체 메뉴: ' + [day.main, day.soup, ...day.sides, day.salad].map(safeText).join(', ') + '\n\n' +
    '[다시 작성할 메뉴]\n' +
    uncertainItems.map((item, index) => {
      const targets = [];
      if (hasForbiddenProductInfo(item.main_ingredients_origin)) targets.push('원산지');
      if (hasForbiddenProductInfo(item.allergy_info)) targets.push('알레르기');
      return (index + 1) + '. ' + item.product_name + ' / 다시 작성: ' + targets.join(', ');
    }).join('\n') + '\n\n' +
    '[출력 형식]\n' +
    '{"items":[{"product_name":"메뉴명","main_ingredients_origin":"원재료(원산지), 원재료(원산지)","allergy_info":"알레르기 유발물질, 알레르기 유발물질"}]}\n\n' +
    '[필수 규칙]\n' +
    '1. 각 메뉴의 핵심 원재료 2~5개와 원산지를 작성한다.\n' +
    '2. 육류, 수산물, 쌀, 배추, 고춧가루, 콩·두부를 우선한다.\n' +
    '3. 가장 가능성이 높은 국가 하나만 선택한다.\n' +
    '4. 원산지는 원재료명(원산지) 형식만 사용한다.\n' +
    '5. 알레르기는 메뉴의 통상 재료와 양념까지 고려해 난류, 우유, 메밀, 땅콩, 대두, 밀, 고등어, 게, 새우, 돼지고기, 복숭아, 토마토, 아황산류, 호두, 닭고기, 쇠고기, 오징어, 조개류 중 해당 항목을 쉼표로 구분한다.\n' +
    "6. 알레르기 유발물질이 통상 포함되지 않는 메뉴는 '없음'이라고 쓴다.\n" +
    '7. 빈 값, 대시, 회피 표현, 여러 원산지 후보를 절대 쓰지 않는다.\n' +
    '8. 입력된 모든 메뉴를 빠짐없이 items에 포함한다.';
}

function normalizeItem(item) {
  item = item || {};
  return {
    product_name: safeText(item.product_name),
    food_type: safeText(item.food_type),
    quantity: safeText(item.quantity),
    expiration_date: safeText(item.expiration_date),
    storage_method: MENU_FIXED_VALUES.storage_method,
    packaging_material: MENU_FIXED_VALUES.packaging_material,
    main_ingredients_origin: safeText(item.main_ingredients_origin),
    how_to_eat: safeText(item.how_to_eat),
    allergy_info: safeText(item.allergy_info),
    manufacturer: MENU_FIXED_VALUES.manufacturer,
    customer_service: MENU_FIXED_VALUES.customer_service,
    caution: MENU_FIXED_VALUES.caution
  };
}

// 다시 묻기 결과를 원래 목록에 끼운다(메뉴 이름으로 맞춘다).
function mergeRepair(items, repairedItems) {
  const repaired = {};
  for (const item of Array.isArray(repairedItems) ? repairedItems : []) {
    const key = normalizeMenuKey(item?.product_name);
    if (!key) continue;
    const origin = safeText(item.main_ingredients_origin);
    const allergy = safeText(item.allergy_info);
    repaired[key] = { origin: hasForbiddenProductInfo(origin) ? '' : origin, allergy: hasForbiddenProductInfo(allergy) ? '' : allergy };
  }
  return items.map(item => {
    const fix = repaired[normalizeMenuKey(item.product_name)];
    if (!fix) return item;
    const next = { ...item };
    if (hasForbiddenProductInfo(next.main_ingredients_origin) && fix.origin) next.main_ingredients_origin = fix.origin;
    if (hasForbiddenProductInfo(next.allergy_info) && fix.allergy) next.allergy_info = fix.allergy;
    return next;
  });
}
function forbiddenFailures(items) {
  const failures = [];
  for (const item of items) {
    if (hasForbiddenProductInfo(item.main_ingredients_origin)) failures.push(item.product_name + ' 원산지');
    if (hasForbiddenProductInfo(item.allergy_info)) failures.push(item.product_name + ' 알레르기');
  }
  return failures;
}

// ── 노션 블록 ──
function richText(value) {
  return [{ type: 'text', text: { content: safeText(value).slice(0, 1900) } }];
}
function itemTable(item) {
  const rows = [
    ['구분', '내용'],
    ['제품명', item.product_name],
    ['제품유형', item.food_type],
    ['내용량', item.quantity],
    ['소비기한', item.expiration_date],
    ['보관방법', item.storage_method],
    ['포장재질', item.packaging_material],
    ['주요원재료 및 원산지', item.main_ingredients_origin],
    ['섭취방법', item.how_to_eat],
    ['알레르기 정보', item.allergy_info],
    ['제조원', item.manufacturer],
    ['소비자상담실', item.customer_service],
    ['기타주의사항', item.caution]
  ];
  return {
    object: 'block',
    type: 'table',
    table: {
      table_width: 2,
      has_column_header: true,
      has_row_header: false,
      children: rows.map(row => ({ object: 'block', type: 'table_row', table_row: { cells: [richText(row[0]), richText(row[1])] } }))
    }
  };
}
function toggleBlock(title) {
  return { object: 'block', type: 'toggle', toggle: { rich_text: richText(title) } };
}

// ── 월별 정리 ──
// 노션 「원산지 상세정보」는 「2026년 6월 원산지 목록」 같은 달 토글 안에 날짜 토글을 둔다.
function monthKeyOf(dateKey) {
  return String(dateKey).slice(0, 7);
}
function monthTitle(monthKey) {
  const [year, month] = String(monthKey).split('-').map(Number);
  return `${year}년 ${month}월 원산지 목록`;
}
function toggleMonthKey(title) {
  const m = plain(title).match(/^(\d{4})\s*년\s*(\d{1,2})\s*월\s*원산지\s*목록/);
  if (!m || +m[2] < 1 || +m[2] > 12) return '';
  return `${m[1]}-${String(+m[2]).padStart(2, '0')}`;
}

// 노션 블록 옮기기: 노션 API 에는 옮기기가 없어서 같은 모양으로 새로 만들고 옛것을 지운다.
// 여기서 만들 수 있는 것만 옮긴다(글·제목·목록·인용·콜아웃·구분선·할 일·표). 안에 또 블록이 든 것, 그림·파일·하위 페이지는 null.
const COPYABLE_TYPES = new Set(['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'quote', 'callout', 'divider', 'to_do', 'table']);
function copyRichText(list) {
  return (Array.isArray(list) ? list : []).map(item => {
    const content = String(item?.text?.content ?? item?.plain_text ?? '').slice(0, 2000);
    const out = { type: 'text', text: { content } };
    // 노션 안쪽 링크(/로 시작)는 새로 만들 때 노션이 받지 않는다. http(s) 링크만 옮기고 나머지는 글자만.
    if (item?.type === 'text' && /^https?:\/\//i.test(String(item.text?.link?.url || ''))) out.text.link = { url: item.text.link.url };
    if (item?.annotations) {
      const a = item.annotations;
      out.annotations = { bold: !!a.bold, italic: !!a.italic, strikethrough: !!a.strikethrough, underline: !!a.underline, code: !!a.code, color: a.color || 'default' };
    }
    return out;
  });
}
function copyBlock(block, rows) {
  if (!block || !COPYABLE_TYPES.has(block.type)) return null;
  if (block.type === 'table') {
    const t = block.table || {};
    return { object: 'block', type: 'table', table: {
      table_width: t.table_width, has_column_header: !!t.has_column_header, has_row_header: !!t.has_row_header,
      children: (Array.isArray(rows) ? rows : []).filter(row => row?.type === 'table_row')
        .map(row => ({ object: 'block', type: 'table_row', table_row: { cells: (row.table_row?.cells || []).map(copyRichText) } }))
    } };
  }
  if (block.has_children) return null;
  if (block.type === 'divider') return { object: 'block', type: 'divider', divider: {} };
  const body = block[block.type] || {};
  const out = { rich_text: copyRichText(body.rich_text) };
  if (block.type === 'to_do') out.checked = !!body.checked;
  if (block.type === 'callout' && body.icon?.type === 'emoji') out.icon = { type: 'emoji', emoji: body.icon.emoji };
  if (body.color) out.color = body.color;
  return { object: 'block', type: block.type, [block.type]: out };
}

// 새 토글을 어디에 넣을지: 이 날보다 앞선 토글 중 가장 늦은 날 바로 뒤. 앞선 날이 없으면 맨 끝.
function anchorFor(toggles, dateKey) {
  let anchor = null;
  for (const toggle of toggles) {
    if (toggle.dateKey && toggle.dateKey < dateKey && (!anchor || toggle.dateKey >= anchor.dateKey)) anchor = toggle;
  }
  return anchor;
}

module.exports = {
  AUTOMATION_VERSION, FORBIDDEN_PRODUCT_INFO_PATTERN, MENU_FIXED_VALUES,
  safeText, parseDateParts, kstTodayKey, shipmentTitle, toggleDateKey, daysFromPayload, menuHash,
  productPrompt, repairPrompt, hasForbiddenProductInfo, normalizeItem, mergeRepair, forbiddenFailures,
  itemTable, toggleBlock, anchorFor, richText,
  monthKeyOf, monthTitle, toggleMonthKey, copyRichText, copyBlock, COPYABLE_TYPES
};
