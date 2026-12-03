'use strict';

// 메뉴 이미지(상품 등록용): 편집기 식단 그대로 메뉴 템플릿 생성기와 같은 그림을 그려 바로 받는다 (2026-12-03).
// 예전에는 홈페이지 식단표 글씨를 긁어 템플릿.html 에 붙여넣고 「마법 자동분류」로 나눴다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const M = require(path.join(root, 'assets/js/menu-image.js'));

test('편집기 식단 한 칸을 템플릿 칸으로 바꾼다', () => {
  assert.deepEqual(M.fromEntry({ date: '12/7 (월)', arrival: '12/8 (화)', main: ' 제육볶음 ', soup: '된장국', sides: ['김치', '', ' 멸치볶음 '], salad: '샐러드 & 드레싱' }), {
    date: '12/7 (월)', delivery: '12/8 (화) 도착', main1: '제육볶음', main2: '된장국', sides: '김치\n멸치볶음', bottom: '샐러드 & 드레싱'
  });
  assert.deepEqual(M.fromEntry({ date: '12/7 (월)' }), { date: '12/7 (월)', delivery: '', main1: '', main2: '', sides: '', bottom: '' }, '빈 칸은 빈 글자(undefined 없음)');
});

test('파일 이름은 템플릿과 같다', () => {
  assert.equal(M.fileName({ date: '12/7 (월)' }, null), '메뉴_127월.png');
  assert.equal(M.fileName({ date: '12/7 (월)' }, 0), '메뉴_01_127월.png');
  assert.equal(M.fileName({ date: '12/10 (목)' }, 11), '메뉴_12_1210목.png');
});

test('그림 코드는 한 곳(menu-image.js)에만 있고 두 화면이 같이 쓴다', () => {
  const tpl = read('템플릿.html');
  const editor = read('editor.html');
  const src = read('assets/js/menu-image.js');
  assert.match(src, /function renderMenuCanvas\(menu\) \{/);
  assert.match(src, /canvas\.width = 400 \* scale;/);
  assert.doesNotMatch(tpl, /ctx\.fillText\(/, '템플릿.html 에는 그리는 코드가 남지 않는다');
  assert.match(tpl, /return GjsMenuImage\.render\(menu\);/);
  const version = file => (file.match(/<script src="\.\/assets\/js\/menu-image\.js\?v=([^"]+)"><\/script>/) || [])[1];
  assert.ok(version(tpl) && version(tpl) === version(editor), '두 화면이 같은 버전을 싣는다');
  // 글꼴: 그림에 쓰는 굵기를 편집기도 받아 둔다
  assert.deepEqual(M.FONT_WEIGHTS, ['500', '700', '800']);
  assert.match(editor, /family=Noto\+Sans\+KR:wght@500;700;800/);
});

test('편집기: 「이미지 만들기」 버튼, 날짜 고르기, 한 장·여러 장·휴대폰 저장', () => {
  const editor = read('editor.html');
  assert.match(editor, /<button type="button" class="tool-btn menu-image-btn" onclick="openMenuImageModal\(\)"><b>🖼 메뉴 이미지<\/b><small>상품 등록용 · 하루 한 장<\/small><\/button>/);
  assert.match(editor, /id="menu-image-modal"/);
  const fn = editor.slice(editor.indexOf('function menuImageEntries(){'), editor.indexOf('async function openMenuImageModal(){'));
  assert.match(fn, /filter\(item=>!shouldSkipMenuEntry\(item\.entry, month\.year, month\.month\)\)/, '휴무일은 빼고');
  assert.match(fn, /upcoming:!item\.parsed \|\| item\.parsed\.date >= today/, '오늘 이후가 미리 선택');
  for (const name of ['downloadOneMenuImage', 'downloadMenuImages', 'shareMenuImages', 'selectMenuImages']) assert.match(editor, new RegExp(`function ${name}\\(`), name);
  assert.match(editor, /navigator\.share\(\{files, title:'궁중수라간 메뉴 이미지'\}\)/);
});

test('매뉴얼(아임웹 1단계)이 편집기에서 받는 방법으로 바뀌었다', () => {
  const manual = read('imwebmanual.html');
  assert.match(manual, /<strong>\[🖼 메뉴 이미지\]<\/strong>\(상품 등록용 · 하루 한 장\)/, '편집기 버튼 글자와 같다');
  assert.match(manual, /메뉴_01_127월\.png/);
  assert.equal(M.fileName({ date: '12/7 (월)' }, 0), '메뉴_01_127월.png', '매뉴얼의 예시 이름과 같다');
  assert.doesNotMatch(manual, /마법 자동분류|심플 이미지 다운로드/, '예전 템플릿 붙여넣기 안내는 뺐다');
  assert.equal((manual.match(/step-checkbox" data-target="card-/g) || []).length, 9, '진행률 칸 수 그대로');
});
