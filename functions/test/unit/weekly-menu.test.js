'use strict';

// 주간 수라상 식단표(상세페이지용)를 편집기에서 받는다 (2026-12-03).
// 예전 menu.html 은 카톡 캡처를 AI 로 읽어 다섯 칸을 채웠다. 이제 편집기 식단으로 채우고
// 같은 마크업으로 그린다. 편집기 정리(오타 검수·수동 저장·시작 창 빼기, 고급 AI 숨김)도 같이 지킨다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const W = require(path.join(root, 'assets/js/weekly-menu.js'));
const editor = read('editor.html');
const manual = read('imwebmanual.html');

const d = (m, day) => new Date(2026, m - 1, day);
const entry = (date, extra) => ({ date, arrival: '', main: '메인', soup: '국', sides: ['반찬1', '반찬2'], salad: '샐러드', ...extra });

test('월~금 다섯 칸: 식단, 공란, 휴무(휴무일 표·「휴무」라고 적은 날), 도착일', () => {
  const closed = { '2026-12-25': '성탄절' };
  const key = dt => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  const weeks = W.buildWeeks([
    { date: d(12, 21), entry: entry('12/21 (월)', { arrival: '12/22 (화)', main: '찜닭', sides: [' 해물까스 ', '', '가지볶음'] }) },
    { date: d(12, 23), entry: entry('12/23 (수)', { main: '송년 휴무', soup: '', sides: [], salad: '' }) },
    { date: d(12, 24), entry: entry('12/24 (목)', { arrival: '12/26 (토) 도착' }) },
    { date: d(12, 25), entry: entry('12/25 (금)') },
    { date: d(12, 26), entry: entry('12/26 (토)') }
  ], {
    closedName: dt => closed[key(dt)] || '',
    looksLikeHoliday: e => /휴무/.test(e.main),
    holidayLabel: (dt, e) => closed[key(dt)] || e.main
  });
  assert.equal(weeks.length, 1, '토요일은 칸이 없다');
  const [week] = weeks;
  assert.equal(week.key, '2026-12-21');
  assert.equal(week.label, '12/21 (월) ~ 12/25 (금)');
  assert.deepEqual(week.days.map(x => x.id), ['mon', 'tue', 'wed', 'thu', 'fri']);
  const [mon, tue, wed, thu, fri] = week.days;
  assert.deepEqual({ date: mon.date, arrival: mon.arrival, main: mon.main, sides: mon.sides, isEmpty: mon.isEmpty, isHoliday: mon.isHoliday },
    { date: '12/21 (월)', arrival: '12/22 (화) 도착', main: '찜닭', sides: '해물까스, 가지볶음', isEmpty: false, isHoliday: false });
  assert.equal(tue.isEmpty, true, '편집기에 없는 날은 공란');
  assert.equal(tue.date, '12/22 (화)');
  assert.deepEqual([wed.isHoliday, wed.holidayMessage], [true, '송년 휴무입니다.']);
  assert.equal(thu.arrival, '12/26 (토) 도착', '「도착」을 두 번 붙이지 않는다');
  assert.deepEqual([fri.isHoliday, fri.holidayMessage, fri.main], [true, '성탄절 휴무입니다.', ''], '휴무일 표에 있으면 식단이 있어도 휴무');
});

test('도착일이 비면 다음 날, 달을 넘는 주도 한 주로 묶고 날짜순', () => {
  const weeks = W.buildWeeks([
    { date: d(12, 1), entry: entry('12/1 (화)') },
    { date: d(11, 30), entry: entry('11/30 (월)') },
    { date: d(11, 20), entry: entry('11/20 (금)') }
  ]);
  assert.deepEqual(weeks.map(w => w.key), ['2026-11-16', '2026-11-30']);
  assert.equal(weeks[1].days[0].arrival, '12/1 (화) 도착');
  assert.equal(weeks[1].days[1].arrival, '12/2 (수) 도착');
  assert.equal(weeks[0].days[4].arrival, '11/21 (토) 도착', '금요일 다음 날은 토요일(홈페이지와 같다)');
});

test('휴무 문구', () => {
  assert.equal(W.holidayMessage('성탄절'), '성탄절 휴무입니다.');
  assert.equal(W.holidayMessage('추석 연휴'), '추석 연휴 휴무입니다.');
  assert.equal(W.holidayMessage('여름휴가'), '여름휴가입니다.');
  assert.equal(W.holidayMessage('송년 휴무.'), '송년 휴무입니다.');
  assert.equal(W.holidayMessage(''), '공휴일로 인하여 휴무입니다.', '예전 menu.html 기본 문구');
});

test('처음 고르는 주: 이번 주 → (주말이면) 다음 주 → 마지막 주', () => {
  const weeks = W.buildWeeks([d(12, 7), d(12, 14), d(12, 21)].map(date => ({ date, entry: entry('') })));
  assert.equal(W.defaultWeekIndex(weeks, new Date(2026, 11, 16, 15)), 1, '수요일 → 그 주');
  assert.equal(W.defaultWeekIndex(weeks, new Date(2026, 11, 18, 23)), 1, '금요일 밤 → 그 주');
  assert.equal(W.defaultWeekIndex(weeks, new Date(2026, 11, 19)), 2, '토요일 → 다음 주');
  assert.equal(W.defaultWeekIndex(weeks, new Date(2027, 0, 5)), 2, '앞으로 식단이 없으면 마지막 주');
  assert.equal(W.defaultWeekIndex([], new Date()), -1);
  assert.equal(W.relativeLabel(weeks[1], new Date(2026, 11, 16)), '이번 주');
  assert.equal(W.relativeLabel(weeks[2], new Date(2026, 11, 16)), '다음 주');
  assert.equal(W.relativeLabel(weeks[0], new Date(2026, 11, 16)), '지난주');
});

test('카드 마크업: 다섯 칸 + 안내 카드, 공란·휴무 카드, 글자는 이스케이프', () => {
  const [week] = W.buildWeeks([
    { date: d(12, 7), entry: entry('12/7 (월)', { main: '<b>태그</b> & "따옴표"' }) },
    { date: d(12, 9), entry: entry('12/9 (수)', { main: '휴무' }) }
  ], { looksLikeHoliday: e => e.main === '휴무', holidayLabel: () => '임시' });
  const html = W.cardsHtml(week.days);
  assert.equal((html.match(/h-\[285px\]/g) || []).length, 6);
  assert.equal((html.match(/>공 란</g) || []).length, 3, '화·목·금');
  assert.match(html, />임시 휴무입니다\.</);
  assert.match(html, /&lt;b&gt;태그&lt;\/b&gt; &amp; &quot;따옴표&quot;/);
  assert.doesNotMatch(html, /<b>태그/);
  assert.match(html, /건강한 한 주의 시작/);
  assert.doesNotMatch(html, /undefined|null|NaN/);
});

test('그림 크기·파일 이름이 매뉴얼·편집기 안내와 같다', () => {
  const size = `${W.WIDTH * W.PIXEL_RATIO}×${W.HEIGHT * W.PIXEL_RATIO}`;
  assert.equal(size, '1720×2200', '예전 menu.html(860×1100, 2배)과 같은 크기');
  assert.ok(manual.includes(`(${size}, 이름은`), '아임웹 매뉴얼');
  assert.ok(editor.includes(`그림(${size})을`), '편집기 창 안내');
  const name = W.fileName({ key: '2026-12-07' });
  assert.equal(name, '궁중수라간_주간식단표_2026-12-07.png');
  assert.ok(manual.includes(`<code>${name}</code>`));
  const page = W.pageHtml([]);
  assert.match(page, new RegExp(`#capture-area\\{width:${W.WIDTH}px;height:${W.HEIGHT}px;`));
  // 예전 menu.html 과 같은 도구로 그린다
  assert.match(page, /<script src="https:\/\/cdn\.tailwindcss\.com"><\/script>/);
  assert.match(page, /html-to-image\/1\.11\.11\/html-to-image\.min\.js/);
  assert.match(page, /orioncactus\/pretendard\/dist\/web\/static\/pretendard\.css/);
});

test('편집기: 「이미지 만들기」의 주간 식단표 버튼, 모든 달 식단, 편집기 휴무 규칙', () => {
  assert.match(editor, /<button type="button" class="tool-btn weekly-menu-btn" onclick="openWeeklyMenuModal\(\)"><b>🗓 주간 식단표<\/b><small>상세페이지용 · 월~금<\/small><\/button>/);
  assert.match(editor, /<script src="\.\/assets\/js\/weekly-menu\.js\?v=[^"]+"><\/script>/);
  assert.match(editor, /id="weekly-menu-modal"/);
  const items = editor.slice(editor.indexOf('function weeklyMenuItems(){'), editor.indexOf('function buildWeeklyMenuWeeks(){'));
  assert.match(items, /state\.months\.forEach/, '선택한 달만이 아니라 모든 달(달을 넘는 주)');
  const build = editor.slice(editor.indexOf('function buildWeeklyMenuWeeks(){'), editor.indexOf('function fitWeeklyMenuStage(){'));
  assert.match(build, /closedName: dt=>isBusinessClosedDate\(dt\) \? getBusinessClosedName\(dt\) : ''/);
  assert.match(build, /looksLikeHoliday: looksLikeHolidayEntry/);
  assert.match(build, /holidayLabel: holidayLabelFor/);
  for (const name of ['openWeeklyMenuModal', 'renderWeeklyMenuPreview', 'downloadWeeklyMenu', 'shareWeeklyMenu']) {
    assert.match(editor, new RegExp(`function ${name}\\(`), name);
  }
  assert.match(manual, /<strong>\[🗓 주간 식단표\]<\/strong>/, '매뉴얼 버튼 이름');
});

test('편집기 정리: 오타 검수·수동 저장·시작 창을 빼고, 고급 AI 설정·JSON 은 숨긴다', () => {
  assert.doesNotMatch(editor, /오타|proof-modal|openProofModal|runAiProofread|applySafeAutofix/);
  assert.doesNotMatch(editor, /지금 저장<|Firebase 에서 다시 불러오기|function reloadFromCloud/);
  assert.match(editor, /onclick="saveToCloudNowManual\(\)"/, '저장 실패 때 빨간 저장 표시를 눌러 다시 저장하는 것은 남긴다');
  assert.doesNotMatch(editor, /queueProgramLinksPopup|hideProgramLinksToday|오늘 다시 보지 않기/, '열 때마다 뜨던 업무 링크 창');
  assert.match(editor, /onclick="showProgramLinksPopup\(\)">업무 링크<\/button>/, '오른쪽 위 버튼으로는 연다');
  assert.equal((editor.match(/<details class="ai-advanced" hidden>/g) || []).length, 2);
  assert.match(editor, /\.ai-advanced\[hidden\]\{display:none;\}/, '.ai-advanced 의 display:block 보다 이겨야 숨겨진다');
  const popup = editor.slice(editor.indexOf('id="program-links-modal"'), editor.indexOf('<div id="sidebar">'));
  assert.doesNotMatch(popup, /menu\.html|gjsuraganmenu|%ED%85%9C%ED%94%8C%EB%A6%BF/, '옮겨졌거나 그만 쓰는 화면 링크');
  const links = read('links.html');
  assert.doesNotMatch(links, /path: 'menu\.html'|gjsuraganmenu/);
});
