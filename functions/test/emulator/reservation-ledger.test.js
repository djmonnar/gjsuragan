'use strict';
// 💰 장부(선수금·외상) 서버: Firestore 트랜잭션으로 남은 금액을 다시 계산하는지, 나뉘어 적힌 기록이
// 같이 취소·되살아나는지, 누가 무엇을 바꿨는지 남는지, 0원 아래로 내려가지 않는지 본다.
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { createReservationBoardService } = require('../../reservationBoard');
const { ACCOUNTS, ENTRIES, LOG, PHOTOS } = require('../../reservationBoardLedger');
const L = require('../../reservationBoardLedgerModel');

const projectId = 'demo-gjsuragan-safety';
let app, db, service, clock, token, photoReply, photoCalls, seq;
const rid = () => `22222222-2222-4222-8222-${String(++seq).padStart(12, '0')}`;

test.before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Run with Firestore emulator only');
  app = initializeApp({ projectId }, `ledger-${Date.now()}`); db = getFirestore(app);
});
test.after(async () => { await deleteApp(app); });
test.beforeEach(async () => {
  const response = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(response.ok);
  clock = Date.parse('2026-12-07T05:00:00Z'); seq = 0; photoCalls = 0; photoReply = { rows: [] };
  service = createReservationBoardService({ db, timestamp: () => FieldValue.serverTimestamp(), now: () => clock,
    naver: { day: async () => ({ state: 'ready', bookings: [] }), calendar: async () => ({ state: 'calendar', days: [] }), cancellations: async () => ({ state: 'ready', bookings: [] }) },
    readPhoto: async ({ mime, prompt }) => { photoCalls += 1; assert.equal(mime, 'image/jpeg'); assert.match(prompt, /한빛건설/); return photoReply; } });
  token = (await service.rotateShare({ email: 'admin@example.invalid' })).token;
});
const call = (action, body) => service[action]({ token, by: '김실장', ...body });
async function register(name, firstDeposit) {
  return (await call('ledgerAccountSave', { requestId: rid(), account: { name, contact: '', phone: '' }, firstDeposit })).accountId;
}
const entry = (accountId, value, extra = {}) => call('ledgerEntry', { requestId: rid(), accountId, entry: { date: '2026-12-07', memo: '', ...value }, ...extra });

test('deposit, use and the 350,000 → 200,000 example; balance is recalculated from the records', async () => {
  const id = await register('한빛건설', { amount: 300000, method: 'card', date: '2026-10-15' });
  await entry(id, { type: 'deposit_use', amount: 300000, date: '2026-10-30' });
  await entry(id, { type: 'deposit_in', amount: 500000, method: 'transfer', date: '2026-11-20' });
  await entry(id, { type: 'deposit_use', amount: 150000, date: '2026-11-28' });
  const result = await entry(id, { type: 'deposit_use', amount: 150000 }, { expected: { deposit: 350000, credit: 0 } });
  assert.equal(result.summary.deposit, 200000);
  const view = await call('ledgerAccount', { accountId: id });
  assert.deepEqual([view.account.summary.depositIn, view.account.summary.depositUse, view.account.summary.deposit], [800000, 600000, 200000]);
  assert.deepEqual(view.rows.deposit.map(row => row.after), [200000, 350000, 500000, 0, 300000], '최근 순, 그때 남은 돈');
  const list = await call('ledgerList', {});
  assert.equal(list.totals.deposit, 200000);
  assert.equal(list.accounts.find(row => row.id === id).summary.deposit, 200000, '목록 사본도 같은 금액');
  // 그사이 다른 직원이 적었으면(화면의 남은 금액이 다르면) 막는다
  await assert.rejects(entry(id, { type: 'deposit_use', amount: 10000 }, { expected: { deposit: 350000, credit: 0 } }), { status: 409 });
});

test('a bill over the deposit goes to 외상 as one group; cancel and restore move both together', async () => {
  const id = await register('한빛건설', { amount: 350000, method: 'card', date: '2026-12-01' });
  await assert.rejects(entry(id, { type: 'deposit_use', amount: 400000 }), /모자란 50,000원/);
  const saved = await entry(id, { type: 'deposit_use', amount: 400000, overflow: 'credit', memo: '송년회' });
  assert.deepEqual(saved.rows.map(row => [row.type, row.amount, row.origin]), [['deposit_use', 350000, ''], ['credit_add', 50000, 'overflow']]);
  assert.deepEqual([saved.summary.deposit, saved.summary.credit, saved.summary.creditSinceOverflow], [0, 50000, true]);
  const main = (await db.collection(ENTRIES).doc(saved.ids[0]).get()).data();
  // 나뉘어 적힌 기록은 금액을 못 고친다
  await assert.rejects(call('ledgerEdit', { id: saved.ids[0], revision: main.revision, entry: { amount: 300000 } }), /취소하고 다시/);
  await call('ledgerEdit', { id: saved.ids[0], revision: main.revision, entry: { memo: '송년회 14명' } });
  const edited = (await db.collection(ENTRIES).doc(saved.ids[0]).get()).data();
  await call('ledgerCancel', { id: saved.ids[0], revision: edited.revision, reason: '두 번 적음', by: '박주임' });
  let view = await call('ledgerAccount', { accountId: id });
  assert.deepEqual([view.account.summary.deposit, view.account.summary.credit], [350000, 0]);
  assert.ok(view.rows.credit.every(row => row.cancelled) && view.rows.deposit.find(row => row.id === saved.ids[0]).cancelled);
  assert.equal(view.rows.deposit.find(row => row.id === saved.ids[0]).cancelledBy, '박주임');
  const cancelled = (await db.collection(ENTRIES).doc(saved.ids[0]).get()).data();
  await call('ledgerCancel', { id: saved.ids[0], revision: cancelled.revision, restore: true, by: '최팀장' });
  view = await call('ledgerAccount', { accountId: id });
  assert.deepEqual([view.account.summary.deposit, view.account.summary.credit], [0, 50000]);
  const history = view.rows.deposit.find(row => row.id === saved.ids[0]).history.map(item => [item.kind, item.by]);
  assert.deepEqual(history, [['create', '김실장'], ['edit', '김실장'], ['cancel', '박주임'], ['restore', '최팀장']]);
  const logs = (await call('ledgerLog', {})).logs;
  assert.deepEqual(logs.filter(row => row.accountId === id).map(row => row.kind).slice(0, 3), ['restore', 'cancel', 'edit']);
  const cancelLog = logs.find(row => row.kind === 'cancel');
  assert.deepEqual([cancelLog.reason, cancelLog.by, cancelLog.groupCount, cancelLog.before, cancelLog.after, cancelLog.entryCancelled],
    ['두 번 적음', '박주임', 2, { deposit: 0, credit: 50000 }, { deposit: 350000, credit: 0 }, false]);
});

test('외상부터 받기 splits a deposit into 외상 받음 and the rest; the choice is required while 외상 is open', async () => {
  const id = await register('동해수산');
  await entry(id, { type: 'credit_add', amount: 200000, date: '2026-11-10' });
  await assert.rejects(entry(id, { type: 'deposit_in', amount: 500000, method: 'transfer' }), /외상부터 받을지/);
  const saved = await entry(id, { type: 'deposit_in', amount: 500000, method: 'transfer', payCreditFirst: true });
  assert.deepEqual(saved.rows.map(row => [row.type, row.amount]), [['credit_pay', 200000], ['deposit_in', 300000]]);
  assert.deepEqual([saved.summary.deposit, saved.summary.credit, saved.summary.creditSince], [300000, 0, '']);
  // 외상이 없으면 그냥 입금
  const plain = await entry(id, { type: 'deposit_in', amount: 100000, method: 'cash' });
  assert.equal(plain.summary.deposit, 400000);
});

test('balances never go below zero: over-collecting 외상, cancelling a used deposit, editing a use too high', async () => {
  const id = await register('푸른의원', { amount: 100000, method: 'cash', date: '2026-12-01' });
  const use = await entry(id, { type: 'deposit_use', amount: 80000 });
  await assert.rejects(entry(id, { type: 'credit_pay', amount: 1000, method: 'cash' }), /받을 외상이 없습니다/);
  await entry(id, { type: 'credit_add', amount: 30000 });
  await assert.rejects(entry(id, { type: 'credit_pay', amount: 40000, method: 'cash' }), /30,000원보다 많이/);
  const first = (await db.collection(ENTRIES).where('accountId', '==', id).where('type', '==', 'deposit_in').get()).docs[0];
  await assert.rejects(call('ledgerCancel', { id: first.id, revision: first.get('revision'), reason: '' }), /취소하면 남은 선수금이 −80,000원/);
  const useDoc = (await db.collection(ENTRIES).doc(use.ids[0]).get()).data();
  await assert.rejects(call('ledgerEdit', { id: use.ids[0], revision: useDoc.revision, entry: { amount: 120000 } }), /고치면 남은 선수금이 −20,000원/);
  await call('ledgerEdit', { id: use.ids[0], revision: useDoc.revision, entry: { amount: 90000 } });
  await assert.rejects(call('ledgerEdit', { id: use.ids[0], revision: useDoc.revision, entry: { amount: 95000 } }), { status: 409 }, '다른 직원이 먼저 고침');
  const view = await call('ledgerAccount', { accountId: id });
  assert.deepEqual([view.account.summary.deposit, view.account.summary.credit], [10000, 30000]);
  const edit = (await call('ledgerLog', {})).logs.find(row => row.kind === 'edit');
  assert.deepEqual(edit.changes, [{ field: 'amount', from: 80000, to: 90000 }]);
});

test('month view: this month on the list card, a whole month with account names, cancelled rows kept but not counted', async () => {
  const id = await register('한빛건설', { amount: 300000, method: 'card', date: '2026-11-20' });
  await entry(id, { type: 'deposit_in', amount: 500000, method: 'transfer', date: '2026-12-01' });
  const use = await entry(id, { type: 'deposit_use', amount: 150000, date: '2026-12-07' });
  const wrong = await entry(id, { type: 'deposit_use', amount: 30000, date: '2026-12-07' });
  const doc = (await db.collection(ENTRIES).doc(wrong.ids[0]).get()).data();
  await call('ledgerCancel', { id: wrong.ids[0], revision: doc.revision, reason: '두 번 적음' });
  const list = await call('ledgerList', {});
  assert.deepEqual(list.thisMonth, { month: '2026-12', received: 500000, used: 150000 });
  const month = await call('ledgerMonth', { month: '2026-12' });
  assert.deepEqual(month.entries.map(row => [row.date, row.type, row.amount, row.cancelled, row.accountName]),
    [['2026-12-07', 'deposit_use', 30000, true, '한빛건설'], ['2026-12-07', 'deposit_use', 150000, false, '한빛건설'], ['2026-12-01', 'deposit_in', 500000, false, '한빛건설']]);
  assert.equal(month.entries[1].id, use.ids[0]);
  assert.equal(month.entries[0].history, undefined, '목록에는 기록 history 를 싣지 않는다');
  assert.deepEqual([month.paid.transfer, month.totals.depositUse], [500000, { amount: 150000, count: 1 }]);
  assert.equal((await call('ledgerMonth', { month: '2026-11' })).paid.card, 300000);
  await assert.rejects(call('ledgerMonth', { month: '2026-13' }), { status: 400 });
});

test('외상 적기 연락처: 새 이름이면 같이 등록, 있는 업체면 번호가 바뀔 때만 고치고 기록에 남긴다', async () => {
  const fresh = await call('ledgerEntry', { requestId: rid(), newAccount: { name: '김영자님' }, phone: '010-1111-2222', entry: { type: 'credit_add', amount: 30000, date: '2026-12-07', memo: '' } });
  assert.equal((await db.collection(ACCOUNTS).doc(fresh.accountId).get()).get('phone'), '010-1111-2222');
  const park = await register('박사장님');
  await entry(park, { type: 'credit_add', amount: 45000 }, { phone: '010-3333-4444' });
  let account = (await db.collection(ACCOUNTS).doc(park).get()).data();
  assert.deepEqual([account.phone, account.revision, account.updatedBy], ['010-3333-4444', 2, '김실장']);
  await entry(park, { type: 'credit_add', amount: 5000 }, { phone: '010-3333-4444' });
  account = (await db.collection(ACCOUNTS).doc(park).get()).data();
  assert.equal(account.revision, 2, '같은 번호면 업체를 건드리지 않는다');
  assert.equal(account.summary.credit, 50000);
  const logs = (await call('ledgerLog', {})).logs.filter(row => row.kind === 'account');
  assert.deepEqual(logs.map(row => row.changes), [[{ field: 'phone', from: '', to: '010-3333-4444' }]]);
  await assert.rejects(entry(park, { type: 'credit_add', amount: 1000 }, { phone: 'x'.repeat(41) }), /연락처 칸은 40자/);
});

test('names stay unique, retries never write twice, writes need a name, account edits are logged', async () => {
  const requestId = rid();
  const first = await call('ledgerAccountSave', { requestId, account: { name: '가온 상사' } });
  const again = await call('ledgerAccountSave', { requestId, account: { name: '가온 상사' } });
  assert.equal(again.accountId, first.accountId);
  await assert.rejects(call('ledgerAccountSave', { requestId: rid(), account: { name: '가온상사' } }), { status: 409 });
  await assert.rejects(service.ledgerEntry({ token, by: '', requestId: rid(), accountId: first.accountId, entry: { type: 'credit_add', amount: 1000, date: '2026-12-07' } }), /내 이름/);
  const write = { requestId: rid(), accountId: first.accountId, entry: { type: 'credit_add', amount: 32000, date: '2026-12-06', memo: '' } };
  await call('ledgerEntry', write); await call('ledgerEntry', write);
  assert.equal((await db.collection(ENTRIES).where('accountId', '==', first.accountId).get()).size, 1);
  // 외상 적기에서 처음 보는 이름이면 그 자리에서 등록
  const fresh = await call('ledgerEntry', { requestId: rid(), newAccount: { name: '이순자님' }, entry: { type: 'credit_add', amount: 32000, date: '2026-12-06', memo: '' } });
  assert.equal((await db.collection(ACCOUNTS).doc(fresh.accountId).get()).get('name'), '이순자님');
  const account = (await db.collection(ACCOUNTS).doc(first.accountId).get()).data();
  await call('ledgerAccountSave', { id: first.accountId, revision: account.revision, account: { name: '가온상사', contact: '', phone: '010-3333-4444' }, by: '사장님' });
  const log = (await call('ledgerLog', {})).logs.find(row => row.kind === 'account');
  assert.deepEqual(log.changes, [{ field: 'name', from: '가온 상사', to: '가온상사' }, { field: 'phone', from: '', to: '010-3333-4444' }]);
  assert.equal(log.by, '사장님');
  await assert.rejects(service.ledgerList({ token: 'b'.repeat(64) }), { status: 403 });
});

test('paper photo: rows come back matched and unchecked where unsure; the photo is kept and the day is capped', async () => {
  const hanbit = await register('한빛건설', { amount: 500000, method: 'card', date: '2026-12-01' });
  await register('박사장님');
  photoReply = { rows: [
    { date: '12/7', name: '한빛', kind: '사용', amountText: '150,000', amount: 150000, method: '', memo: '점심 12명', unclear: false },
    { date: '12/6', name: '박사장님', kind: '외상받음', amountText: '45,000', amount: 45000, method: '현금', memo: '', unclear: true, unclearWhat: ['amount'] },
    { date: '12/6', name: '이순자님', kind: '외상', amountText: '3만2천', amount: 0, method: '', memo: '', unclear: false },
  ] };
  const image = Buffer.from('fake-jpeg-bytes').toString('base64');
  const read = await call('ledgerPhotoRead', { requestId: rid(), image, mime: 'image/jpeg' });
  assert.equal(photoCalls, 1);
  assert.deepEqual(read.rows.map(row => [row.date, row.accountId === hanbit, row.type, row.amount, row.checked]),
    [['2026-12-07', true, 'deposit_use', 150000, true], ['2026-12-06', false, 'credit_pay', 45000, false], ['2026-12-06', false, 'credit_add', 32000, false]]);
  assert.deepEqual(read.rows[1].notes, ['unclear_amount']);
  assert.deepEqual(read.rows[2].notes, ['new_name']);
  const saved = await call('ledgerEntry', { requestId: rid(), accountId: hanbit, photoId: read.photoId, entry: { type: 'deposit_use', amount: 150000, date: '2026-12-07', memo: '점심 12명' } });
  const doc = (await db.collection(ENTRIES).doc(saved.ids[0]).get()).data();
  assert.deepEqual([doc.source, doc.photoId], ['photo', read.photoId]);
  const photo = await call('ledgerPhoto', { photoId: read.photoId });
  assert.equal(photo.image, image);
  await db.collection('reservationLedgerConfig').doc('ocr-2026-12-07').set({ count: L.OCR_DAILY_LIMIT });
  await assert.rejects(call('ledgerPhotoRead', { requestId: rid(), image, mime: 'image/jpeg' }), { status: 429 });
  assert.equal(photoCalls, 1, '한도를 넘으면 Gemini 를 부르지 않는다');
  assert.equal((await db.collection(PHOTOS).get()).size, 1);
  assert.ok((await db.collection(LOG).get()).size >= 2);
});
