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

function createGeminiHandler({ apiKey, authorize, fetchImpl = fetch, logError = () => {}, timeoutMs = UPSTREAM_TIMEOUT_MS }) {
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
      const key = String(apiKey() || '').trim();
      if (!key) throw fail(503, 'Gemini API 키가 아직 등록되지 않았습니다. Secret Manager 의 GEMINI_API_KEY 를 확인해 주세요.');
      const upstream = await fetchImpl(`${API_BASE}${model}:generateContent`, {
        method: 'POST',
        // 키는 주소가 아니라 머리글로 보낸다(주소는 로그에 남기 쉽다).
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: request.text,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const payload = await upstream.text();
      if (!upstream.ok && upstream.status !== 404) logError('Gemini request failed', { model, status: upstream.status });
      res.status(upstream.status);
      res.set('Content-Type', 'application/json; charset=utf-8');
      return res.send(payload || JSON.stringify(errorBody(`Gemini 오류 ${upstream.status}`)));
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

module.exports = { API_BASE, MODEL, MAX_BODY_CHARS, BODY_KEYS, cleanRequest, createGeminiHandler };
