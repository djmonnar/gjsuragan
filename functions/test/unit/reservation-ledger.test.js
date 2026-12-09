'use strict';

// 💰 장부(선수금·외상) 규칙. 돈이 그대로 오가는 금액이라 계산이 갈리는 자리를 고정한다.
// 제안서(돌담명가 선수금·외상 장부 제작 제안)의 예시 금액이 그대로 나오는지, 사용법·직원 매뉴얼의
// 숫자가 코드와 같은지도 본다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const L = require('../../reservationBoardLedgerModel');
const { createReservationBoardHandler } = require('../../reservationBoard');
const { LEDGER_ACTIONS } = require('../../reservationBoardLedger');
const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const ledgerUi = require('../../../assets/js/reservation-board-ledger.js');

let seq = 0;
const row = (type, amount, date, extra = {}) => ({ id: `e${++seq}`, type, book: L.TYPES[type].book, amount, date, seq: `${date}-${String(seq).padStart(3, '0')}`, cancelled: false, ...extra });
const now = Date.parse('2026-12-07T05:00:00Z');

test('제안서 예시: 한빛건설 선수금 800,000 − 600,000 = 200,000, 동해수산 외상 420,000 − 220,000 = 200,000', () => {
  const hanbit = [row('deposit_in', 300000, '2026-10-15'), row('deposit_use', 300000, '2026-10-30'), row('deposit_in', 500000, '2026-11-20'),
    row('deposit_use', 150000, '2026-11-28'), row('deposit_use', 150000, '2026-12-07'), row('deposit_use', 150000, '2026-12-07', { cancelled: true })];
  const s = L.summarize(hanbit);
  assert.deepEqual([s.depositIn, s.depositUse, s.deposit], [800000, 600000, 200000], '취소한 기록은 빠진다');
  assert.deepEqual(L.bookRows(hanbit, 'deposit').map(r => r.after), [200000, 200000, 350000, 500000, 0, 300000], '최근 순, 그때 남은 돈');
  const donghae = [row('credit_add', 120000, '2026-10-08'), row('credit_pay', 120000, '2026-10-22'), row('credit_add', 300000, '2026-11-10'), row('credit_pay', 100000, '2026-11-26')];
  const c = L.summarize(donghae);
  assert.deepEqual([c.creditAdd, c.creditPay, c.credit, c.creditSince], [420000, 220000, 200000, '2026-11-10'], '다 받은 10/8 외상이 아니라 11/10 부터');
  assert.equal(L.won(c.credit), '200,000');
  assert.equal(L.won(-300000), '−300,000');
  assert.equal(L.won(undefined), '0', 'NaN·undefined 를 내보내지 않는다');
  assert.equal(L.won(NaN), '0');
});

test('남은 선수금보다 많이 나온 날: 모자란 돈은 그 자리에서 받거나 외상으로, 고르지 않으면 막는다', () => {
  const s = { deposit: 350000, credit: 0 };
  assert.throws(() => L.planEntry({ type: 'deposit_use', amount: 400000 }, s), /모자란 50,000원을 어떻게/);
  assert.deepEqual(L.planEntry({ type: 'deposit_use', amount: 400000, overflow: 'credit' }, s).map(r => [r.type, r.amount, r.origin, r.billAmount]),
    [['deposit_use', 350000, '', 400000], ['credit_add', 50000, 'overflow', 400000]]);
  const card = L.planEntry({ type: 'deposit_use', amount: 400000, overflow: 'card' }, s);
  assert.deepEqual(card.map(r => [r.type, r.amount, r.overPaid]), [['deposit_use', 350000, { amount: 50000, method: 'card' }]]);
  assert.deepEqual(L.planEntry({ type: 'deposit_use', amount: 150000 }, s).map(r => [r.type, r.amount, r.overPaid]), [['deposit_use', 150000, null]]);
  // 선수금이 0원이면 외상만, 외상이 아니면 적을 것이 없다
  assert.deepEqual(L.planEntry({ type: 'deposit_use', amount: 80000, overflow: 'credit' }, { deposit: 0, credit: 0 }).map(r => [r.type, r.amount]), [['credit_add', 80000]]);
  assert.throws(() => L.planEntry({ type: 'deposit_use', amount: 80000, overflow: 'cash' }, { deposit: 0, credit: 0 }), /적을 것이 없습니다/);
});

test('외상이 남은 업체의 입금은 「외상부터 받기」를 꼭 고르고, 고르면 외상 받음 + 남는 돈 입금으로 나뉜다', () => {
  const s = { deposit: 0, credit: 200000 };
  assert.throws(() => L.planEntry({ type: 'deposit_in', amount: 500000, method: 'transfer' }, s), /외상부터 받을지/);
  assert.deepEqual(L.planEntry({ type: 'deposit_in', amount: 500000, method: 'transfer', payCreditFirst: true }, s).map(r => [r.type, r.amount, r.method]),
    [['credit_pay', 200000, 'transfer'], ['deposit_in', 300000, 'transfer']]);
  assert.deepEqual(L.planEntry({ type: 'deposit_in', amount: 150000, method: 'cash', payCreditFirst: true }, s).map(r => [r.type, r.amount]), [['credit_pay', 150000]]);
  assert.deepEqual(L.planEntry({ type: 'deposit_in', amount: 500000, method: 'card', payCreditFirst: false }, s).map(r => [r.type, r.amount]), [['deposit_in', 500000]]);
  assert.deepEqual(L.planEntry({ type: 'deposit_in', amount: 500000, method: 'card' }, { deposit: 0, credit: 0 }).map(r => r.type), ['deposit_in'], '외상이 없으면 묻지 않는다');
  assert.throws(() => L.planEntry({ type: 'credit_pay', amount: 200001, method: 'cash' }, s), /200,000원보다 많이/);
  assert.throws(() => L.planEntry({ type: 'credit_pay', amount: 1000, method: 'cash' }, { deposit: 0, credit: 0 }), /받을 외상이 없습니다/);
});

test('📅 장부 내역: 날짜별·방법별 합계, 취소한 기록과 그 자리에서 더 받은 돈은 빼고', () => {
  const list = [
    row('deposit_in', 1000000, '2026-12-01', { method: 'transfer' }),
    row('deposit_use', 200000, '2026-12-02', { overPaid: { amount: 80000, method: 'card' } }),
    row('credit_add', 80000, '2026-12-02', { origin: 'overflow' }),
    row('credit_pay', 100000, '2026-12-07', { method: 'cash' }),
    row('deposit_use', 150000, '2026-12-07'),
    row('deposit_in', 500000, '2026-12-09', { method: 'card' }),
    row('deposit_use', 30000, '2026-12-09', { cancelled: true }),
  ];
  const m = L.monthSummary(list);
  assert.deepEqual(m.totals, { depositIn: { amount: 1500000, count: 2 }, depositUse: { amount: 350000, count: 2 }, creditAdd: { amount: 80000, count: 1 }, creditPay: { amount: 100000, count: 1 } });
  assert.deepEqual(m.paid, { card: 500000, cash: 100000, transfer: 1000000, other: 0, total: 1600000 }, '그 자리에서 카드로 더 받은 80,000원은 넣지 않는다');
  assert.deepEqual(m.days['2026-12-07'], { received: 100000, used: 150000, credit: 0, count: 2 });
  assert.deepEqual(m.days['2026-12-09'], { received: 500000, used: 0, credit: 0, count: 1 }, '취소한 30,000원은 빠진다');
  assert.deepEqual([m.received, m.used], [1600000, 350000]);
  assert.deepEqual(L.monthSummary([]).paid, { card: 0, cash: 0, transfer: 0, other: 0, total: 0 });
});

test('입력 검사: 금액·날짜·받은 방법·이름, 그리고 0원 아래로 못 내려간다', () => {
  assert.equal(L.amount('150,000'), 150000);
  for (const bad of [0, -1, 1.5, '1.5', '', null, 'abc', 100000001, Number.NaN]) assert.throws(() => L.amount(bad), /1원부터 1억 원까지/, String(bad));
  assert.throws(() => L.entryInput({ type: 'deposit_in', date: '2026-12-07', amount: 1000 }, now), /어떻게 받았는지/);
  assert.equal(L.entryInput({ type: 'deposit_use', date: '2026-12-07', amount: 1000, method: 'card' }, now).method, '', '사용은 받은 방법이 없다');
  assert.throws(() => L.entryInput({ type: 'deposit_use', date: '2026-12-15', amount: 1000 }, now), /7일 뒤까지/);
  assert.equal(L.entryInput({ type: 'credit_add', date: '2022-01-01', amount: 1000 }, now).date, '2022-01-01', '옛 종이 장부를 옮길 수 있다');
  assert.throws(() => L.entryInput({ type: 'refund', date: '2026-12-07', amount: 1000 }, now), /다시 골라/);
  assert.throws(() => L.requireActor(''), /내 이름/);
  assert.equal(L.requireActor(' 김실장 '), '김실장');
  assert.equal(L.accountInput({ name: ' 가온  상사 ' }).nameKey, '가온상사');
  assert.throws(() => L.guardBalances({ deposit: -80000, credit: 0 }, '이 기록을 취소하면'), /취소하면 남은 선수금이 −80,000원/);
  assert.throws(() => L.guardBalances({ deposit: 0, credit: -1 }), /받은 돈이 외상보다 많아집니다/);
  L.guardBalances({ deposit: 0, credit: 0 });
});

test('나뉘어 적힌 기록은 금액·날짜를 못 고치고, 메모와 받은 방법은 고친다', () => {
  const split = row('deposit_in', 300000, '2026-12-07', { split: true, method: 'transfer', memo: '' });
  assert.throws(() => L.editInput(split, { amount: 200000 }, now), /취소하고 다시/);
  assert.throws(() => L.editInput(split, { date: '2026-12-06' }, now), /취소하고 다시/);
  assert.deepEqual(L.editInput(split, { memo: '송년회', method: 'cash' }, now).changes, [{ field: 'method', from: 'transfer', to: 'cash' }, { field: 'memo', from: '', to: '송년회' }]);
  const plain = row('deposit_use', 120000, '2026-11-28', { method: '', memo: '' });
  assert.deepEqual(L.editInput(plain, { amount: '150,000' }, now).changes, [{ field: 'amount', from: 120000, to: 150000 }]);
  assert.throws(() => L.editInput({ ...plain, cancelled: true }, { memo: 'x' }, now), /되살려/);
});

test('종이 사진: 「50만」은 원으로, 줄여 쓴 이름은 장부 업체로, 흐리거나 모르는 줄은 체크를 빼 둔다', () => {
  assert.deepEqual(['50만', '15만5천', '3만 2천', '150,000원', '1억2천만', '5천', 'abc', ''].map(L.parseWon), [500000, 155000, 32000, 150000, 120000000, 5000, null, null]);
  assert.equal(L.ocrDate('12/7', '2026-12-09'), '2026-12-07');
  assert.equal(L.ocrDate('12월 7일', '2026-12-09'), '2026-12-07');
  assert.equal(L.ocrDate('12/30', '2027-01-05'), '2026-12-30', '연초에 적힌 지난달 날짜는 지난해');
  assert.equal(L.ocrDate('2026.11.20', '2026-12-09'), '2026-11-20');
  assert.equal(L.ocrDate('모름', '2026-12-09'), '');
  const accounts = [{ id: 'A', nameKey: L.nameKey('한빛건설') }, { id: 'B', nameKey: L.nameKey('박사장님') }, { id: 'C', nameKey: L.nameKey('한빛상사') }, { id: 'D', nameKey: L.nameKey('가온상사') }];
  assert.deepEqual(L.matchAccount('박사장', accounts), { accountId: 'B', guessed: true, candidates: [] });
  assert.deepEqual(L.matchAccount('한빛', accounts), { accountId: '', guessed: false, candidates: ['A', 'C'] }, '여럿이면 고르게');
  const rows = L.ocrRows({ rows: [
    { date: '12/7', name: '가온', kind: '입금', amountText: '50만', amount: 0, method: '이체', memo: '' },
    { date: '12/6', name: '박사장님', kind: '외상 받음', amountText: '45,000', amount: 45000, method: '현금', unclear: true, unclearWhat: ['amount'] },
    { date: '12/6', name: '이순자님', kind: '외상', amountText: '32,000', amount: 32000 },
    { date: '', name: '한빛', kind: '사용', amountText: '?', amount: null },
    { date: '12/6', name: '가온상사', kind: '입금', amountText: '100,000', amount: 100000, method: '' },
  ] }, accounts, '2026-12-09');
  assert.deepEqual(rows.map(r => [r.type, r.amount, r.accountId, r.checked]), [
    ['deposit_in', 500000, 'D', true], ['credit_pay', 45000, 'B', false], ['credit_add', 32000, '', false], ['deposit_use', null, '', false], ['deposit_in', 100000, 'D', false]]);
  assert.deepEqual(rows.map(r => r.notes), [[], ['unclear_amount'], ['new_name'], ['no_date', 'ambiguous', 'no_amount'], ['no_method']]);
  assert.equal(L.ocrRows({ rows: Array.from({ length: 60 }, () => ({})) }, [], '2026-12-09').length, L.OCR_ROW_LIMIT);
  assert.deepEqual(L.ocrRows(null, [], '2026-12-09'), []);
  assert.throws(() => L.photoInput({ mime: 'image/gif', image: 'AAAA' }), /JPG·PNG/);
  assert.throws(() => L.photoInput({ mime: 'image/jpeg', image: Buffer.alloc(L.PHOTO_MAX_BYTES + 1).toString('base64') }), /너무 큽니다/);
  assert.equal(L.photoInput({ mime: 'image/jpeg', image: `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}` }).bytes.toString(), 'jpg');
  assert.match(L.ocrPrompt('2026-12-09', ['한빛건설']), /한빛건설/);
});

test('장부 요청은 예약장 링크로 서비스에 가고, 관리자 로그인은 묻지 않는다', async () => {
  const called = [];
  const service = Object.fromEntries(LEDGER_ACTIONS.map(action => [action, async body => { called.push([action, body.token]); return { done: action }; }]));
  const handler = createReservationBoardHandler({ service, authorizeAdmin: async () => { throw new Error('관리자 아님'); } });
  for (const action of LEDGER_ACTIONS) {
    let status = 0, json = null;
    const res = { set() {}, status(code) { status = code; return this; }, json(body) { json = body; return this; }, send() { return this; } };
    await handler({ method: 'POST', body: { action, token: 't' } }, res);
    assert.deepEqual([status, json], [200, { ok: true, done: action }], action);
  }
  assert.equal(called.length, LEDGER_ACTIONS.length);
});

test('사용법·직원 매뉴얼의 숫자가 코드와 같다', () => {
  const page = read('assets/js/reservation-board.js');
  const help = vm.runInNewContext(`(${page.slice(page.indexOf('const HELP = [') + 'const HELP = '.length, page.indexOf('];', page.indexOf('const HELP = [')) + 1)})`);
  const ledger = help.find(([title]) => title.startsWith('💰 장부'));
  assert.ok(ledger, '사용법에 💰 장부 절');
  const ko = ledger[1].join('\n');
  const I = require('../../../assets/js/reservation-board-i18n.js');
  const vi = I.HELP_VI.find(([title]) => title.startsWith('💰'))[1].join('\n');
  const man = n => `${n / 10000}만`;
  // 「3주 넘음」, 사진 하루 횟수, 금액 버튼. 「곧 다 씀」은 2026-12-09 에 뺐다.
  assert.ok(!ko.includes('곧 다 씀') && !vi.includes('Sắp hết'));
  // 정렬 버튼(화면의 글자와 같은 이름)
  for (const label of ['「최근 순」', '「오래된 순」', '「금액 많은 순 ↓」', '「금액 적은 순 ↑」', '「이름순」']) assert.ok(ko.includes(label), label);
  assert.equal(L.OLD_CREDIT_DAYS % 7, 0);
  assert.ok(ko.includes(`${L.OLD_CREDIT_DAYS / 7}주가 넘으면 「${L.OLD_CREDIT_DAYS / 7}주 넘음」`) && vi.includes(`Quá ${L.OLD_CREDIT_DAYS / 7} tuần`));
  assert.ok(ko.includes(`하루 ${L.OCR_DAILY_LIMIT}번까지`) && vi.includes(`tối đa ${L.OCR_DAILY_LIMIT} lần`));
  const buttons = list => list.map(n => `+${man(n)}`).join('·');
  assert.ok(ko.includes(`${buttons(ledgerUi.QUICK.small)} 버튼(입금은 ${buttons(ledgerUi.QUICK.big)})`), '금액 버튼');
  assert.ok(vi.includes(`${buttons(ledgerUi.QUICK.small)} (nhận tiền là ${buttons(ledgerUi.QUICK.big)})`));
  // 화면 뱃지가 서버 기준을 쓴다
  const ui = read('assets/js/reservation-board-ledger.js');
  assert.doesNotMatch(ui, /곧 다 씀|lowDeposit/);
  for (const label of ['최근 순', '오래된 순', '금액 많은 순 ↓', '금액 적은 순 ↑', '이름순']) assert.ok(ui.includes(`t('${label}')`), label);
  assert.match(ui, /days >= limits\(\)\.oldCreditDays/);
  assert.deepEqual(L.listView([]).limits, { oldCreditDays: L.OLD_CREDIT_DAYS, ocrDailyLimit: L.OCR_DAILY_LIMIT, futureDays: L.FUTURE_DAYS });
  // 직원 매뉴얼(매장 관리 → 매뉴얼 → 돌담명가 예약)
  const manual = read('assets/js/staff-manual.js');
  assert.ok(!manual.includes('곧 다 씀'));
  assert.ok(manual.includes('<b>최근 순</b>(외상은 <b>오래된 순</b>) · <b>금액 많은 순</b>(한 번 더 누르면 적은 순) · <b>이름순</b>'));
  assert.ok(manual.includes(`<b>${L.OLD_CREDIT_DAYS / 7}주</b> 넘게 남으면 <b>${L.OLD_CREDIT_DAYS / 7}주 넘음</b>`));
  assert.ok(manual.includes(`하루 ${L.OCR_DAILY_LIMIT}번까지`));
  // 문서
  const doc = read('docs/reservation-board.md');
  assert.ok(doc.includes(`하루 ${L.OCR_DAILY_LIMIT}번(\`OCR_DAILY_LIMIT\``));
  assert.ok(read('docs/gemini.md').includes(`(하루 ${L.OCR_DAILY_LIMIT}번)`));
});

test('업체 이름·담당자·메모 칸은 한국어 칸이라고 알린다(lang="ko")', () => {
  const ui = read('assets/js/reservation-board-ledger.js');
  for (const name of ['who', 'name', 'contact', 'memo']) {
    const inputs = [...ui.matchAll(new RegExp(`<input name="${name}"[^>]*>`, 'g'))].map(m => m[0]);
    assert.ok(inputs.length, name);
    for (const input of inputs) assert.match(input, / lang="ko"/, input.slice(0, 60));
  }
  assert.doesNotMatch(ui, /<input name="(phone|amount)"[^>]*lang="ko"/, '전화번호·금액 칸은 숫자 자판');
});

test('한/영을 안 바꾸고 친 글자는 한글을 권하고, 원래 영문 이름은 건드리지 않는다', () => {
  const pairs = { gksqlcrjstjf: '한빛건설', qkrtkwkdsla: '박사장님', dkssudgktpdy: '안녕하세요', dkfmaekdns: '아름다운', rkqtdl: '값이', 'gksqlc건설': '한빛건설', 'ehdgotntks 2층': '동해수산 2층' };
  for (const [typed, want] of Object.entries(pairs)) assert.equal(ledgerUi.hangulSuggestion(typed), want, typed);
  for (const name of ['LG', 'CJ', 'Samsung', 'KT&G', '한빛건설', '', '12345']) assert.equal(ledgerUi.hangulSuggestion(name), '', name);
  assert.equal(ledgerUi.toHangul('rkqt'), '값', '겹받침');
  assert.equal(ledgerUi.toHangul('rkqtdl'), '값이', '겹받침이 다음 글자로 넘어간다');
  const help = read('assets/js/reservation-board.js');
  assert.ok(help.includes('영문으로 쳤으면(예: gksqlc) 칸 아래에 「혹시 「한빛」?」이 떠서') && ledgerUi.hangulSuggestion('gksqlc') === '한빛', '사용법의 예');
});

test('장부는 예약장 앞에 싣고, 바뀐 파일만 캐시 번호를 올린다', () => {
  const html = read('reservations.html');
  const sw = read('sw.js');
  const ledgerTag = html.indexOf('assets/js/reservation-board-ledger.js?v='), boardTag = html.indexOf('assets/js/reservation-board.js?v=');
  assert.ok(ledgerTag > 0 && boardTag > ledgerTag);
  for (const file of ['assets/js/reservation-board-ledger.js', 'assets/js/reservation-board.js', 'assets/js/reservation-board-i18n.js', 'assets/css/reservation-board.css']) {
    const version = new RegExp(`${file.replace(/[.]/g, '\\.')}\\?v=([\\w-]+)`).exec(html)[1];
    assert.ok(sw.includes(`./${file}?v=${version}`), file);
  }
});

// 장부 찾기 칸: 칠 때마다 칸까지 새로 그리면 휴대폰 한글 조합이 끊겨 「ㄱㅣ」처럼 낱자로 쳐진다. 목록만 바꾼다.
test('장부 찾기 칸은 그대로 두고 아래 목록만 바꾼다(한글 조합이 끊기지 않게)', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../assets/js/reservation-board-ledger.js'), 'utf8');
  assert.match(source, /<div data-lg-results style="display:contents">\$\{sortBar\}\$\{body\}<\/div>/);
  const handler = source.slice(source.indexOf('function input(event)'), source.indexOf('function suggestHangul'));
  const search = handler.slice(0, handler.indexOf('if (el.name ==='));
  assert.ok(search.indexOf("box.innerHTML = fresh.innerHTML; return;") > 0 && search.indexOf("box.innerHTML = fresh.innerHTML; return;") < search.indexOf('ctx.rerender()'),
    '목록 칸이 있으면 화면 전체를 새로 그리지 않는다');
});
