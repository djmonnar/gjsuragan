'use strict';

// 사장님 Gemini API 키로 Gemini 를 부르는 함수 (geminiApi).
//
// 키는 Secret Manager 의 GEMINI_API_KEY 에만 있고 브라우저로 나가지 않는다.
// 식단표 편집기(editor.html)·관리자 페이지(admin.html)·상세페이지 만들기(menu.html)가
// 관리자 로그인 토큰을 붙여 { model, body } 를 보내면 generateContent 에 그대로 넘기고,
// Gemini 의 응답(상태 코드와 JSON)을 그대로 돌려준다. 그래서 화면 쪽은 예전에 Gemini 를
// 직접 부르던 코드(404 면 다음 모델로 넘어가기, error.message 보여 주기)를 그대로 쓴다.

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
// 주소에 그대로 붙으므로 모델 이름은 글자를 좁혀 받는다.
const MODEL = /^gemini-[0-9a-z][0-9a-z.-]{0,59}$/;
// 휴대폰 스크린샷 몇 장을 base64 로 보내도 넉넉한 크기. 그보다 크면 Gemini 도 받지 않는다.
const MAX_BODY_CHARS = 20 * 1024 * 1024;
// 한 달치 AI 식단은 1~2분 걸리기도 한다. 함수 제한 시간(300초)보다 짧게.
const UPSTREAM_TIMEOUT_MS = 240000;
// Gemini 에 넘기는 것은 이것뿐이다. 그 밖의 것(도구 호출 등)은 버린다.
const BODY_KEYS = ['contents', 'generationConfig', 'systemInstruction', 'safetySettings'];

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanRequest(input) {
  const model = String(input?.model || '');
  if (!MODEL.test(model)) throw fail(400, '지원하지 않는 Gemini 모델입니다.');
  const raw = input?.body;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.contents) || !raw.contents.length) {
    throw fail(400, 'Gemini 에 보낼 내용이 없습니다.');
  }
  const body = {};
  for (const key of BODY_KEYS) if (raw[key] !== undefined) body[key] = raw[key];
  const text = JSON.stringify(body);
  if (text.length > MAX_BODY_CHARS) throw fail(413, '이미지가 너무 큽니다. 크기를 줄여 다시 시도해 주세요.');
  return { model, text };
}

// 화면 쪽 오류 처리(er.error.message)와 같은 모양으로 돌려준다.
function errorBody(message) {
  return { error: { message } };
}

// ── 모델 고르기 ──
// 모델 이름을 코드에 박아 두지 않는다. 구글은 예전 모델을 새 키에 막는다
// (2026-12-02: 「gemini-2.5-flash is no longer available to new users」). 그래서
//  1) 사장님 키로 쓸 수 있는 모델 목록(models.list)을 물어 가장 새 flash 부터 쓴다(1시간 기억).
//  2) 404(이 키로 못 쓰는 모델)면 그 모델을 빼고 다음 것으로. 오류 글에 「models/X 를 쓰라」가 있으면 X 를 먼저.
//  3) 잘 된 모델을 기억해 다음 요청은 그것부터.
// 화면이 보내는 모델 이름(예전 gemini-2.5-flash 등)은 형식만 확인하고 고르는 데는 쓰지 않는다.
const MODEL_LIST_TTL_MS = 60 * 60 * 1000;
const MAX_MODEL_TRIES = 6;
// 바쁜 모델(503 혼잡·429 한도)은 이 동안 뒤로 미룬다. 2026-12-02 gemini-3.8-flash 가 「high demand」 503 을 냈다.
const BUSY_MODEL_MS = 10 * 60 * 1000;
// 목록을 못 받았을 때만 쓴다. 앞쪽 별칭(-latest)은 구글이 늘 최신 모델로 이어 준다.
const FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];

// 목록에서 쓸 모델만 골라 좋은 순서로: 버전이 높을수록, 같은 버전이면 flash 가 flash-lite 보다 먼저.
// preview·exp·image·tts 같은 꼬리가 붙은 것은 쓰지 않는다. -latest 별칭은 맨 뒤 예비.
function rankModels(entries) {
  const ranked = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = String(entry?.name || '').replace(/^models\//, '');
    const methods = Array.isArray(entry?.supportedGenerationMethods) ? entry.supportedGenerationMethods : [];
    if (!methods.includes('generateContent')) continue;
    const m = id.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/);
    if (m) ranked.push({ id, score: Number(m[1]) * 10 + (m[2] ? 0 : 1) });
    else if (id === 'gemini-flash-latest') ranked.push({ id, score: 0.2 });
    else if (id === 'gemini-flash-lite-latest') ranked.push({ id, score: 0.1 });
  }
  return ranked.sort((a, b) => b.score - a.score).map(item => item.id);
}

// 생각 수준(thinkingLevel)을 받는 모델: gemini 3 이상과 -latest 별칭. 2.x 에는 보내지 않는다.
function acceptsThinkingLevel(model) {
  if (/^gemini-(?:flash|flash-lite|pro)-latest$/.test(model)) return true;
  const m = String(model).match(/^gemini-(\d+)/);
  return !!m && Number(m[1]) >= 3;
}
function isTimeout(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError';
}

// 404 오류 글에서 구글이 쓰라고 한 모델 이름을 꺼낸다.
function suggestedModel(text) {
  const m = String(text || '').match(/use\s+(?:models\/)?(gemini-[0-9a-z][0-9a-z.-]*[0-9a-z])/i);
  return m && MODEL.test(m[1].toLowerCase()) ? m[1].toLowerCase() : '';
}

function createModelResolver({ apiKey, fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  let listed = { at: 0, models: [] };
  let preferred = '';
  const unavailable = new Set();
  const busyUntil = new Map();
  const isBusy = model => Number(busyUntil.get(model) || 0) > now();

  async function listModels(key) {
    if (listed.models.length && now() - listed.at < MODEL_LIST_TTL_MS) return listed.models;
    try {
      const res = await fetchImpl(`${API_BASE.replace(/\/$/, '')}?pageSize=1000`, {
        headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const models = rankModels((await res.json())?.models);
      if (models.length) {
        listed = { at: now(), models };
        return models;
      }
    } catch (err) {
      log('Gemini model list failed', String(err?.message || err).slice(0, 200));
    }
    return FALLBACK_MODELS;
  }

  const noThinkingLevel = new Set();
  // thinkingLevel 을 주면 받는 모델에만 generationConfig.thinkingConfig 로 넣는다. 거절(400)하면 빼고 다시.
  function bodyFor(model, bodyText, thinkingLevel) {
    if (!thinkingLevel || !acceptsThinkingLevel(model) || noThinkingLevel.has(model)) return { text: bodyText, thinking: false };
    try {
      const body = JSON.parse(bodyText);
      body.generationConfig = { ...(body.generationConfig || {}), thinkingConfig: { thinkingLevel } };
      return { text: JSON.stringify(body), thinking: true };
    } catch (_) {
      return { text: bodyText, thinking: false };
    }
  }
  async function post(key, model, text, timeoutMs) {
    try {
      return await fetchImpl(`${API_BASE}${model}:generateContent`, {
        method: 'POST',
        // 키는 주소가 아니라 머리글로 보낸다(주소는 로그에 남기 쉽다).
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: text,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      // 답이 너무 늦은 모델도 바쁜 것으로 본다(다음 시도는 다른 모델부터).
      if (isTimeout(err)) {
        busyUntil.set(model, now() + BUSY_MODEL_MS);
        if (preferred === model) preferred = '';
        log('Gemini model timed out', model);
      }
      throw err;
    }
  }

  // 본문(JSON 글자)을 Gemini 에 보낸다. 돌려주는 것: { status, text, model }
  // thinkingLevel: 'low' 등. 표 만들기처럼 깊이 생각할 필요가 없는 일을 빨리 끝내려고.
  async function generate(bodyText, { timeoutMs = UPSTREAM_TIMEOUT_MS, thinkingLevel = '' } = {}) {
    const key = String(apiKey() || '').trim();
    if (!key) throw fail(503, 'Gemini API 키가 아직 등록되지 않았습니다. Secret Manager 의 GEMINI_API_KEY 를 확인해 주세요.');
    // 목록 다음에 예비 목록도 붙인다(목록에 있는 것이 모두 막혔을 때). 바쁜 모델은 맨 뒤로.
    const ordered = [...(preferred ? [preferred] : []), ...(await listModels(key)), ...FALLBACK_MODELS];
    const queue = [...ordered.filter(model => !isBusy(model)), ...ordered.filter(isBusy)];
    const tried = new Set();
    let last = null;
    while (queue.length && tried.size < MAX_MODEL_TRIES) {
      const model = queue.shift();
      if (tried.has(model) || unavailable.has(model)) continue;
      tried.add(model);
      const request = bodyFor(model, bodyText, thinkingLevel);
      let res = await post(key, model, request.text, timeoutMs);
      let text = await res.text();
      if (res.status === 400 && request.thinking && /thinking/i.test(text)) {
        noThinkingLevel.add(model);
        log('Gemini model refused thinkingLevel', model);
        res = await post(key, model, bodyText, timeoutMs);
        text = await res.text();
      }
      if (res.status === 404) {
        unavailable.add(model);
        if (preferred === model) preferred = '';
        const hint = suggestedModel(text);
        if (hint && !tried.has(hint) && !unavailable.has(hint)) queue.unshift(hint);
        log('Gemini model unavailable', `${model}${hint ? ` → ${hint}` : ''}`);
        last = { status: 404, text, model };
        continue;
      }
      // 바쁘면(503·429) 기다리지 않고 다음 모델로. 모두 바쁘면 마지막 응답을 돌려준다.
      if (res.status === 503 || res.status === 429) {
        busyUntil.set(model, now() + BUSY_MODEL_MS);
        if (preferred === model) preferred = '';
        log('Gemini model busy', `${model} ${res.status}`);
        last = { status: res.status, text, model };
        continue;
      }
      if (res.ok) {
        preferred = model;
        busyUntil.delete(model);
      }
      return { status: res.status, text, model };
    }
    return last || { status: 404, text: JSON.stringify(errorBody('사장님 키로 쓸 수 있는 Gemini 모델을 찾지 못했습니다.')), model: '' };
  }

  return { generate, listModels, state: () => ({ preferred, unavailable: [...unavailable], busy: [...busyUntil.keys()].filter(isBusy), listed: listed.models }) };
}

function createGeminiHandler({ apiKey, authorize, fetchImpl = fetch, logError = () => {}, timeoutMs = UPSTREAM_TIMEOUT_MS,
  resolver = createModelResolver({ apiKey, fetchImpl, log: logError }) }) {
  return async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json(errorBody('POST 요청만 지원합니다.'));
    let model = '';
    try {
      try {
        await authorize(req);
      } catch (err) {
        throw err?.status === 403 ? fail(403, '관리자 계정으로 로그인해야 Gemini 를 쓸 수 있습니다.') : fail(401, '관리자 로그인이 필요합니다.');
      }
      const request = cleanRequest(req.body && typeof req.body === 'object' ? req.body : {});
      model = request.model;
      const upstream = await resolver.generate(request.text, { timeoutMs });
      if (upstream.status >= 300) logError('Gemini request failed', { model: upstream.model, status: upstream.status });
      res.status(upstream.status);
      res.set('Content-Type', 'application/json; charset=utf-8');
      if (upstream.model) res.set('X-Gemini-Model', upstream.model);
      return res.send(upstream.text || JSON.stringify(errorBody(`Gemini 오류 ${upstream.status}`)));
    } catch (err) {
      if (err?.status) return res.status(err.status).json(errorBody(err.message));
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      // 요청 본문(이미지·식단)은 기록하지 않는다.
      logError('Gemini proxy failed', { model, message: String(err?.message || '').slice(0, 200) });
      return res.status(timedOut ? 504 : 502).json(errorBody(timedOut
        ? 'Gemini 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.'
        : 'Gemini 에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    }
  };
}

module.exports = { API_BASE, MODEL, MAX_BODY_CHARS, BODY_KEYS, FALLBACK_MODELS, BUSY_MODEL_MS, MAX_MODEL_TRIES, cleanRequest, rankModels, suggestedModel, acceptsThinkingLevel,
  createModelResolver, createGeminiHandler };
