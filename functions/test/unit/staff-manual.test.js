'use strict';

// 매뉴얼은 화면에서 바로 읽는 문서다.
// 실제 동작과 어긋나면 안내가 아니라 오답이 된다.
// 계산 기준값은 attendanceModel 에서 직접 읽어 대조한다.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../../attendanceModel');

const root = path.resolve(__dirname, '../../..');

function render() {
  const nodes = new Map();
  const make = () => ({ innerHTML: '', textContent: '', querySelectorAll: () => [], querySelector: () => null, focus() {}, scrollIntoView() {}, getAttribute: () => null });
  const el = id => { if (!nodes.has(id)) nodes.set(id, make()); return nodes.get(id); };
  const window = {};
  const document = { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/js/staff-manual.js'), 'utf8'), { window, document });
  window.StaffManual.init();
  return { html: el('manual-root').innerHTML, api: window.StaffManual, root: el('manual-root') };
}

test('안내가 그려지고 목차와 본문이 짝이 맞는다', () => {
  const { html } = render();
  const anchors = [...html.matchAll(/href="#(sm-[a-z]+)"/g)].map(m => m[1]);
  assert.ok(anchors.length >= 7, `목차가 너무 적습니다: ${anchors.length}`);
  for (const id of anchors) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} 본문이 없습니다.`);
  }
});

test('결근 안내가 실제 동작을 그대로 적고 있다', () => {
  const { html } = render();
  const section = /id="sm-absence"([\s\S]*?)<\/section>/.exec(html);
  assert.ok(section, '결근 항목이 없습니다.');
  const body = section[1];
  // 관리자가 표시한 날만 공제한다는 것 — 이걸 빠뜨리면 휴무까지 깎는 줄 안다.
  assert.match(body, /표시한 날만 공제/);
  assert.match(body, /자동으로 결근이 되지는 않습니다/);
  // 시급 직원은 공제 없음
  assert.match(body, /시급 직원은 공제되지 않습니다/);
  // 공제 공식
  assert.match(body, /월급 ÷ 월 소정근로일수/);
});

test('안내에 적힌 기준값이 실제 계산과 같다', () => {
  const { html } = render();
  // 기본값이 바뀌면 안내도 같이 바뀌어야 한다.
  assert.match(html, new RegExp(`${M.DEFAULT_MONTHLY_WORK_HOURS}시간`));
  assert.match(html, new RegExp(`${M.DEFAULT_MONTHLY_WORK_DAYS}일`));
  // 예시로 든 하루 공제액이 실제 계산과 맞아야 한다.
  const 하루 = M.dailyDeduction({ payType: 'salaried', monthlySalary: 3000000, monthlyWorkDays: 22 });
  assert.match(html, new RegExp(하루.toLocaleString('en-US').replace(/,/g, ',')));
});

test('특수일 안내가 시급·월급을 구분해 적고 있다', () => {
  const { html } = render();
  const section = /id="sm-special"([\s\S]*?)<\/section>/.exec(html)[1];
  assert.match(section, /근무시간 × 시급 × 1\.5/);
  assert.match(section, /근무시간 × 통상시급 × 1\.5/);
  // 지나고 나서 등록해도 반영된다는 것 — 실제로 계산 시점에 찾기 때문이다.
  assert.match(section, /지나고 나서 등록해도 됩니다/);
});

test('단기 알바 안내가 삭제하면 계좌가 지워진다고 알린다', () => {
  const { html } = render();
  const section = /id="sm-parttime"([\s\S]*?)<\/section>/.exec(html)[1];
  assert.match(section, /계좌번호가 같이 지워/);
  assert.match(section, /재직 중.{0,10}체크/);
});

test('급여 안내가 세금·4대보험이 빠져 있지 않다고 밝힌다', () => {
  const { html } = render();
  assert.match(html, /4대보험과 주휴·연장·야간수당은 빠져 있지 않습니다/);
});

test('일일근무자 안내가 자리와 사람을 구분해 적고 있다', () => {
  const { html } = render();
  const section = /id="sm-dailyworker"([\s\S]*?)<\/section>/.exec(html);
  assert.ok(section, '일일근무자 항목이 없습니다.');
  const body = section[1];
  // 한 자리를 여러 명이 같이 쓴다는 것 — 이걸 모르면 사람마다 자리를 만든다.
  assert.match(body, /같은 칸으로 또 출근/);
  assert.match(body, /기록마다 한 줄/);
  // 홀·주방·매장별로 따로 만들 수 있다는 것
  assert.match(body, /일일근무자 \(홀\)/);
  assert.match(body, /일일근무자 \(주방\)/);
  // 배율이 안 붙는다는 것 — 명절에 더 주려다 안 붙으면 헤맨다
  assert.match(body, /특수일 배율은 붙지 않습니다/);
  // 시간과 무관하다는 것
  assert.match(body, /시간과 상관없이 하루치/);
});

test('일일근무자 추가 급여 예시가 실제 계산과 맞는다', () => {
  // 매뉴얼에 적힌 숫자를 실제 계산 함수로 다시 내서 대조한다.
  // 계산을 바꾸고 매뉴얼을 안 고치면 여기서 깨진다.
  const { html } = render();
  const 일당 = 100000, 단위급여 = 10000;
  const at = value => new Date(value).getTime();
  const 근무 = out => ({
    checkInAt: at('2026-09-17T09:00:00+09:00'), checkOutAt: at(out), breakMinutes: 60,
    payType: 'daily', hourlyRate: 0, dailyPay: 일당,
    dailyBaseMinutes: M.DEFAULT_DAILY_BASE_MINUTES,
    overtimeUnitMinutes: M.DEFAULT_OVERTIME_UNIT_MINUTES, overtimePay: 단위급여
  });
  const 예시 = [
    ['2026-09-17T18:00:00+09:00', 0],
    ['2026-09-17T18:20:00+09:00', 0],
    ['2026-09-17T18:30:00+09:00', 1],
    ['2026-09-17T19:00:00+09:00', 2],
    ['2026-09-17T21:00:00+09:00', 6]
  ];
  for (const [out, 회] of 예시) {
    const t = M.totals(근무(out));
    assert.equal(t.overtimeUnits, 회, `${out} 는 ${회}회여야 합니다`);
    // 일당 + 추가 금액이 표에 그대로 있어야 한다.
    assert.match(html, new RegExp(t.amount.toLocaleString('en-US')), `${t.amount} 가 표에 없습니다`);
    // 3.3% 를 뗀 금액도.
    assert.match(html, new RegExp(M.netPay(t.amount, true).toLocaleString('en-US')), `${M.netPay(t.amount, true)} 가 표에 없습니다`);
  }
  // 기본값도 문서와 같아야 한다.
  assert.match(html, new RegExp(`기본 ${M.DEFAULT_DAILY_BASE_MINUTES / 60}시간`));
  assert.match(html, new RegExp(`기본 ${M.DEFAULT_OVERTIME_UNIT_MINUTES}분`));
});

test('이른 출근·초과 시급 안내가 실제 계산과 맞는다', () => {
  const { html } = render();
  const at = value => new Date(value).getTime();
  // 7시 출근 · 기준 7시간 · 예정 출근 07:00 · 30분마다 10,000원 — 6시 50분에 찍은 날.
  const 일찍 = out => ({
    checkInAt: at('2026-09-17T06:50:00+09:00'), checkOutAt: at(out), breakMinutes: 0,
    payType: 'perDiem', hourlyRate: 0, dailyPay: 100000, halfDayPay: 0,
    dailyBaseMinutes: 420, scheduledStartMinutes: 7 * 60,
    overtimeUnitMinutes: M.DEFAULT_OVERTIME_UNIT_MINUTES, overtimePay: 10000
  });
  assert.equal(M.totals(일찍('2026-09-17T14:20:00+09:00')).extraAmount, 0);
  assert.equal(M.totals(일찍('2026-09-17T14:50:00+09:00')).extraAmount, 10000);
  assert.match(html, /6시 50분에 찍고 2시 20분에 가면 추가 급여가 없습니다/);
  // 초과 시급 12,000원이면 30분 초과는 6,000원, 1시간 초과는 12,000원.
  const 시급초과 = { ...일찍('2026-09-17T15:00:00+09:00'), checkInAt: at('2026-09-17T07:00:00+09:00'),
    overtimePay: 0, overtimeHourlyRate: 12000 };
  assert.equal(M.totals(시급초과).overtimeUnits, 2);
  assert.equal(M.totals(시급초과).extraAmount, 12000);
  assert.equal(M.totals({ ...시급초과, checkOutAt: at('2026-09-17T14:30:00+09:00') }).extraAmount, 6000);
  assert.match(html, /30분 초과는 6,000원, 1시간 초과는 12,000원/);
});

test('원천징수 안내가 세율과 맞고 무엇이 안 빠지는지 밝힌다', () => {
  const { html } = render();
  assert.match(html, new RegExp(`${M.WITHHOLDING_PER_MILLE / 10}% 원천징수`));
  // 4대보험은 여전히 안 빠진다는 것 — 그대로 이체하면 안 된다.
  assert.match(html, /4대보험.{0,20}빠져 있지 않습니다/);
  assert.match(html, /세무 신고를 대신하지 않습니다/);
});

test('일당 직원 안내가 퇴근 시각 기준을 분명히 적는다', () => {
  const { html } = render();
  const section = /id="sm-perdiem"([\s\S]*?)<\/section>/.exec(html);
  assert.ok(section, '일당 직원 항목이 없습니다.');
  const body = section[1];
  // 근무시간이 아니라 시각이라는 것 — 이걸 모르면 계산이 왜 그런지 못 읽는다.
  assert.match(body, /몇 시간 일했는지가 아니라 언제 일했는지/);
  // 점심 반타임과 저녁 반타임 둘 다 적혀 있어야 한다.
  assert.match(body, /오후 5시 전에 퇴근하면 반타임/);
  assert.match(body, /오후 5시 이후에 출근하면 반타임/);
  assert.match(body, /한국시간/);
  // 밤샘이 반타임이 되지 않는다는 것
  assert.match(body, /날짜를 넘겨 퇴근하면 풀타임/);
  // 결근 공제가 없다는 것
  assert.match(body, /결근 공제는 없습니다/);
});

test('일당 직원 예시가 실제 판정과 맞는다', () => {
  // 표에 적은 시각별 구분을 실제 계산 함수로 다시 내서 대조한다.
  const { html } = render();
  const at = value => new Date(value).getTime();
  const 근무 = time => ({
    checkInAt: at('2026-09-17T09:00:00+09:00'), checkOutAt: at(`2026-09-17T${time}:00+09:00`),
    breakMinutes: 0, payType: 'perDiem', hourlyRate: 0, dailyPay: 100000, halfDayPay: 55000,
    halfDayBeforeMinutes: M.DEFAULT_HALF_DAY_BEFORE_MINUTES,
    dailyBaseMinutes: M.DEFAULT_DAILY_BASE_MINUTES, overtimeUnitMinutes: M.DEFAULT_OVERTIME_UNIT_MINUTES, overtimePay: 10000
  });
  assert.equal(M.totals(근무('13:00')).dayPortion, 'half');
  assert.equal(M.totals(근무('16:59')).dayPortion, 'half');
  assert.equal(M.totals(근무('17:00')).dayPortion, 'full');
  // 저녁 반타임 — 기준 시각에 출근해 마감까지 한 경우.
  const 저녁 = { ...근무('21:00'), checkInAt: at('2026-09-17T17:00:00+09:00') };
  assert.equal(M.totals(저녁).dayPortion, 'half');
  assert.equal(M.totals(저녁).amount, M.totals(근무('13:00')).amount);
  // 표의 금액이 실제 계산과 같아야 한다.
  assert.match(html, new RegExp(M.totals(근무('13:00')).amount.toLocaleString('en-US')));
  assert.match(html, new RegExp(M.totals(근무('17:00')).amount.toLocaleString('en-US')));
  // 기준 시각도 문서와 같아야 한다.
  const 시 = String(Math.floor(M.DEFAULT_HALF_DAY_BEFORE_MINUTES / 60)).padStart(2, '0');
  assert.match(html, new RegExp(`${시}:00`));
  assert.match(html, new RegExp(`오후 ${Math.floor(M.DEFAULT_HALF_DAY_BEFORE_MINUTES / 60) - 12}시 전에 퇴근하면 반타임`));
});

test('비례 지급 예시가 실제 계산과 맞는다', () => {
  // 안내에 적은 금액을 실제 계산 함수로 다시 내서 대조한다.
  // 계산을 고치고 안내를 안 고치면 여기서 깨진다.
  const { html } = render();
  const 출근 = new Date('2026-09-18T11:00:00+09:00').getTime();
  const 근무 = (시간, 분 = 0) => ({
    payType: 'perDiem', dailyMode: 'prorate', dayPortion: 'auto',
    checkInAt: 출근, checkOutAt: 출근 + (시간 * 60 + 분) * 60000, breakMinutes: 0,
    dailyPay: 75000, halfDayPay: 0, dailyBaseMinutes: 360,
    earlyGraceMinutes: M.DEFAULT_EARLY_GRACE_MINUTES,
    overtimeUnitMinutes: M.DEFAULT_OVERTIME_UNIT_MINUTES, overtimePay: 5000
  });
  for (const [시간, 분] of [[3, 0], [5, 0], [5, 29]]) {
    const t = M.totals(근무(시간, 분));
    assert.equal(t.dayPortion, 'part');
    assert.match(html, new RegExp(t.amount.toLocaleString('en-US')));
  }
  // 유예 안쪽은 전액이어야 하고, 그 값이 안내에도 적혀 있어야 한다.
  assert.equal(M.totals(근무(5, 30)).dayPortion, 'full');
  assert.equal(M.totals(근무(5, 30)).amount, 75000);
  assert.match(html, /75,000원/);
  // 기준을 넘긴 몫은 추가 급여로 붙는다.
  assert.equal(M.totals(근무(6, 30)).extraAmount, 5000);
  assert.match(html, new RegExp(`유예 ${M.DEFAULT_EARLY_GRACE_MINUTES}분`));
  assert.match(html, new RegExp(`기본 ${M.DEFAULT_EARLY_GRACE_MINUTES}분`));
});

test('조퇴·차감 안내가 실제 계산과 맞고 두 번 깎지 말라고 적는다', () => {
  const { html } = render();
  const section = /id="sm-deduction"([\s\S]*?)<\/section>/.exec(html);
  assert.ok(section, '조퇴·차감 항목이 없습니다.');
  const body = section[1];
  // 예시 숫자를 실제 계산으로 다시 낸다.
  const 통상시급 = M.ordinaryHourlyRate({ payType: 'salaried', monthlySalary: 3000000 });
  assert.match(body, new RegExp(`통상시급 ${통상시급.toLocaleString('en-US')}원`));
  assert.match(body, new RegExp(`2시간\\(120분\\) 조퇴는 ${M.deductionForMinutes(120, 통상시급).toLocaleString('en-US')}원`));
  assert.match(body, new RegExp(`30분은 ${M.deductionForMinutes(30, 통상시급).toLocaleString('en-US')}원`));
  assert.match(body, /시급 × 분 ÷ 60/);
  // 시급 직원은 일찍 퇴근하면 이미 덜 나간다 — 모르면 두 번 깎는다.
  assert.match(body, /두 번 깎입니다/);
  assert.match(body, /미퇴근 기록의 차감은 급여에 잡히지 않습니다/);
  // 정산 표에도 차감이 들어가 있어야 한다.
  assert.match(html, /결근 공제 <b>−<\/b> 근무 차감/);
});

test('다시 열어도 내용이 겹치지 않는다', () => {
  const { api, root } = render();
  const once = (root.innerHTML.match(/id="sm-absence"/g) || []).length;
  api.init();
  assert.equal((root.innerHTML.match(/id="sm-absence"/g) || []).length, once, '두 번 그려졌습니다.');
  api.dispose();
  assert.equal(root.innerHTML, '');
  api.init();
  assert.match(root.innerHTML, /id="sm-absence"/);
});

// ── 매뉴얼로 바꾸며 더한 항목 ──
// 새로 적은 숫자·시각·버튼 이름을 실제 코드에서 다시 뽑아 대조한다.

const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const section = (html, id) => {
  const match = new RegExp(`id="sm-${id}"([\\s\\S]*?)</section>`).exec(html);
  assert.ok(match, `${id} 항목이 없습니다.`);
  return match[1];
};
const UI = (() => {
  const window = {};
  vm.runInNewContext(source('assets/js/attendance-ui.js'), { window, URLSearchParams });
  return window.AttendanceUI;
})();
const at = value => new Date(value).getTime();

// 급여 정산 화면을 실제로 그려서 입금 기준액을 낸다. 매뉴얼 그림의 금액이 화면과 같아야 한다.
function adminPayout({ 월급, 조퇴 }) {
  const nodes = new Map();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', textContent: '', value: '', append() {}, classList: { toggle() {}, add() {} } });
    return nodes.get(id);
  };
  const window = {};
  vm.runInNewContext(source('assets/js/attendance-ui.js'), { window, URLSearchParams });
  const document = { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  const code = source('assets/js/attendance-admin.js').replace('window.AttendanceAdmin = { init, dispose };',
    'window.AttendanceAdmin = { render, payrollRows, records, transferAmount, load: s => { data = s; view = "payroll"; month = "2026-09"; selectedDate = "2026-09-17"; floor = "all"; employeeId = ""; } };');
  vm.runInNewContext(code, { window, document, Intl, URLSearchParams, setTimeout, clearTimeout, navigator: {} });
  const api = window.AttendanceAdmin;
  api.load({
    employees: [{ id: 's1', name: '김수라', role: '', floor: 2, payType: 'salaried', monthlySalary: 월급, breakMinutes: 60, active: true }],
    shifts: [{ id: 'x1', employeeId: 's1', employeeName: '김수라', floor: 2, workDate: '2026-09-17',
      checkInAt: at('2026-09-17T09:00:00+09:00'), checkOutAt: at('2026-09-17T16:00:00+09:00'), breakMinutes: 60,
      payType: 'salaried', payableMinutes: 360, amount: 0, baseAmount: 0, extraAmount: 0, multiplierPercent: 100,
      deductionAmount: 조퇴, deductionReason: '2시간 조퇴', note: '' }],
    openShifts: [], devices: [], specialDays: [],
    absences: [{ id: 's1_2026-09-16', employeeId: 's1', employeeName: '김수라', floor: 2, workDate: '2026-09-16', note: '' }],
    serverNow: at('2026-09-30T10:00:00+09:00')
  });
  api.render();
  assert.match(el('att-content').innerHTML, /근무 차감 \(1건\)/);
  return api.transferAmount(api.payrollRows(api.records()).find(row => row.id === 's1'));
}

test('탭 이름이 매뉴얼이고 처음 보는 사람을 위한 길잡이가 있다', () => {
  const { html } = render();
  assert.match(source('staff-admin.html'), /data-panel="manual">매뉴얼<\/a>/);
  assert.match(source('assets/js/staff-admin.js'), /manual: '매뉴얼'/);
  assert.match(html, /<h2>매뉴얼<\/h2>/);
  assert.match(html, /무엇을 하고 싶으세요/);
  // 목차는 모든 절을 빠짐없이 가리킨다.
  const ids = [...html.matchAll(/<section class="sm-section" id="(sm-[a-z]+)"/g)].map(m => m[1]);
  assert.ok(ids.length >= 15, `절이 너무 적습니다: ${ids.length}`);
  const toc = /<nav class="sm-toc"[\s\S]*?<\/nav>/.exec(html)[0];
  for (const id of ids) assert.match(toc, new RegExp(`href="#${id}"`), `${id} 가 목차에 없습니다.`);
});

test('절 안에 <section> 을 또 두지 않는다', () => {
  // 이 파일의 테스트들이 절을 '</section> 까지'로 잘라 읽는다. 겹치면 절이 중간에서 잘린다.
  const { html } = render();
  assert.equal((html.match(/<section/g) || []).length, (html.match(/class="sm-section"/g) || []).length);
});

test('직원 등록의 급여 유형 예시가 실제 계산과 맞는다', () => {
  const { html } = render();
  const body = section(html, 'employee');
  const 시급 = M.totals({ checkInAt: at('2026-09-17T09:00:00+09:00'), checkOutAt: at('2026-09-17T18:00:00+09:00'),
    breakMinutes: 60, payType: 'hourly', hourlyRate: 12000 });
  assert.match(body, new RegExp(`그날 ${시급.amount.toLocaleString('en-US')}원`));
  const 일당 = M.totals({ checkInAt: at('2026-09-17T09:00:00+09:00'), checkOutAt: at('2026-09-17T18:00:00+09:00'),
    breakMinutes: 0, payType: 'perDiem', dailyPay: 100000 });
  assert.equal(일당.amount, 100000);
  assert.match(body, new RegExp(`20일 → ${(일당.amount * 20).toLocaleString('en-US')}원`));
  // 비워 두면 쓰는 기본값도 실제와 같아야 한다.
  assert.match(body, new RegExp(`${M.DEFAULT_MONTHLY_WORK_HOURS}시간 · ${M.DEFAULT_MONTHLY_WORK_DAYS}일`));
  assert.match(body, /한 시간 넘게/);
});

test('기록 고치기 그림의 금액이 실제 계산과 맞는다', () => {
  // 11시 출근인 직원이 10시 52분에 찍고 7시에 퇴근 · 휴게 1시간 · 시급 12,000원.
  const { html } = render();
  const body = section(html, 'fix');
  const t = M.totals({ checkInAt: at('2026-09-17T10:52:00+09:00'), checkOutAt: at('2026-09-17T19:00:00+09:00'),
    breakMinutes: 60, payType: 'hourly', hourlyRate: 12000, scheduledStarts: [11 * 60] });
  assert.equal(t.earlyMinutes, 8);
  assert.match(body, new RegExp(`${UI.duration(t.payableMinutes)} · 휴게 60분`));
  assert.match(body, new RegExp(`12,000원/시간 · ${t.amount.toLocaleString('en-US')}원 · 일찍 출근 ${t.earlyMinutes}분 제외`));
});

test('급여 정산 그림의 금액이 관리 화면 계산과 같다', () => {
  // 그림: 월급 300만원 · 결근 하루 · 2시간 조퇴 한 번.
  const { html } = render();
  const body = section(html, 'payroll');
  const 월급 = 3000000;
  const 결근 = M.dailyDeduction({ payType: 'salaried', monthlySalary: 월급 });
  const 조퇴 = M.deductionForMinutes(120, M.ordinaryHourlyRate({ payType: 'salaried', monthlySalary: 월급 }));
  const 입금 = adminPayout({ 월급, 조퇴 });
  assert.equal(입금, 월급 - 결근 - 조퇴);
  for (const n of [월급, 결근, 조퇴, 입금]) {
    assert.match(body, new RegExp(n.toLocaleString('en-US')), `${n} 이 그림에 없습니다`);
  }
});

test('관리 화면·태블릿의 시간 규칙이 코드와 같다', () => {
  const { html } = render();
  // 퇴근 누락 기준. 관리 화면의 알림과 태블릿이 서버와 같은 시간을 쓴다.
  const 누락 = M.FORGOTTEN_SHIFT_MS / 3600000;
  assert.match(source('assets/js/attendance-admin.js'), new RegExp(`const FORGOTTEN_SHIFT_MS = ${누락} \\* 3600000;`));
  assert.match(section(html, 'daily'), new RegExp(`${누락}시간</b>이 지나도록`));
  assert.match(section(html, 'fix'), new RegExp(`${누락}시간`));
  // 태블릿은 누락된 근무의 퇴근을 이 문구로 막는다.
  assert.match(source('functions/attendance.js'), /퇴근 누락으로 넘어간 근무입니다/);
  assert.match(section(html, 'trouble'), /퇴근 누락으로 넘어간 근무입니다/);
  // 관리자가 넣는 한 기록은 36시간까지.
  assert.equal(M.MAX_SHIFT_MS, 36 * 3600000);
  assert.match(section(html, 'fix'), /36시간/);
  // 이른 출근은 한 시간 안쪽만 뺀다. 예전 안내의 '세 시간'은 틀린 말이었다.
  assert.equal(M.EARLY_CLOCK_IN_WINDOW_MINUTES, 60);
  assert.match(section(html, 'dailyworker'), /한 시간 넘게/);
  assert.doesNotMatch(html, /세 시간 넘게/);
  // 새로고침 주기.
  assert.match(source('assets/js/attendance-admin.js'), /load\(true\); \}, 60000\)/);
  assert.match(section(html, 'screen'), /1분마다/);
  assert.match(source('assets/js/attendance-kiosk.js'), /loadOrders\(\); \} \}, 15000\)/);
  assert.match(section(html, 'daily'), /15초마다/);
  assert.match(source('assets/js/attendance-kiosk.js'), /const ORDERS_MS = 180000;/);
  assert.match(section(html, 'start'), /3분마다/);
  assert.match(source('assets/js/attendance-bookings.js'), /setInterval\(sync, 5 \* 60000\)/);
  assert.match(source('assets/js/attendance-bookings-admin.js'), /setInterval\(refresh, 5 \* 60000\)/);
  assert.match(section(html, 'reservations'), /5분마다/);
});

test('퇴근을 빠뜨린 날의 처리를 실제 동작대로 적는다', () => {
  const { html } = render();
  const 누락 = M.FORGOTTEN_SHIFT_MS / 3600000;
  // 태블릿은 누락된 사람에게 출근 칸을 띄우고, 날짜를 넘긴 퇴근에는 한 번 더 묻는다.
  assert.match(source('assets/js/attendance-kiosk.js'), /forgotten \? '퇴근 누락'/);
  assert.match(source('assets/js/attendance-kiosk.js'), /날짜를 넘긴 근무입니다/);
  const daily = section(html, 'daily');
  assert.match(daily, /다음 출근은 막히지 않습니다/);
  assert.match(daily, new RegExp(`${누락}시간</b>이 지나도록`));
  assert.match(daily, /날짜를 넘긴 근무/);
  assert.match(section(html, 'fix'), /퇴근 누락/);
  assert.match(section(html, 'trouble'), /내 칸이 <b>퇴근 누락<\/b>으로 떠요/);
  assert.match(section(html, 'rules'), /퇴근 누락을 쌓아 두지 마세요/);
  assert.match(section(html, 'glossary'), new RegExp(`출근하고 ${누락}시간이 지나도록`));
  // 옛 안내(관리자가 고칠 때까지 출근도 못 찍는다)는 더 이상 맞지 않는다.
  assert.doesNotMatch(html, /그동안 일한 날은 기록이 없습니다/);
  assert.doesNotMatch(html, /출근 후 36시간이 지났습니다/);
});

test('태블릿 주소가 실제 매장 값으로 열린다', () => {
  const { html } = render();
  assert.equal(UI.setupStore('?store=suragan'), 2);
  assert.equal(UI.setupStore('?store=doldam'), 1);
  assert.equal(UI.storeName(2), '궁중수라간');
  assert.match(section(html, 'start'), /궁중수라간은 <code>attendance\.html\?store=suragan<\/code>, 돌담명가는 <code>attendance\.html\?store=doldam<\/code>/);
});

test('매장 관리 화면에 없는 버튼을 안내하지 않는다', () => {
  // 근태 화면의 '태블릿 화면 ↗'은 매장 관리 화면에서 CSS 로 숨겨져 있다. 대신 맨 위 '출퇴근 화면 ↗'을 쓴다.
  const { html } = render();
  assert.match(source('assets/css/staff-admin.css'), /\.staff-app \.att-topline>\.att-filters>a\{display:none\}/);
  assert.doesNotMatch(html, /태블릿 화면 ↗/);
  assert.match(source('staff-admin.html'), />출퇴근 화면 ↗</);
  assert.match(section(html, 'screen'), /출퇴근 화면 ↗/);
});

test('예약 안내가 실제 제한과 같다', () => {
  const { html } = render();
  const body = section(html, 'reservations');
  const { bookingInput } = require('../../attendanceBookings');
  const now = at('2026-09-30T10:00:00+09:00');
  const base = { requestId: '8b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: '홍길동', time: '12:00', menu: '한정식', people: 2 };
  assert.doesNotThrow(() => bookingInput({ ...base, date: '2026-09-30' }, now));
  assert.throws(() => bookingInput({ ...base, date: '2027-10-01' }, now));
  assert.match(body, /오늘부터 1년 안/);
  // 건수에 들어가는 상태.
  assert.match(source('functions/attendanceBookings.js'), /const ACTIVE = new Set\(\['requested', 'confirmed', 'completed'\]\)/);
  assert.match(body, /예약 신청 · 확정 · 이용 완료/);
});

test('직원 공용 예약장 안내가 실제 동작과 같다', () => {
  const { html } = render();
  const body = section(html, 'reservations');
  const board = require('../../reservationBoard');
  const model = require('../../reservationBoardModel');
  const page = source('assets/js/reservation-board.js');
  const help = page.slice(page.indexOf('const HELP = ['), page.indexOf('const store = {'));
  // 새로고침 주기: 서버가 알려 주는 값과 화면의 기본값이 같고, 안내도 같은 숫자를 쓴다.
  assert.equal(board.POLL_MS, 120000);
  assert.match(page, /pollMs: 120000/);
  assert.match(body, /예약장은 <b>2분마다<\/b>/);
  assert.match(help, /2분마다/);
  // 낮/밤 기준.
  assert.equal(model.LUNCH_UNTIL, '16:00');
  assert.match(page, /const LUNCH_UNTIL = '16:00';/);
  assert.equal(model.mealOf('15:59'), 'lunch');
  assert.equal(model.mealOf('16:00'), 'dinner');
  assert.match(body, /16시 전은 낮/);
  assert.match(help, /16시 전/);
  // 링크를 바꾸면 이전 링크가 막히기까지 걸리는 시간(서버의 링크 기억 시간).
  assert.equal(board.SHARE_CACHE_MS, 30000);
  assert.match(body, /<b>30초 안에<\/b> 막히고/);
  assert.match(source('assets/js/reservation-board-admin.js'), /이전 링크는 30초 안에 막히고/);
  // 취소 경고는 그날만, 「오늘 그만 보기」는 휴대폰별.
  assert.match(page, /data-act="cancel-mute">\$\{t\('오늘 그만 보기'\)\}</);
  assert.match(page, /saved\.date === S\.today/);
  assert.match(body, /취소된 그날에만/);
  assert.match(body, /오늘 그만 보기/);
  // 삭제는 숨김이고, 네이버 예약은 룸·비고만.
  assert.match(source('functions/reservationBoard.js'), /tx\.update\(ref, \{ deleted: true/);
  assert.match(body, /숨겨질 뿐 기록이 남아/);
  assert.match(body, /<b>룸<\/b>과 <b>비고<\/b>만/);
  // 네이버 손님 번호: 날짜 조회 피드의 phone 을 넘기고, 화면은 ☎ 로 건다.
  assert.match(source('functions/attendanceBookings.js'), /\{ phone: row\.phone \}/);
  assert.match(source('functions/reservationBoardModel.js'), /phone: typeof row\.phone === 'string' \? row\.phone : ''/);
  assert.match(body, /네이버 손님 <b>전화번호<\/b>도 보이고/);
  assert.match(help, /네이버 손님도 전화번호가 보입니다/);
  // 화면에 실제로 있는 버튼 이름만 안내한다.
  for (const label of ['공유 링크 만들기', '링크 복사', '새 링크 만들기', '구글 시트에서 지금까지의 예약 가져오기', '미리보기']) {
    assert.match(source('assets/js/reservation-board-admin.js'), new RegExp(label), label);
    assert.match(body, new RegExp(label), label);
  }
  for (const label of ['＋ 예약 등록', '하루', '일주일', '달력', '오늘 그만 보기']) assert.match(page, new RegExp(label), label);
  // 한 줄 입력: 안내에 적은 예시와 규칙이 실제로 그렇게 나뉜다.
  const quick = require('../../../assets/js/reservation-quick-entry.js');
  const example = '홍길동 12월18일 금요일 6시 20~24명 1층 소고기 010-0000-0000';
  const parsed = quick.parse(example, { today: '2026-11-22' }).fields;
  assert.deepEqual([parsed.name, parsed.date, parsed.time, parsed.people, parsed.room, parsed.menu, parsed.phone], ['홍길동', '2026-12-18', '18:00', 24, '1층', '소고기', '010-0000-0000']);
  assert.equal(quick.EVENING_UP_TO, 9);
  for (const text of [body, help]) assert.ok(text.includes(example), '안내 예시가 실제 예시와 다릅니다.');
  assert.match(body, /1~9시는 저녁/);
  assert.match(help, /1~9시는 저녁으로 봅니다\(6시 → 18:00\)/);
  assert.match(body, /「20~24명」은 24명/);
  // 순서가 뒤섞인 예시도 안내대로 읽힌다.
  const mixed = quick.parse('6시30분 홍길동4명 특수부위 오늘', { today: '2026-11-22' }).fields;
  assert.deepEqual([mixed.time, mixed.name, mixed.people, mixed.menu, mixed.date], ['18:30', '홍길동', 4, '특수부위', '2026-11-22']);
  for (const text of [body, help]) assert.ok(text.includes('「6시30분 홍길동4명 특수부위 오늘」'));
  assert.match(body, /<b>오늘·내일·모레<\/b>가 표시/);
  // 빈 칸이 있어도 저장되고, 빠진 정보는 한 번만 묻는다.
  assert.match(page, /window\.ReservationQuickEntry\.NO_NAME/);
  assert.match(page, /!form\.dataset\.missingAsked && askMissing\(form, 'save'\)/);
  assert.doesNotMatch(page, /예약자명을 적어 주세요/);
  assert.match(body, /빈 칸이 있어도 저장됩니다/);
  assert.match(body, /<b>빠진 정보가 있어요<\/b> 창이 한 번/);
  assert.match(help, /빈 칸이 있어도 저장됩니다/);
  assert.match(help, /한 번만 「빠진 정보가 있어요」 창/);
  for (const text of [body, help]) assert.match(text, new RegExp(quick.ASK_IF_EMPTY.map(([, label]) => label).join('·')));
  assert.match(page, /placeholder="\$\{esc\(t\('예: 홍길동 12월18일 금요일 6시 20~24명 1층 소고기 010-0000-0000'\)\)\}"/);
  // 네이버 쿠폰: 오너비스타 피드의 coupons 를 넘기고, 안내에 적은 짧은 이름 규칙이 화면 규칙과 같다.
  assert.match(source('functions/attendanceBookings.js'), /coupons: couponNames\(row\.coupons\)/);
  const couponLabel = eval(page.match(/const couponLabel = (name => \{[^\n]+\});/)[1]);
  assert.equal(couponLabel('네이버 리뷰 육사시미 증정 쿠폰'), '리뷰 육사시미 증정');
  assert.equal(couponLabel('네이버 쿠폰'), '네이버 쿠폰');
  assert.match(body, /🎟 쿠폰 · 리뷰 육사시미 증정/);
  assert.match(help, /🎟 쿠폰 · 리뷰 육사시미 증정/);
  // 네이버 요청사항: 피드의 request 를 넘기고, 카드·상세에 안내와 같은 이름으로 보인다.
  assert.match(source('functions/attendanceBookings.js'), /request: text\(row\.request\.trim\(\), REQUEST_MAX\)/);
  assert.match(page, /<span>\$\{t\('💬 요청 ·'\)\} \$\{esc\(item\.request\)\}<\/span>/);
  assert.match(page, /\[t\('요청사항'\), item\.request\]/);
  for (const text of [body, help]) {
    assert.match(text, /💬 요청 · 창가 자리 부탁드려요/);
    assert.match(text, /두 줄까지/);
    assert.match(text, /직원끼리만/);
  }
  assert.match(source('assets/css/reservation-board.css'), /\.rb-card-request>span\{[^}]*-webkit-line-clamp:2/);
  // 시트 가져오기가 읽는 첫 줄 칸 이름과 안내가 같다.
  assert.deepEqual(Object.values(model.SHEET_COLUMNS), ['날짜', '낮/밤', '예약시간', '예약자명', '연락처', '인원', '메뉴', '예약경로', '비고', '예약상태', '룸', '예약자']);
  assert.match(source('assets/js/reservation-board-admin.js'), /날짜 · 낮\/밤 · 예약시간 · 예약자명 · 연락처 · 인원 · 메뉴 · 예약경로 · 비고 · 예약상태 · 룸 · 예약자/);
});

test('특수일 배율 범위가 실제 검증과 같다', () => {
  const { html } = render();
  const day = percent => M.specialDayInput({ workDate: '2026-09-17', label: '추석', multiplierPercent: percent, appliesTo: 'both', note: '' });
  assert.doesNotThrow(() => day(50));
  assert.doesNotThrow(() => day(500));
  assert.throws(() => day(49));
  assert.throws(() => day(501));
  assert.match(section(html, 'special'), /0\.5배부터 5배까지/);
});

test('용어 풀이의 숫자가 실제 기본값과 같다', () => {
  const { html } = render();
  const body = section(html, 'glossary');
  assert.match(body, new RegExp(`${M.ordinaryHourlyRate({ payType: 'salaried', monthlySalary: 3000000 }).toLocaleString('en-US')}원`));
  assert.match(body, new RegExp(`${M.DEFAULT_MONTHLY_WORK_HOURS}시간`));
  assert.match(body, new RegExp(`${M.DEFAULT_MONTHLY_WORK_DAYS}일`));
  assert.match(body, new RegExp(`기본 ${M.DEFAULT_EARLY_GRACE_MINUTES}분`));
  assert.match(body, new RegExp(`기본 ${M.DEFAULT_DAILY_BASE_MINUTES / 60}시간`));
  // 3.3% = 소득세 3% + 지방소득세 0.3%
  assert.equal(M.WITHHOLDING_PER_MILLE, 33);
  assert.match(body, /소득세 3% \+ 지방소득세 0\.3%/);
});

test('확인이 필요한 근무 팝업 안내의 기준이 관리 화면 코드와 같다', () => {
  const { html } = render();
  const admin = fs.readFileSync(path.join(root, 'assets/js/attendance-admin.js'), 'utf8');
  const stale = Number(/const STALE_OPEN_HOURS = (\d+);/.exec(admin)[1]);
  const doubleTap = Number(/const DOUBLE_TAP_MINUTES = (\d+);/.exec(admin)[1]);
  assert.match(html, new RegExp(`출근한 지 ${stale}시간이 지났는데 퇴근 기록이 없는 근무`));
  assert.match(html, new RegExp(`<b>${doubleTap}분 안에</b> 붙어 찍힌`));
  assert.match(html, /같은 날 퇴근한 뒤에는 다시 출근할 수 없습니다/);
  assert.match(html, /다른 분 출근하기/);
  // 알림(12시간)은 태블릿이 새 출근을 받기 시작하는 시점(18시간)보다 먼저 뜬다.
  assert.ok(stale * 3600000 < M.FORGOTTEN_SHIFT_MS);
});

test('다른 매장 추가 근무 안내의 예시 금액이 실제 계산과 같다', () => {
  const { html } = render();
  const example = M.totals({ payType: 'perDiem', extraShift: true, overtimeHourlyRate: 12000, breakMinutes: 0,
    checkInAt: 0, checkOutAt: (4 * 60 + 30) * 60000 });
  assert.equal(example.amount, 54000);
  assert.match(html, new RegExp(`초과 시급 12,000원에 4시간 30분이면 ${example.amount.toLocaleString('ko-KR')}원`));
  assert.match(html, /따로 설정하지 않아도 <b>두 매장 태블릿에 모두<\/b>/);
  assert.match(html, /초과 시급이 비어 있으면<\/b> 다른 매장 출근이 막히니/);
});

// 매장 관리가 「준비하고 있습니다」에서 멈추면(인터넷 끊김·구글 막힘·오래된 브라우저) 까닭을 보이는 칸(staff-admin.html).
function staffAdminHtml() {
  // 윈도에서 받은 사본은 줄 끝이 \r\n 이라 맞춰 읽는다.
  return fs.readFileSync(path.join(root, 'staff-admin.html'), 'utf8').replace(/\r\n/g, '\n');
}
function stuckScript(html = staffAdminHtml()) {
  const start = html.indexOf('<script>\n  // 화면이 「준비하고 있습니다」에서 멈추면');
  assert.ok(start > 0 && start < html.indexOf('firebase-app-compat.js'), '로그인 도구보다 먼저 실린다');
  return html.slice(start + '<script>'.length, html.indexOf('</script>', start));
}

test('매장 관리 멈춤 안내: 옛 문법으로만 쓰고, 매뉴얼의 기다리는 초는 코드와 같다', () => {
  const script = stuckScript();
  // 오래된 브라우저에서도 이 칸은 돌아야 한다: 화살표 함수·let/const·템플릿 문자열·?.(문자열 속 검사 하나 빼고)를 쓰지 않는다.
  const code = script.replace(/new Function\('[^']*'\)/, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /=>|\blet\b|\bconst\b|`|\?\.|\?\?/);
  new vm.Script(script);
  const seconds = Number(/}, (\d+)000\);\n  }\)\(\);/.exec(script)?.[1]);
  assert.equal(seconds, 12);
  const manual = fs.readFileSync(path.join(root, 'assets/js/staff-manual.js'), 'utf8');
  assert.ok(manual.includes(`<b>${seconds}초</b> 뒤 화면에 까닭과 브라우저 이름, <b>그 컴퓨터 시각</b>이 뜨고`));
});

// 멈춘 화면에서 이 사이트·구글 로그인 서버에 닿는지 물어보고 까닭을 가르는지, 가짜 브라우저로 돌려 본다.
// net: 주소 → 'ok' | 'fail' | 'hang'(답이 없음)
async function runStuck({ firebase, net }) {
  const timers = [];
  const element = () => ({ style: {}, textContent: '', children: [], appendChild(child) { this.children.push(child); } });
  const box = Object.assign(element(), { hidden: false, innerHTML: '…', className: '' });
  const asked = [];
  const window = {
    addEventListener() {},
    firebase,
    fetch(url, options) {
      asked.push({ url, options });
      const how = net(url);
      if (how === 'ok') return Promise.resolve({ type: 'opaque' });
      if (how === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
      return new Promise(() => {});
    },
  };
  vm.runInNewContext(stuckScript(), {
    window,
    document: { getElementById: id => (id === 'staff-loading' ? box : null), createElement: element },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0' },
    location: { reload() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, done: false }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].done = true; },
  });
  const fire = ms => timers.filter(t => t.ms === ms && !t.done).forEach(t => { t.done = true; t.fn(); });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  fire(12000);
  const [card] = box.children;
  const [title, text, , info] = card.children;
  const waiting = text.textContent;
  await flush();
  fire(8000); // 답이 없던 곳은 8초에 「안 됨」으로 친다
  await flush();
  return { title: title.textContent, waiting, reason: text.textContent, info: info.textContent, asked };
}

test('매장 관리 멈춤 안내: 인터넷이 끊겼는지, 구글 로그인 서버가 막혔는지 가려서 알린다', async () => {
  const site = url => url.startsWith('./');
  const offline = await runStuck({ firebase: undefined, net: () => 'fail' });
  assert.equal(offline.title, '매장 관리 화면을 열지 못했습니다');
  assert.match(offline.waiting, /까닭을 확인하고 있습니다/);
  assert.match(offline.reason, /^이 컴퓨터에서 인터넷이 되지 않습니다/);
  assert.match(offline.info, /엣지 135 · 이 컴퓨터 시각: \d{4}-\d\d-\d\d \d\d:\d\d · 이 사이트 연결: 안 됨 · 구글 로그인 서버: 안 됨/);

  // 이 사이트 확인은 서비스워커가 저장해 둔 사본으로 답하지 못하게 저장 안 된 주소(?probe=)로, 저장하지 말고 묻는다.
  const [siteAsk, googleAsk] = offline.asked;
  assert.match(siteAsk.url, /^\.\/staff-admin-manifest\.json\?probe=\d+$/);
  assert.equal(siteAsk.options.cache, 'no-store');
  assert.match(googleAsk.url, /^https:\/\/identitytoolkit\.googleapis\.com\/\?probe=\d+$/);
  const precache = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(!precache.includes("'./staff-admin-manifest.json?"), '확인용 주소가 precache 에 있으면 끊겨도 「됨」이 된다');

  const googleBlocked = await runStuck({ firebase: {}, net: url => (site(url) ? 'ok' : 'hang') });
  assert.match(googleBlocked.reason, /^구글 로그인 서버\(googleapis\.com\)에 닿지 못합니다/);
  assert.match(googleBlocked.info, /이 사이트 연결: 됨 · 구글 로그인 서버: 안 됨/);

  const noSdk = await runStuck({ firebase: undefined, net: () => 'ok' });
  assert.match(noSdk.reason, /^로그인 도구를 불러오지 못했습니다/);

  const authStuck = await runStuck({ firebase: {}, net: () => 'ok' });
  assert.match(authStuck.reason, /^로그인 상태를 읽다가 멈췄습니다/);
  assert.match(authStuck.info, /이 사이트 연결: 됨 · 구글 로그인 서버: 됨/);

  // 매뉴얼은 화면에 뜨는 까닭 문구를 그대로 가리킨다.
  const manual = fs.readFileSync(path.join(root, 'assets/js/staff-manual.js'), 'utf8');
  for (const words of ['인터넷이 되지 않습니다', '구글 로그인 서버에 닿지 못합니다', '로그인 상태를 읽다가 멈췄습니다']) {
    assert.ok(manual.includes(`「<b>${words}</b>」가 뜨면`), words);
    assert.ok([offline, googleBlocked, authStuck].some(r => r.reason.replace(/\(googleapis\.com\)/, '').includes(words)), words);
  }
});

// 2026-12-21 매장 PC 가 www.gstatic.com 에서 로그인 도구를 못 받아 매장 관리가 열리지 않았다.
test('매장 관리는 로그인 도구(Firebase)를 www.gstatic.com 이 아니라 이 사이트에서 싣는다', () => {
  const html = staffAdminHtml();
  assert.doesNotMatch(html, /src="https?:\/\/www\.gstatic\.com/);
  const srcs = [...html.matchAll(/<script src="(\.\/assets\/vendor\/firebase\/([\d.]+)\/[^"]+)"/g)];
  assert.deepEqual(srcs.map(m => path.basename(m[1])), ['firebase-app-compat.js', 'firebase-auth-compat.js']);
  for (const [, src, version] of srcs) {
    const file = path.join(root, src);
    assert.ok(fs.existsSync(file), src);
    assert.ok(fs.statSync(file).size > 20000, `${src} 가 비었거나 잘렸다`);
  }
  // 폴더 이름의 판 번호와 파일 안의 판 번호가 같아야 한다(다른 판을 잘못 넣지 않게).
  const app = fs.readFileSync(path.join(root, srcs[0][1]), 'utf8');
  assert.ok(app.includes(`"${srcs[0][2]}"`), '앱 파일 안의 판 번호');
  // 로그인 도구가 매장 관리 코드보다 먼저 실린다.
  assert.ok(html.indexOf('firebase-auth-compat.js') < html.indexOf('assets/js/staff-admin.js'));
});
