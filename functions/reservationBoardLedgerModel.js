'use strict';

// 돌담명가 선수금·외상 장부의 규칙. Firestore 없이 돈다.
//
// 장부는 기록만 쌓는다. 남은 선수금·남은 외상은 따로 적어 두지 않고, 그 업체의 기록을
// 처음부터 다시 더하고 빼서 낸다(취소한 기록은 뺀다). 사람이 남은 금액을 직접 고치는 칸은 없다.
//
//   선수금 = 입금 − 사용          외상 = 외상 − 외상 받음
//
// 급여·정산처럼 이 금액도 그대로 돈이 오간다. 어느 쪽도 0원 아래로 내려가게 두지 않는다.

const M = require('./reservationBoardModel');

const TYPES = {
  deposit_in: { book: 'deposit', sign: 1, label: '입금' },
  deposit_use: { book: 'deposit', sign: -1, label: '사용' },
  credit_add: { book: 'credit', sign: 1, label: '외상' },
  credit_pay: { book: 'credit', sign: -1, label: '외상 받음' },
};
const METHODS = { card: '카드', cash: '현금', transfer: '이체', other: '기타' };
// 받은 방법을 고르는 기록(입금·외상 받음). 사용과 외상은 돈을 받은 것이 아니라 고르지 않는다.
const NEEDS_METHOD = new Set(['deposit_in', 'credit_pay']);
// 남은 선수금보다 많이 나온 날, 모자란 돈을 어떻게 했는지. credit 은 외상 칸으로 넘긴다.
const OVERFLOW = { ...METHODS, credit: '외상' };
const CANCEL_REASONS = ['잘못 적음', '두 번 적음', '손님이 취소', '기타'];
const MAX_AMOUNT = 100000000;
// 목록 표시: 남은 선수금이 이보다 적으면 「곧 다 씀」, 외상이 이 날수 넘게 남으면 「3주 넘음」.
const LOW_DEPOSIT = 100000;
const OLD_CREDIT_DAYS = 21;
// 날짜는 옛 종이 장부를 옮길 수 있게 넉넉히 뒤로, 앞으로는 잘못 누른 것만 막을 만큼.
const PAST_DAYS = 5 * 366;
const FUTURE_DAYS = 7;
const HISTORY_LIMIT = 30;
const LIMITS = { name: 40, contact: 20, phone: 40, memo: 200, reason: 40 };
// 사진: 화면이 긴 변 1600px JPEG 로 줄여 보낸다. Firestore 문서 하나(1MiB)에 들어가야 한다.
const PHOTO_MAX_BYTES = 900 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const OCR_DAILY_LIMIT = 60;
const OCR_ROW_LIMIT = 40;

const error = M.error;
const isInt = value => Number.isSafeInteger(value);
const whole = value => (isInt(value) && value > 0 ? value : 0);
// 화면·오류 문구의 금액: 1,234,000 / −300,000. NaN·undefined 는 0 으로.
function won(value) {
  const number = isInt(value) ? value : 0;
  return `${number < 0 ? '−' : ''}${String(Math.abs(number)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

// 「50만」「15만5천」「1억2천만」「150,000원」 → 원. 읽지 못하면 null.
function parseWon(value) {
  if (isInt(value)) return value;
  if (typeof value === 'number') return null;
  const text = String(value ?? '').replace(/[\s,원₩]/g, '');
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const match = text.match(/^(?:(\d+)억)?(?:(\d*(?:천)?\d*)만)?(\d*(?:천)?\d*)$/);
  if (!match || !/\d/.test(text)) return null;
  const small = seg => {
    if (!seg) return 0;
    const m = seg.match(/^(?:(\d*)천)?(\d*)$/);
    if (!m) return NaN;
    return (m[1] !== undefined ? (m[1] === '' ? 1 : Number(m[1])) * 1000 : 0) + (m[2] ? Number(m[2]) : 0);
  };
  const total = (match[1] ? Number(match[1]) * 100000000 : 0) + small(match[2]) * 10000 + small(match[3]);
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}
function amount(value, label = '금액') {
  const number = typeof value === 'string' ? (/^[\d,\s]+$/.test(value) ? Number(value.replace(/[,\s]/g, '')) : NaN) : value;
  if (!isInt(number) || number < 1 || number > MAX_AMOUNT) throw error(400, `${label}은 1원부터 1억 원까지 숫자로 적어 주세요.`);
  return number;
}
function ledgerDate(value, now) {
  const date = M.requireDate(value, '날짜를 확인해 주세요.');
  const today = M.kstDate(now);
  if (date < M.addDays(today, -PAST_DAYS) || date > M.addDays(today, FUTURE_DAYS)) throw error(400, '날짜는 5년 전부터 7일 뒤까지 적을 수 있습니다.');
  return date;
}
const nameKey = name => String(name || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();

function requireActor(value) {
  const name = M.actorName(value);
  if (name === '이름 없음') throw error(400, '오른쪽 위 👤 내 이름을 먼저 적어 주세요. 누가 적었는지 장부에 남습니다.');
  return name;
}
function accountInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error(400, '업체 내용을 확인해 주세요.');
  const name = textField(input.name, LIMITS.name, '업체 이름', { required: true });
  return { name, nameKey: nameKey(name), contact: textField(input.contact, LIMITS.contact, '업체 담당자'), phone: textField(input.phone, LIMITS.phone, '연락처') };
}
// reservationBoardModel 의 칸 정리와 같은 규칙(공백 하나로, 제어문자 버림, 글자 수 제한).
function textField(value, max, label, { required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') throw error(400, `${label} 칸을 확인해 주세요.`);
  const result = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !result) throw error(400, `${label} 칸을 채워 주세요.`);
  if ([...result].length > max) throw error(400, `${label} 칸은 ${max}자까지 적을 수 있습니다.`);
  return result;
}
function method(type, value) {
  if (!NEEDS_METHOD.has(type)) return '';
  if (!Object.hasOwn(METHODS, value)) throw error(400, '어떻게 받았는지(카드·현금·이체·기타) 골라 주세요.');
  return value;
}
// 새 기록 하나(화면에서 저장을 누른 것). 실제로 쌓이는 기록은 planEntry 가 나눈다.
function entryInput(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error(400, '장부 내용을 확인해 주세요.');
  if (!Object.hasOwn(TYPES, input.type)) throw error(400, '무엇을 적는지(입금·사용·외상·외상 받음) 다시 골라 주세요.');
  const type = input.type;
  const value = { type, date: ledgerDate(input.date, now), amount: amount(input.amount), method: method(type, input.method),
    memo: textField(input.memo, LIMITS.memo, '메모') };
  if (type === 'deposit_use' && input.overflow !== undefined && input.overflow !== null && input.overflow !== '') {
    if (!Object.hasOwn(OVERFLOW, input.overflow)) throw error(400, '모자란 돈을 어떻게 했는지 다시 골라 주세요.');
    value.overflow = input.overflow;
  }
  if (type === 'deposit_in' && typeof input.payCreditFirst === 'boolean') value.payCreditFirst = input.payCreditFirst;
  return value;
}

// ── 계산 ──────────────────────────────────────────────────────────────────
// 같은 날짜 안에서는 먼저 적은 것이 먼저다(seq: 적은 시각 ISO + 문서 이름).
const order = (a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1) || String(a.seq).localeCompare(String(b.seq));
function summarize(entries) {
  const sum = { depositIn: 0, depositUse: 0, creditAdd: 0, creditPay: 0 };
  const live = entries.filter(entry => !entry.cancelled && Object.hasOwn(TYPES, entry.type)).sort(order);
  for (const entry of live) {
    const value = whole(entry.amount);
    if (entry.type === 'deposit_in') sum.depositIn += value;
    else if (entry.type === 'deposit_use') sum.depositUse += value;
    else if (entry.type === 'credit_add') sum.creditAdd += value;
    else sum.creditPay += value;
  }
  // 외상은 먼저 생긴 것부터 갚는다고 본다. 아직 다 못 받은 외상 중 가장 오래된 날짜가 「언제부터」.
  let paid = sum.creditPay, creditSince = '', creditSinceOverflow = false;
  for (const entry of live.filter(row => row.type === 'credit_add')) {
    if (paid >= whole(entry.amount)) { paid -= whole(entry.amount); continue; }
    creditSince = entry.date; creditSinceOverflow = entry.origin === 'overflow';
    break;
  }
  const last = book => live.filter(row => TYPES[row.type].book === book).at(-1);
  const lastDeposit = last('deposit'), lastCredit = last('credit');
  return { ...sum, deposit: sum.depositIn - sum.depositUse, credit: sum.creditAdd - sum.creditPay,
    hasDeposit: sum.depositIn > 0, hasCredit: sum.creditAdd > 0,
    creditSince: sum.creditAdd - sum.creditPay > 0 ? creditSince : '', creditSinceOverflow: sum.creditAdd - sum.creditPay > 0 && creditSinceOverflow,
    lastDepositDate: lastDeposit?.date || '', lastDepositType: lastDeposit?.type || '',
    lastCreditDate: lastCredit?.date || '', lastCreditType: lastCredit?.type || '' };
}
// 저장된 요약(목록용)을 믿을 수 있게 정리한다. 빠진 값은 0·빈 칸으로.
function cleanSummary(value) {
  const s = value && typeof value === 'object' ? value : {};
  const int = key => (isInt(s[key]) ? s[key] : 0);
  const str = key => (typeof s[key] === 'string' ? s[key] : '');
  return { depositIn: int('depositIn'), depositUse: int('depositUse'), creditAdd: int('creditAdd'), creditPay: int('creditPay'),
    deposit: int('deposit'), credit: int('credit'), hasDeposit: s.hasDeposit === true, hasCredit: s.hasCredit === true,
    creditSince: str('creditSince'), creditSinceOverflow: s.creditSinceOverflow === true,
    lastDepositDate: str('lastDepositDate'), lastDepositType: str('lastDepositType'),
    lastCreditDate: str('lastCreditDate'), lastCreditType: str('lastCreditType') };
}
// 어느 장부도 0원 아래로 내려가면 막는다. 이미 쓴 선수금의 입금을 취소하는 것처럼 앞뒤가 안 맞는 경우다.
function guardBalances(summary, action = '이대로 저장하면') {
  if (summary.deposit < 0) throw error(400, `${action} 남은 선수금이 ${won(summary.deposit)}원이 됩니다. 이 업체의 입금·사용 기록을 먼저 확인해 주세요.`);
  if (summary.credit < 0) throw error(400, `${action} 받은 돈이 외상보다 많아집니다(남은 외상 ${won(summary.credit)}원). 이 업체의 외상 기록을 먼저 확인해 주세요.`);
}

// 저장을 누른 한 번이 실제로 어떤 기록이 되는지 나눈다. 돌려주는 기록들은 같은 묶음(groupId)으로 저장한다.
//   사용: 남은 선수금만큼만 사용으로 적고, 모자란 돈은 받은 방법을 남기거나(그 자리에서 받음) 외상으로 넘긴다.
//   입금: 외상이 남은 업체면 「이 돈으로 외상부터 받을까요?」의 답대로 외상 받음 + 남는 돈 입금으로 나눈다.
function planEntry(value, summary) {
  const { type, amount: total } = value;
  if (type === 'deposit_use') {
    const fromDeposit = Math.min(total, Math.max(summary.deposit, 0));
    const over = total - fromDeposit;
    if (over > 0 && !value.overflow) throw error(400, `남은 선수금 ${won(summary.deposit)}원보다 ${won(over)}원 많습니다. 모자란 ${won(over)}원을 어떻게 했는지 골라 주세요.`);
    if (over > 0 && fromDeposit === 0 && value.overflow !== 'credit') {
      throw error(400, '남은 선수금이 없습니다. 그 자리에서 다 받았으면 장부에 적을 것이 없습니다. 못 받았으면 「외상」을 고르세요.');
    }
    const rows = [];
    if (fromDeposit > 0) {
      rows.push({ type: 'deposit_use', amount: fromDeposit, method: '', origin: '', billAmount: total,
        overPaid: over > 0 && value.overflow !== 'credit' ? { amount: over, method: value.overflow } : null });
    }
    if (over > 0 && value.overflow === 'credit') rows.push({ type: 'credit_add', amount: over, method: '', origin: 'overflow', billAmount: total, overPaid: null });
    return rows;
  }
  if (type === 'deposit_in') {
    if (summary.credit > 0 && typeof value.payCreditFirst !== 'boolean') throw error(400, `외상 ${won(summary.credit)}원이 남아 있습니다. 이 돈으로 외상부터 받을지 골라 주세요.`);
    const toCredit = value.payCreditFirst && summary.credit > 0 ? Math.min(total, summary.credit) : 0;
    const rows = [];
    if (toCredit > 0) rows.push({ type: 'credit_pay', amount: toCredit, method: value.method, origin: 'deposit_first', billAmount: total, overPaid: null });
    if (total - toCredit > 0) rows.push({ type: 'deposit_in', amount: total - toCredit, method: value.method, origin: toCredit > 0 ? 'deposit_first' : '', billAmount: total, overPaid: null });
    return rows;
  }
  if (type === 'credit_pay') {
    if (summary.credit <= 0) throw error(400, '이 업체에는 받을 외상이 없습니다.');
    if (total > summary.credit) throw error(400, `남은 외상 ${won(summary.credit)}원보다 많이 받을 수 없습니다. 넘는 돈은 선수금 입금으로 따로 적어 주세요.`);
  }
  return [{ type, amount: total, method: value.method, origin: '', billAmount: total, overPaid: null }];
}

// ── 고치기·취소 ───────────────────────────────────────────────────────────
// 여러 기록으로 나뉘어 저장된 것(외상으로 넘긴 돈, 외상부터 받은 입금, 그 자리에서 더 받은 돈)은
// 금액·날짜를 고치면 짝이 어긋난다. 그런 것은 취소하고 다시 적게 한다.
const isSplit = entry => entry.split === true;
function editInput(entry, input, now) {
  if (!input || typeof input !== 'object') throw error(400, '고칠 내용을 확인해 주세요.');
  if (entry.cancelled) throw error(400, '취소한 기록은 고칠 수 없습니다. 먼저 되살려 주세요.');
  const next = {
    date: input.date === undefined ? entry.date : ledgerDate(input.date, now),
    amount: input.amount === undefined ? entry.amount : amount(input.amount),
    method: input.method === undefined ? entry.method : method(entry.type, input.method),
    memo: input.memo === undefined ? entry.memo : textField(input.memo, LIMITS.memo, '메모'),
  };
  if (isSplit(entry) && (next.date !== entry.date || next.amount !== entry.amount)) {
    throw error(400, '함께 나뉘어 적힌 기록이라 금액·날짜는 고칠 수 없습니다. 틀렸으면 이 기록을 취소하고 다시 적어 주세요.');
  }
  const changes = ['date', 'amount', 'method', 'memo'].filter(key => next[key] !== entry[key]).map(key => ({ field: key, from: entry[key], to: next[key] }));
  return { next, changes };
}
const cancelReason = value => textField(value, LIMITS.reason, '취소 이유');
// 기록 하나가 남은 금액을 얼마나 바꾸는지(살아 있을 때).
function effect(entry) {
  const meta = TYPES[entry.type];
  const delta = { deposit: 0, credit: 0 };
  if (meta) delta[meta.book] = meta.sign * whole(entry.amount);
  return delta;
}

// ── 보여 주기 ─────────────────────────────────────────────────────────────
const iso = value => (value?.toDate ? value.toDate().toISOString() : typeof value === 'string' ? value : '');
function historyView(list) {
  return (Array.isArray(list) ? list : []).slice(-HISTORY_LIMIT).map(item => ({
    at: typeof item?.at === 'string' ? item.at : '', by: String(item?.by || ''), kind: String(item?.kind || ''),
    reason: String(item?.reason || ''), amount: whole(item?.amount),
    changes: (Array.isArray(item?.changes) ? item.changes : []).map(change => ({ field: String(change?.field || ''), from: change?.from ?? '', to: change?.to ?? '' })),
  }));
}
function entryView(id, data) {
  const type = Object.hasOwn(TYPES, data.type) ? data.type : 'deposit_in';
  const overPaid = data.overPaid && whole(data.overPaid.amount) && Object.hasOwn(METHODS, data.overPaid.method) ? { amount: whole(data.overPaid.amount), method: data.overPaid.method } : null;
  return { id, accountId: String(data.accountId || ''), type, book: TYPES[type].book, date: String(data.date || ''),
    amount: whole(data.amount), method: Object.hasOwn(METHODS, data.method) ? data.method : '', memo: String(data.memo || ''),
    origin: ['overflow', 'deposit_first'].includes(data.origin) ? data.origin : '', billAmount: whole(data.billAmount), overPaid,
    groupId: String(data.groupId || id), split: data.split === true, source: data.source === 'photo' ? 'photo' : 'board', photoId: String(data.photoId || ''),
    cancelled: data.cancelled === true, cancelReason: String(data.cancelReason || ''), cancelledAt: iso(data.cancelledAt), cancelledBy: String(data.cancelledBy || ''),
    revision: whole(data.revision), seq: String(data.seq || ''), createdAt: iso(data.createdAt) || String(data.seq || '').slice(0, 24), createdBy: String(data.createdBy || ''),
    updatedAt: iso(data.updatedAt), updatedBy: String(data.updatedBy || ''), edited: (data.history || []).some(item => item?.kind === 'edit'),
    history: historyView(data.history) };
}
// 업체 화면의 기록: 장부 하나만, 오래된 것부터 더하고 빼서 그때 남은 돈(after)을 붙인 뒤 최근 순으로.
function bookRows(entries, book) {
  let balance = 0;
  const rows = entries.filter(entry => entry.book === book).sort(order).map(entry => {
    if (!entry.cancelled) balance += TYPES[entry.type].sign * entry.amount;
    return { ...entry, after: balance };
  });
  return rows.reverse();
}
function accountView(id, data) {
  return { id, name: String(data.name || ''), contact: String(data.contact || ''), phone: String(data.phone || ''),
    revision: whole(data.revision), updatedAt: iso(data.updatedAt), updatedBy: String(data.updatedBy || ''), summary: cleanSummary(data.summary) };
}
function listView(accounts) {
  const live = accounts.filter(account => account.deleted !== true);
  const sum = (key, test) => live.filter(test).reduce((total, account) => total + account.summary[key], 0);
  return {
    accounts: live,
    totals: { deposit: sum('deposit', a => a.summary.deposit > 0), depositCount: live.filter(a => a.summary.deposit > 0).length,
      credit: sum('credit', a => a.summary.credit > 0), creditCount: live.filter(a => a.summary.credit > 0).length },
    limits: { lowDeposit: LOW_DEPOSIT, oldCreditDays: OLD_CREDIT_DAYS, ocrDailyLimit: OCR_DAILY_LIMIT, futureDays: FUTURE_DAYS },
  };
}
function logView(id, data) {
  const pair = value => ({ deposit: isInt(value?.deposit) ? value.deposit : 0, credit: isInt(value?.credit) ? value.credit : 0 });
  return { id, at: iso(data.at) || String(data.atIso || ''), by: String(data.by || ''), kind: String(data.kind || ''),
    accountId: String(data.accountId || ''), accountName: String(data.accountName || ''), entryId: String(data.entryId || ''),
    entryType: Object.hasOwn(TYPES, data.entryType) ? data.entryType : '', entryDate: String(data.entryDate || ''), amount: whole(data.amount),
    reason: String(data.reason || ''), changes: historyView([{ changes: data.changes }])[0].changes, before: pair(data.before), after: pair(data.after),
    groupCount: whole(data.groupCount) || 1, entryCancelled: data.entryCancelled === true };
}

// ── 한 달 내역(📅 장부 내역 달력) ─────────────────────────────────────────────
// 돈이 오간 날짜(기록의 날짜) 기준으로 묶는다. 취소한 기록은 합계에서 뺀다.
// 받은 돈 = 입금 + 외상 받음(받은 방법별). 선수금이 모자라 그 자리에서 더 받은 돈(overPaid)은
// 포스에서 결제한 매출이라 넣지 않는다.
const MONTH_KEYS = { deposit_in: 'depositIn', deposit_use: 'depositUse', credit_add: 'creditAdd', credit_pay: 'creditPay' };
function monthSummary(entries) {
  const totals = Object.fromEntries(Object.values(MONTH_KEYS).map(key => [key, { amount: 0, count: 0 }]));
  const paid = { card: 0, cash: 0, transfer: 0, other: 0, total: 0 };
  const days = {};
  for (const entry of entries) {
    if (entry.cancelled || !Object.hasOwn(TYPES, entry.type) || !M.isDate(entry.date)) continue;
    const value = whole(entry.amount);
    const total = totals[MONTH_KEYS[entry.type]];
    total.amount += value; total.count += 1;
    const day = days[entry.date] || (days[entry.date] = { received: 0, used: 0, credit: 0, count: 0 });
    day.count += 1;
    if (NEEDS_METHOD.has(entry.type)) {
      day.received += value; paid.total += value;
      paid[Object.hasOwn(METHODS, entry.method) ? entry.method : 'other'] += value;
    } else if (entry.type === 'deposit_use') day.used += value;
    else day.credit += value;
  }
  return { totals, paid, days, received: paid.total, used: totals.depositUse.amount };
}

// ── 종이 사진 읽기 ─────────────────────────────────────────────────────────
function ocrPrompt(today, names) {
  return [
    '이 사진은 식당의 손으로 쓴 선수금·외상 장부(또는 메모지)다. 돈이 오간 줄만 한 줄씩 읽어 JSON 으로 내라.',
    `오늘은 ${today} 이다. 장부에 있는 업체 이름: ${names.length ? names.slice(0, 200).join(', ') : '(아직 없음)'}`,
    '규칙:',
    '- 제목·합계·빈 줄·줄 그어 지운 줄은 빼라.',
    '- date: 적힌 날짜를 "M/D" 나 "YYYY-MM-DD" 로. 날짜가 없는 줄은 바로 위 줄의 날짜를 쓴다. 정말 모르면 "".',
    '- name: 적힌 업체·손님 이름을 적힌 그대로(줄여 쓴 이름이면 줄인 그대로).',
    '- kind: "사용"(선수금으로 먹음, 금액만 적힌 식사 기록 포함), "입금"(선수금을 받음), "외상"(먹고 안 낸 돈), "외상받음"(외상을 갚음) 중 하나. 모르면 "".',
    '- amountText: 금액을 적힌 그대로("50만", "150,000"). amount: 원 단위 정수. "50만"은 500000.',
    '- method: "카드" "현금" "이체" "기타" 중 적힌 것. 없으면 "".',
    '- memo: 인원·식사 같은 나머지 말. 없으면 "".',
    '- 흐리거나 겹쳐서 확실하지 않은 글자가 있으면 unclear 를 true 로, unclearWhat 에 "date" "name" "amount" "kind" "method" 중 해당하는 것을 넣어라. 숫자를 지어내지 마라.',
    '출력 형식: {"rows":[{"date":"","name":"","kind":"","amountText":"","amount":0,"method":"","memo":"","unclear":false,"unclearWhat":[]}]}',
  ].join('\n');
}
const OCR_KINDS = { 사용: 'deposit_use', 입금: 'deposit_in', 선수금: 'deposit_in', 외상: 'credit_add', 외상받음: 'credit_pay', 받음: 'credit_pay', 외상입금: 'credit_pay' };
const OCR_METHODS = { 카드: 'card', 현금: 'cash', 이체: 'transfer', 계좌이체: 'transfer', 기타: 'other' };
// 「12/7」「12.7」「12월 7일」「2026-12-07」. 연도가 없으면 오늘에서 가장 가까운(7일 뒤를 넘지 않는) 해.
function ocrDate(value, today) {
  const text = String(value || '').trim();
  const full = text.match(/(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (full) { const date = `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`; return M.isDate(date) ? date : ''; }
  const short = text.match(/^(\d{1,2})\s*[/.월-]\s*(\d{1,2})/);
  if (!short) return '';
  const year = Number(today.slice(0, 4));
  const limit = M.addDays(today, FUTURE_DAYS);
  const candidates = [year, year - 1].map(y => `${y}-${short[1].padStart(2, '0')}-${short[2].padStart(2, '0')}`).filter(date => M.isDate(date) && date <= limit);
  return candidates[0] || '';
}
// 적힌 이름을 장부의 업체와 맞춘다. 똑같으면 그 업체, 줄여 쓴 이름이 한 업체에만 맞으면 그 업체(guessed).
function matchAccount(name, accounts) {
  const key = nameKey(name).replace(/(님|씨)$/, '');
  if (!key) return { accountId: '', guessed: false, candidates: [] };
  const exact = accounts.filter(account => account.nameKey === nameKey(name) || account.nameKey.replace(/(님|씨)$/, '') === key);
  if (exact.length === 1) return { accountId: exact[0].id, guessed: exact[0].nameKey !== nameKey(name), candidates: [] };
  const loose = key.length < 2 ? [] : accounts.filter(account => account.nameKey.includes(key) || (account.nameKey.length >= 2 && key.includes(account.nameKey)));
  if (loose.length === 1) return { accountId: loose[0].id, guessed: true, candidates: [] };
  return { accountId: '', guessed: false, candidates: loose.slice(0, 5).map(account => account.id) };
}
// Gemini 가 준 줄을 화면에 보일 줄로 정리한다. 확실한 줄만 미리 체크해 둔다.
function ocrRows(raw, accounts, today) {
  const rows = Array.isArray(raw?.rows) ? raw.rows.slice(0, OCR_ROW_LIMIT) : [];
  return rows.map((row, index) => {
    const name = textField(typeof row?.name === 'string' ? row.name : '', LIMITS.name, '이름');
    const kindKey = String(row?.kind || '').replace(/\s+/g, '');
    const type = OCR_KINDS[kindKey] || '';
    const amountText = textField(typeof row?.amountText === 'string' ? row.amountText : '', 30, '금액');
    let value = parseWon(amountText);
    if (value === null && isInt(row?.amount) && row.amount > 0) value = row.amount;
    if (value !== null && (value < 1 || value > MAX_AMOUNT)) value = null;
    const methodKey = OCR_METHODS[String(row?.method || '').replace(/\s+/g, '')] || '';
    const date = ocrDate(row?.date, today);
    const match = matchAccount(name, accounts);
    const unclear = row?.unclear === true;
    const unclearWhat = (Array.isArray(row?.unclearWhat) ? row.unclearWhat : []).filter(what => ['date', 'name', 'amount', 'kind', 'method'].includes(what));
    const notes = [];
    if (unclear) notes.push(...(unclearWhat.length ? unclearWhat.map(what => `unclear_${what}`) : ['unclear']));
    if (!date) notes.push('no_date');
    if (!name) notes.push('no_name');
    else if (!match.accountId) notes.push(match.candidates.length ? 'ambiguous' : 'new_name');
    if (!type) notes.push('no_kind');
    if (value === null) notes.push('no_amount');
    if (type && NEEDS_METHOD.has(type) && !methodKey) notes.push('no_method');
    return { index, date, name, accountId: match.accountId, guessed: match.guessed, candidates: match.candidates,
      type, amount: value, amountText, method: NEEDS_METHOD.has(type) ? methodKey : '', memo: textField(typeof row?.memo === 'string' ? row.memo : '', LIMITS.memo, '메모'),
      notes: [...new Set(notes)], checked: notes.length === 0 };
  });
}
function photoInput(input) {
  const mime = String(input?.mime || '');
  if (!PHOTO_TYPES.includes(mime)) throw error(400, '사진(JPG·PNG)만 읽을 수 있습니다.');
  const data = typeof input?.image === 'string' ? input.image.replace(/^data:[^,]*,/, '') : '';
  if (!data || !/^[A-Za-z0-9+/]+=*$/.test(data)) throw error(400, '사진을 다시 골라 주세요.');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw error(400, '사진을 다시 골라 주세요.');
  if (bytes.length > PHOTO_MAX_BYTES) throw error(400, '사진이 너무 큽니다. 다시 골라 주세요.');
  return { mime, bytes, base64: data };
}

module.exports = { TYPES, METHODS, NEEDS_METHOD, OVERFLOW, CANCEL_REASONS, MAX_AMOUNT, LOW_DEPOSIT, OLD_CREDIT_DAYS, PAST_DAYS, FUTURE_DAYS,
  HISTORY_LIMIT, LIMITS, PHOTO_MAX_BYTES, PHOTO_TYPES, OCR_DAILY_LIMIT, OCR_ROW_LIMIT,
  won, parseWon, amount, ledgerDate, monthSummary, nameKey, requireActor, accountInput, textField, entryInput, summarize, cleanSummary, guardBalances,
  planEntry, isSplit, editInput, cancelReason, effect, entryView, bookRows, accountView, listView, logView, historyView,
  ocrPrompt, ocrDate, matchAccount, ocrRows, photoInput };
