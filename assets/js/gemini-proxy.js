// Gemini 는 사장님 키가 든 서버 함수(geminiApi)를 거쳐 부른다. 화면에는 키가 없다.
// 식단표 편집기(editor.html)·관리자 페이지(admin.html)·상세페이지 만들기(menu.html)가 쓴다.
//
// 예전 fetch('https://generativelanguage.googleapis.com/...:generateContent?key=...', init) 자리에
// GjsGemini.fetch(model, init, getIdToken) 을 그대로 바꿔 끼운다. 같은 init(본문은 JSON 글자)을 받고,
// Gemini 의 응답(상태·JSON)을 그대로 돌려주므로 404 면 다음 모델로 넘어가는 코드도 그대로 돈다.
// getIdToken 은 관리자 로그인 토큰을 돌려주는 함수다. 로그인이 안 됐으면 401 응답을 만들어 돌려준다.
(function(root, factory){
  'use strict';
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.GjsGemini = api;
})(typeof window !== 'undefined' ? window : this, function(){
  'use strict';

  const URL = 'https://asia-northeast3-gjsuragan-60505.cloudfunctions.net/geminiApi';
  // 예전에 각 기기에 저장해 두던 개인 키. 이제 쓰지 않으니 지운다.
  const OLD_KEY_NAMES = ['ksura_gkey', 'gjsuraganGeminiApiKey', 'suraganGeminiApiKey'];

  function jsonResponse(status, message){
    return new Response(JSON.stringify({ error:{ message } }), { status, headers:{ 'Content-Type':'application/json' } });
  }

  async function geminiFetch(model, init, getIdToken, fetchImpl){
    const send = fetchImpl || fetch;
    let token = '';
    try{ token = getIdToken ? await getIdToken() : ''; }catch(err){ token = ''; }
    if(!token) return jsonResponse(401, '관리자 로그인이 필요합니다. 로그인한 뒤 다시 시도해 주세요.');
    let body;
    try{ body = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body || {}); }
    catch(err){ return jsonResponse(400, 'Gemini 에 보낼 내용을 만들지 못했습니다.'); }
    return send(URL, {
      method:'POST',
      headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + token },
      body: JSON.stringify({ model, body })
    });
  }

  function forgetOldKeys(storage){
    try{
      const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      if(store) OLD_KEY_NAMES.forEach(name=>store.removeItem(name));
    }catch(err){ /* 저장소를 못 써도 괜찮다 */ }
  }

  forgetOldKeys();
  return { URL, OLD_KEY_NAMES, fetch: geminiFetch, forgetOldKeys };
});
