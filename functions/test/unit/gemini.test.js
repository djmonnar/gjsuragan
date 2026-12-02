'use strict';

// geminiApi: 사장님 Gemini 키는 서버(Secret Manager)에만 두고, 관리자만 부를 수 있다 (2026-12-02).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGeminiHandler, cleanRequest, BODY_KEYS } = require('../../gemini');

function fakeRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; }
  };
}
const admin = async () => ({ email: 'admin@example.invalid' });
const okBody = { model: 'gemini-2.5-flash', body: { contents: [{ role: 'user', parts: [{ text: '안녕' }] }], generationConfig: { temperature: 0 } } };

async function call({ body = okBody, method = 'POST', authorize = admin, apiKey = () => 'test-key', fetchImpl } = {}) {
  const calls = [];
  const logs = [];
  const handler = createGeminiHandler({
    apiKey, authorize, logError: (m, d) => logs.push([m, d]),
    fetchImpl: fetchImpl || (async (url, init) => { calls.push({ url, init }); return new Response('{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}', { status: 200 }); })
  });
  const res = fakeRes();
  await handler({ method, body, headers: {} }, res);
  return { res, calls, logs };
}

test('키는 머리글로만 보내고, 주소·응답에는 넣지 않는다', async () => {
  const { res, calls } = await call();
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-key');
  assert.doesNotMatch(calls[0].url, /key=/);
  assert.doesNotMatch(String(res.body), /test-key/);
  assert.match(String(res.body), /"text":"ok"/);
});

test('관리자가 아니면 Gemini 를 부르지 않는다', async () => {
  for (const [status, expected] of [[401, 401], [403, 403], [undefined, 401]]) {
    const { res, calls } = await call({ authorize: async () => { const e = new Error('no'); e.status = status; throw e; } });
    assert.equal(res.statusCode, expected);
    assert.equal(calls.length, 0);
    assert.match(res.body.error.message, /관리자/);
  }
});

test('모델 이름과 보낼 내용을 좁혀 받는다', async () => {
  for (const model of ['', 'gpt-4', 'gemini-2.5-flash:streamGenerateContent', 'gemini-../../x', 'gemini-2.5-flash?key=a', 'Gemini-2.5-flash']) {
    const { res, calls } = await call({ body: { ...okBody, model } });
    assert.equal(res.statusCode, 400, model);
    assert.equal(calls.length, 0);
  }
  for (const body of [{}, { contents: [] }, { contents: 'x' }, []]) {
    const { res } = await call({ body: { model: 'gemini-2.5-flash', body } });
    assert.equal(res.statusCode, 400);
  }
  const cleaned = JSON.parse(cleanRequest({ model: 'gemini-2.0-flash', body: { ...okBody.body, tools: [{ googleSearch: {} }], cachedContent: 'x' } }).text);
  assert.deepEqual(Object.keys(cleaned).sort(), ['contents', 'generationConfig']);
  assert.deepEqual(BODY_KEYS, ['contents', 'generationConfig', 'systemInstruction', 'safetySettings']);
  const big = { model: 'gemini-2.5-flash', body: { contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: 'A'.repeat(21 * 1024 * 1024) } }] }] } };
  assert.equal((await call({ body: big })).res.statusCode, 413);
});

test('Gemini 의 상태와 오류를 그대로 돌려준다(404 면 화면이 다음 모델로 넘어간다)', async () => {
  const fetchImpl = async () => new Response('{"error":{"message":"models/x is not found"}}', { status: 404 });
  const { res, logs } = await call({ fetchImpl });
  assert.equal(res.statusCode, 404);
  assert.equal(JSON.parse(res.body).error.message, 'models/x is not found');
  assert.equal(logs.length, 0, '모델 없음은 정상 흐름');
  const quota = await call({ fetchImpl: async () => new Response('{"error":{"message":"quota"}}', { status: 429 }) });
  assert.equal(quota.res.statusCode, 429);
  assert.equal(quota.logs[0][1].status, 429);
});

test('키가 없거나 Gemini 가 응답하지 않으면 알아볼 수 있게 알린다', async () => {
  const noKey = await call({ apiKey: () => '' });
  assert.equal(noKey.res.statusCode, 503);
  assert.match(noKey.res.body.error.message, /GEMINI_API_KEY/);
  const down = await call({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(down.res.statusCode, 502);
  const slow = await call({ fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } });
  assert.equal(slow.res.statusCode, 504);
  assert.doesNotMatch(JSON.stringify(down.logs), /안녕/, '요청 본문은 기록하지 않는다');
});

test('CORS 와 POST 만', async () => {
  const pre = await call({ method: 'OPTIONS' });
  assert.equal(pre.res.statusCode, 204);
  assert.equal(pre.res.headers['Access-Control-Allow-Headers'], 'Content-Type, Authorization');
  assert.equal((await call({ method: 'GET' })).res.statusCode, 405);
});

test('키는 geminiApi 에만 묶는다', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /const geminiApiKey = defineSecret\('GEMINI_API_KEY'\);/);
  assert.match(index, /exports\.geminiApi = onRequest\(\{[^}]*secrets: \[geminiApiKey\] \}/);
  // 키를 묶는 곳은 geminiApi 와 원산지→노션(같은 사장님 키) 두 군데뿐
  const bound = [...index.matchAll(/secrets: \[([^\]]*)\]/g)].map(m => m[1]).filter(list => /geminiApiKey/.test(list));
  assert.deepEqual(bound, ['geminiApiKey', 'geminiApiKey, notionToken']);
  assert.match(index, /authorize: req => verifyAdminRequest\(req\)/);
});
