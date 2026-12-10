'use strict';

// 예약장 → 오너비스타 「직접 등록」 예약. docs/reservation-board.md 「오너비스타로 넘기기·확정 알림톡」
//
// 직원이 예약장에서 직접 적은 예약(경로 전화·방문·기타)을 오너비스타에도 넣는다. 그래야 오너비스타 예약 통계에
// 전화 예약도 잡히고, 네이버 예약과 같은 「확정」 알림톡을 손님에게 보낼 수 있다(직원이 고른 경우만, 한 번).
// 고치기·취소·삭제는 오너비스타 예약도 따라 바꾼다. 알림톡은 다시 보내지 않는다(하늘땅과 같은 원칙).
//
// 예약장(Firestore)이 원본이다. 오너비스타가 안 되면 예약장 저장은 그대로 하고, 「오너비스타에 못 넣음」을 남겨
// 다음 저장 때 다시 넣는다. 같은 등록 번호(requestId)로 다시 불러도 오너비스타 예약은 하나다.
//
// 오너비스타 쪽 창구: jit-pro src/lib/integrations/naver-booking/attendance-board.ts (열쇠는 예약 조회와 같은
// OWNERVISTA_BOOKINGS_TOKEN).

const BASE = 'https://ownervista.co.kr/api/integrations/attendance/board-reservations';
// 오너비스타는 등록하면서 달력 합계를 다시 세고 알림톡까지 넣어 처음 부를 때 10초를 넘기기도 한다. 그 사이 끊으면
// 오너비스타에는 예약이 생기고 예약장은 번호를 못 받아, 같은 예약이 두 줄(하나는 「오너비스타」)로 보였다(2026-12-10).
const TIMEOUT_MS = 25000;
// 오너비스타 직접 등록 예약 번호
const BOOKING_ID = /^m_[0-9a-z]{16,32}$/;
// 오너비스타 칸 길이(예약장보다 짧은 칸은 잘라 보낸다)
const MAX = { name: 60, menu: 60, seat: 60, phone: 40 };
// 네이버 예약을 손으로 옮겨 적은 줄(경로 「네이버」)은 이미 오너비스타에 있다.
// 구글 시트에서 가져온 예약도 넘긴다(예약비서 챗봇이 오너비스타 예약을 보고 답한다, 2026-12-10). 지난 예약은 일괄 넣기에서 빼고 고칠 때만 넘어간다.
const SKIP_ROUTES = new Set(['네이버']);

function syncable(data) {
  return !SKIP_ROUTES.has(String(data?.route || '')) && typeof data?.date === 'string';
}

// 예약장 문서 번호 → 등록 번호(UUID). 같은 예약을 다시 넣어도 오너비스타가 하나로 묶는다.
// r_<32자>: 등록 때 쓴 UUID 그대로. s_<32자>(시트에서 가져온 줄): 그 글자로 UUID 모양을 만든다(버전 4·변형 자리만 맞춤, 늘 같은 값).
function requestIdOf(docId) {
  const hex = /^[rs]_([0-9a-f]{32})$/.exec(String(docId || ''))?.[1];
  if (!hex) return '';
  const chars = hex.split('');
  chars[12] = '4';
  chars[16] = '89ab'[parseInt(chars[16], 16) & 3];
  const h = chars.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function payload(data) {
  const cut = (value, max) => [...String(value || '')].slice(0, max).join('');
  const status = data.status === 'cancelled' ? 'cancelled' : data.status === 'changed' ? 'changed' : 'booked';
  return { name: cut(data.name, MAX.name).trim() || '이름 없음', date: data.date, time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(data.time || '') ? data.time : '',
    people: Number.isInteger(data.people) && data.people > 0 && data.people <= 999 ? data.people : 0,
    menu: cut(data.menu, MAX.menu).trim(), seat: cut(data.room, MAX.seat).trim(), phone: cut(data.phone, MAX.phone).trim(), status };
}

function createOwnerVistaBoard({ token, fetchImpl = fetch }) {
  async function call(method, path, body) {
    const secret = String(token() || '').trim();
    if (!secret) throw Object.assign(new Error('오너비스타 연결 열쇠가 없습니다.'), { status: 503 });
    let response;
    try {
      response = await fetchImpl(BASE + path, { method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Authorization: `Bearer ${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (_) {
      throw Object.assign(new Error('오너비스타에 연결하지 못했습니다.'), { status: 503 });
    }
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) throw Object.assign(new Error(String(data?.error || `오너비스타 응답 ${response.status}`).slice(0, 200)), { status: response.status });
    return data || {};
  }
  return {
    async create(docId, data, notify) {
      const requestId = requestIdOf(docId);
      if (!requestId) throw Object.assign(new Error('예약 번호를 읽지 못했습니다.'), { status: 400 });
      const result = await call('POST', '', { requestId, notify: notify === true, ...payload(data) });
      return { bookingId: String(result.bookingId || ''), alimtalk: result.alimtalk ? { sent: result.alimtalk.sent === true, message: String(result.alimtalk.message || '') } : null };
    },
    async update(bookingId, data) {
      await call('PATCH', `/${encodeURIComponent(bookingId)}`, payload(data));
    },
    async remove(bookingId) {
      try { await call('DELETE', `/${encodeURIComponent(bookingId)}`); } catch (err) {
        if (err.status !== 404) throw err; // 이미 없으면 지운 것과 같다
      }
    },
  };
}

module.exports = { BASE, MAX, TIMEOUT_MS, BOOKING_ID, SKIP_ROUTES, syncable, requestIdOf, payload, createOwnerVistaBoard };
