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

// 홈페이지(아임웹)는 고정 코드만 두고 「홈페이지에 반영」을 누를 때만 바뀐다. 코드 복사는 없앴다 (2026-12-02).
test('아임웹 코드 복사는 없고, 홈페이지에 반영 버튼만 있다', () => {
  for (const name of ['generateHTML', 'copyCode', 'exportPayload']) {
    assert.doesNotMatch(html, new RegExp(`${name}\\(`), name);
  }
  assert.doesNotMatch(html, /아임웹 (HTML )?코드 복사|HTML 블록에 붙여넣기/);
  assert.equal((html.match(/onclick="publishToHomepage\(\)"/g) || []).length, 2, '목록 맨 아래와 미리보기 위');
  assert.match(html, /id="publish-status"/);
});

test('홈페이지 반영: 빈 식단표는 막고, 확인을 받은 뒤에만 올린다', () => {
  const publish = extractFunction('async function publishToHomepage(){');
  const guard = publish.indexOf('if(!entryCount){');
  const ask = publish.indexOf('if(!confirm(');
  const write = publish.indexOf(".set({");
  assert.ok(guard > 0 && ask > guard && write > ask, '빈 식단 확인 → 확인 창 → 올리기 순서');
  assert.match(publish, /payloadJson\.length > PUBLIC_MENU_MAX_CHARS/);
  assert.match(publish, /requireFirebaseAdmin\(\)/);
  assert.match(publish, /CLOUD_SAVE_TIMEOUT_MS/, '응답이 없으면 실패로 알린다');
  // 고치기만 해서는 홈페이지가 바뀌지 않는다
  assert.doesNotMatch(extractFunction('function persist(){'), /publishToHomepage|publicMenus/);
  assert.doesNotMatch(extractFunction('async function saveToCloudNow(reason){'), /publicMenus/);
});

test('버튼 아래에 홈페이지와 같은지 보여 주고, 다른 기기에서 반영한 것도 받는다', () => {
  const status = extractFunction('function renderPublishStatus(){');
  assert.match(status, /JSON\.stringify\(publicMenuPayload\(\)\) === canonicalPublicJson\(publishedPayloadJson\)/);
  for (const text of ['홈페이지와 같습니다', '홈페이지에 아직 반영하지 않은 변경이 있습니다', '아직 홈페이지에 반영한 적이 없습니다']) {
    assert.ok(status.includes(text), text);
  }
  assert.match(extractFunction('function startPublishedListener(){'), /collection\('publicMenus'\)\.doc\(PUBLIC_MENU_DOC_ID\)\.onSnapshot/);
  assert.match(extractFunction('function startCloudListener(){'), /startPublishedListener\(\);/);
  assert.match(extractFunction('function stopCloudListener(){'), /stopPublishedListener\(\);/);
  assert.match(extractFunction('function renderCloudStatus(kind, err){'), /renderPublishStatus\(\);/);
  // 휴대폰에서 누르기 쉬운 크기
  const mobile = html.slice(html.indexOf('#mob-nav{display:grid;}'));
  assert.match(mobile, /\.publish-btn\{min-height:52px;/);
});

// 이 기기에만 있던 12월 식단표를 「Firebase 것 쓰기」로 지운 일이 있었다 (2026-12-02).
test('이 기기에만 있는 달은 경고하고, Firebase 것 쓰기는 확인을 받은 뒤 지운다', () => {
  assert.match(extractFunction('function offerLocalLeftover(leftover){'), /leftoverOnlyMonths\(leftover\.state, state\)[\s\S]*leftover-warn/);
  const keep = extractFunction('function keepCloudOverLeftover(){');
  const ask = keep.indexOf('if(!confirm(');
  assert.ok(ask > 0 && ask < keep.indexOf('clearLocalLeftover();'), '확인 → 지우기 순서');
  assert.match(keep, /되돌릴 수 없습니다/);
  assert.match(keep, /leftoverOnlyMonths\(cloudLeftover\.state, state\)/);
});

test('홈페이지 식단표 감시가 끊겨도 다시 붙고, 반영에 성공하면 지난 읽기 오류를 지운다', () => {
  // 규칙 배포 전에 열어 둔 화면이 「읽지 못했습니다」에 머물러 있던 일이 있었다 (2026-12-02).
  const listen = extractFunction('function startPublishedListener(){');
  assert.match(listen, /publishUnsub = null;/, '오류가 나면 감시가 끝난 것으로 본다');
  assert.match(listen, /publishRetryMs = Math\.min\(60000, publishRetryMs \? publishRetryMs \* 2 : 5000\);/);
  assert.match(listen, /setTimeout\(\(\)=>\{\s*publishRetryTimer = null;\s*if\(cloudReady\) startPublishedListener\(\);/);
  assert.match(extractFunction('function stopPublishedListener(){'), /clearTimeout\(publishRetryTimer\);/);
  const publish = extractFunction('async function publishToHomepage(){');
  assert.match(publish, /publishedPayloadJson = payloadJson;\s*publishReadError = '';/);
  assert.match(publish, /if\(!publishUnsub\) startPublishedListener\(\);/);
  // 되살리기용 가져오기 버튼은 쓰지 않아 뺐다
  assert.doesNotMatch(html, /importHomepageMenu/);
});

// 자체 휴무일은 Firebase 에서 읽을 때마다 순서가 달라 「반영하지 않은 변경」이 계속 떴다 (2026-12-03).
test('휴무일 순서만 다르면 홈페이지와 같다고 본다', () => {
  const vm = require('node:vm');
  const ctx = {};
  vm.runInNewContext(extractFunction('function sortedByKey(obj){') + '\n' + extractFunction('function canonicalPublicJson(jsonText){') + '\nthis.sortedByKey = sortedByKey; this.canonicalPublicJson = canonicalPublicJson;', ctx);
  const base = { version: 1, months: [], sharedSettings: {}, closedFixed: { '12-25': '성탄절', '01-01': '신정' } };
  const published = JSON.stringify({ ...base, closedDated: { '2026-07-31': '여름휴가', '2026-07-30': '여름휴가', '2026-08-03': '여름휴가', '2026-07-29': '여름휴가' } });
  const now = JSON.stringify({ ...base, closedFixed: ctx.sortedByKey(base.closedFixed),
    closedDated: ctx.sortedByKey({ '2026-08-03': '여름휴가', '2026-07-29': '여름휴가', '2026-07-31': '여름휴가', '2026-07-30': '여름휴가' }) });
  assert.equal(now, ctx.canonicalPublicJson(published));
  assert.notEqual(now, ctx.canonicalPublicJson(published.replace('2026-07-29', '2026-07-28')), '날짜가 다르면 다르다');
  assert.equal(ctx.canonicalPublicJson(''), '');
  // 반영할 때도 같은 기준(이미 같으면 다시 올리지 않는다)
  assert.match(extractFunction('async function publishToHomepage(){'), /if\(payloadJson === canonicalPublicJson\(publishedPayloadJson\)\)\{/);
});
