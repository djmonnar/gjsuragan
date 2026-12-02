'use strict';

// 식단표 편집기(editor.html): Firebase 가 원본이고 휴대폰에서 편하게 (2026-12-02).
// 화면은 이 기기(localStorage)가 아니라 Firebase 에서 받아 온 식단표를 보여 주고, 고치면 저절로 Firebase 에 저장한다.
// 빈 화면이나 예시 식단표가 Firebase 의 진짜 식단표를 덮지 않는지 지킨다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.resolve(__dirname, '../../../editor.html'), 'utf8');

function extractFunction(signature) {
  const start = html.indexOf(signature);
  assert.notEqual(start, -1, `${signature} 함수를 찾지 못했습니다.`);
  const bodyStart = html.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < html.length; index += 1) {
    if (html[index] === '{') depth += 1;
    if (html[index] === '}') {
      depth -= 1;
      if (depth === 0) return html.slice(start, index + 1);
    }
  }
  throw new Error(`${signature} 함수 끝을 찾지 못했습니다.`);
}

test('화면은 이 기기에 저장한 식단표로 시작하지 않는다', () => {
  assert.match(html, /let state = buildDefaultState\(\);/);
  assert.doesNotMatch(html, /let state = loadState\(\);/);
  assert.match(html, /let aiMonthlyResultCache = null;/);
  assert.doesNotMatch(html, /localStorage\.setItem\(STORAGE_KEY/, '식단표를 이 기기에 저장하지 않는다');
  assert.doesNotMatch(html, /localStorage\.setItem\(LUNCHBOX_STORAGE_KEY/);
});

test('Firebase 에서 처음 받아 오기 전에는 아무것도 올리지 않는다', () => {
  const persist = extractFunction('function persist(){');
  const guards = persist.indexOf('if(!cloudReady) return;');
  assert.ok(guards > 0, 'cloudReady 전에는 저장하지 않아야 한다');
  assert.ok(persist.indexOf('if(firebaseApplyingRealtime) return;') > 0, 'Firebase 에서 받은 것을 그릴 때는 다시 올리지 않는다');
  assert.ok(guards < persist.indexOf('saveToCloudNow'), '확인이 저장보다 먼저');
  const save = extractFunction('async function saveToCloudNow(reason){');
  assert.match(save, /if\(!cloudReady \|\| !cloudDirty\) return true;/);
});

test('Firebase 에 식단표가 있으면 그것을 쓰고, 없을 때만 이 기기 것을 처음 올린다', () => {
  const load = extractFunction('function loadFromCloud(force){');
  assert.match(load, /if\(editorSnap\.exists\)\{/);
  assert.doesNotMatch(load, /editorSnap\.exists && normalizeLoadedState/, '있는데 읽지 못하면 덮어쓰지 말고 멈춘다');
  // 처음 올리기에 실패하면 이 기기 것을 지우지 않는다
  assert.match(load, /if\(await saveToCloudNow\('처음 올리기'\)\)\{\s*clearLocalLeftover\(\);/);
  assert.match(load, /showCloudBlocker\(/, '불러오기에 실패하면 다시 시도 화면');
  assert.match(load, /cloudReady = false;/);
});

test('저장하지 못한 변경은 이 기기에 잠시 남기고, 저장되면 지운다', () => {
  const persist = extractFunction('function persist(){');
  assert.match(persist, /localStorage\.setItem\(UNSAVED_KEY/);
  const save = extractFunction('async function saveToCloudNow(reason){');
  assert.match(save, /if\(!cloudDirty\) localStorage\.removeItem\(UNSAVED_KEY\);/);
  assert.match(save, /CLOUD_SAVE_TIMEOUT_MS/, '응답이 없으면 저장 안 됨으로 알린다');
  assert.match(save, /renderCloudStatus\('error', err\);/);
  assert.match(html, /window\.addEventListener\('beforeunload'/);
  // 다음에 열면 남은 것을 보여 주고 고르게 한다
  assert.match(extractFunction('function offerLocalLeftover(leftover){'), /leftover-modal/);
});

test('다른 기기의 저장을 바로 받되, 이 기기에서 고치는 중이면 덮지 않는다', () => {
  const listen = extractFunction('function startCloudListener(){');
  assert.match(listen, /onSnapshot\(/);
  assert.match(listen, /if\(cloudDirty \|\| cloudSaving\) return;/);
  assert.match(listen, /data\.clientId === FIREBASE_CLIENT_ID/);
  assert.match(listen, /keepActive:true/, '이 기기에서 보던 달은 그대로');
});

test('예전처럼 수동 저장·불러오기·실시간 동기화 켜기·오프라인으로 계속은 없다', () => {
  for (const name of ['saveEditorToFirebase', 'loadEditorFromFirebase', 'toggleFirebaseRealtimeSync', 'refreshFirebaseBackupSummary', 'queueFirebaseRealtimeSync']) {
    assert.doesNotMatch(html, new RegExp(`${name}\\(`), name);
  }
  assert.doesNotMatch(html, /오프라인으로 계속/);
  assert.match(html, /고치면 1~2초 뒤 저절로 저장되고/, '설정 안내가 실제 동작과 같다');
  assert.match(html, /const CLOUD_SAVE_DELAY_MS = 1200;/, '안내의 1~2초와 같은 값');
});

test('휴대폰: 아래 탭 막대, 저장 상태 칩, 전체 화면 편집 창', () => {
  const nav = html.slice(html.indexOf('<nav id="mob-nav"'), html.indexOf('</nav>', html.indexOf('<nav id="mob-nav"')));
  assert.deepEqual([...nav.matchAll(/data-mob="(\w+)"/g)].map(m => m[1]), ['list', 'import', 'ai', 'settings', 'preview']);
  assert.match(html, /function mobNav\(name\)\{/);
  assert.match(html, /id="cloud-chip"/);
  // 휴대폰 규칙은 기본 규칙 뒤에 있어야 이긴다(앞에 두면 #sidebar 420px 가 남아 화면이 잘렸다)
  const mobile = html.indexOf('#mob-nav{display:grid;}');
  assert.ok(mobile > html.indexOf('#sidebar{width:420px'), '휴대폰 규칙이 기본 규칙 뒤');
  const block = html.slice(mobile, html.indexOf('</style>', mobile));
  for (const rule of ['#sidebar{width:100%', '.tab-bar{display:none;}', '.modal{width:100vw!important', 'input,select,textarea{font-size:16px!important;}', '.ibtn{width:44px;height:44px']) {
    assert.ok(block.includes(rule), rule);
  }
});
