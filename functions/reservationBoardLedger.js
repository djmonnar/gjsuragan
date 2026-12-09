'use strict';

// 돌담명가 선수금·외상 장부 API. 예약장(reservationBoardApi)과 같은 링크 열쇠로 연다.
//
// 링크를 가진 직원은 누구나 보고 적고 고치고 취소한다. 대신 적은 사람·고친 사람·취소한 사람과
// 시각이 지울 수 없게 남는다(기록마다 history, 장부 전체는 reservationLedgerLog).
// 남은 금액은 저장할 때마다 그 업체의 기록을 모두 다시 읽어 계산한다(트랜잭션 안에서).
// 업체 문서의 summary 는 목록을 빨리 그리기 위한 사본이고, 업체 화면은 기록에서 다시 계산한다.
//
// Firestore 규칙에 이 컬렉션들의 match 가 없어 브라우저는 관리자라도 직접 못 연다.

const L = require('./reservationBoardLedgerModel');
const M = require('./reservationBoardModel');
const { createModelResolver } = require('./gemini');

const ACCOUNTS = 'reservationLedgerAccounts';
const ENTRIES = 'reservationLedgerEntries';
const LOG = 'reservationLedgerLog';
const PHOTOS = 'reservationLedgerPhotos';
const LEDGER_CONFIG = 'reservationLedgerConfig';
const LOG_LIMIT = 150;
const OCR_TIMEOUT_MS = 90000;

const pick = summary => ({ deposit: summary.deposit, credit: summary.credit });
// 화면이 창을 열 때 만든 요청 UUID. 문서 이름에 써서 다시 눌러도 두 번 적히지 않게 한다.
function newId(value) {
  try { return M.requireRequestId(value).replace(/-/g, ''); } catch (_) { throw M.error(400, '창을 닫고 다시 열어 주세요.'); }
}

function createLedgerService({ db, timestamp, now, authorize, readPhoto = null, logError = () => {} }) {
  const accounts = () => db.collection(ACCOUNTS);
  const entries = () => db.collection(ENTRIES);
  const isoNow = () => new Date(now()).toISOString();

  async function loadAccount(tx, accountId) {
    const ref = accounts().doc(M.requireId(accountId, '업체를 다시 골라 주세요.'));
    const [snapshot, rows] = await Promise.all([tx.get(ref), tx.get(entries().where('accountId', '==', ref.id))]);
    if (!snapshot.exists || snapshot.get('deleted') === true) throw M.error(404, '업체를 찾지 못했습니다. 새로고침해 주세요.');
    return { ref, data: snapshot.data() || {}, list: rows.docs.map(doc => L.entryView(doc.id, doc.data() || {})) };
  }
  // 같은 이름(띄어쓰기·대소문자 무시)의 업체가 이미 있으면 막는다. 같은 업체가 둘로 나뉘면 남은 금액도 둘로 갈린다.
  async function assertNewName(tx, key, selfId = '') {
    const snapshot = await tx.get(accounts().where('nameKey', '==', key));
    const other = snapshot.docs.find(doc => doc.id !== selfId && doc.get('deleted') !== true);
    if (other) throw M.error(409, `이미 있는 업체입니다: ${other.get('name')}. 목록에서 찾아 주세요.`);
  }
  function addLog(tx, data) {
    tx.create(db.collection(LOG).doc(), { ...data, at: timestamp(), atIso: isoNow() });
  }
  function entryDoc(id, { accountId, row, date, memo, groupId, split, by, source, photoId }) {
    return { accountId, type: row.type, book: L.TYPES[row.type].book, date, amount: row.amount, method: row.method, memo,
      origin: row.origin, billAmount: row.billAmount, overPaid: row.overPaid, groupId, split, source, photoId,
      cancelled: false, cancelReason: '', cancelledBy: '', revision: 1, seq: `${isoNow()}_${id}`,
      createdAt: timestamp(), createdBy: by, updatedAt: timestamp(), updatedBy: by,
      history: [{ at: isoNow(), by, kind: 'create', amount: row.amount, changes: [] }] };
  }
  function newAccountDoc(value, by, summary) {
    return { name: value.name, nameKey: value.nameKey, contact: value.contact, phone: value.phone, deleted: false, revision: 1,
      createdAt: timestamp(), createdBy: by, updatedAt: timestamp(), updatedBy: by, summary, ledgerAt: timestamp() };
  }

  // ── 읽기 ──
  async function monthEntries(month) {
    const { from, to } = M.requireMonth(month);
    const snapshot = await entries().where('date', '>=', from).where('date', '<=', to).get();
    return snapshot.docs.map(doc => L.entryView(doc.id, doc.data() || {}));
  }
  async function list(body) {
    await authorize(body.token);
    const today = M.kstDate(now()), month = today.slice(0, 7);
    // 첫 화면 「📅 ○월 장부 내역」 카드에 이번 달 받은 돈·쓴 돈을 같이 보낸다.
    const [snapshot, thisMonth] = await Promise.all([accounts().get(), monthEntries(month)]);
    const rows = snapshot.docs.map(doc => ({ ...L.accountView(doc.id, doc.data() || {}), deleted: doc.get('deleted') === true }));
    const summary = L.monthSummary(thisMonth);
    return { today, ...L.listView(rows), thisMonth: { month, received: summary.received, used: summary.used } };
  }
  // 📅 장부 내역(달력·목록): 한 달 동안 적은 기록 전부(취소한 것 포함)와 합계.
  async function month(body) {
    await authorize(body.token);
    const list = await monthEntries(body.month);
    const ids = [...new Set(list.map(row => row.accountId).filter(Boolean))];
    const names = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const snapshots = await db.getAll(...ids.slice(i, i + 100).map(id => accounts().doc(id)));
      snapshots.forEach(doc => names.set(doc.id, doc.exists ? String(doc.get('name') || '') : ''));
    }
    const rows = list.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1) || String(b.seq).localeCompare(String(a.seq)))
      .map(({ history, ...row }) => ({ ...row, accountName: names.get(row.accountId) || '' }));
    return { month: body.month, today: M.kstDate(now()), ...L.monthSummary(list), entries: rows };
  }
  async function account(body) {
    await authorize(body.token);
    const ref = accounts().doc(M.requireId(body.accountId, '업체를 다시 골라 주세요.'));
    const [snapshot, rows] = await Promise.all([ref.get(), entries().where('accountId', '==', ref.id).get()]);
    if (!snapshot.exists || snapshot.get('deleted') === true) throw M.error(404, '업체를 찾지 못했습니다. 새로고침해 주세요.');
    const list = rows.docs.map(doc => L.entryView(doc.id, doc.data() || {}));
    // 업체 화면은 목록 사본이 아니라 기록에서 다시 계산한 금액을 보인다.
    const summary = L.summarize(list);
    return { today: M.kstDate(now()), account: { ...L.accountView(ref.id, snapshot.data() || {}), summary },
      rows: { deposit: L.bookRows(list, 'deposit'), credit: L.bookRows(list, 'credit') } };
  }
  async function log(body) {
    await authorize(body.token);
    const snapshot = await db.collection(LOG).orderBy('at', 'desc').limit(LOG_LIMIT).get();
    const logs = snapshot.docs.map(doc => L.logView(doc.id, doc.data() || {}));
    // 취소 기록 옆 「되살리기」는 지금도 취소돼 있는 기록에만 붙인다.
    const ids = [...new Set(logs.filter(row => row.kind === 'cancel' && row.entryId).map(row => row.entryId))];
    const cancelled = new Set();
    for (let i = 0; i < ids.length; i += 100) {
      const snapshots = await db.getAll(...ids.slice(i, i + 100).map(id => entries().doc(id)));
      snapshots.forEach(doc => { if (doc.exists && doc.get('cancelled') === true) cancelled.add(doc.id); });
    }
    return { logs: logs.map(row => ({ ...row, entryCancelled: cancelled.has(row.entryId) })) };
  }

  // ── 업체 ──
  async function saveAccount(body) {
    await authorize(body.token);
    const by = L.requireActor(body.by);
    const value = L.accountInput(body.account);
    if (!body.id) {
      const hex = newId(body.requestId);
      const ref = accounts().doc(`a_${hex}`);
      const first = body.firstDeposit ? L.entryInput({ ...body.firstDeposit, type: 'deposit_in', memo: body.firstDeposit.memo || '' }, now()) : null;
      return db.runTransaction(async tx => {
        const existing = await tx.get(ref);
        // 응답이 늦어 다시 누른 경우: 처음 만든 업체를 돌려준다.
        if (existing.exists) return { accountId: ref.id, duplicate: true };
        await assertNewName(tx, value.nameKey);
        const docs = first ? L.planEntry(first, L.summarize([])).map((row, i) => [i ? `e_${hex}_${i + 1}` : `e_${hex}`, row]) : [];
        const created = docs.map(([id, row]) => [id, entryDoc(id, { accountId: ref.id, row, date: first.date, memo: first.memo, groupId: `e_${hex}`, split: false, by, source: 'board', photoId: '' })]);
        const summary = L.summarize(created.map(([id, doc]) => L.entryView(id, doc)));
        tx.create(ref, newAccountDoc(value, by, summary));
        created.forEach(([id, doc]) => tx.create(entries().doc(id), doc));
        addLog(tx, { kind: 'account_new', by, accountId: ref.id, accountName: value.name, changes: [], before: { deposit: 0, credit: 0 }, after: pick(summary) });
        return { accountId: ref.id, summary };
      });
    }
    const ref = accounts().doc(M.requireId(body.id, '업체를 다시 골라 주세요.'));
    const expected = M.requireRevision(body.revision);
    return db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists || snapshot.get('deleted') === true) throw M.error(404, '업체를 찾지 못했습니다. 새로고침해 주세요.');
      const revision = Number(snapshot.get('revision')) || 0;
      if (revision !== expected) throw M.error(409, `다른 직원(${snapshot.get('updatedBy') || '이름 없음'})이 이 업체 정보를 먼저 고쳤습니다. 새로고침해 주세요.`);
      if (value.nameKey !== snapshot.get('nameKey')) await assertNewName(tx, value.nameKey, ref.id);
      const changes = ['name', 'contact', 'phone'].filter(key => value[key] !== String(snapshot.get(key) || '')).map(key => ({ field: key, from: String(snapshot.get(key) || ''), to: value[key] }));
      if (!changes.length) return { accountId: ref.id, unchanged: true };
      tx.update(ref, { ...value, revision: revision + 1, updatedAt: timestamp(), updatedBy: by });
      const summary = L.cleanSummary(snapshot.get('summary'));
      addLog(tx, { kind: 'account', by, accountId: ref.id, accountName: value.name, changes, before: pick(summary), after: pick(summary) });
      return { accountId: ref.id };
    });
  }

  // ── 기록 ──
  // 저장 한 번 = 기록 하나 또는 같은 묶음의 기록 여럿(외상으로 넘긴 돈, 외상부터 받은 입금).
  // 화면이 만든 요청 UUID 로 문서 이름을 정해서, 응답이 늦어 다시 눌러도 두 번 적히지 않는다.
  async function saveEntry(body) {
    await authorize(body.token);
    const by = L.requireActor(body.by);
    const value = L.entryInput(body.entry, now());
    const hex = newId(body.requestId);
    const mainRef = entries().doc(`e_${hex}`);
    const photoId = body.photoId ? M.requireId(body.photoId, '사진을 다시 읽어 주세요.') : '';
    // 외상 적기 창의 연락처: 새 이름이면 등록할 때 같이, 이미 있는 업체면 바뀐 경우에만 고친다(업체 정보 기록에 남김).
    const phone = body.phone === undefined || body.phone === null ? '' : L.textField(body.phone, L.LIMITS.phone, '연락처');
    const fresh = body.newAccount ? L.accountInput({ ...body.newAccount, phone: phone || body.newAccount.phone }) : null;
    return db.runTransaction(async tx => {
      const existing = await tx.get(mainRef);
      if (existing.exists) return { accountId: String(existing.get('accountId') || ''), duplicate: true };
      let accountRef, accountName, list, accountData = null;
      if (fresh) {
        await assertNewName(tx, fresh.nameKey);
        accountRef = accounts().doc(`a_${hex}`); accountName = fresh.name; list = [];
      } else {
        const loaded = await loadAccount(tx, body.accountId);
        accountRef = loaded.ref; accountName = String(loaded.data.name || ''); list = loaded.list; accountData = loaded.data;
      }
      const before = L.summarize(list);
      // 화면에 보인 남은 금액과 지금 금액이 다르면(그사이 다른 직원이 적음) 미리보기가 틀린 것이라 막는다.
      const seen = body.expected;
      if (seen && typeof seen === 'object' && (seen.deposit !== before.deposit || seen.credit !== before.credit)) {
        throw M.error(409, '그사이 다른 직원이 이 업체 장부를 적었습니다. 새로고침해서 남은 금액을 확인한 뒤 다시 적어 주세요.');
      }
      const rows = L.planEntry(value, before);
      const split = rows.length > 1 || rows.some(row => row.overPaid);
      const created = rows.map((row, i) => {
        const id = i ? `e_${hex}_${i + 1}` : mainRef.id;
        return [id, entryDoc(id, { accountId: accountRef.id, row, date: value.date, memo: value.memo, groupId: mainRef.id, split, by, source: photoId ? 'photo' : 'board', photoId })];
      });
      const after = L.summarize([...list, ...created.map(([id, doc]) => L.entryView(id, doc))]);
      L.guardBalances(after);
      if (fresh) {
        tx.create(accountRef, newAccountDoc(fresh, by, after));
        addLog(tx, { kind: 'account_new', by, accountId: accountRef.id, accountName, changes: [], before: { deposit: 0, credit: 0 }, after: { deposit: 0, credit: 0 } });
      } else if (phone && phone !== String(accountData.phone || '')) {
        tx.update(accountRef, { summary: after, ledgerAt: timestamp(), phone, revision: (Number(accountData.revision) || 0) + 1, updatedAt: timestamp(), updatedBy: by });
        addLog(tx, { kind: 'account', by, accountId: accountRef.id, accountName, changes: [{ field: 'phone', from: String(accountData.phone || ''), to: phone }], before: pick(L.cleanSummary(accountData.summary)), after: pick(after) });
      } else tx.update(accountRef, { summary: after, ledgerAt: timestamp() });
      created.forEach(([id, doc]) => tx.create(entries().doc(id), doc));
      return { accountId: accountRef.id, accountName, ids: created.map(([id]) => id), summary: after,
        rows: created.map(([id, doc]) => ({ id, type: doc.type, amount: doc.amount, origin: doc.origin })) };
    });
  }
  async function readEntry(tx, id) {
    const ref = entries().doc(M.requireId(id, '기록을 다시 골라 주세요.'));
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw M.error(404, '기록을 찾지 못했습니다. 새로고침해 주세요.');
    return { ref, entry: L.entryView(ref.id, snapshot.data() || {}) };
  }
  function checkRevision(entry, value) {
    const expected = M.requireRevision(value);
    if (entry.revision !== expected) throw M.error(409, `다른 직원(${entry.updatedBy || '이름 없음'})이 이 기록을 먼저 고쳤습니다. 새로고침해서 확인한 뒤 다시 해 주세요.`);
  }
  async function editEntry(body) {
    await authorize(body.token);
    const by = L.requireActor(body.by);
    return db.runTransaction(async tx => {
      const { ref, entry } = await readEntry(tx, body.id);
      checkRevision(entry, body.revision);
      const loaded = await loadAccount(tx, entry.accountId);
      const { next, changes } = L.editInput(entry, body.entry, now());
      if (!changes.length) return { id: ref.id, unchanged: true };
      const before = L.summarize(loaded.list);
      const after = L.summarize(loaded.list.map(row => (row.id === entry.id ? { ...row, ...next } : row)));
      L.guardBalances(after, '이대로 고치면');
      const history = [...entry.history, { at: isoNow(), by, kind: 'edit', amount: next.amount, reason: '', changes }].slice(-L.HISTORY_LIMIT);
      tx.update(ref, { ...next, revision: entry.revision + 1, updatedAt: timestamp(), updatedBy: by, history });
      tx.update(loaded.ref, { summary: after, ledgerAt: timestamp() });
      addLog(tx, { kind: 'edit', by, accountId: loaded.ref.id, accountName: String(loaded.data.name || ''), entryId: ref.id, entryType: entry.type,
        entryDate: next.date, amount: next.amount, changes, before: pick(before), after: pick(after) });
      return { id: ref.id, summary: after };
    });
  }
  // 취소는 지우지 않고 cancelled 로 남긴다(계산에서만 빠진다). 같은 묶음은 같이 취소하고 같이 되살린다.
  async function cancelEntry(body) {
    await authorize(body.token);
    const by = L.requireActor(body.by);
    const restore = body.restore === true;
    const reason = restore ? '' : L.cancelReason(body.reason);
    return db.runTransaction(async tx => {
      const { ref, entry } = await readEntry(tx, body.id);
      checkRevision(entry, body.revision);
      const loaded = await loadAccount(tx, entry.accountId);
      if (entry.cancelled !== restore) return { id: ref.id, unchanged: true };
      const targets = loaded.list.filter(row => row.groupId === entry.groupId && row.cancelled === restore);
      const ids = new Set(targets.map(row => row.id));
      const before = L.summarize(loaded.list);
      const after = L.summarize(loaded.list.map(row => (ids.has(row.id) ? { ...row, cancelled: !restore } : row)));
      L.guardBalances(after, restore ? '이 기록을 되살리면' : '이 기록을 취소하면');
      for (const row of targets) {
        const history = [...row.history, { at: isoNow(), by, kind: restore ? 'restore' : 'cancel', amount: row.amount, reason, changes: [] }].slice(-L.HISTORY_LIMIT);
        tx.update(entries().doc(row.id), { cancelled: !restore, cancelReason: reason, cancelledAt: restore ? null : timestamp(), cancelledBy: restore ? '' : by,
          revision: row.revision + 1, updatedAt: timestamp(), updatedBy: by, history });
      }
      tx.update(loaded.ref, { summary: after, ledgerAt: timestamp() });
      addLog(tx, { kind: restore ? 'restore' : 'cancel', by, accountId: loaded.ref.id, accountName: String(loaded.data.name || ''), entryId: ref.id,
        entryType: entry.type, entryDate: entry.date, amount: entry.amount, reason, changes: [], groupCount: targets.length, before: pick(before), after: pick(after) });
      return { id: ref.id, summary: after, count: targets.length };
    });
  }

  // ── 종이 사진 ──
  // 사진 속 글씨를 Gemini 로 읽어 칸을 채운 줄을 돌려준다. 저장은 하지 않는다(직원이 확인한 줄만 saveEntry 로).
  // 사진은 넣은 기록과 나중에 맞춰 볼 수 있게 남긴다. 링크만 있으면 누구나 부를 수 있어 하루 횟수를 막는다.
  async function readPhotoRows(body) {
    await authorize(body.token);
    const by = L.requireActor(body.by);
    const photo = L.photoInput(body);
    const hex = newId(body.requestId);
    if (typeof readPhoto !== 'function') throw M.error(503, '사진 읽기가 아직 준비되지 않았습니다. 손으로 적어 주세요.');
    const today = M.kstDate(now());
    const counter = db.collection(LEDGER_CONFIG).doc(`ocr-${today}`);
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(counter);
      const count = Number(snapshot.get('count')) || 0;
      if (count >= L.OCR_DAILY_LIMIT) throw M.error(429, `오늘은 사진 읽기를 ${L.OCR_DAILY_LIMIT}번 해서 더 할 수 없습니다. 내일 다시 하거나 손으로 적어 주세요.`);
      tx.set(counter, { count: count + 1, updatedAt: timestamp() }, { merge: true });
    });
    const known = (await accounts().get()).docs.filter(doc => doc.get('deleted') !== true)
      .map(doc => ({ id: doc.id, name: String(doc.get('name') || ''), nameKey: String(doc.get('nameKey') || L.nameKey(doc.get('name'))) }));
    let raw;
    try {
      raw = await readPhoto({ base64: photo.base64, mime: photo.mime, prompt: L.ocrPrompt(today, known.map(row => row.name)) });
    } catch (err) {
      logError('Ledger photo read failed', { message: String(err?.message || '').slice(0, 200) });
      throw M.error(502, '사진을 읽지 못했습니다. 밝은 곳에서 장부가 화면에 꽉 차게 다시 찍거나, 손으로 적어 주세요.');
    }
    const rows = L.ocrRows(raw, known, today);
    const ref = db.collection(PHOTOS).doc(`p_${hex}`);
    await ref.set({ data: photo.bytes, mime: photo.mime, size: photo.bytes.length, rowCount: rows.length, createdAt: timestamp(), createdBy: by });
    return { photoId: ref.id, today, rows };
  }
  async function photo(body) {
    await authorize(body.token);
    const snapshot = await db.collection(PHOTOS).doc(M.requireId(body.photoId, '사진을 찾지 못했습니다.')).get();
    if (!snapshot.exists) throw M.error(404, '사진을 찾지 못했습니다.');
    const data = snapshot.get('data');
    const bytes = Buffer.isBuffer(data) ? data : data?.toUint8Array ? Buffer.from(data.toUint8Array()) : Buffer.alloc(0);
    return { mime: String(snapshot.get('mime') || 'image/jpeg'), image: bytes.toString('base64'), createdBy: String(snapshot.get('createdBy') || ''),
      createdAt: snapshot.get('createdAt')?.toDate?.().toISOString() || '' };
  }

  return { ledgerList: list, ledgerMonth: month, ledgerAccount: account, ledgerLog: log, ledgerAccountSave: saveAccount, ledgerEntry: saveEntry,
    ledgerEdit: editEntry, ledgerCancel: cancelEntry, ledgerPhotoRead: readPhotoRows, ledgerPhoto: photo };
}

// 사진 한 장 + 읽는 방법(글)을 Gemini 에 보내 JSON 을 받는다. 모델 고르기는 geminiApi 와 같은 규칙.
function createPhotoReader({ apiKey, fetchImpl = fetch, resolver = createModelResolver({ apiKey, fetchImpl }) }) {
  return async function readPhoto({ base64, mime, prompt }) {
    const res = await resolver.generate(JSON.stringify({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: base64 } }, { text: prompt }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json' },
    }), { timeoutMs: OCR_TIMEOUT_MS, thinkingLevel: 'low' });
    if (res.status >= 300) throw new Error(`Gemini HTTP ${res.status}${res.model ? ` (${res.model})` : ''}`);
    let body;
    try { body = JSON.parse(res.text || ''); } catch (_) { throw new Error('Gemini 응답 형식 오류'); }
    const candidate = body?.candidates?.[0];
    const raw = (candidate?.content?.parts || []).map(part => part.text || '').join('').replace(/```json/gi, '').replace(/```/g, '').trim();
    if (candidate?.finishReason === 'MAX_TOKENS') throw new Error('Gemini 응답이 잘렸습니다');
    try { return JSON.parse(raw); } catch (_) { throw new Error('Gemini JSON 파싱 실패'); }
  };
}

const LEDGER_ACTIONS = ['ledgerList', 'ledgerMonth', 'ledgerAccount', 'ledgerLog', 'ledgerAccountSave', 'ledgerEntry', 'ledgerEdit', 'ledgerCancel', 'ledgerPhotoRead', 'ledgerPhoto'];

module.exports = { ACCOUNTS, ENTRIES, LOG, PHOTOS, LEDGER_CONFIG, LOG_LIMIT, LEDGER_ACTIONS, createLedgerService, createPhotoReader };
