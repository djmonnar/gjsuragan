'use strict';

// geminiApi: 사장님 Gemini 키는 서버(Secret Manager)에만 두고, 관리자만 부를 수 있다 (2026-12-02).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGeminiHandler, createModelResolver, cleanRequest, rankModels, suggestedModel, BODY_KEYS, FALLBACK_MODELS, BUSY_MODEL_MS } = require('../../gemini');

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

const LIST_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
const listed = names => new Response(JSON.stringify({ models: names.map(name => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] })) }), { status: 200 });
const okReply = () => new Response('{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}', { status: 200 });
// 구글 흉내: 모델 목록은 GET, 만들기는 POST. blocked 에 든 모델은 404(새 키에 막힘).
function fakeGoogle({ models = ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'], blocked = [], hint = '' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === LIST_URL) return listed(models);
    const model = url.match(/models\/([^:]+):generateContent$/)[1];
    if (blocked.includes(model)) {
      return new Response(JSON.stringify({ error: { code: 404, message: `This model models/${model} is no longer available to new users.${hint ? ` Please update your code to use models/${hint} for the latest features.` : ''}` } }), { status: 404 });
    }
    return okReply();
  };
  return { calls, fetchImpl, generated: () => calls.filter(c => c.url !== LIST_URL).map(c => c.url.match(/models\/([^:]+):/)[1]) };
}

async function call({ body = okBody, method = 'POST', authorize = admin, apiKey = () => 'test-key', fetchImpl, google = fakeGoogle() } = {}) {
  const calls = google.calls;
  const logs = [];
  const handler = createGeminiHandler({
    apiKey, authorize, logError: (m, d) => logs.push([m, d]),
    fetchImpl: fetchImpl || google.fetchImpl
  });
  const res = fakeRes();
  await handler({ method, body, headers: {} }, res);
  return { res, calls, logs };
}

test('키는 머리글로만 보내고, 주소·응답에는 넣지 않는다', async () => {
  const { res, calls } = await call();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map(c => c.url), [LIST_URL, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent']);
  for (const c of calls) {
    assert.equal(c.init.headers['x-goog-api-key'], 'test-key');
    assert.doesNotMatch(c.url, /key=/);
  }
  assert.equal(res.headers['X-Gemini-Model'], 'gemini-3.5-flash');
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

test('모델은 서버가 고른다: 가장 새 flash, 화면이 보낸 예전 이름은 쓰지 않는다', () => {
  const entries = ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-preview-11', 'gemini-3.5-flash-image', 'gemini-flash-latest', 'gemini-3-pro']
    .map(name => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] }))
    .concat({ name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] });
  assert.deepEqual(rankModels(entries), ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest']);
  // 2026-12-02 실제로 받은 오류 글
  assert.equal(suggestedModel('{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features."}}'), 'gemini-3.5-flash-lite');
  assert.equal(suggestedModel('models/x is not found'), '');
});

test('새 키에 막힌 모델(404)은 빼고, 구글이 쓰라고 한 모델로 다시 한다', async () => {
  const google = fakeGoogle({ models: ['gemini-2.5-flash'], blocked: ['gemini-2.5-flash'], hint: 'gemini-3.5-flash-lite' });
  const { res, logs } = await call({ google });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(google.generated(), ['gemini-2.5-flash', 'gemini-3.5-flash-lite']);
  assert.equal(res.headers['X-Gemini-Model'], 'gemini-3.5-flash-lite');
  assert.ok(logs.some(([m, d]) => m === 'Gemini model unavailable' && /2\.5-flash → gemini-3\.5-flash-lite/.test(d)));
});

test('한 번 고른 모델을 기억하고, 목록은 한 시간에 한 번만 묻는다', async () => {
  const google = fakeGoogle({ blocked: ['gemini-3.5-flash'] });
  let clock = 0;
  const resolver = createModelResolver({ apiKey: () => 'k', fetchImpl: google.fetchImpl, now: () => clock });
  for (let i = 0; i < 3; i += 1) assert.equal((await resolver.generate('{}')).model, 'gemini-3.5-flash-lite');
  assert.deepEqual(google.generated(), ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'], '막힌 모델은 다시 부르지 않는다');
  assert.equal(google.calls.filter(c => c.url === LIST_URL).length, 1);
  clock += 61 * 60 * 1000;
  await resolver.generate('{}');
  assert.equal(google.calls.filter(c => c.url === LIST_URL).length, 2);
});

test('모델 목록을 못 받으면 예비 목록(-latest 별칭부터)', async () => {
  const tried = [];
  const fetchImpl = async url => {
    if (url === LIST_URL) return new Response('{}', { status: 500 });
    tried.push(url.match(/models\/([^:]+):/)[1]);
    return tried.length < 2 ? new Response('{"error":{"message":"not found"}}', { status: 404 }) : okReply();
  };
  const result = await createModelResolver({ apiKey: () => 'k', fetchImpl }).generate('{}');
  assert.equal(result.status, 200);
  assert.deepEqual(tried, FALLBACK_MODELS.slice(0, 2));
  assert.equal(FALLBACK_MODELS[0], 'gemini-flash-latest');
});

test('Gemini 의 다른 오류(한도 초과 등)는 그대로 돌려준다, 모델이 하나도 없으면 404', async () => {
  const quota = await call({ fetchImpl: async url => (url === LIST_URL ? listed(['gemini-3.5-flash']) : new Response('{"error":{"message":"quota"}}', { status: 429 })) });
  assert.equal(quota.res.statusCode, 429);
  assert.equal(JSON.parse(quota.res.body).error.message, 'quota');
  assert.equal(quota.logs.find(([m]) => m === 'Gemini request failed')[1].status, 429);
  // 목록에 있는 것이 모두 막히면 예비 목록까지 해 보고, 그래도 없으면 404 (모두 합쳐 6번까지만)
  const all = ['gemini-3.5-flash', ...FALLBACK_MODELS];
  const blockedAll = fakeGoogle({ models: ['gemini-3.5-flash'], blocked: all });
  const none = await call({ google: blockedAll });
  assert.equal(none.res.statusCode, 404);
  assert.deepEqual(blockedAll.generated(), [...new Set(all)], '같은 모델은 두 번 부르지 않는다');
  const many = fakeGoogle({ models: ['gemini-9-flash', 'gemini-8-flash', 'gemini-7-flash', 'gemini-6-flash', 'gemini-5-flash', 'gemini-4-flash', 'gemini-3-flash'], blocked: ['gemini-9-flash', 'gemini-8-flash', 'gemini-7-flash', 'gemini-6-flash', 'gemini-5-flash', 'gemini-4-flash', 'gemini-3-flash'] });
  await call({ google: many });
  assert.equal(many.generated().length, 6, '한 요청에 6번까지만');
  const rescued = fakeGoogle({ models: ['gemini-3.5-flash'], blocked: ['gemini-3.5-flash'] });
  assert.equal((await call({ google: rescued })).res.headers['X-Gemini-Model'], 'gemini-flash-latest');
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
  // 키를 묶는 곳은 예약장(💰 장부 종이 사진 읽기), geminiApi, 원산지→노션(같은 사장님 키) 세 군데뿐
  const bound = [...index.matchAll(/secrets: \[([^\]]*)\]/g)].map(m => m[1]).filter(list => /geminiApiKey/.test(list));
  assert.deepEqual(bound, ['ownervistaBookingsToken, geminiApiKey', 'geminiApiKey', 'geminiApiKey, notionToken']);
  // 예약장은 관리자 로그인이 없다(링크 열쇠). 키는 사진 읽기 함수에만 넘기고 화면으로는 내보내지 않는다.
  assert.match(index, /readPhoto: createPhotoReader\(\{ apiKey: \(\) => geminiApiKey\.value\(\) \}\)/);
  assert.match(index, /authorize: req => verifyAdminRequest\(req\)/);
});

test('바쁜 모델(503 혼잡·429 한도)은 기다리지 않고 다음 모델로, 10분 동안 뒤로 미룬다', async () => {
  // 2026-12-02 실제로 받은 응답: gemini-3.8-flash 「currently experiencing high demand」 503
  const calls = [];
  let busy = true;
  const fetchImpl = async url => {
    if (url === LIST_URL) return listed(['gemini-3.8-flash', 'gemini-3.8-flash-lite']);
    const model = url.match(/models\/([^:]+):/)[1];
    calls.push(model);
    if (busy && model === 'gemini-3.8-flash') {
      return new Response('{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}', { status: 503 });
    }
    return okReply();
  };
  let clock = 0;
  const resolver = createModelResolver({ apiKey: () => 'k', fetchImpl, now: () => clock });
  assert.equal((await resolver.generate('{}')).model, 'gemini-3.8-flash-lite');
  assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-3.8-flash-lite']);
  assert.deepEqual(resolver.state().busy, ['gemini-3.8-flash']);
  calls.length = 0;
  await resolver.generate('{}');
  assert.deepEqual(calls, ['gemini-3.8-flash-lite'], '10분 안에는 바쁜 모델을 먼저 부르지 않는다');
  busy = false;
  clock += BUSY_MODEL_MS + 1;
  assert.deepEqual(resolver.state().busy, []);
  // 모두 바쁘면 마지막 응답(503)을 그대로
  const allBusy = createModelResolver({ apiKey: () => 'k', fetchImpl: async url => (url === LIST_URL ? listed(['gemini-3.8-flash']) : new Response('{"error":{"message":"busy"}}', { status: 503 })) });
  const result = await allBusy.generate('{}');
  assert.equal(result.status, 503);
  assert.equal(BUSY_MODEL_MS, 10 * 60 * 1000);
});

test('생각 수준(low)은 3.x 모델에만 넣고, 거절하면 빼고 다시, 답이 늦은 모델은 다음에 뒤로', async () => {
  const { acceptsThinkingLevel } = require('../../gemini');
  for (const [model, ok] of [['gemini-3.8-flash', true], ['gemini-3-flash', true], ['gemini-flash-latest', true], ['gemini-2.5-flash', false], ['gemini-2.0-flash', false]]) {
    assert.equal(acceptsThinkingLevel(model), ok, model);
  }
  const bodies = [];
  let refuse = true;
  const fetchImpl = async (url, init = {}) => {
    if (url === LIST_URL) return listed(['gemini-3.8-flash', 'gemini-2.5-flash']);
    const model = url.match(/models\/([^:]+):/)[1];
    const body = JSON.parse(init.body);
    bodies.push([model, body.generationConfig?.thinkingConfig?.thinkingLevel || '']);
    if (refuse && body.generationConfig?.thinkingConfig) return new Response('{"error":{"code":400,"message":"thinking_level is not supported"}}', { status: 400 });
    return okReply();
  };
  const resolver = createModelResolver({ apiKey: () => 'k', fetchImpl });
  const body = JSON.stringify({ contents: [{ parts: [{ text: 'x' }] }], generationConfig: { temperature: 0 } });
  assert.equal((await resolver.generate(body, { thinkingLevel: 'low' })).status, 200);
  assert.deepEqual(bodies, [['gemini-3.8-flash', 'low'], ['gemini-3.8-flash', '']], '거절하면 같은 모델로 생각 수준만 빼고');
  bodies.length = 0;
  await resolver.generate(body, { thinkingLevel: 'low' });
  assert.deepEqual(bodies, [['gemini-3.8-flash', '']], '한 번 거절한 모델에는 다시 넣지 않는다');
  bodies.length = 0;
  await resolver.generate(body);
  assert.deepEqual(bodies, [['gemini-3.8-flash', '']], '화면 요청(생각 수준 없음)은 그대로');

  // 답이 늦은 모델: 이번 요청은 실패, 다음 요청은 다른 모델부터
  const tried = [];
  const slow = async (url, init = {}) => {
    if (url === LIST_URL) return listed(['gemini-3.8-flash', 'gemini-3.8-flash-lite']);
    const model = url.match(/models\/([^:]+):/)[1];
    tried.push(model);
    if (model === 'gemini-3.8-flash') { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; }
    return okReply();
  };
  const r2 = createModelResolver({ apiKey: () => 'k', fetchImpl: slow });
  await assert.rejects(r2.generate(body), /timeout/);
  assert.equal((await r2.generate(body)).model, 'gemini-3.8-flash-lite');
  assert.deepEqual(tried, ['gemini-3.8-flash', 'gemini-3.8-flash-lite']);
});
