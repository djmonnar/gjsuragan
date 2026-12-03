'use strict';

// 원산지 제품정보 → 노션 (originNotionOnPublish · originNotionSweep).
//
// 식단표 편집기에서 「홈페이지에 반영」하면(publicMenus/current) 오늘 이후 발송분을 originJobs/{날짜} 에 줄 세우고,
// 날짜 순서대로 하루씩 Gemini(사장님 키 GEMINI_API_KEY)로 제품정보를 만들어 노션 페이지에 토글로 올린다.
// - 노션에 그 발송일 토글이 이미 있으면(예전 앱스스크립트가 올린 것 포함) 만들지 않고 건너뛴다.
// - 이미 올린 날의 메뉴가 바뀌면 새로 만들어 넣고 옛 토글을 지운다(같은 자리에).
// - 실패하면 15분 뒤 다시 하고, 세 번 실패하면 멈춘다. 편집기에서 「다시 보내기」로 줄에 다시 세운다.
// 한 번에 한 작업자만 돌게 originNotionLocks/worker 로 잠근다(노션에 날짜 순서대로 넣으려고).

const M = require('./originNotionModel');
const { createModelResolver } = require('./gemini');

const JOBS = 'originJobs';
const LOCKS = 'originNotionLocks';
const LOCK_DOC = 'worker';
const LOCK_MS = 10 * 60 * 1000;          // 함수 제한 시간(540초)보다 길게
const RETRY_DELAY_MS = 15 * 60 * 1000;
// 새 모델(3.x)은 생각하느라 느리고 붐빌 때는 더 느리다. 2분에 끊기던 것을 4분으로, 생각은 짧게(low).
const GEMINI_TIMEOUT_MS = 4 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const NOTION_VERSION = '2022-06-28';
// 노션 「원산지 상세정보」 페이지(links.html 에 공개된 주소와 같다). 토큰은 Secret Manager NOTION_TOKEN.
const ORIGIN_NOTION_PAGE_ID = '2fec4309-4c89-8081-8b2d-e393419e56a9';

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const timeKey = value => (value && typeof value.toMillis === 'function' ? String(value.toMillis()) : JSON.stringify(value ?? null));
const sameTime = (a, b) => b !== undefined && b !== null && timeKey(a) === timeKey(b);
const short = err => String(err?.message || err || '알 수 없는 오류').slice(0, 300);

// ── Gemini: 예전 스크립트의 requestGeminiJson 그대로(잘리거나 JSON 이 깨지면 한 번 더) ──
// 모델은 정해 두지 않고 사장님 키로 쓸 수 있는 것을 고른다(gemini.js createModelResolver).
function createGeminiJson({ apiKey, fetchImpl = fetch, sleep = defaultSleep, resolver = createModelResolver({ apiKey, fetchImpl }) }) {
  async function once(prompt, temperature) {
    const res = await resolver.generate(JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      // 새 모델은 생각하는 데도 출력 몫을 쓰므로 예전(8192)보다 넉넉히.
      generationConfig: { temperature: typeof temperature === 'number' ? temperature : 0.15, maxOutputTokens: 16384, responseMimeType: 'application/json' }
    }), { timeoutMs: GEMINI_TIMEOUT_MS, thinkingLevel: 'low' }).catch(err => {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new Error(`[Gemini 오류] ${GEMINI_TIMEOUT_MS / 60000}분 넘게 답이 없어 멈췄습니다(모델 혼잡). 다음에는 다른 모델로 해 봅니다.`);
      }
      throw err;
    });
    const bodyText = res.text || '';
    if (res.status >= 300) throw new Error(`[Gemini 오류] HTTP ${res.status}${res.model ? ` (${res.model})` : ''} / ${bodyText.slice(0, 200)}`);
    let body;
    try { body = JSON.parse(bodyText); } catch (_) { throw new Error(`[Gemini 오류] API 응답 형식 오류 / HTTP ${res.status}`); }
    const candidate = body?.candidates?.[0];
    if (!candidate || !Array.isArray(candidate.content?.parts)) throw new Error('[Gemini 오류] candidates 없음');
    const raw = candidate.content.parts.map(part => part.text || '').join('').replace(/```json/gi, '').replace(/```/g, '').trim();
    if (candidate.finishReason === 'MAX_TOKENS') throw new Error('[Gemini 오류] 응답 길이 제한으로 JSON이 중간에서 잘렸습니다.');
    try { return JSON.parse(raw); } catch (_) {
      throw new Error(`[Gemini 오류] JSON 파싱 실패(${raw.length}자, 종료 사유: ${candidate.finishReason || 'UNKNOWN'}).`);
    }
  }
  return async function requestGeminiJson(prompt, temperature) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await once(attempt === 1 ? prompt : `${prompt}\n\n[재시도 규칙]\n출력 길이를 줄이고 JSON을 끝까지 완성해라. 설명은 절대 추가하지 마라.`, attempt === 1 ? temperature : 0);
      } catch (err) {
        if (!/응답 길이 제한|JSON 파싱 실패/.test(String(err?.message)) || attempt === 2) throw err;
        await sleep(700);
      }
    }
    throw new Error('[Gemini 오류] 응답을 받지 못했습니다.');
  };
}

// 하루치 제품정보: 1차 생성 → 원산지·알레르기에 회피 답이 있으면 그 메뉴만 다시 묻기 → 그래도 남으면 실패.
async function buildProductInfo(geminiJson, day) {
  const first = await geminiJson(M.productPrompt(day), 0.15);
  if (!Array.isArray(first?.items) || !first.items.length) throw new Error('[Gemini 오류] JSON 형식 이상: items 가 없습니다.');
  let items = first.items.map(M.normalizeItem);
  const uncertain = items.filter(item => M.hasForbiddenProductInfo(item.main_ingredients_origin) || M.hasForbiddenProductInfo(item.allergy_info));
  if (uncertain.length) {
    const repaired = await geminiJson(M.repairPrompt(day, uncertain), 0.05);
    items = M.mergeRepair(items, repaired?.items);
  }
  const failures = M.forbiddenFailures(items);
  if (failures.length) throw new Error('[Gemini 제품정보 생성 실패] 금지된 빈 정보가 남은 메뉴: ' + failures.join(', '));
  return items;
}

// ── 노션 ──
function createNotionClient({ token, pageId = ORIGIN_NOTION_PAGE_ID, fetchImpl = fetch, sleep = defaultSleep }) {
  async function request(method, endpoint, payload) {
    let res;
    // 노션은 초당 3번 남짓만 받는다. 너무 잦다(429)고 하면 잠시 쉬었다 다시(세 번까지).
    for (let attempt = 0; ; attempt += 1) {
      res = await fetchImpl(`https://api.notion.com/v1/${endpoint}`, {
        method,
        headers: { Authorization: `Bearer ${String(token() || '').trim()}`, 'Notion-Version': NOTION_VERSION, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(60000)
      });
      if (res.status !== 429 || attempt >= 3) break;
      const wait = Math.min(10, Number(res.headers?.get?.('retry-after')) || 1);
      await sleep(wait * 1000);
    }
    const text = await res.text();
    let result = {};
    try { result = text ? JSON.parse(text) : {}; } catch (_) { result = {}; }
    if (res.status >= 300 || result.object === 'error') throw new Error(`[Notion 오류] HTTP ${res.status} / ${result.message || text.slice(0, 200)}`);
    return result;
  }
  // 한 블록(없으면 원산지 페이지)의 바로 아래 블록들(여러 쪽이면 다 읽는다).
  async function listChildren(parentId = pageId) {
    const blocks = [];
    let cursor = null;
    do {
      const result = await request('GET', `blocks/${parentId}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`);
      blocks.push(...(result.results || []));
      cursor = result.has_more ? result.next_cursor : null;
      await sleep(150);
    } while (cursor);
    return blocks;
  }
  async function deleteBlock(id) {
    await request('DELETE', `blocks/${id}`);
    await sleep(400);
  }
  // 토글 하나를 parentId 아래 after 뒤에(없으면 맨 끝) 만든다. 만든 토글 id 를 돌려준다.
  async function appendToggle({ parentId = pageId, richText, after }) {
    const created = await request('PATCH', `blocks/${parentId}/children`, { children: [{ object: 'block', type: 'toggle', toggle: { rich_text: richText } }], ...(after ? { after } : {}) });
    const text = richText.map(t => t.text?.content || '').join('');
    const toggles = (created.results || []).filter(block => block.type === 'toggle');
    const same = value => String(value || '').replace(/\s+/g, ' ').trim();
    // 보낸 제목과 같은 토글. 노션이 띄어쓰기 등을 바꿔 돌려줘도 찾게 공백은 맞춰 보고, 그래도 없으면 맨 앞 토글(방금 만든 것).
    const toggle = toggles.find(block => same((block.toggle?.rich_text || []).map(t => t.plain_text || t.text?.content || '').join('')) === same(text))
      || toggles[0];
    if (!toggle) throw new Error('[Notion 오류] 만든 토글을 찾지 못했습니다.');
    await sleep(400);
    return toggle.id;
  }
  async function appendChildren(parentId, blocks) {
    for (let i = 0; i < blocks.length; i += 100) {
      await request('PATCH', `blocks/${parentId}/children`, { children: blocks.slice(i, i + 100) });
      await sleep(400);
    }
  }
  // 날짜 토글을 만들고 메뉴별 표를 붙인다. 표를 못 붙이면 빈 토글을 지운다(다음에 「이미 있음」으로 잘못 건너뛰지 않게).
  async function createToggle({ parentId = pageId, title, items, after }) {
    const id = await appendToggle({ parentId, richText: M.richText(title), after });
    try {
      await appendChildren(id, items.map(M.itemTable));
    } catch (err) {
      await request('DELETE', `blocks/${id}`).catch(() => {});
      throw err;
    }
    return id;
  }
  return { pageId, listChildren, deleteBlock, appendToggle, appendChildren, createToggle };
}

// ── 노션 페이지 모양 ──
// 맨 위: 「YYYY년 M월 원산지 목록」 달 토글들(날짜순) + 아직 달 안에 없는 날짜 토글(예전 방식으로 올린 것).
// 달 토글 안: 그달 날짜 토글들. 달 안의 목록은 필요할 때만 읽는다.
const toggleTitle = block => (block?.toggle?.rich_text || []).map(t => t.plain_text || t.text?.content || '').join('');
const ORGANIZE_DOC = 'organize';
// 그날 블록만의 문제인 오류: 노션이 그 내용을 받지 않음(400), 그 블록이 없어짐(404), 만든 토글을 못 찾음.
const isDayError = err => /\[Notion 오류\] HTTP (400|404)\b|만든 토글을 찾지 못했습니다/.test(String(err?.message || ''));
const ORGANIZE_EVERY_MS = 60 * 60 * 1000;   // 정리할 것이 없으면 한 시간에 한 번만 살핀다
const SKIP_LIMIT = 50;

// ── 줄 세우기와 작업자 ──
function createOriginNotionService({ db, timestamp, geminiJson, notion, now = () => Date.now(), log = () => {} }) {
  const jobs = () => db.collection(JOBS);
  const lockRef = () => db.collection(LOCKS).doc(LOCK_DOC);
  const organizeRef = () => db.collection(LOCKS).doc(ORGANIZE_DOC);

  async function loadLayout() {
    const layout = { months: new Map(), loose: [] };
    for (const block of await notion.listChildren()) {
      if (block.type !== 'toggle') continue;
      const title = toggleTitle(block);
      const monthKey = M.toggleMonthKey(title);
      if (monthKey) {
        if (!layout.months.has(monthKey)) layout.months.set(monthKey, { id: block.id, monthKey, days: null });
        continue;
      }
      const dateKey = M.toggleDateKey(title);
      if (dateKey) layout.loose.push({ id: block.id, title, dateKey, block });
    }
    return layout;
  }
  async function daysIn(layout, monthKey) {
    const month = layout.months.get(monthKey);
    if (!month) return [];
    if (!month.days) {
      month.days = (await notion.listChildren(month.id)).filter(block => block.type === 'toggle')
        .map(block => ({ id: block.id, title: toggleTitle(block), dateKey: M.toggleDateKey(toggleTitle(block)) })).filter(day => day.dateKey);
    }
    return month.days;
  }
  // 달 토글이 없으면 앞 달 토글 바로 뒤에 만든다(앞 달이 없으면 맨 끝).
  async function ensureMonth(layout, monthKey) {
    if (layout.months.has(monthKey)) return layout.months.get(monthKey);
    let anchor = null;
    for (const month of layout.months.values()) {
      if (month.monthKey < monthKey && (!anchor || month.monthKey > anchor.monthKey)) anchor = month;
    }
    const id = await notion.appendToggle({ richText: M.richText(M.monthTitle(monthKey)), after: anchor ? anchor.id : undefined });
    const month = { id, monthKey, days: [] };
    layout.months.set(monthKey, month);
    log('origin notion month created', monthKey);
    return month;
  }

  // 홈페이지에 반영된 식단에서 오늘 이후 발송분을 줄에 세운다. 같은 메뉴로 이미 끝난 날은 그대로 둔다.
  async function enqueue(payload) {
    const todayKey = M.kstTodayKey(now());
    const days = M.daysFromPayload(payload, todayKey);
    const snapshot = await jobs().where('dateKey', '>=', todayKey).get();
    const existing = new Map(snapshot.docs.map(doc => [doc.id, doc.data() || {}]));
    const batch = db.batch();
    let queued = 0;
    let cancelled = 0;
    for (const day of days) {
      const job = existing.get(day.dateKey);
      const base = { dateKey: day.dateKey, label: day.label, main: day.main, soup: day.soup, sides: day.sides, salad: day.salad,
        hash: day.hash, title: M.shipmentTitle(day.dateKey), updatedAt: timestamp() };
      const ref = jobs().doc(day.dateKey);
      if (!job) {
        batch.set(ref, { ...base, status: 'pending', replace: false, attempts: 0, error: '', notBefore: 0, createdAt: timestamp() });
        queued += 1;
      } else if (job.hash !== day.hash) {
        // 메뉴가 바뀌었다. 이미 올렸으면(또는 올리다 말았으면) 새로 만들어 바꾼다.
        batch.set(ref, { ...base, status: 'pending', replace: job.status !== 'pending' || job.replace === true, attempts: 0, error: '', notBefore: 0 }, { merge: true });
        queued += 1;
      } else if (job.status === 'cancelled') {
        batch.set(ref, { ...base, status: 'pending', attempts: 0, error: '', notBefore: 0 }, { merge: true });
        queued += 1;
      }
    }
    // 반영된 식단에서 빠진 날: 아직 안 보낸 것만 멈춘다. 노션에 올라간 것은 지우지 않는다.
    const kept = new Set(days.map(day => day.dateKey));
    for (const [dateKey, job] of existing) {
      if (!kept.has(dateKey) && job.status === 'pending') {
        batch.set(jobs().doc(dateKey), { status: 'cancelled', error: '홈페이지 식단에서 빠진 날입니다', updatedAt: timestamp() }, { merge: true });
        cancelled += 1;
      }
    }
    if (queued || cancelled) await batch.commit();
    return { days: days.length, queued, cancelled };
  }

  async function acquire() {
    const holder = `${now()}-${Math.random().toString(36).slice(2, 10)}`;
    const got = await db.runTransaction(async tx => {
      const snap = await tx.get(lockRef());
      if (snap.exists && Number(snap.get('until') || 0) > now()) return false;
      tx.set(lockRef(), { holder, until: now() + LOCK_MS });
      return true;
    });
    return got ? holder : '';
  }
  async function release(holder) {
    await db.runTransaction(async tx => {
      const snap = await tx.get(lockRef());
      if (snap.exists && snap.get('holder') === holder) tx.set(lockRef(), { holder: '', until: 0 });
    }).catch(err => log('origin lock release failed', short(err)));
  }

  async function pendingJobs() {
    const snapshot = await jobs().where('status', '==', 'pending').get();
    return snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() || {}) })).sort((a, b) => a.id.localeCompare(b.id));
  }
  async function hasWork() {
    const due = (await pendingJobs()).filter(job => Number(job.notBefore || 0) <= now());
    return due.length > 0 || await organizeDue();
  }

  async function processJob(job, layout) {
    const ref = jobs().doc(job.id);
    await ref.set({ status: 'working', startedAt: timestamp(), updatedAt: timestamp() }, { merge: true });
    try {
      const day = { dateKey: job.id, label: job.label || '', main: job.main || '', soup: job.soup || '', sides: Array.isArray(job.sides) ? job.sides : [], salad: job.salad || '' };
      const monthKey = M.monthKeyOf(job.id);
      const same = [...(await daysIn(layout, monthKey)).filter(d => d.dateKey === job.id), ...layout.loose.filter(d => d.dateKey === job.id)];
      if (same.length && !job.replace) {
        await ref.set({ status: 'done', source: 'existing', notionBlockId: same[0].id, error: '', doneAt: timestamp(), updatedAt: timestamp() }, { merge: true });
        log('origin notion skipped existing', job.id);
        return layout;
      }
      const items = await buildProductInfo(geminiJson, day);
      const month = await ensureMonth(layout, monthKey);
      const others = (await daysIn(layout, monthKey)).filter(d => d.dateKey !== job.id);
      const anchor = M.anchorFor(others, job.id);
      const title = M.shipmentTitle(job.id);
      // 그달 토글 안, 앞 날짜 바로 뒤에 새 것을 먼저 넣고 옛 것을 지운다(그사이 비는 때가 없게).
      const id = await notion.createToggle({ parentId: month.id, title, items, after: anchor ? anchor.id : undefined });
      for (const old of same) await notion.deleteBlock(old.id);
      month.days = [...others, { id, title, dateKey: job.id }];
      layout.loose = layout.loose.filter(d => d.dateKey !== job.id);
      await ref.set({ status: 'done', source: same.length ? 'replaced' : 'created', notionBlockId: id, itemCount: items.length,
        replace: false, error: '', doneAt: timestamp(), updatedAt: timestamp() }, { merge: true });
      log('origin notion done', job.id);
      return layout;
    } catch (err) {
      await failJob(job, err);
      return null;   // 노션 상태를 모르니 다음 작업 전에 다시 읽는다
    }
  }

  // 달 밖에 있는 날짜 토글 하나를 그달 토글 안으로 옮긴다(같은 모양으로 만들고 옛것을 지운다).
  // 옮길 수 없는 내용이 있거나 그달에 같은 날이 이미 있으면 건드리지 않는다.
  async function moveLooseDay(layout, day) {
    const monthKey = M.monthKeyOf(day.dateKey);
    if (layout.months.has(monthKey) && (await daysIn(layout, monthKey)).some(d => d.dateKey === day.dateKey)) {
      return { skipped: '그달 목록에 같은 날이 이미 있습니다' };
    }
    const copies = [];
    for (const child of await notion.listChildren(day.id)) {
      const rows = child.type === 'table' ? await notion.listChildren(child.id) : null;
      const copy = M.copyBlock(child, rows);
      if (!copy) return { skipped: `옮길 수 없는 내용(${child.type})이 있습니다` };
      copies.push(copy);
    }
    const month = await ensureMonth(layout, monthKey);
    const days = await daysIn(layout, monthKey);
    const anchor = M.anchorFor(days, day.dateKey);
    const id = await notion.appendToggle({ parentId: month.id, richText: M.copyRichText(day.block?.toggle?.rich_text), after: anchor ? anchor.id : undefined });
    try {
      if (copies.length) await notion.appendChildren(id, copies);
    } catch (err) {
      await notion.deleteBlock(id).catch(() => {});
      throw err;
    }
    await notion.deleteBlock(day.id);
    month.days = [...days, { id, title: day.title, dateKey: day.dateKey }];
    layout.loose = layout.loose.filter(d => d.id !== day.id);
    return { moved: id };
  }

  async function organizeState() {
    const snap = await organizeRef().get();
    const data = snap.exists ? (snap.data() || {}) : {};
    return { checkedAt: Number(data.checkedAt || 0), remaining: Number(data.remaining || 0), skipped: Array.isArray(data.skipped) ? data.skipped : [],
      failures: Array.isArray(data.failures) ? data.failures : [] };
  }
  async function organizeDue() {
    const state = await organizeState();
    return state.remaining > 0 || now() - state.checkedAt >= ORGANIZE_EVERY_MS;
  }
  // 달 밖에 남은 날짜 토글을 오래된 날부터 그달 토글 안으로 옮긴다. 시간이 다 되면 다음 정리(10분 뒤)가 잇는다.
  async function organize(layout, deadline) {
    const state = await organizeState();
    // 노션에서 이미 없어진 날(직접 지운 중복 등)은 「그대로 둠」·실패 목록에서 뺀다.
    const looseIds = new Set(layout.loose.map(day => day.id));
    const skipped = new Map(state.skipped.filter(item => looseIds.has(item.id)).map(item => [item.id, item]));
    const failures = new Map(state.failures.filter(item => looseIds.has(item.id)).map(item => [item.id, item]));
    const queue = layout.loose.filter(day => !skipped.has(day.id)).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    let moved = 0;
    let lastError = '';
    for (const day of queue) {
      if (now() >= deadline) break;
      let result;
      try {
        result = await moveLooseDay(layout, day);
      } catch (err) {
        // 그날만의 문제(노션이 그 내용을 받지 않음 등)면 그날은 다음에 다시 하고 나머지는 계속 옮긴다.
        // 세 번 실패하면 건너뛴다. 노션 전체 문제(토큰·혼잡·연결)면 이번 정리는 여기서 멈춘다.
        if (!isDayError(err)) throw err;
        lastError = `${day.dateKey} ${short(err)}`;
        const count = Number(failures.get(day.id)?.count || 0) + 1;
        log('origin notion organize day failed', `${day.dateKey} (${count}) ${short(err)}`);
        if (count >= MAX_ATTEMPTS) {
          failures.delete(day.id);
          skipped.set(day.id, { id: day.id, dateKey: day.dateKey, reason: `옮기다 ${count}번 실패: ${short(err)}` });
        } else {
          failures.set(day.id, { id: day.id, dateKey: day.dateKey, count, error: short(err) });
        }
        continue;
      }
      failures.delete(day.id);
      if (result.skipped) {
        skipped.set(day.id, { id: day.id, dateKey: day.dateKey, reason: result.skipped });
        log('origin notion organize skipped', `${day.dateKey} ${result.skipped}`);
      } else {
        moved += 1;
      }
    }
    const remaining = layout.loose.filter(day => !skipped.has(day.id)).length;
    await organizeRef().set({ checkedAt: now(), remaining, moved, skipped: [...skipped.values()].slice(-SKIP_LIMIT),
      failures: [...failures.values()].slice(-SKIP_LIMIT), lastError, updatedAt: timestamp() });
    if (moved || remaining) log('origin notion organized', `${moved} moved, ${remaining} left`);
    return { moved, remaining };
  }

  // 실패: 15분 뒤 다시(세 번까지). 그 뒤에는 편집기의 「다시 보내기」를 기다린다.
  async function failJob(job, err) {
    const attempts = Number(job.attempts || 0) + 1;
    const retry = attempts < MAX_ATTEMPTS;
    await jobs().doc(job.id).set({ status: retry ? 'pending' : 'failed', attempts, error: short(err), notBefore: retry ? now() + RETRY_DELAY_MS : 0,
      updatedAt: timestamp() }, { merge: true });
    log('origin notion failed', `${job.id} ${short(err)}`);
  }

  // 줄에 선 날을 날짜 순서대로 처리한다. 시간이 다 되면 남은 것은 다음 정리(10분마다)가 이어서 한다.
  // 새 날을 시작하는 것은 4분까지만: 하루치가 Gemini 를 기다리느라 몇 분 걸려도 함수 제한(9분) 안에 끝나게.
  async function runWorker({ budgetMs = 4 * 60 * 1000 } = {}) {
    const holder = await acquire();
    if (!holder) return { busy: true, processed: 0 };
    const started = now();
    let processed = 0;
    let organized = null;
    try {
      const todayKey = M.kstTodayKey(now());
      // 잠금이 풀려 있었는데 'working' 인 것은 지난 작업자가 도중에 멈춘 것이다(함수 시간 초과 등).
      // 반쯤 만든 토글이 있을 수 있어 바꿔 넣기로 하고, 한 번 실패로 센다(계속 멈추면 끝없이 되풀이하지 않게).
      const stale = await jobs().where('status', '==', 'working').get();
      for (const doc of stale.docs) {
        const attempts = Number(doc.get('attempts') || 0) + 1;
        const retry = attempts < MAX_ATTEMPTS;
        await doc.ref.set({ status: retry ? 'pending' : 'failed', replace: true, attempts, notBefore: retry ? now() + RETRY_DELAY_MS : 0,
          error: '만드는 도중 시간이 다 됐습니다(Gemini 응답이 너무 늦음)', updatedAt: timestamp() }, { merge: true });
      }
      let layout = null;
      // 먼저 달 밖에 남은 날짜 토글을 달 토글 안으로 옮긴다. 새 날을 먼저 넣으면 옛 날이 그 뒤로 들어간다
      // (노션은 「이 블록 뒤에」만 넣을 수 있고 「앞에」는 못 넣는다).
      if (await organizeDue()) {
        try {
          layout = await loadLayout();
          organized = await organize(layout, started + budgetMs);
        } catch (err) {
          layout = null;
          log('origin notion organize failed', short(err));
          await organizeRef().set({ checkedAt: now(), remaining: 1, lastError: `노션 정리를 멈췄습니다: ${short(err)}`, updatedAt: timestamp() }, { merge: true }).catch(() => {});
        }
      }
      while (now() - started < budgetMs) {
        const job = (await pendingJobs()).find(item => Number(item.notBefore || 0) <= now());
        if (!job) break;
        // 편집기에서 「다시 보내기」를 눌렀으면 횟수를 처음부터 센다(그 뒤에도 15분 간격으로 세 번까지).
        if (job.retryRequestedAt && !sameTime(job.retryRequestedAt, job.retryHandledAt)) {
          job.attempts = 0;
          job.retryHandledAt = job.retryRequestedAt;
          await jobs().doc(job.id).set({ attempts: 0, retryHandledAt: job.retryRequestedAt, updatedAt: timestamp() }, { merge: true });
        }
        if (job.id < todayKey) {
          await jobs().doc(job.id).set({ status: 'cancelled', error: '발송일이 지나 보내지 않았습니다', updatedAt: timestamp() }, { merge: true });
          continue;
        }
        if (!layout) {
          try { layout = await loadLayout(); } catch (err) { await failJob(job, err); continue; }
        }
        layout = await processJob(job, layout);
        processed += 1;
      }

    } finally {
      await release(holder);
    }
    return { busy: false, processed, organized };
  }

  return { enqueue, runWorker, hasWork, processJob, organize, organizeDue, loadLayout };
}

module.exports = { JOBS, LOCKS, LOCK_MS, RETRY_DELAY_MS, MAX_ATTEMPTS, ORIGIN_NOTION_PAGE_ID, GEMINI_TIMEOUT_MS, ORGANIZE_EVERY_MS,
  createGeminiJson, buildProductInfo, createNotionClient, createOriginNotionService };
