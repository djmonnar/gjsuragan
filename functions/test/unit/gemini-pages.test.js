'use strict';

// 사장님 Gemini 키는 서버(geminiApi)에만 둔다 (2026-12-02).
// 식단표 편집기·관리자 페이지가 키 없이 서버 함수를 거쳐 Gemini 를 부르는지 지킨다.
// 상세페이지 만들기(menu.html)는 2026-12 에 편집기 「🗓 주간 식단표」로 옮겨 안내 페이지만 남았다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const pages = { editor: read('editor.html'), admin: read('admin.html') };
const proxy = require(path.join(root, 'assets/js/gemini-proxy.js'));

test('두 화면 모두 Gemini 를 직접 부르지 않고, 키 입력칸도 없다', () => {
  for (const [name, html] of Object.entries(pages)) {
    assert.doesNotMatch(html, /generativelanguage\.googleapis\.com/, name);
    assert.doesNotMatch(html, /x-goog-api-key|generateContent\?key=/, name);
    assert.doesNotMatch(html, /aistudio\.google\.com/, `${name}: 키 발급 안내도 뺀다`);
    assert.doesNotMatch(html, /id="(gemini-key|ai-gemini-key|ai-modal-key|menu-gemini-key|api-key-input)"/, name);
    assert.doesNotMatch(html, /localStorage\.setItem\(['"](ksura_gkey|gjsuraganGeminiApiKey|suraganGeminiApiKey)/, `${name}: 키를 기기에 저장하지 않는다`);
    assert.match(html, /<script src="\.\/assets\/js\/gemini-proxy\.js\?v=[^"]+"><\/script>/, name);
  }
});

test('관리자 로그인 토큰을 붙여 서버 함수로 부른다', () => {
  assert.match(pages.editor, /function geminiFetch\(model, init\)\{\s*return GjsGemini\.fetch\(model, init, \(\)=>fbUser \? fbUser\.getIdToken\(\) : ''\);/);
  assert.equal((pages.editor.match(/await geminiFetch\(model, \{/g) || []).length, 3, '이미지 인식·AI 식단·부분 다시 만들기 (오타 검수는 뺐다)');
  assert.match(pages.admin, /await GjsGemini\.fetch\('gemini-2\.5-flash', \{[\s\S]*?\}, \(\) => auth\.currentUser \? auth\.currentUser\.getIdToken\(\) : ''\);/);
});

test('menu.html 은 편집기로 안내만 하고 Gemini·로그인을 싣지 않는다', () => {
  const menu = read('menu.html');
  assert.match(menu, /<a class="btn" href="editor\.html">식단표 편집기 열기<\/a>/);
  assert.match(menu, /🗓 주간 식단표/);
  assert.doesNotMatch(menu, /<script/, '스크립트 없이 안내만');
});

test('화면이 부르는 주소 = 배포되는 함수', () => {
  const index = read('functions/index.js');
  assert.match(index, /exports\.geminiApi = onRequest\(\{ region: 'asia-northeast3'/);
  assert.equal(proxy.URL, 'https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/geminiApi');
  const docs = read('docs/gemini.md');
  assert.match(index, /defineSecret\('GEMINI_API_KEY'\)/);
  assert.match(docs, /\| `GEMINI_API_KEY` \|/);
  assert.match(docs, /`functions:geminiApi`/);
  const account = read('functions/IMWEB_SYNC_SETUP.md').match(/`(\d+-compute@developer\.gserviceaccount\.com)`/)[1];
  assert.ok(docs.includes(account), '읽기 권한을 줄 계정이 다른 시크릿과 같다');
});

test('관리자 페이지가 싣는 버전을 서비스워커도 미리 받아 둔다', () => {
  const version = pages.admin.match(/gemini-proxy\.js\?v=([^"]+)"/)[1];
  assert.ok(read('sw.js').includes(`'./assets/js/gemini-proxy.js?v=${version}'`));
});

test('GjsGemini.fetch: 로그인이 없으면 부르지 않고, 있으면 토큰과 {model, body} 를 보낸다', async () => {
  const sent = [];
  const fake = async (url, init) => { sent.push({ url, init }); return new Response('{}', { status: 200 }); };
  const none = await proxy.fetch('gemini-2.5-flash', { body: '{"contents":[]}' }, async () => '', fake);
  assert.equal(none.status, 401);
  assert.equal(sent.length, 0);
  assert.match((await none.json()).error.message, /관리자 로그인/);
  const thrown = await proxy.fetch('gemini-2.5-flash', { body: '{}' }, async () => { throw new Error('expired'); }, fake);
  assert.equal(thrown.status, 401);
  await proxy.fetch('gemini-2.0-flash', { method: 'POST', body: JSON.stringify({ contents: [{ parts: [{ text: 'x' }] }] }) }, async () => 'tok', fake);
  assert.equal(sent[0].url, proxy.URL);
  assert.equal(sent[0].init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(sent[0].init.body), { model: 'gemini-2.0-flash', body: { contents: [{ parts: [{ text: 'x' }] }] } });
  // 예전 개인 키는 지운다
  const store = new Map([['ksura_gkey', 'a'], ['gjsuraganGeminiApiKey', 'b'], ['suraganGeminiApiKey', 'c'], ['other', 'd']]);
  proxy.forgetOldKeys({ removeItem: key => store.delete(key) });
  assert.deepEqual([...store.keys()], ['other']);
});

test('문서: 모델은 서버가 고른다는 설명이 실제 값과 같다', () => {
  const g = require(path.join(root, 'functions/gemini.js'));
  const doc = read('docs/gemini.md');
  assert.match(doc, /## 모델은 서버가 고른다/);
  assert.ok(doc.includes(`\`${g.FALLBACK_MODELS[0]}\``), '예비 목록 첫 별칭');
  assert.match(doc, /한 요청에 6번까지/);
  assert.match(read('functions/gemini.js'), /const MAX_MODEL_TRIES = 6;/);
  assert.match(doc, /한 시간에 한 번/);
  assert.match(read('functions/gemini.js'), /const MODEL_LIST_TTL_MS = 60 \* 60 \* 1000;/);
});

test('문서: 바쁜 모델은 10분 미루고, 다시 보내기는 세 번까지', () => {
  const g = require(path.join(root, 'functions/gemini.js'));
  assert.equal(g.BUSY_MODEL_MS, 10 * 60 * 1000);
  assert.match(read('docs/gemini.md'), /그 모델은 10분 동안 뒤로 미룬다/);
  assert.match(read('docs/origin-notion.md'), /「다시 보내기」하면 다시 세 번까지/);
});
