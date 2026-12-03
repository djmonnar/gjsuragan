'use strict';

// 원산지 제품정보 → 노션 (2026-12-02). 예전 앱스스크립트를 서버로 옮겼다.
// 「홈페이지에 반영」한 식단 중 오늘 이후 발송분, 노션에 없는 날만 날짜 순서대로 만든다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../../originNotionModel');
const O = require('../../originNotion');

const initial = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../assets/data/homepage-menu-initial.json'), 'utf8'));

// ── 작은 Firestore 흉내 ──
function fakeDb() {
  const store = new Map();
  const docRef = (col, id) => ({
    id,
    path: `${col}/${id}`,
    async get() { const data = store.get(`${col}/${id}`); return snap(id, data, this); },
    async set(data, opts) { store.set(`${col}/${id}`, opts?.merge ? { ...(store.get(`${col}/${id}`) || {}), ...data } : { ...data }); }
  });
  const snap = (id, data, ref) => ({ id, exists: !!data, ref, data: () => (data ? { ...data } : undefined), get: key => data?.[key] });
  const collection = col => ({
    doc: id => docRef(col, id),
    where(field, op, value) {
      return { async get() {
        const docs = [...store.entries()].filter(([key]) => key.startsWith(`${col}/`)).map(([key, data]) => ({ id: key.slice(col.length + 1), data }))
          .filter(({ data }) => (op === '==' ? data[field] === value : op === '>=' ? data[field] >= value : false))
          .map(({ id, data }) => snap(id, data, docRef(col, id)));
        return { docs };
      } };
    }
  });
  const db = {
    store,
    collection,
    batch() { const ops = []; return { set: (ref, data, opts) => ops.push(() => ref.set(data, opts)), async commit() { for (const op of ops) await op(); } }; },
    async runTransaction(fn) { return fn({ get: ref => ref.get(), set: (ref, data, opts) => { store.set(ref.path, opts?.merge ? { ...(store.get(ref.path) || {}), ...data } : { ...data }); } }); }
  };
  return db;
}

// 노션 흉내: 페이지('page') 아래 블록 나무. spec: { id, title } 토글(children 로 아래 블록), { id, type: 'table', rows }, { id, type: 'image' } 등.
function fakeNotion(page = []) {
  const nodes = new Map();
  const calls = [];
  let seq = 0;
  const textOf = list => (list || []).map(t => t.text?.content ?? t.plain_text ?? '').join('');
  nodes.set('page', { id: 'page', type: 'page', children: [] });
  function add(parentId, spec, at) {
    const id = spec.id || `n${++seq}`;
    const node = { id, parent: parentId, type: spec.type || 'toggle', title: spec.title || '', rows: spec.rows || null, children: [], extra: spec.extra || null };
    nodes.set(id, node);
    const siblings = nodes.get(parentId).children;
    siblings.splice(at === undefined ? siblings.length : at, 0, id);
    for (const child of spec.children || []) add(id, child);
    if (node.type === 'table') for (const [i, row] of (spec.rows || []).entries()) add(id, { id: `${id}-r${i}`, type: 'table_row', rows: row });
    return id;
  }
  for (const spec of page) add('page', spec);
  const rt = text => [{ plain_text: text, text: { content: text } }];
  function asBlock(node) {
    if (node.type === 'toggle') return { id: node.id, type: 'toggle', has_children: node.children.length > 0, toggle: { rich_text: rt(node.title) } };
    if (node.type === 'table') return { id: node.id, type: 'table', has_children: true, table: { table_width: 2, has_column_header: true, has_row_header: false } };
    if (node.type === 'table_row') return { id: node.id, type: 'table_row', table_row: { cells: node.rows.map(rt) } };
    return { id: node.id, type: node.type, has_children: node.children.length > 0, [node.type]: { rich_text: rt(node.title) } };
  }
  function remove(id) {
    const node = nodes.get(id);
    if (!node) return;
    const siblings = nodes.get(node.parent).children;
    siblings.splice(siblings.indexOf(id), 1);
    nodes.delete(id);
  }
  const api = {
    calls, nodes,
    async listChildren(parentId = 'page') { calls.push(['list', parentId]); return nodes.get(parentId).children.map(id => asBlock(nodes.get(id))); },
    async deleteBlock(id) { calls.push(['delete', id]); remove(id); },
    async appendToggle({ parentId = 'page', richText, after }) {
      const title = textOf(richText);
      calls.push(['toggle', parentId, title, after || null]);
      const siblings = nodes.get(parentId).children;
      return add(parentId, { title }, after ? siblings.indexOf(after) + 1 : undefined);
    },
    async appendChildren(parentId, blocks) {
      calls.push(['append', parentId, blocks.length]);
      for (const block of blocks) {
        if (block.type === 'table') add(parentId, { type: 'table', rows: block.table.children.map(r => r.table_row.cells.map(textOf)) });
        else add(parentId, { type: block.type, title: textOf(block[block.type]?.rich_text) });
      }
    },
    async createToggle({ parentId = 'page', title, items, after }) {
      calls.push(['create', parentId, title, after || null]);
      const id = await api.appendToggle({ parentId, richText: M.richText(title), after });
      await api.appendChildren(id, items.map(M.itemTable));
      return id;
    },
    // 보기 쉽게: 페이지 아래 제목 나무
    outline(parentId = 'page') {
      return nodes.get(parentId).children.map(id => nodes.get(id)).filter(n => n.type === 'toggle')
        .map(n => (M.toggleMonthKey(n.title) ? { [n.title]: api.outline(n.id) } : n.title.slice(0, 15)));
    }
  };
  return api;
}
const day = (dateKey, extra = {}) => ({ title: M.shipmentTitle(dateKey), children: [{ type: 'table', rows: [['구분', '내용'], ['제품명', `메뉴 ${dateKey}`]] }], ...extra });
const month = (monthKey, days = [], extra = {}) => ({ title: M.monthTitle(monthKey), children: days, ...extra });

const goodItems = names => ({ shipment_title: 'x', items: names.map(name => ({ product_name: name, food_type: '즉석섭취식품', quantity: '160g', expiration_date: '2일',
  main_ingredients_origin: '돼지고기(국내산)', how_to_eat: '그대로', allergy_info: '대두' })) });

function service({ db = fakeDb(), notion = fakeNotion(), geminiJson, nowMs = Date.UTC(2026, 11, 2, 3) } = {}) {
  const prompts = [];
  const clock = { now: nowMs };
  const svc = O.createOriginNotionService({
    db, notion, timestamp: () => 'TS', now: () => clock.now,
    geminiJson: geminiJson || (async prompt => { prompts.push(prompt); return goodItems(['메인', '국']); })
  });
  return { svc, db, notion, prompts, clock };
}

test('발송/수령 제목은 날짜로 만든다(해가 바뀌어도)', () => {
  assert.equal(M.shipmentTitle('2026-12-02'), '2026년 12월 2일(수) 발송 / 2026년 12월 3일(목) 수령');
  assert.equal(M.shipmentTitle('2026-12-31'), '2026년 12월 31일(목) 발송 / 2027년 1월 1일(금) 수령');
  assert.equal(M.toggleDateKey('2026년 12월 1일(화) 발송 / 2026년 12월 2일(수) 수령'), '2026-12-01');
  assert.equal(M.toggleDateKey(' 2026년12월 1일 (화) 발송/2026년 12월 2일(수) 수령'), '2026-12-01', '예전 스크립트가 띄어쓰기를 달리 했어도');
  assert.equal(M.toggleDateKey('원산지 메모'), '');
  assert.equal(M.toggleDateKey('2026년 2월 30일(월) 발송'), '');
  assert.equal(M.kstTodayKey(Date.UTC(2026, 11, 1, 15, 30)), '2026-12-02', '한국 시각 자정 넘으면 다음 날');
});

test('보낼 날: 홈페이지 식단 중 오늘 이후·휴무 아님', () => {
  const days = M.daysFromPayload(initial, '2026-12-02');
  assert.deepEqual(days.map(d => d.dateKey), ['2026-12-02', '2026-12-03', '2026-12-04'], '12/1 은 지난 날');
  assert.equal(days[0].sides.length, 4);
  const payload = { closedFixed: { '12-25': '성탄절' }, closedDated: { '2026-12-28': '여름휴가' }, months: [{ year: 2026, month: 12, menuData: [
    { date: '12/24 (목)', main: '갈비찜', soup: '떡국', sides: ['잡채'], salad: '콥' },
    { date: '12/25 (금)', main: '갈비찜', soup: '', sides: [], salad: '' },
    { date: '12/28 (월)', main: '제육', soup: '', sides: [], salad: '' },
    { date: '12/29 (화)', main: '여름휴가 휴무', soup: '', sides: [], salad: '' },
    { date: '12/30 (수)', main: '', soup: '', sides: [], salad: '' },
    { date: '날짜 없음', main: 'x', soup: '', sides: [], salad: '' }
  ] }] };
  assert.deepEqual(M.daysFromPayload(payload, '2026-12-02').map(d => d.dateKey), ['2026-12-24']);
  const [a] = M.daysFromPayload(initial, '2026-12-02');
  const changed = JSON.parse(JSON.stringify(initial));
  changed.months[0].menuData[1].arrival = '12/4 (목)';
  assert.equal(M.daysFromPayload(changed, '2026-12-02')[0].hash, a.hash, '도착일만 바뀌면 다시 만들지 않는다');
  changed.months[0].menuData[1].sides[0] = '바뀐반찬';
  assert.notEqual(M.daysFromPayload(changed, '2026-12-02')[0].hash, a.hash);
});

test('프롬프트는 예전 규칙 그대로, 날짜·제목만 계산해서 넣는다', () => {
  const [day] = M.daysFromPayload(initial, '2026-12-02');
  const prompt = M.productPrompt(day);
  assert.match(prompt, /발송일: 2026년 12월 2일\(수\)/);
  assert.match(prompt, /shipment_title은 반드시 "2026년 12월 2일\(수\) 발송 \/ 2026년 12월 3일\(목\) 수령" 그대로 쓴다/);
  assert.doesNotMatch(prompt, /\{월\}|\{일\}|\{요일\}/, '예전처럼 2026년을 박아 두지 않는다');
  for (const rule of ['내용량은 반찬 160g / 국 800g / 메인 500g / 샐러드 1팩 기준', '무침, 볶음, 조림 반찬은 기본적으로 즉석섭취식품이다', "'국내산 또는 수입산' 같은 회피 표현을 절대 사용하지 않는다"]) {
    assert.ok(prompt.includes(rule), rule);
  }
  assert.match(prompt, /메인메뉴: 갈릭치킨/);
});

test('고정값·회피 답 거르기·노션 표 모양', () => {
  const item = M.normalizeItem({ product_name: '제육', main_ingredients_origin: '돼지고기(국내산)', allergy_info: '확인 필요' });
  assert.equal(item.storage_method, '냉장보관 (0~10도)');
  assert.equal(item.manufacturer, '궁중수라간 / 진주시 동진로107번길 8 2층');
  assert.equal(item.food_type, '-');
  assert.deepEqual(M.forbiddenFailures([item]), ['제육 알레르기']);
  const merged = M.mergeRepair([item], [{ product_name: '제 육', allergy_info: '돼지고기, 대두' }]);
  assert.equal(merged[0].allergy_info, '돼지고기, 대두');
  assert.deepEqual(M.forbiddenFailures(merged), []);
  const table = M.itemTable(merged[0]);
  assert.equal(table.table.children.length, 13);
  assert.deepEqual(table.table.children.map(r => r.table_row.cells[0][0].text.content).slice(0, 3), ['구분', '제품명', '제품유형']);
  assert.equal(M.anchorFor([{ id: 'a', dateKey: '2026-12-01' }, { id: 'c', dateKey: '2026-12-08' }, { id: 'b', dateKey: '2026-12-03' }], '2026-12-05').id, 'b');
  assert.equal(M.anchorFor([{ id: 'c', dateKey: '2026-12-08' }], '2026-12-05'), null);
});

test('줄 세우기: 새 날은 대기, 같은 메뉴는 그대로, 바뀐 날은 바꿔 넣기, 빠진 날은 멈춤', async () => {
  const { svc, db } = service();
  assert.deepEqual(await svc.enqueue(initial), { days: 3, queued: 3, cancelled: 0 });
  assert.equal(db.store.get('originJobs/2026-12-03').status, 'pending');
  assert.equal(db.store.get('originJobs/2026-12-03').title, '2026년 12월 3일(목) 발송 / 2026년 12월 4일(금) 수령');
  assert.deepEqual(await svc.enqueue(initial), { days: 3, queued: 0, cancelled: 0 }, '같은 걸 다시 반영해도 그대로');
  await db.collection('originJobs').doc('2026-12-03').set({ status: 'done' }, { merge: true });
  const changed = JSON.parse(JSON.stringify(initial));
  changed.months[0].menuData[2].main = '바뀐메인';
  changed.months[0].menuData.splice(3, 1);   // 12/4 빠짐
  assert.deepEqual(await svc.enqueue(changed), { days: 2, queued: 1, cancelled: 1 });
  assert.equal(db.store.get('originJobs/2026-12-03').status, 'pending');
  assert.equal(db.store.get('originJobs/2026-12-03').replace, true, '이미 올린 날은 바꿔 넣기');
  assert.equal(db.store.get('originJobs/2026-12-04').status, 'cancelled');
});

const keysIn = (notion, parentId) => notion.nodes.get(parentId).children.map(id => notion.nodes.get(id)).map(n => M.toggleMonthKey(n.title) || M.toggleDateKey(n.title) || n.title);
const monthId = (notion, monthKey) => notion.nodes.get('page').children.find(id => M.toggleMonthKey(notion.nodes.get(id).title) === monthKey);

test('작업자: 먼저 달 밖의 날을 달 안으로 옮기고, 노션에 있는 날은 건너뛰고, 새 날은 그달 안 앞 날짜 뒤에', async () => {
  const notion = fakeNotion([
    month('2026-11', [day('2026-11-30')]),
    day('2026-12-01', { id: 'old-1201' }),
    day('2026-12-03', { id: 'old-1203' }),
    { id: 'memo', title: '원산지 메모' }
  ]);
  const { svc, db, prompts } = service({ notion });
  await svc.enqueue(initial);
  const result = await svc.runWorker();
  assert.deepEqual(result, { busy: false, processed: 3, organized: { moved: 2, remaining: 0 } });
  assert.deepEqual(keysIn(notion, 'page'), ['2026-11', '2026-12', '원산지 메모'], '12월 토글은 11월 바로 뒤에 새로 생긴다');
  assert.deepEqual(keysIn(notion, monthId(notion, '2026-12')), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'], '그달 안에서 날짜 순서');
  assert.ok(!notion.nodes.has('old-1201') && !notion.nodes.has('old-1203'), '옮긴 옛 토글은 지웠다');
  const moved = notion.nodes.get(monthId(notion, '2026-12')).children.map(id => notion.nodes.get(id)).find(n => M.toggleDateKey(n.title) === '2026-12-03');
  const table = notion.nodes.get(moved.children[0]);
  assert.deepEqual(table.children.map(id => notion.nodes.get(id).rows), [['구분', '내용'], ['제품명', '메뉴 2026-12-03']], '표 내용 그대로 옮김');
  assert.equal(db.store.get('originJobs/2026-12-03').source, 'existing', '예전 스크립트가 올린 날은 건너뜀');
  assert.equal(prompts.length, 2, '12/2, 12/4 만 Gemini 로 만든다');
  assert.equal(notion.calls.filter(c => c[0] === 'list' && c[1] === 'page').length, 1, '페이지 목록은 한 번만 읽는다');
});

test('바뀐 날은 그달 안 제자리에 새 토글을 넣고 옛 토글을 지운다', async () => {
  const notion = fakeNotion([month('2026-12', [day('2026-12-02', { id: 'a' }), day('2026-12-03', { id: 'b' }), day('2026-12-04', { id: 'c' })])]);
  const { svc, db } = service({ notion });
  await svc.enqueue(initial);
  await svc.runWorker();
  assert.equal(db.store.get('originJobs/2026-12-03').source, 'existing');
  const changed = JSON.parse(JSON.stringify(initial));
  changed.months[0].menuData[2].main = '바뀐메인';   // 12/3
  await svc.enqueue(changed);
  await svc.runWorker();
  assert.equal(db.store.get('originJobs/2026-12-03').source, 'replaced');
  assert.ok(!notion.nodes.has('b'), '옛 토글은 지웠다');
  const m = monthId(notion, '2026-12');
  assert.deepEqual(keysIn(notion, m), ['2026-12-02', '2026-12-03', '2026-12-04'], '순서 그대로');
  const order = notion.calls.filter(c => c[0] === 'create' || c[0] === 'delete').map(c => c[0]);
  assert.deepEqual(order.slice(-2), ['create', 'delete'], '새 것을 먼저 넣고 옛 것을 지운다');
  assert.equal(notion.calls.find(c => c[0] === 'create')[1], m, '그달 토글 안에');
});

test('월별 정리: 옮길 수 없는 내용·그달에 이미 있는 날은 그대로 두고, 다시 시도하지 않는다', async () => {
  const notion = fakeNotion([
    month('2026-08', [day('2026-08-04', { id: 'in-0804' })]),
    day('2026-08-04', { id: 'dup-0804' }),
    { id: 'pic-0805', title: M.shipmentTitle('2026-08-05'), children: [{ type: 'image' }] },
    day('2026-08-06', { id: 'ok-0806' }),
    day('2026-09-01', { id: 'ok-0901' })
  ]);
  const { svc, db, clock } = service({ notion });
  const result = await svc.runWorker();
  assert.deepEqual(result.organized, { moved: 2, remaining: 0 });
  assert.deepEqual(keysIn(notion, 'page'), ['2026-08', '2026-09', '2026-08-04', '2026-08-05'], '건너뛴 둘은 그대로');
  assert.deepEqual(keysIn(notion, monthId(notion, '2026-08')), ['2026-08-04', '2026-08-06']);
  const state = db.store.get('originNotionLocks/organize');
  assert.deepEqual(state.skipped.map(x => [x.id, x.reason]), [['dup-0804', '그달 목록에 같은 날이 이미 있습니다'], ['pic-0805', '옮길 수 없는 내용(image)이 있습니다']]);
  assert.equal(await svc.hasWork(), false, '정리가 끝나면 한 시간 동안은 다시 살피지 않는다');
  clock.now += O.ORGANIZE_EVERY_MS;
  assert.equal(await svc.hasWork(), true);
  const before = notion.calls.length;
  await svc.runWorker();
  assert.equal(notion.calls.slice(before).filter(c => c[0] === 'list' && c[1] !== 'page').length, 0, '건너뛴 것은 다시 읽지 않는다');
});

test('월별 정리: 시간이 다 되면 남은 수를 적고 다음 정리가 잇는다', async () => {
  const notion = fakeNotion([day('2026-10-01'), day('2026-10-02')]);
  const { svc, db } = service({ notion });
  const first = await svc.runWorker({ budgetMs: 0 });
  assert.deepEqual(first.organized, { moved: 0, remaining: 2 });
  assert.equal(db.store.get('originNotionLocks/organize').remaining, 2);
  assert.equal(await svc.hasWork(), true, '남았으면 바로 다음 정리 때');
  const second = await svc.runWorker();
  assert.deepEqual(second.organized, { moved: 2, remaining: 0 });
  assert.deepEqual(keysIn(notion, monthId(notion, '2026-10')), ['2026-10-01', '2026-10-02']);
});

test('실패하면 15분 뒤 다시, 세 번째에 멈추고, 다른 날은 계속한다', async () => {
  let calls = 0;
  const geminiJson = async prompt => {
    if (/12월 2일/.test(prompt)) { calls += 1; throw new Error('[Gemini 오류] HTTP 503 / overloaded'); }
    return goodItems(['메인']);
  };
  const { svc, db, clock } = service({ geminiJson });
  await svc.enqueue(initial);
  await svc.runWorker();
  const job = db.store.get('originJobs/2026-12-02');
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 1);
  assert.equal(job.notBefore, clock.now + O.RETRY_DELAY_MS);
  assert.match(job.error, /HTTP 503/);
  assert.equal(db.store.get('originJobs/2026-12-03').status, 'done', '다른 날은 계속');
  assert.equal(await svc.hasWork(), false, '15분 전에는 다시 하지 않는다');
  for (let i = 0; i < 2; i += 1) { clock.now += O.RETRY_DELAY_MS; await svc.runWorker(); }
  assert.equal(db.store.get('originJobs/2026-12-02').status, 'failed');
  assert.equal(calls, 3);
});

test('한 번에 한 작업자만, 도중에 멈춘 작업은 바꿔 넣기로 다시', async () => {
  const { svc, db, clock } = service();
  await svc.enqueue(initial);
  await db.collection('originNotionLocks').doc('worker').set({ holder: 'other', until: clock.now + 60000 });
  assert.deepEqual(await svc.runWorker(), { busy: true, processed: 0 });
  await db.collection('originJobs').doc('2026-12-02').set({ status: 'working' }, { merge: true });
  clock.now += 61000;
  await svc.runWorker();
  let job = db.store.get('originJobs/2026-12-02');
  assert.equal(job.status, 'pending', '도중에 멈춘 것은 한 번 실패로 세고 15분 뒤 다시');
  assert.equal(job.attempts, 1);
  assert.equal(job.replace, true, '반쯤 만든 토글이 있을 수 있어 바꿔 넣기');
  assert.match(job.error, /시간이 다 됐습니다/);
  assert.equal(db.store.get('originNotionLocks/worker').until, 0, '끝나면 잠금을 푼다');
  clock.now += O.RETRY_DELAY_MS;
  await svc.runWorker();
  assert.equal(db.store.get('originJobs/2026-12-02').status, 'done');
  // 계속 멈추면 끝없이 되풀이하지 않는다
  await db.collection('originJobs').doc('2026-12-03').set({ status: 'working', attempts: 2 }, { merge: true });
  await svc.runWorker();
  job = db.store.get('originJobs/2026-12-03');
  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 3);
});

test('Gemini JSON 이 깨지면 한 번 더 묻고, 모델은 서버가 고르고, 키는 머리글로', async () => {
  const sent = [];
  let n = 0;
  const fetchImpl = async (url, init = {}) => {
    sent.push({ url, init });
    if (!url.includes(':generateContent')) {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] }), { status: 200 });
    }
    if (url.includes('gemini-2.5-flash:')) {
      return new Response('{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features."}}', { status: 404 });
    }
    n += 1;
    const text = n === 1 ? '{"items":[' : '```json\n{"items":[{"product_name":"a"}]}\n```';
    return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }), { status: 200 });
  };
  const ask = O.createGeminiJson({ apiKey: () => 'k', fetchImpl, sleep: async () => {} });
  const result = await ask('프롬프트', 0.15);
  assert.equal(result.items[0].product_name, 'a');
  const generated = sent.filter(c => c.url.includes(':generateContent')).map(c => c.url.match(/models\/([^:]+):/)[1]);
  assert.deepEqual(generated, ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'], '막힌 모델 → 구글이 알려 준 모델, 다시 물을 때는 그것부터');
  assert.match(sent.at(-1).init.body, /재시도 규칙/);
  assert.match(sent.at(-1).init.body, /"maxOutputTokens":16384/);
  for (const c of sent) {
    assert.equal(c.init.headers['x-goog-api-key'], 'k');
    assert.doesNotMatch(c.url, /key=/);
  }
});

test('노션: 표를 못 붙이면 만든 토글을 지우고, 너무 잦다(429)고 하면 쉬었다 다시', async () => {
  const calls = [];
  let throttled = 1;
  const fetchImpl = async (url, init) => {
    calls.push([init.method, url.replace('https://api.notion.com/v1/', '')]);
    if (init.method === 'PATCH' && url.includes('blocks/month-12/children')) {
      if (throttled-- > 0) return new Response('{"object":"error","message":"rate limited"}', { status: 429, headers: { 'retry-after': '1' } });
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({ results: [{ id: 't1', type: 'toggle', toggle: { rich_text: [{ plain_text: body.children[0].toggle.rich_text[0].text.content }] } }] }), { status: 200 });
    }
    if (init.method === 'PATCH') return new Response(JSON.stringify({ object: 'error', message: 'validation' }), { status: 400 });
    return new Response('{}', { status: 200 });
  };
  const slept = [];
  const notion = O.createNotionClient({ token: () => 't', fetchImpl, sleep: async ms => { slept.push(ms); } });
  await assert.rejects(notion.createToggle({ parentId: 'month-12', title: M.shipmentTitle('2026-12-02'), items: [M.normalizeItem({ product_name: 'a' })], after: 'x' }), /Notion 오류/);
  assert.deepEqual(calls.map(c => c[0]), ['PATCH', 'PATCH', 'PATCH', 'DELETE']);
  assert.equal(slept[0], 1000, '429 면 retry-after 만큼 쉰다');
  assert.equal(calls[3][1], 'blocks/t1');
});

test('index.js: 반영할 때와 10분마다, 사장님 키와 노션 토큰만', () => {
  const index = fs.readFileSync(path.resolve(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /const notionToken = defineSecret\('NOTION_TOKEN'\);/);
  assert.match(index, /exports\.originNotionOnPublish = onDocumentWritten\(\{ \.\.\.ORIGIN_NOTION_OPTIONS, document: 'publicMenus\/current' \}/);
  assert.match(index, /exports\.originNotionSweep = onSchedule\(\{ \.\.\.ORIGIN_NOTION_OPTIONS, schedule: 'every 10 minutes'/);
  assert.match(index, /const ORIGIN_NOTION_OPTIONS = \{ region: 'asia-northeast3', timeoutSeconds: 540, memory: '512MiB', maxInstances: 1, secrets: \[geminiApiKey, notionToken\] \};/);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../../links.html'), 'utf8'), new RegExp(O.ORIGIN_NOTION_PAGE_ID.replace(/-/g, '')), '노션 페이지는 원산지 상세정보 링크와 같은 곳');
});

test('편집기: 진행 상황을 보여 주고, 실패한 날만 규칙이 허락하는 칸으로 다시 보낸다', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../../editor.html'), 'utf8');
  const rules = fs.readFileSync(path.resolve(__dirname, '../../../firestore.rules'), 'utf8');
  assert.match(html, /<div id="origin-status" class="origin-status" hidden><\/div>/);
  assert.match(html, /collection\('originJobs'\)\.where\('dateKey', '>=', originKstKey\(-7\)\)\.onSnapshot/);
  assert.match(html, /job\.status === 'failed' \? '<button type="button" onclick="retryOriginJob/);
  const retry = html.slice(html.indexOf('async function retryOriginJob(dateKey){'), html.indexOf('// Firebase 에 홈페이지 식단표가 아직 없을 때'));
  const written = [...retry.matchAll(/(\w+):/g)].map(m => m[1]).filter(k => ['status', 'notBefore', 'retryRequestedAt'].includes(k) || /^[a-z]+[A-Z]?\w*$/.test(k));
  assert.deepEqual([...new Set(written)].filter(k => k !== 'err').sort(), ['notBefore', 'retryRequestedAt', 'status']);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(\['status', 'notBefore', 'retryRequestedAt'\]\)/);
  assert.match(html, /startOriginListener\(\);/);
  assert.match(html, /stopOriginListener\(\);/);
});

test('문서·매뉴얼이 실제 함수 이름·시크릿·주기와 같다', () => {
  const doc = fs.readFileSync(path.resolve(__dirname, '../../../docs/origin-notion.md'), 'utf8');
  const manual = fs.readFileSync(path.resolve(__dirname, '../../../imwebmanual.html'), 'utf8');
  const claude = fs.readFileSync(path.resolve(__dirname, '../../../CLAUDE.md'), 'utf8');
  for (const text of [doc, claude]) assert.ok(text.includes('functions:originNotionOnPublish,functions:originNotionSweep'));
  assert.match(doc, /\| `NOTION_TOKEN` \|/);
  assert.match(doc, /10분마다/);
  assert.equal(O.RETRY_DELAY_MS, 15 * 60 * 1000);
  assert.match(doc, /15분 뒤 다시, 세 번째에 멈춘다/);
  assert.equal(O.MAX_ATTEMPTS, 3);
  assert.match(manual, /📒 원산지 노션/);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../../editor.html'), 'utf8'), /10분 안에 노션에 올라갑니다/);
});

test('「다시 보내기」하면 횟수를 처음부터 세어 그 뒤에도 저절로 다시 한다', async () => {
  const { svc, db, clock } = service({ geminiJson: async () => { throw new Error('[Gemini 오류] HTTP 503 / high demand'); } });
  await svc.enqueue(initial);
  await db.collection('originJobs').doc('2026-12-03').set({ status: 'failed', attempts: 3, notBefore: 0 }, { merge: true });
  await db.collection('originJobs').doc('2026-12-02').set({ status: 'done' }, { merge: true });
  await db.collection('originJobs').doc('2026-12-04').set({ status: 'done' }, { merge: true });
  await db.collection('originJobs').doc('2026-12-03').set({ status: 'pending', notBefore: 0, retryRequestedAt: 'T1' }, { merge: true });
  await svc.runWorker();
  let job = db.store.get('originJobs/2026-12-03');
  assert.equal(job.status, 'pending', '다시 보내기 뒤 첫 실패는 멈추지 않고 15분 뒤 다시');
  assert.equal(job.attempts, 1);
  assert.equal(job.retryHandledAt, 'T1');
  for (let i = 0; i < 2; i += 1) { clock.now += O.RETRY_DELAY_MS; await svc.runWorker(); }
  job = db.store.get('originJobs/2026-12-03');
  assert.equal(job.status, 'failed', '같은 다시 보내기로는 세 번까지');
  assert.equal(job.attempts, 3);
});

test('원산지 만들기: 생각은 짧게(low), 4분 기다리고, 시간 초과는 알아볼 수 있는 말로', async () => {
  assert.equal(O.GEMINI_TIMEOUT_MS, 4 * 60 * 1000);
  const seen = [];
  const resolver = { async generate(text, opts) { seen.push(opts); const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; } };
  const ask = O.createGeminiJson({ resolver, sleep: async () => {} });
  await assert.rejects(ask('프롬프트', 0.15), /4분 넘게 답이 없어 멈췄습니다/);
  assert.deepEqual(seen[0], { timeoutMs: O.GEMINI_TIMEOUT_MS, thinkingLevel: 'low' });
  const doc = fs.readFileSync(path.resolve(__dirname, '../../../docs/origin-notion.md'), 'utf8');
  assert.match(doc, /생각은 짧게\(low\)/);
  assert.match(doc, /4분/);
});

test('노션 블록 옮기기: 표·글은 같은 모양으로, 그림·하위 블록이 든 것은 옮기지 않는다', () => {
  assert.equal(M.monthTitle('2026-09'), '2026년 9월 원산지 목록');
  assert.equal(M.toggleMonthKey('2026년 6월 원산지 목록'), '2026-06');
  assert.equal(M.toggleMonthKey('2026년 8월 5일(수) 발송 / 2026년 8월 6일(목) 수령'), '', '날짜 토글은 달 토글이 아니다');
  assert.equal(M.toggleDateKey('2026년 8월 10일(월요일) 발송 / 2026년 8월 11일(화요일) 수령'), '2026-08-10', '요일을 길게 쓴 예전 제목도');
  const rich = [{ type: 'text', plain_text: '굵게', text: { content: '굵게', link: { url: 'https://x' } }, annotations: { bold: true, color: 'red' } },
    { type: 'mention', plain_text: '@사람' }];
  assert.deepEqual(M.copyRichText(rich), [
    { type: 'text', text: { content: '굵게', link: { url: 'https://x' } }, annotations: { bold: true, italic: false, strikethrough: false, underline: false, code: false, color: 'red' } },
    { type: 'text', text: { content: '@사람' } }]);
  const table = M.copyBlock({ type: 'table', table: { table_width: 2, has_column_header: true }, has_children: true },
    [{ type: 'table_row', table_row: { cells: [[{ plain_text: '구분' }], [{ plain_text: '내용' }]] } }]);
  assert.equal(table.table.children[0].table_row.cells[1][0].text.content, '내용');
  assert.equal(M.copyBlock({ type: 'paragraph', paragraph: { rich_text: [{ plain_text: '메모' }] } }).paragraph.rich_text[0].text.content, '메모');
  assert.equal(M.copyBlock({ type: 'image', image: {} }), null);
  assert.equal(M.copyBlock({ type: 'paragraph', has_children: true, paragraph: {} }), null);
  assert.deepEqual(M.copyBlock({ type: 'divider', divider: {} }), { object: 'block', type: 'divider', divider: {} });
});

test('문서: 월별 정리 규칙이 실제 값과 같다', () => {
  const doc = fs.readFileSync(path.resolve(__dirname, '../../../docs/origin-notion.md'), 'utf8');
  assert.ok(doc.includes(`「${M.monthTitle('2026-06').replace('2026년 6월', 'YYYY년 M월')}」`));
  assert.equal(O.ORGANIZE_EVERY_MS, 60 * 60 * 1000);
  assert.match(doc, /다 끝나면 한 시간에 한 번만 살핀다/);
  for (const type of ['table', 'paragraph', 'callout', 'divider', 'to_do']) assert.ok(M.COPYABLE_TYPES.has(type), type);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../../imwebmanual.html'), 'utf8'), /달 토글 안/);
});

test('월별 정리: 한 날이 계속 실패해도 나머지는 옮기고, 세 번째에 그날은 건너뛴다', async () => {
  // 2026-12-03: 9/18 에서 멈춰 그 뒤 날들이 하나도 옮겨지지 않았다.
  const notion = fakeNotion([month('2026-09', [day('2026-09-17')]), day('2026-09-18', { id: 'bad' }), day('2026-09-21'), day('2026-09-22')]);
  const append = notion.appendChildren;
  notion.appendChildren = async (parentId, blocks) => {
    const parent = notion.nodes.get(parentId);
    if (M.toggleDateKey(parent.title) === '2026-09-18') throw new Error('[Notion 오류] HTTP 400 / body failed validation');
    return append(parentId, blocks);
  };
  const { svc, db, clock } = service({ notion, nowMs: Date.UTC(2026, 8, 18, 3) });
  const first = await svc.runWorker();
  assert.deepEqual(first.organized, { moved: 2, remaining: 1 });
  const m = monthId(notion, '2026-09');
  assert.deepEqual(keysIn(notion, m), ['2026-09-17', '2026-09-21', '2026-09-22'], '실패한 날 뒤의 날도 옮긴다');
  assert.ok(notion.nodes.has('bad'), '실패한 날의 옛 토글은 그대로');
  assert.equal(notion.nodes.get(m).children.filter(id => M.toggleDateKey(notion.nodes.get(id).title) === '2026-09-18').length, 0, '만들다 만 토글은 지웠다');
  let state = db.store.get('originNotionLocks/organize');
  assert.deepEqual(state.failures.map(f => [f.dateKey, f.count]), [['2026-09-18', 1]]);
  assert.match(state.lastError, /2026-09-18 \[Notion 오류\] HTTP 400/);
  for (let i = 0; i < 2; i += 1) { clock.now += 11 * 60 * 1000; await svc.runWorker(); }
  state = db.store.get('originNotionLocks/organize');
  assert.deepEqual(state.failures, []);
  assert.deepEqual(state.skipped.map(x => x.dateKey), ['2026-09-18']);
  assert.match(state.skipped[0].reason, /옮기다 3번 실패: \[Notion 오류\] HTTP 400/);
  assert.equal(state.remaining, 0);
});

test('월별 정리: 노션 전체 문제(토큰 등)면 그날을 실패로 세지 않고 정리만 멈춘다', async () => {
  const notion = fakeNotion([day('2026-10-01'), day('2026-10-02')]);
  notion.appendToggle = async () => { throw new Error('[Notion 오류] HTTP 401 / API token is invalid.'); };
  const { svc, db } = service({ notion, nowMs: Date.UTC(2026, 9, 1, 3) });
  const result = await svc.runWorker();
  assert.equal(result.organized, null);
  const state = db.store.get('originNotionLocks/organize');
  assert.equal(state.remaining, 1, '다음 정리 때 다시');
  assert.match(state.lastError, /노션 정리를 멈췄습니다: \[Notion 오류\] HTTP 401/);
  assert.equal(state.failures, undefined, '날짜별 실패로 세지 않는다');
});

test('노션: 만든 토글은 띄어쓰기가 달라도 찾고, 그래도 없으면 맨 앞 토글', async () => {
  const replies = [
    { results: [{ id: 'other', type: 'paragraph' }, { id: 't1', type: 'toggle', toggle: { rich_text: [{ plain_text: '2026년  9월 18일(금) 발송 / 2026년 9월 19일(토) 수령 ' }] } }] },
    { results: [{ id: 't2', type: 'toggle', toggle: { rich_text: [{ plain_text: '전혀 다른 제목' }] } }, { id: 't3', type: 'toggle', toggle: { rich_text: [] } }] }
  ];
  const fetchImpl = async () => new Response(JSON.stringify(replies.shift()), { status: 200 });
  const notion = O.createNotionClient({ token: () => 't', fetchImpl, sleep: async () => {} });
  assert.equal(await notion.appendToggle({ parentId: 'm', richText: M.richText(M.shipmentTitle('2026-09-18')), after: 'x' }), 't1');
  assert.equal(await notion.appendToggle({ parentId: 'm', richText: M.richText(M.shipmentTitle('2026-09-18')), after: 'x' }), 't2');
});

test('편집기: 노션 월별 정리 상황(남은 수·실패·건너뛴 날·오류)을 보여 준다', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../../editor.html'), 'utf8');
  const rules = fs.readFileSync(path.resolve(__dirname, '../../../firestore.rules'), 'utf8');
  assert.match(html, /<div id="origin-organize" class="origin-status" hidden><\/div>/);
  assert.match(html, /collection\('originNotionLocks'\)\.doc\('organize'\)\.onSnapshot/);
  for (const text of ['달 밖에 남은 날', '번 실패, 다음에 다시', '그대로 둠', '✓ 달별 정리 끝']) assert.ok(html.includes(text), text);
  assert.match(rules, /match \/originNotionLocks\/\{docId\} \{\s*allow get: if isAdmin\(\) && docId == 'organize';/);
});

test('노션 블록 옮기기: 노션 안쪽 링크(/로 시작)는 글자만 옮긴다', () => {
  const [inner, outer] = M.copyRichText([
    { type: 'text', plain_text: '안쪽', text: { content: '안쪽', link: { url: '/2fec43094c8980818b2de393419e56a9' } } },
    { type: 'text', plain_text: '바깥', text: { content: '바깥', link: { url: 'https://gjsuragan.co.kr' } } }
  ]);
  assert.deepEqual(inner, { type: 'text', text: { content: '안쪽' } });
  assert.deepEqual(outer.text.link, { url: 'https://gjsuragan.co.kr' });
});

test('월별 정리: 노션에서 지운 날은 「그대로 둠」 목록에서 빠진다', async () => {
  const notion = fakeNotion([month('2026-09', [day('2026-09-30', { id: 'in' })]), day('2026-09-30', { id: 'dup' })]);
  const { svc, db, clock } = service({ notion, nowMs: Date.UTC(2026, 9, 1, 3) });
  await svc.runWorker();
  assert.deepEqual(db.store.get('originNotionLocks/organize').skipped.map(x => x.id), ['dup']);
  await notion.deleteBlock('dup');   // 사장님이 중복을 지움
  clock.now += O.ORGANIZE_EVERY_MS;
  await svc.runWorker();
  assert.deepEqual(db.store.get('originNotionLocks/organize').skipped, []);
});
