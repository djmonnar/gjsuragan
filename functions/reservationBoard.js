'use strict';

// 돌담명가 직원 공용 예약장 API (reservationBoardApi).
//
// 링크를 가진 사람은 누구나 예약을 보고 등록·수정·삭제한다. 링크 열쇠(64자)는 주소의 #
// 뒤에만 있어 서버 로그와 다른 사이트로 새지 않고, 서버는 그 SHA-256 만 비교한다.
// 관리자가 새 링크를 만들면 이전 링크는 바로 막힌다.
//
// Firestore 규칙은 이 컬렉션들을 브라우저에 열지 않는다. 모든 읽기·쓰기는 이 함수가 한다.

const crypto = require('node:crypto');
const M = require('./reservationBoardModel');
const OV = require('./reservationBoardOwnerVista');
const { createLedgerService, LEDGER_ACTIONS } = require('./reservationBoardLedger');

const ITEMS = 'reservationBoardItems';
const NOTES = 'reservationBoardNaverNotes';
const NOTICES = 'reservationBoardNotices';
const CONFIG = 'reservationBoardConfig';
const SHARE_DOC = 'share';
// 같은 날짜를 여러 직원이 동시에 열어도 오너비스타는 이 간격에 한 번만 부른다.
const NAVER_CACHE_MS = 60000;
const CALENDAR_CACHE_MS = 120000;
const SHARE_CACHE_MS = 30000;
const NOTICE_LIMIT = 30;
const IMPORT_LIMIT = 2000;
const POLL_MS = 120000;
// 관리자 「오너비스타로 한 번에 넣기」 한 번에: 함수 시간(120초) 안에 끝나게 75초·80건까지.
const BACKFILL_BUDGET_MS = 75000;
const BACKFILL_MAX = 80;
// 저절로 넣기(reservationBoardOwnervistaSync, 15분마다): 다 넣은 뒤에는 이 간격에 한 번만 다시 센다.
const AUTO_SYNC_IDLE_MS = 6 * 3600 * 1000;
const AUTO_SYNC_DOC = 'ownervistaSync';

function same(a, b) {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
async function readText(response, limit = 2 * 1024 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw M.error(400, '시트가 너무 큽니다. 예약 탭만 남긴 사본으로 다시 시도해 주세요.');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); }
}
function memo(load, ttl, now) {
  const cache = new Map(), pending = new Map();
  const fn = key => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return Promise.resolve(hit.value);
    if (!pending.has(key)) {
      pending.set(key, Promise.resolve().then(() => load(key)).then(value => {
        cache.set(key, { at: now(), value });
        if (cache.size > 200) cache.delete(cache.keys().next().value);
        return value;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  };
  fn.forget = key => { cache.delete(key); };
  return fn;
}
const settle = promise => promise.then(value => ({ value }), err => ({ error: err?.status ? err.message : '' }));

function createReservationBoardService({ db, timestamp, naver, ownervista = null, now = () => Date.now(), fetchImpl = fetch, readPhoto = null, logError = () => {} }) {
  const items = () => db.collection(ITEMS);
  const shareRef = () => db.collection(CONFIG).doc(SHARE_DOC);
  let share = { at: 0, hash: '' };
  const naverDay = memo(date => naver.day(date), NAVER_CACHE_MS, now);
  const naverCalendar = memo(month => naver.calendar(month), CALENDAR_CACHE_MS, now);
  const naverCancellations = memo(() => naver.cancellations(), NAVER_CACHE_MS, now);

  async function authorize(token) {
    const hash = M.shareHash(token);
    for (const fresh of [false, true]) {
      if (fresh || now() - share.at > SHARE_CACHE_MS) {
        const snapshot = await shareRef().get();
        share = { at: now(), hash: snapshot.exists ? String(snapshot.get('hash') || '') : '' };
      }
      if (share.hash && same(hash, share.hash)) return;
    }
    throw M.error(403, '사용이 끝난 예약장 링크입니다. 관리자에게 새 링크를 받아 주세요.');
  }
  async function rangeRows(collection, from, to) {
    const snapshot = await db.collection(collection).where('date', '>=', from).where('date', '<=', to).get();
    return snapshot.docs.map(doc => ({ id: doc.id, data: doc.data() || {} }));
  }
  async function notices() {
    const snapshot = await db.collection(NOTICES).orderBy('createdAt', 'desc').limit(NOTICE_LIMIT).get();
    return snapshot.docs.map(doc => {
      const data = doc.data() || {};
      return { id: doc.id, text: String(data.text || ''), author: String(data.author || ''), pinned: data.pinned === true,
        revision: Number.isSafeInteger(data.revision) ? data.revision : 0,
        createdAt: data.createdAt?.toDate?.().toISOString() || '', updatedAt: data.updatedAt?.toDate?.().toISOString() || '' };
    }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  }

  async function read(body) {
    await authorize(body.token);
    const dates = M.requireRange(body.from, body.to);
    const from = dates[0], to = dates.at(-1);
    const [loadedRows, noteRows, noticeList, cancelled, ...feeds] = await Promise.all([
      rangeRows(ITEMS, from, to), rangeRows(NOTES, from, to), notices(), settle(naverCancellations(M.kstDate(now()))),
      ...dates.map(date => settle(naverDay(date))),
    ]);
    const manualRows = await healUnlinked(loadedRows);
    const notes = Object.fromEntries(noteRows.map(row => [row.id, row.data]));
    const cancelledFeed = cancelled.value;
    const cancellations = cancelledFeed?.state === 'ready' ? M.cancellationItems(cancelledFeed) : [];
    const cancelledAt = Object.fromEntries(cancellations.map(item => [item.id, item.cancelledAt]));
    const storeName = feeds.map(feed => feed.value?.storeName).find(Boolean) || '돌담명가';
    const menuOptions = [...new Set(feeds.flatMap(feed => feed.value?.menuOptions || []))].slice(0, 25);
    return { today: M.kstDate(now()), from, to, storeName, pollMs: POLL_MS, notices: noticeList, menuOptions,
      cancellations: { state: cancelledFeed ? cancelledFeed.state : 'error', date: cancelledFeed?.date || M.kstDate(now()), items: cancellations },
      days: dates.map((date, index) => M.dayView(date, manualRows, feeds[index], notes, cancelledAt)) };
  }
  async function month(body) {
    await authorize(body.token);
    const { from, to } = M.requireMonth(body.month);
    const [manualRows, calendar] = await Promise.all([rangeRows(ITEMS, from, to), settle(naverCalendar(body.month))]);
    const naverState = calendar.value ? calendar.value.state : 'error';
    return { month: body.month, today: M.kstDate(now()), naverState,
      days: M.monthView(body.month, manualRows, naverState === 'calendar' ? calendar.value : null) };
  }

  // 직접 받은 예약을 오너비스타 「직접 등록」 예약으로 따라 넣고·고치고·지운다(reservationBoardOwnerVista.js).
  // 예약장이 원본이라 실패해도 저장은 그대로 두고 까닭만 남긴다. 다음 저장 때 다시 넣는다.
  // 보낼 때 문서를 다시 읽어, 두 직원이 잇달아 고쳐도 마지막 내용이 가게 한다.
  async function syncOwnerVista(ref, { notify = false } = {}) {
    if (!ownervista) return null;
    let data = null;
    try {
      const snapshot = await ref.get();
      if (!snapshot.exists) return null;
      data = snapshot.data() || {};
      const linked = String(data.ownervista?.bookingId || '');
      if (data.deleted === true || !OV.syncable(data)) {
        if (!linked) return null;
        await ownervista.remove(linked);
        await ref.set({ ownervista: { bookingId: '', removedBookingId: linked, error: '', syncedAt: timestamp() } }, { merge: true });
        return { linked: false };
      }
      if (linked) {
        await ownervista.update(linked, data);
        await ref.set({ ownervista: { error: '', syncedAt: timestamp() } }, { merge: true });
        return { linked: true };
      }
      // 처음 등록 때 알림톡을 골랐는데 그때 못 넣었으면, 나중에 넣을 때 그 뜻대로 보낸다(오너비스타가 예약마다 한 번만 보낸다).
      const wantsNotify = notify || data.ownervista?.notifyWanted === true;
      const created = await ownervista.create(ref.id, data, wantsNotify);
      if (!created.bookingId) throw M.error(502, '오너비스타가 예약 번호를 주지 않았습니다.');
      await ref.set({ ownervista: { bookingId: created.bookingId, error: '', notifyWanted: false, syncedAt: timestamp(),
        ...(created.alimtalk ? { alimtalk: { sent: created.alimtalk.sent, message: created.alimtalk.message.slice(0, 300), at: timestamp() } } : {}) } }, { merge: true });
      return { linked: true, alimtalk: created.alimtalk };
    } catch (err) {
      const message = String(err?.message || '오너비스타에 넣지 못했습니다.').slice(0, 200);
      logError('Reservation board OwnerVista sync failed', { id: ref.id, status: err?.status || 0, message });
      if (data) await ref.set({ ownervista: { error: message, failedAt: timestamp(), ...(notify ? { notifyWanted: true } : {}) } }, { merge: true }).catch(() => {});
      return { error: message };
    }
  }
  async function itemAfterSync(ref, item, notify) {
    const sync = await syncOwnerVista(ref, { notify });
    if (!sync) return { item };
    const snapshot = await ref.get();
    return { item: snapshot.exists ? M.manualItem(ref.id, { ...snapshot.data(), updatedAt: item.updatedAt }) : item, ownervista: sync };
  }

  // 오너비스타에 못 넣은 예약(번호 없이 까닭만 남은 것)을 읽을 때 다시 넣는다. 응답이 늦어 끊겼어도 오너비스타에는
  // 이미 들어가 있을 수 있는데, 같은 등록 번호로 다시 부르면 그 예약 번호를 돌려받아 두 줄로 보이던 것이 하나가 된다.
  // 한 번 읽을 때 2건까지, 같은 예약은 2분에 한 번까지.
  const healTried = new Map();
  async function healUnlinked(rows) {
    if (!ownervista) return rows;
    const at = now();
    const targets = rows.filter(row => row.data.deleted !== true && OV.syncable(row.data)
      && !row.data.ownervista?.bookingId && row.data.ownervista?.error && at - (healTried.get(row.id) || 0) > 120000).slice(0, 2);
    if (!targets.length) return rows;
    targets.forEach(row => healTried.set(row.id, at));
    if (healTried.size > 500) healTried.delete(healTried.keys().next().value);
    const healed = new Map(await Promise.all(targets.map(async row => {
      const ref = items().doc(row.id);
      await syncOwnerVista(ref);
      const snapshot = await ref.get();
      return [row.id, snapshot.exists ? snapshot.data() || {} : row.data];
    })));
    return rows.map(row => (healed.has(row.id) ? { id: row.id, data: healed.get(row.id) } : row));
  }

  // 관리자: 오늘 이후 예약 중 오너비스타에 아직 없는 것을 한 번에 넣는다(이 기능 전에 적은 예약·시트에서 가져온 예약).
  // 알림톡은 보내지 않는다(처음 등록 때 골랐다가 못 간 것만 그 뜻대로). 함수 시간 안에 끝나게 75초·80건까지 하고 남은 수를 돌려준다.
  async function ownervistaBackfill(body) {
    if (!ownervista) throw M.error(503, '오너비스타 연결이 없습니다.');
    const today = M.kstDate(now());
    const snapshot = await items().where('date', '>=', today).get();
    const rows = snapshot.docs.map(doc => ({ id: doc.id, data: doc.data() || {} })).filter(row => row.data.deleted !== true);
    const pending = rows.filter(row => OV.syncable(row.data) && !row.data.ownervista?.bookingId)
      .sort((a, b) => a.data.date.localeCompare(b.data.date) || String(a.data.time || '').localeCompare(String(b.data.time || '')));
    const summary = { today, total: rows.length, linked: rows.filter(row => row.data.ownervista?.bookingId).length,
      naver: rows.filter(row => !OV.syncable(row.data)).length, pending: pending.length };
    if (body.run !== true) return summary;
    const started = now();
    let done = 0;
    const failed = [];
    for (const row of pending.slice(0, BACKFILL_MAX)) {
      if (now() - started > BACKFILL_BUDGET_MS) break;
      const result = await syncOwnerVista(items().doc(row.id));
      if (result?.linked) done += 1;
      else failed.push({ date: row.data.date, time: String(row.data.time || ''), name: String(row.data.name || ''), error: String(result?.error || '넣지 못했습니다.') });
    }
    return { ...summary, done, failed: failed.slice(0, 20), failedCount: failed.length, remaining: Math.max(pending.length - done, 0) };
  }

  // 15분마다(Cloud Scheduler) 오늘 이후 예약 중 오너비스타에 없는 것을 넣는다. 남은 것이 없으면 6시간 동안은 세지도 않는다
  // (새 예약은 저장할 때 들어가고, 끊긴 것은 예약장을 읽을 때 다시 붙는다). 결과는 reservationBoardConfig/ownervistaSync.
  async function ownervistaAutoSync() {
    if (!ownervista) return { ran: false };
    const ref = db.collection(CONFIG).doc(AUTO_SYNC_DOC);
    const last = await ref.get();
    if (last.exists && Number(last.get('remaining')) === 0 && now() - Number(last.get('at') || 0) < AUTO_SYNC_IDLE_MS) return { ran: false };
    const result = await ownervistaBackfill({ run: true });
    await ref.set({ at: now(), done: result.done, failedCount: result.failedCount, remaining: result.remaining, today: result.today, updatedAt: timestamp() });
    return { ran: true, ...result };
  }

  // 오너비스타 「직접 등록」 예약(예약장·태블릿·관리자 달력에서 넣은 것)을 예약장에서 고치거나 취소한다.
  // 오너비스타가 원본이라 예약장에 따로 사본을 만들지 않는다. 비고는 예약장 메모(NOTES)에 남기고, 룸은 오너비스타 좌석으로 보낸다.
  // 네이버 예약과 오너비스타에서 직접 적은 예약은 오너비스타가 막는다(403, 까닭을 그대로 보인다).
  function forgetFeeds(...dates) {
    for (const date of new Set(dates.filter(Boolean))) { naverDay.forget(date); naverCalendar.forget(date.slice(0, 7)); }
  }
  function ovBookingId(value) {
    if (typeof value !== 'string' || !OV.BOOKING_ID.test(value)) throw M.error(400, '예약을 다시 선택해 주세요.');
    return value;
  }
  async function saveOwnerVista(body) {
    await authorize(body.token);
    if (!ownervista) throw M.error(503, '예약 연결이 꺼져 있습니다. 사장님께 말씀해 주세요.');
    const bookingId = ovBookingId(body.bookingId);
    const value = M.reservationInput(body.item, now());
    const by = M.actorName(body.by);
    try { await ownervista.update(bookingId, value); } catch (err) {
      // 포털에서 사장님이 따로 적은 예약은 오너비스타가 막는다(403). 직원 화면에는 「오너비스타」라는 말 없이 알린다.
      if (err?.status === 403) throw M.error(403, '사장님이 따로 적은 예약이라 예약장에서는 고칠 수 없습니다. 사장님께 말씀해 주세요.');
      throw err;
    }
    // 룸은 오너비스타 좌석으로 갔으니 예약장 메모의 룸은 비운다(남겨 두면 옛 룸이 좌석을 가린다). 비고는 예약장에만 둔다.
    const note = db.collection(NOTES).doc(bookingId);
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(note);
      if (!snapshot.exists && !value.memo) return;
      const revision = snapshot.exists ? Number(snapshot.get('revision')) || 0 : 0;
      tx.set(note, { date: value.date, room: '', memo: value.memo, revision: revision + 1, updatedAt: timestamp(), updatedBy: by });
    });
    forgetFeeds(typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : '', value.date);
    return { bookingId, date: value.date, status: value.status };
  }
  async function deleteOwnerVista(body) {
    await authorize(body.token);
    if (!ownervista) throw M.error(503, '예약 연결이 꺼져 있습니다. 사장님께 말씀해 주세요.');
    const bookingId = ovBookingId(body.bookingId);
    try { await ownervista.remove(bookingId); } catch (err) {
      if (err?.status === 403) throw M.error(403, '사장님이 따로 적은 예약이라 예약장에서는 지울 수 없습니다. 사장님께 말씀해 주세요.');
      throw err;
    }
    forgetFeeds(typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : '');
    return { bookingId, deleted: true };
  }

  // 같은 예약을 두 직원이 동시에 고치면 나중 사람의 저장을 막는다(revision). 덮어쓰면
  // 먼저 고친 사람의 인원·시간이 소리 없이 사라진다.
  async function save(body) {
    await authorize(body.token);
    const value = M.reservationInput(body.item, now());
    const by = M.actorName(body.by);
    const at = new Date(now()).toISOString();
    if (body.id === undefined || body.id === null || body.id === '') {
      const ref = items().doc(`r_${M.requireRequestId(body.requestId).replace(/-/g, '')}`);
      const saved = await db.runTransaction(async tx => {
        const snapshot = await tx.get(ref);
        // 응답이 늦어 같은 등록을 다시 누른 경우: 새로 만들지 않고 처음 결과를 돌려준다.
        if (snapshot.exists) return { item: M.manualItem(ref.id, snapshot.data()) };
        const data = { ...value, source: 'board', deleted: false, revision: 1, createdAt: timestamp(), updatedAt: timestamp(), createdBy: by, updatedBy: by };
        tx.create(ref, data);
        return { item: M.manualItem(ref.id, { ...data, updatedAt: at }) };
      });
      // 확정 알림톡은 등록할 때 직원이 고른 경우에만(같은 예약에는 오너비스타가 한 번만 보낸다).
      return itemAfterSync(ref, saved.item, body.notify === true);
    }
    const ref = items().doc(M.requireId(body.id));
    const expected = M.requireRevision(body.revision);
    const saved = await db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists || snapshot.get('deleted') === true) throw M.error(404, '이미 삭제된 예약입니다. 새로고침해 주세요.');
      const revision = Number(snapshot.get('revision')) || 0;
      if (revision !== expected) throw M.error(409, `다른 직원(${snapshot.get('updatedBy') || '이름 없음'})이 먼저 고쳤습니다. 새로고침해서 바뀐 내용을 확인한 뒤 다시 저장해 주세요.`);
      const data = { ...value, revision: revision + 1, updatedAt: timestamp(), updatedBy: by };
      tx.update(ref, data);
      return { item: M.manualItem(ref.id, { ...snapshot.data(), ...data, updatedAt: at }) };
    });
    return itemAfterSync(ref, saved.item, false);
  }
  // 삭제는 숨김이다. 링크를 가진 누구나 지울 수 있으니, 실수로 지운 예약을 관리자가 되살릴 수 있게 남긴다.
  async function remove(body) {
    await authorize(body.token);
    const ref = items().doc(M.requireId(body.id));
    const expected = M.requireRevision(body.revision);
    const by = M.actorName(body.by);
    const result = await db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists || snapshot.get('deleted') === true) return { id: ref.id, deleted: true };
      const revision = Number(snapshot.get('revision')) || 0;
      if (revision !== expected) throw M.error(409, '다른 직원이 방금 이 예약을 고쳤습니다. 새로고침해서 확인한 뒤 다시 삭제해 주세요.');
      tx.update(ref, { deleted: true, deletedAt: timestamp(), deletedBy: by, revision: revision + 1, updatedAt: timestamp(), updatedBy: by });
      return { id: ref.id, deleted: true };
    });
    // 오너비스타 예약도 지운다(이미 지운 예약을 다시 눌러도 남은 것을 마저 지운다).
    const sync = await syncOwnerVista(ref);
    return sync ? { ...result, ownervista: sync } : result;
  }
  // 네이버 예약은 네이버가 원본이라 고치지 않는다. 직원은 룸·비고만 덧붙인다.
  async function saveNaverNote(body) {
    await authorize(body.token);
    const value = M.noteInput(body);
    const expected = M.requireRevision(body.revision);
    const by = M.actorName(body.by);
    const ref = db.collection(NOTES).doc(value.bookingId);
    return db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      const revision = snapshot.exists ? Number(snapshot.get('revision')) || 0 : 0;
      if (revision !== expected) throw M.error(409, `다른 직원(${snapshot.get('updatedBy') || '이름 없음'})이 먼저 적었습니다. 새로고침해서 확인한 뒤 다시 저장해 주세요.`);
      tx.set(ref, { date: value.date, room: value.room, memo: value.memo, revision: revision + 1, updatedAt: timestamp(), updatedBy: by });
      return { bookingId: value.bookingId, room: value.room, memo: value.memo, revision: revision + 1 };
    });
  }
  async function saveNotice(body) {
    await authorize(body.token);
    const value = M.noticeInput(body);
    if (!body.id) {
      const ref = db.collection(NOTICES).doc(`n_${M.requireRequestId(body.requestId).replace(/-/g, '')}`);
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).exists) return;
        tx.create(ref, { ...value, revision: 1, createdAt: timestamp(), updatedAt: timestamp() });
      });
      return { id: ref.id };
    }
    const ref = db.collection(NOTICES).doc(M.requireId(body.id, '공지를 다시 선택해 주세요.'));
    const expected = M.requireRevision(body.revision);
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists) throw M.error(404, '이미 지운 공지입니다. 새로고침해 주세요.');
      const revision = Number(snapshot.get('revision')) || 0;
      if (revision !== expected) throw M.error(409, '다른 직원이 이 공지를 먼저 고쳤습니다. 새로고침해 주세요.');
      tx.update(ref, { ...value, revision: revision + 1, updatedAt: timestamp() });
    });
    return { id: ref.id };
  }
  async function deleteNotice(body) {
    await authorize(body.token);
    await db.collection(NOTICES).doc(M.requireId(body.id, '공지를 다시 선택해 주세요.')).delete();
    return { id: body.id };
  }

  // ── 관리자 ──
  async function shareStatus() {
    const snapshot = await shareRef().get();
    const token = snapshot.exists ? String(snapshot.get('token') || '') : '';
    return { token, createdAt: snapshot.exists ? snapshot.get('createdAt')?.toDate?.().toISOString() || '' : '' };
  }
  async function rotateShare(actor) {
    const token = crypto.randomBytes(32).toString('hex');
    await shareRef().set({ token, hash: M.shareHash(token), createdAt: timestamp(), createdBy: String(actor?.email || actor?.uid || '') });
    share = { at: 0, hash: '' };
    return { token, createdAt: new Date(now()).toISOString() };
  }
  // 시트 줄마다 정해진 문서 이름을 쓴다. 두 번 눌러도, 나중에 시트에 줄이 늘어 다시 눌러도
  // 이미 가져온 예약은 건너뛰고 새 줄만 들어온다. 가져온 뒤 고친 내용도 덮어쓰지 않는다.
  async function importSheet(body, actor) {
    const source = M.sheetSource(body.url);
    let response;
    try {
      response = await fetchImpl(source.url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
    } catch (_) {
      throw M.error(400, '시트를 열지 못했습니다. 구글 시트의 공유를 「링크가 있는 모든 사용자 · 뷰어」로 바꾼 뒤 다시 눌러 주세요.');
    }
    if (!response.ok) throw M.error(400, '시트를 열지 못했습니다. 주소와 공유 설정(링크가 있는 모든 사용자)을 확인해 주세요.');
    const { rows, skipped } = M.sheetRows(M.parseGviz(await readText(response)), source, now());
    if (rows.length > IMPORT_LIMIT) throw M.error(400, `한 번에 ${IMPORT_LIMIT}건까지 가져올 수 있습니다.`);
    const existing = new Set();
    for (let i = 0; i < rows.length; i += 100) {
      const snapshots = await db.getAll(...rows.slice(i, i + 100).map(row => items().doc(row.id)));
      snapshots.forEach(snapshot => { if (snapshot.exists) existing.add(snapshot.id); });
    }
    const fresh = rows.filter(row => !existing.has(row.id));
    const by = `관리자 가져오기${actor?.email ? ` (${actor.email})` : ''}`.slice(0, 60);
    if (body.dryRun !== true) {
      for (let i = 0; i < fresh.length; i += 400) {
        const batch = db.batch();
        fresh.slice(i, i + 400).forEach(row => batch.create(items().doc(row.id), { ...row.value, source: 'sheet', sheetId: source.id,
          deleted: false, revision: 1, createdAt: timestamp(), updatedAt: timestamp(), createdBy: by, updatedBy: by }));
        await batch.commit();
      }
    }
    const warnings = rows.filter(row => row.value.people === null).map(row => `${row.value.date} ${row.value.name}: 인원이 비어 있습니다. 숫자가 아닌 값(예: 15+@)은 시트에서 읽히지 않으니 가져온 뒤 고쳐 주세요.`);
    return { dryRun: body.dryRun === true, total: rows.length, created: body.dryRun === true ? 0 : fresh.length,
      newCount: fresh.length, existing: existing.size, skipped, warnings,
      rows: rows.slice(0, 300).map(row => ({ ...row.value, id: row.id, exists: existing.has(row.id) })) };
  }

  // 💰 장부(선수금·외상). 같은 링크 열쇠로 연다(reservationBoardLedger.js).
  const ledger = createLedgerService({ db, timestamp, now, authorize, readPhoto, logError });

  return { read, month, save, remove, saveNaverNote, saveOwnerVista, deleteOwnerVista, ownervistaBackfill, ownervistaAutoSync, saveNotice, deleteNotice, shareStatus, rotateShare, importSheet, ...ledger };
}

function createReservationBoardHandler({ service, authorizeAdmin, logError = () => {} }) {
  const shared = { read: 'read', month: 'month', save: 'save', delete: 'remove', naverNote: 'saveNaverNote', ovSave: 'saveOwnerVista', ovDelete: 'deleteOwnerVista',
    noticeSave: 'saveNotice', noticeDelete: 'deleteNotice', ...Object.fromEntries(LEDGER_ACTIONS.map(action => [action, action])) };
  return async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST 요청만 지원합니다.' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    try {
      let result;
      if (Object.hasOwn(shared, body.action)) result = await service[shared[body.action]](body);
      else if (['adminShare', 'adminShareRotate', 'adminImport', 'adminOwnervista'].includes(body.action)) {
        let actor;
        try { actor = await authorizeAdmin(req); } catch (err) { throw M.error(err?.status === 403 ? 403 : 401, err?.status === 403 ? '관리자만 이용할 수 있습니다.' : '관리자 로그인이 필요합니다.'); }
        if (body.action === 'adminShare') result = await service.shareStatus();
        else if (body.action === 'adminShareRotate') result = await service.rotateShare(actor);
        else if (body.action === 'adminOwnervista') result = await service.ownervistaBackfill(body);
        else result = await service.importSheet(body, actor);
      } else throw M.error(400, '지원하지 않는 요청입니다.');
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      // 링크 열쇠·손님 이름·전화번호·장부 금액·사진이 든 요청 본문은 기록하지 않는다.
      if (!err.status || err.status >= 500) logError('Reservation board request failed', { action: String(body.action || '').slice(0, 30), message: String(err?.message || '').slice(0, 200) });
      return res.status(err.status || 500).json({ ok: false, error: err.status ? err.message : '예약장을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
    }
  };
}

module.exports = { BACKFILL_MAX, BACKFILL_BUDGET_MS, AUTO_SYNC_IDLE_MS, AUTO_SYNC_DOC, ITEMS, NOTES, NOTICES, CONFIG, SHARE_DOC, NAVER_CACHE_MS, SHARE_CACHE_MS, POLL_MS, createReservationBoardService, createReservationBoardHandler };
