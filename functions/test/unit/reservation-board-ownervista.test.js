'use strict';

// 예약장 → 오너비스타 「직접 등록」 예약 + 확정 알림톡(reservationBoardOwnerVista.js, reservationBoard.js 의 syncOwnerVista).
// 오너비스타 창구는 jit-pro attendance-board.ts. 가짜 Firestore·가짜 오너비스타로 순서와 막는 자리를 본다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const OV = require('../../reservationBoardOwnerVista');
const M = require('../../reservationBoardModel');
const { createReservationBoardService } = require('../../reservationBoard');

test('연락처: 010 을 빼고 적어도 붙이고, 말이 섞인 칸이나 집 전화는 그대로 둔다', () => {
  const cases = { '1234-5678': '010-1234-5678', '12345678': '010-1234-5678', '010 1234 5678': '010-1234-5678', '01012345678': '010-1234-5678',
    '10-1234-5678': '010-1234-5678', '011-123-4567': '011-123-4567', '055-123-4567': '055-123-4567', '010-1234-5678 남편': '010-1234-5678 남편', '': '' };
  for (const [input, expected] of Object.entries(cases)) assert.equal(M.phoneText(input), expected, input);
});

test('넘길 예약·보낼 값: 네이버를 옮겨 적은 줄은 넘기지 않는다. 시트에서 가져온 줄도 같은 등록 번호로 넘긴다', () => {
  assert.equal(OV.syncable({ date: '2026-12-12', route: '전화', source: 'board' }), true);
  assert.equal(OV.syncable({ date: '2026-12-12', route: '', source: 'board' }), true);
  assert.equal(OV.syncable({ date: '2026-12-12', route: '네이버', source: 'board' }), false);
  assert.equal(OV.syncable({ date: '2026-12-12', route: '전화', source: 'sheet' }), true, '시트에서 가져온 예약도 넘긴다(예약비서 챗봇)');
  assert.equal(OV.requestIdOf('r_1111111111114111811111111111111a'), '11111111-1111-4111-8111-11111111111a');
  assert.equal(OV.requestIdOf('s_abc'), '');
  assert.equal(OV.requestIdOf('s_0123456789abcdef0123456789abcdef'), '01234567-89ab-4def-8123-456789abcdef', '시트 줄: UUID 모양(버전 4)으로, 늘 같은 값');
  assert.match(OV.requestIdOf('s_ffffffffffffffffffffffffffffffff'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(OV.payload({ name: '가상 손님', date: '2026-12-12', time: '', people: null, menu: '한우 코스'.repeat(10), room: '룸 2', phone: '010-1234-5678', status: 'changed' }),
    { name: '가상 손님', date: '2026-12-12', time: '', people: 0, menu: '한우 코스'.repeat(10).slice(0, 60).trim(), seat: '룸 2', phone: '010-1234-5678', status: 'changed' });
});

function fakeDb() {
  const store = new Map();
  const merge = (a, b) => {
    const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' ? merge(out[k], v) : v;
    return out;
  };
  const ref = (col, id) => ({ id, path: `${col}/${id}`,
    async get() { const d = store.get(`${col}/${id}`); return { exists: !!d, id, data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), get: k => d?.[k] }; },
    async set(v, opt) { store.set(`${col}/${id}`, opt?.merge ? merge(store.get(`${col}/${id}`), v) : { ...v }); } });
  const all = col => ({ docs: [...store.entries()].filter(([k]) => k.startsWith(`${col}/`)).map(([k, d]) => ({ id: k.split('/')[1], data: () => JSON.parse(JSON.stringify(d)), get: f => d[f] })) });
  const db = { store, collection: col => ({ doc: id => ref(col, id),
    where: () => ({ where: () => ({ async get() { return all(col); } }), async get() { return all(col); } }),
    orderBy: () => ({ limit: () => ({ async get() { return all(col); } }) }) }),
  async runTransaction(fn) {
    return fn({ get: r => r.get(), create: (r, v) => store.set(r.path, { ...v }), update: (r, v) => store.set(r.path, { ...store.get(r.path), ...v }), set: (r, v) => store.set(r.path, { ...v }) });
  } };
  return db;
}
function setup({ fail = null, alimtalk = { sent: true, message: '' } } = {}) {
  const db = fakeDb();
  const calls = [];
  const ownervista = {
    async create(docId, data, notify) { calls.push(['create', docId, data.phone, notify]); if (fail) throw fail; return { bookingId: 'm_0123456789abcdef01234567', alimtalk: notify ? alimtalk : null }; },
    async update(id, data) { calls.push(['update', id, data.time, data.status]); if (fail) throw fail; },
    async remove(id) { calls.push(['remove', id]); if (fail) throw fail; },
  };
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => Date.parse('2026-12-09T08:00:00Z'),
    naver: { day: async () => ({}), calendar: async () => ({}), cancellations: async () => ({}) }, ownervista });
  db.store.set('reservationBoardConfig/share', { hash: M.shareHash('a'.repeat(64)) });
  return { db, svc, calls };
}
const requestId = '11111111-1111-4111-8111-11111111111a';
const item = { date: '2026-12-12', time: '18:30', name: '가상 손님', phone: '1234-5678', people: 4, menu: '한우', room: '룸 2', route: '전화' };

test('등록: 오너비스타에 넣고(010 붙은 번호), 고른 경우만 알림톡, 결과를 예약에 남긴다', async () => {
  const { db, svc, calls } = setup();
  const saved = await svc.save({ token: 'a'.repeat(64), requestId, item, by: '홍길동', notify: true });
  assert.deepEqual(calls, [['create', 'r_1111111111114111811111111111111a', '010-1234-5678', true]]);
  assert.deepEqual(saved.ownervista, { linked: true, alimtalk: { sent: true, message: '' } });
  assert.deepEqual(saved.item.ownervista, { linked: true, alimtalk: { sent: true, message: '' }, error: '' });
  assert.equal(db.store.get('reservationBoardItems/r_1111111111114111811111111111111a').ownervista.bookingId, 'm_0123456789abcdef01234567');
  assert.doesNotMatch(JSON.stringify(saved.item), /m_0123456789abcdef01234567/, '오너비스타 번호는 화면에 내보내지 않는다');
  // 고치면 따라 바꾸고 알림톡은 안 보낸다. 지우면 오너비스타에서도 지운다.
  await svc.save({ token: 'a'.repeat(64), id: saved.item.id, revision: 1, item: { ...item, time: '19:00', status: 'cancelled' }, by: '홍길동', notify: true });
  await svc.remove({ token: 'a'.repeat(64), id: saved.item.id, revision: 2, by: '홍길동' });
  assert.deepEqual(calls.slice(1), [['update', 'm_0123456789abcdef01234567', '19:00', 'cancelled'], ['remove', 'm_0123456789abcdef01234567']]);
  assert.equal(db.store.get('reservationBoardItems/r_1111111111114111811111111111111a').ownervista.bookingId, '');
});

test('오너비스타가 안 되면 예약장 저장은 그대로, 까닭을 남기고 다음 저장 때 다시 넣는다', async () => {
  const { db, svc, calls } = setup({ fail: Object.assign(new Error('오너비스타에 연결하지 못했습니다.'), { status: 503 }) });
  const saved = await svc.save({ token: 'a'.repeat(64), requestId, item, by: '홍길동', notify: true });
  assert.equal(saved.item.name, '가상 손님');
  assert.deepEqual(saved.item.ownervista, { linked: false, alimtalk: null, error: '오너비스타에 연결하지 못했습니다.' });
  assert.equal(db.store.get('reservationBoardItems/r_1111111111114111811111111111111a').revision, 1);
  const again = setup();
  again.db.store.set('reservationBoardConfig/share', db.store.get('reservationBoardConfig/share'));
  again.db.store.set('reservationBoardItems/r_1111111111114111811111111111111a', db.store.get('reservationBoardItems/r_1111111111114111811111111111111a'));
  await again.svc.save({ token: 'a'.repeat(64), id: saved.item.id, revision: 1, item: { ...item, people: 5 }, by: '홍길동' });
  assert.deepEqual(again.calls, [['create', 'r_1111111111114111811111111111111a', '010-1234-5678', true]], '처음 등록 때 고른 알림톡 뜻대로(오너비스타가 예약마다 한 번만 보낸다)');
  assert.equal(calls.length, 1);
});

test('네이버를 옮겨 적은 예약은 넘기지 않고, 경로를 네이버로 바꾸면 오너비스타에서 뺀다', async () => {
  const { svc, calls } = setup();
  const naverCopy = await svc.save({ token: 'a'.repeat(64), requestId, item: { ...item, route: '네이버' }, by: '홍길동', notify: true });
  assert.deepEqual(calls, []);
  assert.equal(naverCopy.ownervista, undefined);
  const other = setup();
  const saved = await other.svc.save({ token: 'a'.repeat(64), requestId, item, by: '홍길동' });
  await other.svc.save({ token: 'a'.repeat(64), id: saved.item.id, revision: 1, item: { ...item, route: '네이버' }, by: '홍길동' });
  assert.deepEqual(other.calls.map(call => call[0]), ['create', 'remove']);
});

test('같은 예약을 두 번 보이거나 두 번 세지 않는다: 날짜 목록에서 오너비스타 줄을 빼고, 달력은 오너비스타 합계만 쓴다', () => {
  const rows = [{ id: 'r_a', data: { date: '2026-12-12', time: '18:30', name: '가상 손님', people: 4, route: '전화', status: 'booked', ownervista: { bookingId: 'm_0123456789abcdef01234567' } } },
    { id: 'r_b', data: { date: '2026-12-12', time: '12:00', name: '못 넘긴 손님', people: 2, route: '전화', status: 'booked', ownervista: { error: '오너비스타에 연결하지 못했습니다.' } } }];
  const feed = { value: { state: 'ready', bookings: [
    { id: 'm_0123456789abcdef01234567', origin: 'manual', time: '18:30', name: '가상 손님', status: 'confirmed', adults: 4, children: 0, menuItems: [] },
    { id: 'm_ffffffffffffffffffffffff', origin: 'manual', time: '13:00', name: '포털 손님', status: 'confirmed', adults: 3, children: 0, menuItems: [] }] } };
  const day = M.dayView('2026-12-12', rows, feed);
  assert.deepEqual(day.items.map(row => row.key).sort(), ['m:r_a', 'm:r_b', 'n:m_ffffffffffffffffffffffff']);
  assert.equal(day.summary.teams, 3);
  const month = M.monthView('2026-12', rows, { days: [{ date: '2026-12-12', activeCount: 2, headcount: 7, verified: true }] });
  const target = month.find(row => row.date === '2026-12-12');
  assert.deepEqual([target.manualTeams, target.naverTeams, target.teams, target.people], [1, 2, 3, 9]);
});

test('index.js 는 같은 열쇠로 오너비스타 예약장 창구를 연결한다', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /ownervista: createOwnerVistaBoard\(\{ token: \(\) => ownervistaBookingsToken\.value\(\) \}\)/);
  assert.equal(OV.BASE, 'https://ownervista.co.kr/api/integrations/attendance/board-reservations');
});

test('오너비스타 창구 호출: 열쇠·주소·본문, 지울 때 이미 없으면(404) 지운 것으로 본다', async () => {
  const seen = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const client = OV.createOwnerVistaBoard({ token: () => 'secret', fetchImpl: async (url, options) => {
    seen.push({ url, method: options.method, auth: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null });
    if (options.method === 'POST') return reply(200, { ok: true, bookingId: 'm_0123456789abcdef01234567', alimtalk: { sent: false, message: '휴대폰 번호가 없어 알림톡을 보내지 않았습니다.' } });
    if (options.method === 'DELETE') return reply(404, { error: '오너비스타에서 예약을 찾지 못했습니다.' });
    return reply(403, { error: '예약장에서 만든 예약만 고치거나 지울 수 있습니다.' });
  } });
  const created = await client.create('r_1111111111114111811111111111111a', { ...item, phone: '' }, true);
  assert.deepEqual(created, { bookingId: 'm_0123456789abcdef01234567', alimtalk: { sent: false, message: '휴대폰 번호가 없어 알림톡을 보내지 않았습니다.' } });
  assert.deepEqual([seen[0].url, seen[0].auth, seen[0].body.requestId, seen[0].body.notify, seen[0].body.seat], [OV.BASE, 'Bearer secret', requestId, true, '룸 2']);
  await client.remove('m_0123456789abcdef01234567');
  await assert.rejects(client.update('m_0123456789abcdef01234567', item), /예약장에서 만든 예약만/);
  await assert.rejects(OV.createOwnerVistaBoard({ token: () => '' }).create('r_1111111111114111811111111111111a', item, false), /열쇠가 없습니다/);
});

test('취소가 오너비스타에 못 가면 예약에 까닭이 남아 화면에 보이고, 다시 저장하면 지워진다', async () => {
  const { db, svc, calls } = setup();
  const saved = await svc.save({ token: 'a'.repeat(64), requestId, item, by: '홍길동' });
  let down = true;
  const update = async (id, data) => { calls.push(['update', id, data.status]); if (down) throw Object.assign(new Error('오너비스타 응답 503'), { status: 503 }); };
  const flaky = createReservationBoardService({ db, timestamp: () => 'ts', now: () => Date.parse('2026-12-09T08:00:00Z'),
    naver: { day: async () => ({}), calendar: async () => ({}), cancellations: async () => ({}) },
    ownervista: { create: async () => { throw new Error('다시 만들면 안 된다'); }, update, remove: async () => {} } });
  const cancelled = await flaky.save({ token: 'a'.repeat(64), id: saved.item.id, revision: 1, item: { ...item, status: 'cancelled' }, by: '홍길동' });
  assert.equal(cancelled.item.status, 'cancelled', '예약장에서는 취소된다');
  assert.deepEqual(cancelled.item.ownervista, { linked: true, alimtalk: null, error: '오너비스타 응답 503' });
  down = false;
  const again = await flaky.save({ token: 'a'.repeat(64), id: saved.item.id, revision: 2, item: { ...item, status: 'cancelled' }, by: '홍길동' });
  assert.deepEqual(again.item.ownervista, { linked: true, alimtalk: null, error: '' });
  assert.deepEqual(calls.slice(1), [['update', 'm_0123456789abcdef01234567', 'cancelled'], ['update', 'm_0123456789abcdef01234567', 'cancelled']]);
});

test('응답이 늦어 번호를 못 받은 예약은 읽을 때 다시 넣어 한 줄이 되고, 처음 고른 알림톡 뜻을 지킨다', async () => {
  const db = fakeDb();
  db.store.set('reservationBoardConfig/share', { hash: M.shareHash('a'.repeat(64)) });
  const calls = [];
  let slow = true;
  const ownervista = {
    async create(docId, data, notify) {
      calls.push(['create', notify]);
      if (slow) throw Object.assign(new Error('오너비스타에 연결하지 못했습니다.'), { status: 503 });
      return { bookingId: 'm_0123456789abcdef01234567', alimtalk: notify ? { sent: true, message: '' } : null };
    },
    async update() {}, async remove() {},
  };
  let clock = Date.parse('2026-12-09T08:00:00Z');
  // 오너비스타에는 이미 들어가 있어 날짜 목록에 「오너비스타」 줄로도 온다
  const feed = { state: 'ready', bookings: [{ id: 'm_0123456789abcdef01234567', origin: 'manual', time: '18:30', name: '가상 손님', status: 'confirmed', adults: 4, children: 0, menuItems: [] }] };
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => clock,
    naver: { day: async () => feed, calendar: async () => ({}), cancellations: async () => ({}) }, ownervista });
  await svc.save({ token: 'a'.repeat(64), requestId, item, by: '홍길동', notify: true });
  assert.equal(db.store.get('reservationBoardItems/r_1111111111114111811111111111111a').ownervista.notifyWanted, true);
  slow = false;
  const view = await svc.read({ token: 'a'.repeat(64), from: '2026-12-12', to: '2026-12-12' });
  assert.deepEqual(view.days[0].items.map(row => row.kind), ['manual'], '두 줄이 아니라 예약장 줄 하나');
  assert.deepEqual(calls, [['create', true], ['create', true]], '처음 고른 대로 알림톡(오너비스타가 예약마다 한 번만 보낸다)');
  const stored = db.store.get('reservationBoardItems/r_1111111111114111811111111111111a').ownervista;
  assert.deepEqual([stored.bookingId, stored.notifyWanted, stored.error], ['m_0123456789abcdef01234567', false, '']);
  // 한 번 붙은 뒤에는 다시 부르지 않는다
  clock += 10 * 60 * 1000;
  await svc.read({ token: 'a'.repeat(64), from: '2026-12-12', to: '2026-12-12' });
  assert.equal(calls.length, 2);
});

test('「오너비스타」 줄을 예약장에서 고치고 취소·삭제한다: 오너비스타로 보내고 1분 기억을 버려 바로 보인다', async () => {
  const db = fakeDb();
  db.store.set('reservationBoardConfig/share', { hash: M.shareHash('a'.repeat(64)) });
  const calls = [];
  let dayCalls = 0;
  const ownervista = { async create() { throw new Error('만들면 안 된다'); },
    async update(id, data) { calls.push(['update', id, data.time, data.status, data.room, data.phone]); },
    async remove(id) { calls.push(['remove', id]); } };
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => Date.parse('2026-12-09T08:00:00Z'),
    naver: { day: async () => { dayCalls += 1; return { state: 'ready', bookings: [] }; }, calendar: async () => ({}), cancellations: async () => ({}) }, ownervista });
  await svc.read({ token: 'a'.repeat(64), from: '2026-12-17', to: '2026-12-17' });
  const id = 'm_0123456789abcdef01234567';
  const saved = await svc.saveOwnerVista({ token: 'a'.repeat(64), bookingId: id, date: '2026-12-17',
    item: { date: '2026-12-17', time: '19:00', name: '김설록', phone: '5675-0904', people: 6, menu: '돼지', room: '1층룸', status: 'cancelled', memo: '유아의자 1' }, by: '주상훈' });
  assert.deepEqual(saved, { bookingId: id, date: '2026-12-17', status: 'cancelled' });
  assert.deepEqual(calls, [['update', id, '19:00', 'cancelled', '1층룸', '010-5675-0904']]);
  assert.deepEqual([db.store.get(`reservationBoardNaverNotes/${id}`).room, db.store.get(`reservationBoardNaverNotes/${id}`).memo], ['', '유아의자 1'], '비고는 예약장에, 룸은 오너비스타 좌석으로');
  await svc.read({ token: 'a'.repeat(64), from: '2026-12-17', to: '2026-12-17' });
  assert.equal(dayCalls, 2, '고친 날은 1분 기억을 버리고 다시 읽는다');
  await svc.deleteOwnerVista({ token: 'a'.repeat(64), bookingId: id, date: '2026-12-17' });
  assert.deepEqual(calls.at(-1), ['remove', id]);
  await assert.rejects(svc.saveOwnerVista({ token: 'a'.repeat(64), bookingId: '123456789', date: '2026-12-17', item: { date: '2026-12-17', name: 'x' } }), /예약을 다시 선택/);
  await assert.rejects(svc.saveOwnerVista({ token: 'b'.repeat(64), bookingId: id, item: { date: '2026-12-17', name: 'x' } }), /링크/);
});

test('오너비스타가 거절하면(포털에서 적은 예약 403) 직원 말로 바꿔 알린다(「오너비스타」라는 말 없이)', async () => {
  const db = fakeDb();
  db.store.set('reservationBoardConfig/share', { hash: M.shareHash('a'.repeat(64)) });
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => Date.parse('2026-12-09T08:00:00Z'),
    naver: { day: async () => ({}), calendar: async () => ({}), cancellations: async () => ({}) },
    ownervista: { async create() {}, async remove() {}, async update() { throw Object.assign(new Error('오너비스타에서 직접 적은 예약은 오너비스타에서 고쳐 주세요.'), { status: 403 }); } } });
  await assert.rejects(svc.saveOwnerVista({ token: 'a'.repeat(64), bookingId: 'm_0123456789abcdef01234567', item: { date: '2026-12-17', name: 'x' } }),
    { status: 403, message: /사장님이 따로 적은 예약이라 예약장에서는 고칠 수 없습니다/ });
  assert.equal(OV.TIMEOUT_MS, 25000, '오너비스타가 등록·알림톡까지 하는 동안 기다린다');
});

test('관리자 「오너비스타로 한 번에 넣기」: 오늘 이후·아직 없는 예약만, 알림톡 없이, 남은 수를 알려 준다', async () => {
  const db = fakeDb();
  const calls = [];
  const ownervista = { async create(docId, data, notify) { calls.push([docId, notify]); if (data.name === '실패') throw Object.assign(new Error('오너비스타 응답 503'), { status: 503 });
    return { bookingId: `m_${docId.slice(2, 26)}`, alimtalk: null }; }, async update() {}, async remove() {} };
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => Date.parse('2026-12-10T03:00:00Z'),
    naver: { day: async () => ({}), calendar: async () => ({}), cancellations: async () => ({}) }, ownervista });
  const put = (id, data) => db.store.set(`reservationBoardItems/${id}`, { source: 'board', status: 'booked', deleted: false, ...data });
  put('r_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa', { date: '2026-12-12', time: '18:00', name: '전화 손님', route: '전화' });
  put('s_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { date: '2026-12-11', time: '12:00', name: '시트 손님', route: '전화', source: 'sheet' });
  put('r_cccccccccccc4ccc8ccccccccccccccc', { date: '2026-12-13', name: '네이버 옮김', route: '네이버' });
  put('r_dddddddddddd4ddd8ddddddddddddddd', { date: '2026-12-14', name: '이미 있음', route: '전화', ownervista: { bookingId: 'm_0123456789abcdef01234567' } });
  put('r_eeeeeeeeeeee4eee8eeeeeeeeeeeeeee', { date: '2026-12-15', name: '지운 예약', route: '전화', deleted: true });
  put('r_ffffffffffff4fff8fffffffffffffff', { date: '2026-12-16', name: '실패', route: '전화' });
  // 지난 예약(가짜 DB 는 날짜로 거르지 않으므로 서버가 거른 것처럼 빼 둔다): 일괄 넣기 대상이 아니다
  const status = await svc.ownervistaBackfill({});
  assert.deepEqual(status, { today: '2026-12-10', total: 5, linked: 1, naver: 1, pending: 3 });
  assert.equal(calls.length, 0, '세기만 할 때는 넣지 않는다');
  const run = await svc.ownervistaBackfill({ run: true });
  assert.deepEqual(calls, [['s_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', false], ['r_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa', false], ['r_ffffffffffff4fff8fffffffffffffff', false]], '날짜순, 알림톡 없이');
  assert.deepEqual([run.done, run.failedCount, run.remaining, run.failed[0].name], [2, 1, 1, '실패']);
  assert.equal(db.store.get('reservationBoardItems/s_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb').ownervista.bookingId, 'm_bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal((await svc.ownervistaBackfill({})).pending, 1);
});

test('관리자 일괄 넣기는 관리자 로그인이 있어야 한다', async () => {
  const { createReservationBoardHandler } = require('../../reservationBoard');
  let status = 0, body = null;
  const res = { set() { return this; }, status(code) { status = code; return this; }, json(value) { body = value; return this; }, send() { return this; } };
  await createReservationBoardHandler({ service: { ownervistaBackfill: async () => { throw new Error('불리면 안 된다'); } },
    authorizeAdmin: async () => { throw Object.assign(new Error('no'), { status: 401 }); } })({ method: 'POST', body: { action: 'adminOwnervista', run: true }, headers: {} }, res);
  assert.equal(status, 401);
  assert.match(body.error, /관리자 로그인/);
});

test('매장 관리 매뉴얼의 한 번에 넣기 건수는 코드와 같다', () => {
  const { BACKFILL_MAX } = require('../../reservationBoard');
  const manual = fs.readFileSync(path.join(__dirname, '../../../assets/js/staff-manual.js'), 'utf8');
  assert.ok(manual.includes(`한 번에 ${BACKFILL_MAX}건`), `한 번에 ${BACKFILL_MAX}건`);
});

test('저절로 넣기(15분마다): 남은 게 있으면 넣고, 다 넣었으면 6시간 동안은 세지도 않는다', async () => {
  const db = fakeDb();
  let clock = Date.parse('2026-12-10T03:00:00Z');
  const calls = [];
  const ownervista = { async create(docId) { calls.push(docId); return { bookingId: `m_${docId.slice(2, 26)}`, alimtalk: null }; }, async update() {}, async remove() {} };
  const svc = createReservationBoardService({ db, timestamp: () => 'ts', now: () => clock,
    naver: { day: async () => ({}), calendar: async () => ({}), cancellations: async () => ({}) }, ownervista });
  db.store.set('reservationBoardItems/s_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { source: 'sheet', date: '2026-12-11', name: '시트 손님', route: '전화', status: 'booked', deleted: false });
  const first = await svc.ownervistaAutoSync();
  assert.deepEqual([first.ran, first.done, first.remaining], [true, 1, 0]);
  assert.deepEqual(db.store.get('reservationBoardConfig/ownervistaSync').remaining, 0);
  clock += 15 * 60 * 1000;
  assert.deepEqual(await svc.ownervistaAutoSync(), { ran: false }, '다 넣은 뒤에는 쉰다');
  const { AUTO_SYNC_IDLE_MS } = require('../../reservationBoard');
  clock += AUTO_SYNC_IDLE_MS;
  assert.equal((await svc.ownervistaAutoSync()).ran, true, '6시간 뒤에는 다시 센다');
  assert.equal(calls.length, 1);
});

test('index.js: 저절로 넣기는 15분마다, 오너비스타 열쇠만 묶고 예약장과 같은 서비스를 쓴다', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  assert.match(index, /exports\.reservationBoardOwnervistaSync = onSchedule\(\{ region: 'asia-northeast3', schedule: 'every 15 minutes', timeZone: 'Asia\/Seoul',\s+maxInstances: 1, timeoutSeconds: 120, secrets: \[ownervistaBookingsToken\] \}/);
  assert.match(index, /const result = await boardService\.ownervistaAutoSync\(\);/);
  assert.match(index, /createReservationBoardHandler\(\{\n  service: boardService,/);
  const claude = fs.readFileSync(path.join(__dirname, '../../../CLAUDE.md'), 'utf8');
  assert.ok(claude.includes('functions:reservationBoardApi,functions:reservationBoardOwnervistaSync'), 'CLAUDE.md 배포 표');
});
