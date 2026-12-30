'use strict';

// 홈페이지(아임웹) 식단표: 아임웹에는 고정 코드만 두고, 편집기의 「홈페이지에 반영」이 올린 식단표를 위젯이 읽어 그린다 (2026-12-02).
// 편집기·규칙·위젯·매뉴얼의 고정 코드가 같은 문서(publicMenus/current)와 같은 자리(#ksura-render-area)를 가리키는지 지킨다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const widget = require(path.join(root, 'assets/js/menu-widget.js'));
const editor = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const manual = fs.readFileSync(path.join(root, 'imwebmanual.html'), 'utf8');

function samplePayload() {
  return widget.normalizePayload({
    version: 1,
    months: [
      { id: 'm-2026-11', year: 2026, month: 11, title: '2026년 11월 식단표', menuData: [
        { date: '11/30 (월)', arrival: '12/1', main: '제육볶음', soup: '된장국', sides: ['멸치'], salad: '리코타' }
      ] },
      { id: 'm-2026-12', year: 2026, month: 12, title: '2026년 12월 식단표', menuData: [
        { date: '12/1 (화)', arrival: '12/2', main: '불고기', soup: '미역국', sides: ['어묵', '<b>깍두기</b>'], salad: '닭가슴살' },
        { date: '12/24 (목)', arrival: '12/25', main: '갈비찜', soup: '떡국', sides: [], salad: '' },
        { date: '12/28 (월)', arrival: '', main: '여름휴가 휴무', soup: '', sides: [], salad: '' },
        { date: '12/29 (화)', arrival: '12/30', main: '닭갈비', soup: '콩나물국', sides: [], salad: '' }
      ] }
    ],
    sharedSettings: { tel: '010-0000-0000', footerText: '하단 문구', noticeText: '안내 "문구"', originItems: [{ label: '쌀', value: '국내산' }] },
    closedFixed: { '12-25': '성탄절' },
    closedDated: { '2026-12-31': '연말 휴무' }
  });
}

test('달 탭·카드·휴무 카드·안내·원산지·전화번호를 그리고 글자는 이스케이프한다', () => {
  const html = widget.renderHtml(samplePayload(), 'm-2026-12');
  assert.match(html, /data-ksura-month="m-2026-11">11월<\/button>/);
  assert.match(html, /class="ksura-month-tab on" data-ksura-month="m-2026-12">12월/);
  assert.match(html, /2026년 12월 식단표/);
  assert.match(html, /불고기/);
  assert.match(html, /&lt;b&gt;깍두기&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>깍두기/);
  assert.match(html, /12\/25 \(금\)<\/span><\/div><div class="ksura-holiday-body"><div><div class="ksura-holiday-title">성탄절 휴무/, '식단 없는 법정 휴무일은 휴무 카드');
  assert.match(html, /ksura-holiday-title">여름휴가/, '편집기에 적어 둔 휴무 문구');
  assert.doesNotMatch(html, /연말 휴무/, '마지막 식단 날 뒤의 휴무일은 그리지 않는다');
  assert.match(html, /안내 &quot;문구&quot;/);
  assert.match(html, /ksura-origin-label">쌀<\/span><span>국내산/);
  assert.match(html, /ksura-tel">010-0000-0000/);
  assert.match(html, /data-ksura-print/);
  assert.doesNotMatch(html, /onclick=/, '아임웹 화면에 전역 함수를 만들지 않는다');
});

test('식단이 목요일에 끝나고 금요일이 휴무면 금요일 휴무 카드까지 그린다(2026-12-25 성탄절)', () => {
  const month = (menuData, closedDated = {}) => widget.normalizePayload({
    months: [{ id: 'm', year: 2026, month: 12, title: 't', menuData }], closedFixed: { '12-25': '성탄절' }, closedDated,
  });
  const day = (date, main) => ({ date, arrival: '', main, soup: '국', sides: [], salad: '' });
  const html = widget.renderHtml(month([day('12/21 (월)', '짜장'), day('12/24 (목)', '미트볼')]), 'm');
  assert.match(html, /12\/25 \(금\)<\/span><\/div><div class="ksura-holiday-body"><div><div class="ksura-holiday-title">성탄절 휴무/);
  assert.doesNotMatch(html, /12\/26|12\/28/, '토요일·다음 주로는 넘어가지 않는다');
  // 「크리스마스 휴무」라고 적어 둔 칸도 같은 휴무 카드로
  const typed = widget.renderHtml(month([day('12/24 (목)', '미트볼'), day('12/25 (금)', '크리스마스 휴무')]), 'm');
  assert.equal((typed.match(/ksura-holiday-title">성탄절 휴무/g) || []).length, 1);
  // 휴무가 아닌 날을 만나면 멈춘다: 수요일에 끝나고 목요일은 영업일, 금요일만 휴무면 늘리지 않는다
  const wed = widget.renderHtml(month([day('12/23 (수)', '제육')]), 'm');
  assert.doesNotMatch(wed, /성탄절 휴무/);
  // 목·금 연달아 휴무면 둘 다
  const both = widget.renderHtml(month([day('12/23 (수)', '제육')], { '2026-12-24': '임시 휴무' }), 'm');
  assert.match(both, /임시 휴무 휴무[\s\S]*성탄절 휴무/);
});

test('편집기 미리보기와 홈페이지 위젯이 같은 방법으로 마지막 주 휴무 칸을 늘린다', () => {
  const widgetSource = fs.readFileSync(path.join(root, 'assets/js/menu-widget.js'), 'utf8');
  const body = source => {
    const match = /function gridEndWithClosedDays\(lastDate, isClosed\)\{([\s\S]*?)\n\s*\}\n/.exec(source);
    assert.ok(match, 'gridEndWithClosedDays');
    return match[1].replace(/\s+/g, ' ').trim();
  };
  assert.equal(body(editor), body(widgetSource));
  assert.match(editor, /const end = gridEndWithClosedDays\(parsedItems\[parsedItems\.length - 1\]\.parsed\.date, dt=>closedLabels\.has\(getDateKey\(dt\)\) \|\| isBusinessClosedDate\(dt\)\);/);
});

test('값이 빠진 식단이 와도 undefined·NaN 을 내보내지 않는다', () => {
  const payload = widget.normalizePayload({
    months: [{ id: 'x', year: '2026', month: '12', menuData: [{ date: '12/2' }, null, { main: '날짜 없음' }] }],
    sharedSettings: { originItems: [null, { label: '쌀' }] }
  });
  const html = widget.renderHtml(payload, 'x');
  assert.doesNotMatch(html, /undefined|NaN|null/);
  assert.match(html, /날짜 없음/);
  assert.match(widget.renderHtml(widget.normalizePayload({ months: [] }), ''), /등록된 식단표가 없습니다/);
});

test('처음 보이는 달: 오늘 이후 가장 가까운 식단이 있는 달 → 이번 달 → 마지막 달', () => {
  const payload = samplePayload();
  assert.equal(widget.pickDefaultMonthId(payload, new Date(2026, 10, 20)), 'm-2026-11');
  assert.equal(widget.pickDefaultMonthId(payload, new Date(2026, 11, 1)), 'm-2026-12', '11월 식단이 끝났으면 12월');
  assert.equal(widget.pickDefaultMonthId(payload, new Date(2026, 11, 28)), 'm-2026-12', '휴무 식단은 건너뛰고 12/29');
  assert.equal(widget.pickDefaultMonthId(payload, new Date(2026, 11, 31)), 'm-2026-12', '남은 식단이 없으면 이번 달');
  assert.equal(widget.pickDefaultMonthId(payload, new Date(2027, 1, 1)), 'm-2026-12', '이번 달도 없으면 마지막 달');
  assert.equal(widget.pickDefaultMonthId(widget.normalizePayload({ months: [] }), new Date()), '');
});

test('Firestore REST 응답에서 식단표를 꺼내고, 망가진 응답은 버린다', () => {
  const payloadJson = JSON.stringify({ months: [{ id: 'a', year: 2026, month: 12, title: 't', menuData: [] }], sharedSettings: { tel: '1' } });
  const parsed = widget.payloadFromFirestoreDoc({ fields: { payloadJson: { stringValue: payloadJson } } });
  assert.equal(parsed.months[0].id, 'a');
  assert.equal(parsed.sharedSettings.tel, '1');
  assert.equal(widget.payloadFromFirestoreDoc({ fields: { payloadJson: { stringValue: '{망가짐' } } }), null);
  assert.equal(widget.payloadFromFirestoreDoc({ fields: {} }), null);
  assert.equal(widget.payloadFromFirestoreDoc(null), null);
});

test('편집기·규칙·위젯이 같은 문서를 쓰고 읽는다', () => {
  assert.match(widget.DOC_URL, /\/projects\/gjsuragan-60505\/databases\/\(default\)\/documents\/publicMenus\/current$/);
  assert.match(editor, /const PUBLIC_MENU_DOC_ID = 'current';/);
  assert.match(editor, /fbDb\.collection\('publicMenus'\)\.doc\(PUBLIC_MENU_DOC_ID\)\.set\(\{/);
  assert.match(rules, /match \/publicMenus\/\{docId\} \{\s*allow get: if docId == 'current';/);
  const editorMax = Number(editor.match(/const PUBLIC_MENU_MAX_CHARS = (\d+);/)[1]);
  const rulesMax = Number(rules.match(/payloadJson\.size\(\) <= (\d+)/)[1]);
  assert.equal(editorMax, rulesMax, '편집기가 막는 크기와 규칙의 크기가 같다');
  // 규칙이 받는 키와 편집기가 쓰는 키가 같다
  const ruleKeys = rules.match(/match \/publicMenus[\s\S]*?hasOnly\(\[([^\]]*)\]\)/)[1].match(/'(\w+)'/g).map(k => k.slice(1, -1)).sort();
  const setCall = editor.slice(editor.indexOf(".doc(PUBLIC_MENU_DOC_ID).set({"));
  const editorKeys = setCall.slice(setCall.indexOf('{') + 1, setCall.indexOf('})')).split(',').map(k => k.trim().split(':')[0]).filter(Boolean).sort();
  assert.deepEqual(editorKeys, ruleKeys);
});

test('편집기가 올리는 식단표에는 위젯이 읽는 것만 있다', () => {
  const start = editor.indexOf('function publicMenuPayload(){');
  const body = editor.slice(start, editor.indexOf('\nfunction ', start + 10));
  for (const key of ['version: 1', 'months:', 'sharedSettings:', 'closedFixed: sortedByKey(BUSINESS_CLOSED_FIXED)', 'closedDated: sortedByKey(Object.assign({}, BUSINESS_CLOSED_DATED, customBusinessHolidays))']) {
    assert.ok(body.includes(key), key);
  }
  assert.match(body, /const \{id, \.\.\.shown\} = normalizeEntry/, '날짜 id 는 빼서 같은 식단이면 같은 글자가 되게');
  assert.doesNotMatch(body, /activeMonthId|updatedBy|email/, '편집기에서 보던 달·관리자 정보는 올리지 않는다');
});

test('매뉴얼의 아임웹 고정 코드가 위젯 주소와 그릴 자리를 가리킨다', () => {
  const snippet = manual.match(/<pre id="homepage-menu-snippet"[^>]*>([\s\S]*?)<\/pre>/)[1];
  assert.match(snippet, /&lt;script src="https:\/\/djmonnar\.github\.io\/gjsuragan\/assets\/js\/menu-widget\.js"&gt;&lt;\/script&gt;/);
  assert.doesNotMatch(snippet, /menu-widget\.js\?v=/, '고정 코드는 다시 바꾸지 않게 ?v= 를 붙이지 않는다');
  assert.match(snippet, /&lt;div id="ksura-wrap"&gt;&lt;div id="ksura-render-area"&gt;/);
  const widgetSource = fs.readFileSync(path.join(root, 'assets/js/menu-widget.js'), 'utf8');
  assert.match(widgetSource, /querySelectorAll\('#ksura-render-area, \[data-gjs-menu\]'\)/);
  assert.match(widgetSource, /#ksura-wrap\{font-family:'Gowun Batang'/, 'CSS 는 고정 코드의 #ksura-wrap 에 맞춘다');
});

// 첫 식단표: 고정 코드로 바꾸기 전 아임웹에 있던 식단표를 그대로 이어서 보여 준다.
const initial = JSON.parse(fs.readFileSync(path.join(root, 'assets/data/homepage-menu-initial.json'), 'utf8'));

test('첫 식단표 파일은 편집기가 올리는 모양과 같고 위젯이 그릴 수 있다', () => {
  assert.deepEqual(Object.keys(initial), ['version', 'months', 'sharedSettings', 'closedFixed', 'closedDated'], '편집기 publicMenuPayload 와 같은 순서(같으면 「홈페이지와 같습니다」)');
  assert.equal(initial.version, 1);
  for (const month of initial.months) {
    assert.deepEqual(Object.keys(month), ['id', 'year', 'month', 'title', 'menuData']);
    for (const entry of month.menuData) assert.deepEqual(Object.keys(entry), ['date', 'arrival', 'main', 'soup', 'sides', 'salad']);
  }
  assert.deepEqual(Object.keys(initial.sharedSettings), ['tel', 'footerText', 'noticeText', 'originItems']);
  const payload = widget.normalizePayload(initial);
  const html = widget.renderHtml(payload, widget.pickDefaultMonthId(payload, new Date(2026, 11, 2)));
  for (const entry of initial.months[0].menuData) assert.ok(html.includes(entry.main), entry.main);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test('매뉴얼에 적은 첫 식단표 날짜가 파일과 같다', () => {
  const month = initial.months[0];
  const days = month.menuData.map(entry => widget.parseDateParts(entry.date, month.year, month.month).day);
  const text = `${month.year}년 ${month.month}월 ${Math.min(...days)}일~${Math.max(...days)}일`;
  assert.ok(manual.includes(text), `imwebmanual.html 에 「${text}」`);
  const doc = fs.readFileSync(path.join(root, 'docs/homepage-menu.md'), 'utf8');
  assert.ok(doc.includes(`${month.year}년 ${month.month}월 ${Math.min(...days)}~${Math.max(...days)}일`));
});

test('위젯은 아직 반영 전(404)·규칙 배포 전(403)에만 첫 식단표를 쓴다', () => {
  assert.equal(widget.isNotPublishedYet(404), true);
  assert.equal(widget.isNotPublishedYet(403), true);
  for (const status of [0, 200, 429, 500, 503]) assert.equal(widget.isNotPublishedYet(status), false, String(status));
  assert.equal(widget.INITIAL_URL, 'https://djmonnar.github.io/gjsuragan/assets/data/homepage-menu-initial.json');
});

test('편집기는 홈페이지 식단표가 없을 때만 첫 식단표를 넣고, 있으면 덮지 않는다', () => {
  assert.match(editor, /const PUBLIC_MENU_INITIAL_URL = '\.\/assets\/data\/homepage-menu-initial\.json';/);
  const listener = editor.slice(editor.indexOf('function startPublishedListener(){'));
  assert.match(listener.slice(0, 1200), /if\(!snap\.exists && !snap\.metadata\?\.fromCache\) seedPublicMenuIfMissing\(\);/);
  const seed = editor.slice(editor.indexOf('async function seedPublicMenuIfMissing(){'), editor.indexOf('function startPublishedListener(){'));
  const check = seed.indexOf('if((await ref.get()).exists) return;');
  assert.ok(check > 0 && check < seed.indexOf('await ref.set({'), '넣기 직전에 한 번 더 확인');
  assert.match(seed, /payloadJson: JSON\.stringify\(seed\)/);
  assert.match(seed, /if\(!entryCount\) return;/);
});

// 12/31(목) 식단의 도착일 「1/1」을 식단 해(2026)로 읽어 「1/1 (목)」으로 적은 일(2026-12-30). 2027-01-01 은 금요일이다.
// 편집기의 날짜 함수를 그대로 꺼내 돌린다.
test('편집기: 해를 넘는 도착일(12/31 → 1/1)은 다음 해 요일로 적는다', () => {
  const pick = name => {
    const start = editor.indexOf(`\nfunction ${name}(`);
    assert.ok(start > 0, name);
    let depth = 0, i = editor.indexOf('{', start);
    for (; i < editor.length; i++) {
      if (editor[i] === '{') depth++;
      else if (editor[i] === '}' && --depth === 0) break;
    }
    return editor.slice(start, i + 1);
  };
  const dow = /const DOW_KO = \[[^\]]+\];/.exec(editor)[0];
  const source = [dow, ...['normalizeSpaces', 'parseDateParts', 'formatDateObj', 'nextDay', 'parseArrivalParts', 'normalizeEntry'].map(pick)].join('\n');
  const run = new Function(`${source}; return { normalizeEntry, parseArrivalParts, parseDateParts };`)();
  const entry = run.normalizeEntry({ date: '12/31 (목)', arrival: '1/1 (목)', main: '된장불고기' }, 2026, 12);
  assert.deepEqual([entry.date, entry.arrival], ['12/31 (목)', '1/1 (금)']);
  assert.equal(run.normalizeEntry({ date: '12/31', arrival: '' }, 2026, 12).arrival, '1/1 (금)', '비어 있으면 다음 날');
  assert.equal(run.normalizeEntry({ date: '12/30 (수)', arrival: '12/31' }, 2026, 12).arrival, '12/31 (목)', '같은 해는 그대로');
  assert.equal(run.normalizeEntry({ date: '1/4 (월)', arrival: '1/5' }, 2027, 1).arrival, '1/5 (화)', '1월 식단은 1월 해로');
  const parsed = run.parseDateParts('12/31', 2026, 12);
  assert.equal(run.parseArrivalParts('1/1', parsed, 2026, 12).date.getFullYear(), 2027);
});
