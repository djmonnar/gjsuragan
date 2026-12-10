'use strict';

// 직원 예약장(reservations.html) 로컬 미리보기. Firestore Emulator 와 가상 네이버 예약만 쓴다.
// 운영 Firestore·오너비스타에는 연결하지 않는다.
//   firebase emulators:exec --only firestore --project demo-gjsuragan-board-preview "node scripts/preview-reservations.js"
// 또는 에뮬레이터를 따로 띄운 뒤 FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/preview-reservations.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { createReservationBoardService, createReservationBoardHandler } = require('../reservationBoard');
const { kstDate, addDays } = require('../reservationBoardModel');

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 first.');
const root = path.resolve(__dirname, '../..');
const port = Number(process.env.BOARD_PREVIEW_PORT || 8766);
const db = getFirestore(initializeApp({ projectId: 'demo-gjsuragan-board-preview' }, 'board-preview'));
const today = () => kstDate(Date.now());
const sample = date => {
  const offset = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86400000);
  const rows = {
    0: [{ id: 'nv-a', time: '12:00', name: '가상 네이버', itemName: '점심 룸', menuItems: [{ name: '한우 정식', count: 4 }], adults: 4, children: 0, status: 'confirmed', phone: '01000000000', coupons: ['네이버 리뷰 육사시미 증정 쿠폰'], request: '창가 자리 부탁드려요. 아이 생일이라 케이크 가져갑니다.\n유아 의자 1개 필요해요.' },
      { id: 'nv-b', time: '18:30', name: '가상 가족', itemName: '저녁 룸', menuItems: [{ name: '돼지갈비', count: 5 }], adults: 4, children: 1, status: 'requested' },
      { id: 'nv-c', time: '19:00', name: '가상 취소', itemName: '저녁 룸', menuItems: [], adults: 3, children: 0, status: 'cancelled' },
      // 태블릿·관리자 달력에서 넣은 오너비스타 직접 등록 예약(예약장에서 「예약 고치기 · 취소」로 고친다)
      { id: 'm_0123456789abcdef01234567', origin: 'manual', time: '18:00', name: '가상 태블릿', itemName: '돼지', menuItems: [{ name: '돼지', count: 6 }], adults: 6, children: 0, status: 'confirmed', seat: '1층룸', phone: '01000000001' }],
    3: [{ id: 'nv-d', time: '18:00', name: '가상 다음주', itemName: '저녁 룸', menuItems: [{ name: '소(명품)', count: 6 }], adults: 6, children: 0, status: 'cancelled' }],
  }[offset] || [];
  return rows.map(row => ({ origin: 'naver', seat: '', active: ['requested', 'confirmed', 'completed'].includes(row.status), ...row }));
};
const service = createReservationBoardService({ db, timestamp: () => FieldValue.serverTimestamp(), naver: {
  day: async date => ({ state: 'ready', date, storeName: '돌담명가', sourceUpdatedAt: Date.now() - 120000, syncFailed: false, menuOptions: ['한우 정식', '돼지갈비'], bookings: sample(date) }),
  calendar: async month => {
    const last = new Date(`${month}-01T00:00:00Z`); last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return { state: 'calendar', month, days: Array.from({ length: last.getUTCDate() }, (_, i) => {
      const date = `${month}-${String(i + 1).padStart(2, '0')}`, rows = sample(date).filter(row => row.active);
      return { date, activeCount: rows.length, headcount: rows.reduce((sum, row) => sum + row.adults + row.children, 0), verified: true };
    }) };
  },
  cancellations: async () => ({ state: 'ready', date: today(), bookings: [
    { id: 'nv-c', useDate: today(), time: '19:00', name: '가상 취소', itemName: '저녁 룸', menuItems: [], adults: 3, children: 0, seat: '', cancelledAt: new Date(Date.now() - 3600000).toISOString() },
    { id: 'nv-d', useDate: addDays(today(), 3), time: '18:00', name: '가상 다음주', itemName: '저녁 룸', menuItems: [{ name: '소(명품)', count: 6 }], adults: 6, children: 0, seat: '', cancelledAt: new Date(Date.now() - 600000).toISOString() }] }),
},
// 💰 장부 「종이 사진으로 넣기」: Gemini 대신 정해진 줄을 돌려준다(사진 내용과 상관없이).
readPhoto: async () => ({ rows: [
  { date: Number(today().slice(5, 7)) + '/' + Number(today().slice(8)), name: '한빛', kind: '사용', amountText: '150,000', amount: 150000, method: '', memo: '점심 12명', unclear: false },
  { date: Number(today().slice(5, 7)) + '/' + Number(today().slice(8)), name: '가온상사', kind: '입금', amountText: '50만', amount: 500000, method: '이체', memo: '', unclear: false },
  { date: '', name: '박사장님', kind: '외상받음', amountText: '45,000', amount: 45000, method: '현금', memo: '', unclear: true, unclearWhat: ['amount'] },
  { date: '', name: '이순자님', kind: '외상', amountText: '32,000', amount: 32000, method: '', memo: '', unclear: false },
] }) });
const handler = createReservationBoardHandler({ service, authorizeAdmin: async () => ({ email: 'local-preview@example.invalid' }) });

async function seed() {
  const { token } = await service.rotateShare({ email: 'local-preview@example.invalid' });
  const add = (n, item) => service.save({ token, item, requestId: `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`, by: '가상 직원' });
  await add(1, { date: today(), time: '12:30', name: '가상 단체', phone: '0000-1111', people: 34, menu: '차돌쌈밥', room: '2층', route: '전화', memo: '22명 6T(의원)\n12명 3T(직원)', staff: '가상 직원' });
  await add(2, { date: today(), time: '18:00', name: '가상 병원', phone: '0000 2222', people: 20, menu: '돼지+식사권', room: '7-9R', route: '전화' });
  await add(3, { date: today(), time: '19:30', name: '가상 취소 손님', people: 100, menu: '명품50진품50', route: '기타', status: 'cancelled', memo: '유아용의자1개 요청' });
  await add(4, { date: addDays(today(), 1), time: '17:40', name: '가상 회사', people: 35, menu: '소(명품)', room: '2층', route: '전화', memo: '육회서비스' });
  await add(5, { date: addDays(today(), 2), time: '18:00', name: '가상 모임', menu: '고기', route: '전화' });
  await service.saveNotice({ token, text: '단체 예약(20명 이상)은 2층으로 받아 주세요.', author: '사장', pinned: true, requestId: '33333333-3333-4333-8333-000000000001' });
  await service.saveNotice({ token, text: '12월 25일은 저녁 영업만 합니다.', author: '실장', requestId: '33333333-3333-4333-8333-000000000002' });
  await seedLedger(token);
  return token;
}

// 💰 장부 가상 업체(제안서 예시와 같은 금액).
async function seedLedger(token) {
  let n = 0;
  const rid = () => `44444444-4444-4444-8444-${String(++n).padStart(12, '0')}`;
  const by = '김실장', day = d => addDays(today(), d);
  const account = async (name, extra = {}) => (await service.ledgerAccountSave({ token, by, requestId: rid(), account: { name, ...extra } })).accountId;
  const write = (accountId, entry, who = by) => service.ledgerEntry({ token, by: who, requestId: rid(), accountId, entry: { memo: '', ...entry } });
  const gaon = await account('가온상사');
  await write(gaon, { type: 'deposit_in', amount: 1000000, method: 'transfer', date: day(-30) }, '사장님');
  await write(gaon, { type: 'deposit_use', amount: 180000, date: day(-4), memo: '저녁 회식 9명' });
  const hanbit = await account('한빛건설', { contact: '이부장', phone: '010-2345-6789' });
  await write(hanbit, { type: 'deposit_in', amount: 300000, method: 'card', date: day(-53) }, '사장님');
  await write(hanbit, { type: 'deposit_use', amount: 300000, date: day(-38), memo: '저녁 회식' });
  await write(hanbit, { type: 'deposit_in', amount: 500000, method: 'transfer', date: day(-17), memo: '송년회 예약금' }, '사장님');
  await write(hanbit, { type: 'deposit_use', amount: 150000, date: day(-9), memo: '점심 회식 12명' });
  const green = await account('푸른의원');
  await write(green, { type: 'deposit_in', amount: 200000, method: 'card', date: day(-20) });
  await write(green, { type: 'deposit_use', amount: 120000, date: day(-6) });
  const saesol = await account('새솔산악회');
  await write(saesol, { type: 'deposit_in', amount: 200000, method: 'cash', date: day(-25) });
  await write(saesol, { type: 'deposit_use', amount: 280000, overflow: 'credit', date: day(-7), memo: '산행 뒤풀이' });
  const donghae = await account('동해수산', { contact: '정과장', phone: '010-5678-1234' });
  await write(donghae, { type: 'credit_add', amount: 120000, date: day(-60), memo: '점심 8명' });
  await write(donghae, { type: 'credit_pay', amount: 120000, method: 'transfer', date: day(-46) }, '사장님');
  await write(donghae, { type: 'credit_add', amount: 300000, date: day(-27), memo: '저녁 회식 20명' });
  await write(donghae, { type: 'credit_pay', amount: 100000, method: 'cash', date: day(-11) }, '사장님');
  const park = await account('박사장님');
  await write(park, { type: 'credit_add', amount: 45000, date: day(-23) });
  const care = await account('한마음요양원');
  await write(care, { type: 'credit_add', amount: 156000, date: day(-5), memo: '어르신 생신 잔치 14명' });
  // 고친 기록과 취소한 기록(고친·취소 기록 화면용)
  const view = await service.ledgerAccount({ token, accountId: hanbit });
  const lunch = view.rows.deposit.find(row => row.amount === 150000);
  await service.ledgerEdit({ token, by: '최팀장', id: lunch.id, revision: lunch.revision, entry: { memo: '점심 회식 12명 (영수증 확인)' } });
  const dup = await write(green, { type: 'deposit_use', amount: 30000, date: day(0) });
  const dupView = await service.ledgerAccount({ token, accountId: green });
  const dupRow = dupView.rows.deposit.find(row => row.id === dup.ids[0]);
  await service.ledgerCancel({ token, by: '박주임', id: dupRow.id, revision: dupRow.revision, reason: '두 번 적음' });
}

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
seed().then(token => {
  http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname === '/api/reservationBoard') {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const shim = { statusCode: 200, set: (key, value) => res.setHeader(key, value), status(code) { this.statusCode = code; return this; },
          json(body) { res.writeHead(this.statusCode, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }, send(body) { res.writeHead(this.statusCode); res.end(body); } };
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch (_) { /* empty */ }
        handler({ method: req.method, headers: req.headers, body }, shim);
      });
      return;
    }
    const file = path.resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/reservations.html' : url.pathname)}`);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    let content = fs.readFileSync(file);
    if (file.endsWith('reservations.html')) content = Buffer.from(String(content).replace(/data-api="[^"]+"/, 'data-api="/api/reservationBoard"'));
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(content);
  }).listen(port, '127.0.0.1', () => console.log(`Reservation board preview: http://127.0.0.1:${port}/reservations.html#token=${token}`));
});
