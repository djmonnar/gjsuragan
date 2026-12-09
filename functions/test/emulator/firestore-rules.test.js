'use strict';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} = require('@firebase/rules-unit-testing');
const {
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc
} = require('firebase/firestore');

const projectId = 'demo-gjsuragan-safety';
const rulesPath = path.resolve(__dirname, '../../../firestore.rules');
const productionRules = fs.readFileSync(rulesPath, 'utf8');
const testAdminEmail = 'admin@example.invalid';
const rules = productionRules.replace(
  /function adminEmails\(\)\s*\{\s*return \[[^\]]*\];\s*\}/,
  `function adminEmails() { return ['${testAdminEmail}']; }`
);
assert.notEqual(rules, productionRules, 'admin email rule must be replaceable in the isolated test rules');

function emulatorAddress() {
  const [host, port] = String(process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  return { host, port: Number(port) };
}

function validProfile() {
  return {
    businessName: '테스트 업체',
    email: 'owner@example.invalid',
    phone: '01000000000',
    deliveryPlace: '테스트 주소',
    deliveryPlaceDetail: '',
    mealTime: '11:30',
    defaultLunch: 2,
    defaultSalad: 0,
    sameDailyMeal: true,
    sameDailyMealExplicit: true,
    weekdayMeals: {
      mon: { lunch: 2, salad: 0 },
      tue: { lunch: 2, salad: 0 },
      wed: { lunch: 2, salad: 0 },
      thu: { lunch: 2, salad: 0 },
      fri: { lunch: 2, salad: 0 }
    },
    privacyConsent: true,
    privacyConsentAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

let env;
test.before(async () => {
  const address = emulatorAddress();
  env = await initializeTestEnvironment({
    projectId,
    firestore: { ...address, rules }
  });
});

test.after(async () => {
  await env.cleanup();
});

test.beforeEach(async () => {
  await env.clearFirestore();
});

test('unauthenticated user cannot create a user profile', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(setDoc(doc(db, 'users/test-owner'), validProfile()));
});

test('attendance wages are admin-only and all client writes and device secrets are denied', async () => {
  const publicDb = env.unauthenticatedContext().firestore();
  const customerDb = env.authenticatedContext('customer', { email: 'customer@example.invalid' }).firestore();
  const driverDb = env.authenticatedContext('driver', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  const adminDb = env.authenticatedContext('admin', { email: testAdminEmail }).firestore();
  await env.withSecurityRulesDisabled(async context => {
    for (const collection of ['staffEmployees', 'staffShifts', 'attendanceAudit', 'attendanceDevices', 'attendanceRequests', 'staffPrivate']) {
      await setDoc(doc(context.firestore(), `${collection}/test`), { hourlyRate: 12000 });
    }
  });
  for (const collection of ['staffEmployees', 'staffShifts', 'attendanceAudit']) {
    await assertSucceeds(getDoc(doc(adminDb, `${collection}/test`)));
    for (const client of [publicDb, customerDb, driverDb]) await assertFails(getDoc(doc(client, `${collection}/test`)));
  }
  for (const collection of ['staffEmployees', 'staffShifts', 'attendanceAudit', 'attendanceDevices', 'attendanceRequests', 'staffPrivate']) {
    for (const client of [publicDb, customerDb, driverDb, adminDb]) await assertFails(setDoc(doc(client, `${collection}/test`), { hourlyRate: 1 }));
  }
  for (const collection of ['attendanceDevices', 'attendanceRequests', 'staffPrivate']) {
    for (const client of [publicDb, customerDb, driverDb, adminDb]) await assertFails(getDoc(doc(client, `${collection}/test`)));
  }
});

test('signed-in owner can create a profile without price fields', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertSucceeds(setDoc(doc(db, 'users/test-owner'), validProfile()));
});

test('monthly boards and templates are admin-readable but writes and all share secrets are API-only', async () => {
  const clients=[env.unauthenticatedContext().firestore(),env.authenticatedContext('customer',{ email:'customer@example.invalid' }).firestore(),env.authenticatedContext('driver',{ firebase:{ sign_in_provider:'anonymous' } }).firestore(),env.authenticatedContext('admin',{ email:testAdminEmail }).firestore()];
  await env.withSecurityRulesDisabled(async context => {
    for (const collection of ['monthlyDeliveryBoards','monthlyDeliveryTemplates','monthlyDeliveryShares']) await setDoc(doc(context.firestore(),`${collection}/test`),{ token:'secret',revision:1 });
  });
  for (const collection of ['monthlyDeliveryBoards','monthlyDeliveryTemplates']) {
    await assertSucceeds(getDoc(doc(clients[3],`${collection}/test`)));
    for (const client of clients.slice(0,3)) await assertFails(getDoc(doc(client,`${collection}/test`)));
  }
  for (const client of clients) {
    await assertFails(getDoc(doc(client,'monthlyDeliveryShares/test')));
    for (const collection of ['monthlyDeliveryBoards','monthlyDeliveryTemplates','monthlyDeliveryShares']) await assertFails(setDoc(doc(client,`${collection}/test`),{ revision:2 }));
  }
});

// 예약장은 링크 열쇠를 아는 사람만 reservationBoardApi 로 연다. 손님 이름·번호가 있으니 브라우저 직접 접근은 관리자도 막는다.
test('reservation board data and its share key are API-only for every client', async () => {
  const clients=[env.unauthenticatedContext().firestore(),env.authenticatedContext('customer',{ email:'customer@example.invalid' }).firestore(),env.authenticatedContext('driver',{ firebase:{ sign_in_provider:'anonymous' } }).firestore(),env.authenticatedContext('admin',{ email:testAdminEmail }).firestore()];
  // 💰 장부(선수금·외상 금액, 종이 장부 사진)도 같다.
  const collections=['reservationBoardItems','reservationBoardNaverNotes','reservationBoardNotices','reservationBoardConfig',
    'reservationLedgerAccounts','reservationLedgerEntries','reservationLedgerLog','reservationLedgerPhotos','reservationLedgerConfig',
    // 아임웹 Open API 앱 토큰(docs/imweb-app.md)
    'imwebAppTokens','imwebAppConfig','imwebAppProducts'];
  await env.withSecurityRulesDisabled(async context => {
    for (const collection of collections) await setDoc(doc(context.firestore(),`${collection}/test`),{ name:'가상 손님',token:'secret',revision:1 });
  });
  for (const client of clients) for (const collection of collections) {
    await assertFails(getDoc(doc(client,`${collection}/test`)));
    await assertFails(setDoc(doc(client,`${collection}/test`),{ revision:2 }));
  }
});

// 홈페이지(아임웹) 식단표: 손님은 로그인 없이 current 하나만 읽고, 쓰기는 관리자의 「홈페이지에 반영」만.
test('public homepage menu is readable without login but only the admin can publish it', async () => {
  const published = () => ({ payloadJson:'{"version":1,"months":[]}', publishedAt:serverTimestamp(), monthCount:1, entryCount:20 });
  const anon = env.unauthenticatedContext().firestore();
  const customer = env.authenticatedContext('customer', { email:'customer@example.invalid' }).firestore();
  const driver = env.authenticatedContext('driver', { firebase:{ sign_in_provider:'anonymous' } }).firestore();
  const admin = env.authenticatedContext('admin', { email:testAdminEmail }).firestore();
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'publicMenus/current'), { payloadJson:'{}', monthCount:1, entryCount:1 });
    await setDoc(doc(context.firestore(), 'publicMenus/other'), { payloadJson:'{}' });
    await setDoc(doc(context.firestore(), 'editorStates/current'), { state:'{}' });
  });
  for (const client of [anon, customer, driver, admin]) await assertSucceeds(getDoc(doc(client, 'publicMenus/current')));
  for (const client of [anon, customer, driver]) {
    await assertFails(getDoc(doc(client, 'publicMenus/other')));
    await assertFails(getDoc(doc(client, 'editorStates/current')), '편집기 원본은 여전히 관리자만');
    await assertFails(setDoc(doc(client, 'publicMenus/current'), published()));
  }
  await assertSucceeds(setDoc(doc(admin, 'publicMenus/current'), published()));
  await assertFails(setDoc(doc(admin, 'publicMenus/other'), published()), 'current 말고는 만들지 않는다');
  await assertFails(setDoc(doc(admin, 'publicMenus/current'), { ...published(), publishedBy:testAdminEmail }), '공개 문서에 관리자 이메일 같은 것을 넣지 않는다');
  await assertFails(setDoc(doc(admin, 'publicMenus/current'), { ...published(), payloadJson:'' }));
  await assertFails(setDoc(doc(admin, 'publicMenus/current'), { ...published(), payloadJson:'x'.repeat(300001) }));
  await assertFails(setDoc(doc(admin, 'publicMenus/current'), { ...published(), entryCount:0 }), '빈 식단표로 덮지 않는다');
  await assertFails(setDoc(doc(admin, 'publicMenus/current'), { ...published(), publishedAt:'2026-12-02' }));
  await assertFails(deleteDoc(doc(admin, 'publicMenus/current')), '홈페이지 식단표를 통째로 지우지 않는다');
  // 편집기는 onSnapshot 으로 지켜본다(get 과 같은 규칙)
  const first = await new Promise((resolve, reject) => {
    const unsub = onSnapshot(doc(admin, 'publicMenus/current'), snap => { unsub(); resolve(snap); }, reject);
  });
  assert.equal(first.exists(), true);
});

// 원산지→노션 진행 상황: 관리자만 보고, 실패한 날을 다시 줄에 세우는 것만 된다.
test('origin jobs are admin-readable and only a failed day can be put back in line', async () => {
  const anon = env.unauthenticatedContext().firestore();
  const customer = env.authenticatedContext('customer', { email:'customer@example.invalid' }).firestore();
  const admin = env.authenticatedContext('admin', { email:testAdminEmail }).firestore();
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'originJobs/2026-12-07'), { status:'failed', attempts:3, error:'HTTP 503', notBefore:0 });
    await setDoc(doc(context.firestore(), 'originJobs/2026-12-08'), { status:'done', notionBlockId:'b' });
    await setDoc(doc(context.firestore(), 'originNotionLocks/worker'), { until:0 });
  });
  const retry = () => ({ status:'pending', notBefore:0, retryRequestedAt:serverTimestamp() });
  await assertSucceeds(getDoc(doc(admin, 'originJobs/2026-12-07')));
  for (const client of [anon, customer]) {
    await assertFails(getDoc(doc(client, 'originJobs/2026-12-07')));
    await assertFails(updateDoc(doc(client, 'originJobs/2026-12-07'), retry()));
  }
  await assertFails(updateDoc(doc(admin, 'originJobs/2026-12-08'), retry()), '끝난 날은 다시 보내기 없음');
  await assertFails(updateDoc(doc(admin, 'originJobs/2026-12-07'), { ...retry(), attempts:0 }), '다른 칸은 못 바꾼다');
  await assertFails(updateDoc(doc(admin, 'originJobs/2026-12-07'), { ...retry(), status:'done' }));
  await assertFails(setDoc(doc(admin, 'originJobs/2026-12-09'), { status:'pending' }), '줄 세우기는 서버만');
  await assertFails(getDoc(doc(admin, 'originNotionLocks/worker')));
  await env.withSecurityRulesDisabled(async context => { await setDoc(doc(context.firestore(), 'originNotionLocks/organize'), { remaining:2 }); });
  await assertSucceeds(getDoc(doc(admin, 'originNotionLocks/organize')), '관리자는 정리 상황을 본다');
  for (const client of [anon, customer]) await assertFails(getDoc(doc(client, 'originNotionLocks/organize')));
  await assertFails(setDoc(doc(admin, 'originNotionLocks/organize'), { remaining:0 }), '쓰기는 서버만');
  await assertSucceeds(updateDoc(doc(admin, 'originJobs/2026-12-07'), retry()));
});

test('owner cannot set price fields during profile creation', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertFails(setDoc(doc(db, 'users/test-owner'), {
    ...validProfile(),
    lunchPrice: 8000,
    saladPrice: 8000,
    priceLunch: 8000,
    priceSalad: 8000
  }));
});

test('owner cannot update price fields after signup', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertSucceeds(setDoc(doc(db, 'users/test-owner'), validProfile()));
  await assertFails(updateDoc(doc(db, 'users/test-owner'), {
    lunchPrice: 9000,
    saladPrice: 9000,
    priceLunch: 9000,
    priceSalad: 9000
  }));
});

test('owner cannot read or update another user profile', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'users/other-owner'), validProfile());
  });
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertFails(getDoc(doc(db, 'users/other-owner')));
  await assertFails(updateDoc(doc(db, 'users/other-owner'), { businessName: '변경 시도' }));
});

test('existing administrator claim can set customer prices', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'users/test-owner'), validProfile());
  });
  const adminDb = env.authenticatedContext('test-admin', { email: testAdminEmail }).firestore();
  await assertSucceeds(updateDoc(doc(adminDb, 'users/test-owner'), {
    lunchPrice: 8000,
    saladPrice: 8000,
    priceLunch: 8000,
    priceSalad: 8000
  }));
});

function validDailyOrder(overrides = {}) {
  return {
    uid: 'test-owner',
    targetDate: '2026-07-27',
    lunchCount: 2,
    saladCount: 0,
    cateringItems: [],
    note: '',
    selfHoliday: false,
    submittedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

test('owner can submit a daily order with allowed catering menu IDs and quantities', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertSucceeds(setDoc(doc(db, 'orders/2026-07-27/items/test-owner'), validDailyOrder({
    cateringItems: [
      { menuId: 'pork-set-9000', qty: 2 },
      { menuId: 'premium-vip-33900', qty: 1 }
    ]
  })));
});

test('owner can submit all catering menu IDs within the distinct-item limit', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  const menuIds = [
    'pork-set-9000',
    'chicken-set-9500',
    'chicken-tteokgalbi-13900',
    'kimchi-pork-tteokgalbi-14900',
    'soy-pork-chicken-15900',
    'grilled-pork-soy-pork-17900',
    'bulgogi-set-18900',
    'bulgogi-fish-19900',
    'eel-abalone-27900',
    'la-galbi-salmon-29900',
    'premium-vip-33900'
  ];
  await assertSucceeds(setDoc(doc(db, 'orders/2026-07-27/items/test-owner'), validDailyOrder({
    cateringItems: menuIds.map(menuId => ({ menuId, qty: 1 }))
  })));
});

test('owner cannot submit a daily order with an unknown catering menu', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertFails(setDoc(doc(db, 'orders/2026-07-27/items/test-owner'), validDailyOrder({
    cateringItems: [{ menuId: 'not-in-catalog', qty: 1 }]
  })));
});

test('owner cannot submit invalid catering quantities or catering while on holiday', async () => {
  const db = env.authenticatedContext('test-owner', { email: 'owner@example.invalid' }).firestore();
  await assertFails(setDoc(doc(db, 'orders/2026-07-27/items/test-owner'), validDailyOrder({
    cateringItems: [{ menuId: 'pork-set-9000', qty: 51 }]
  })));
  await assertFails(setDoc(doc(db, 'orders/2026-07-27/items/test-owner'), validDailyOrder({
    lunchCount: 0,
    saladCount: 0,
    cateringItems: [{ menuId: 'pork-set-9000', qty: 1 }],
    selfHoliday: true
  })));
});

// 배송지도는 기사님이 익명 로그인으로 쓴다. 규칙은 직배송 주문의 remain·deliveredDates·status 만 고치게 한다.
// 선택주문을 한 번에 끝내는 완료(잔여 2 → 0, 종료)와 그 취소가 이 규칙을 통과해야 지도에서도 같은 결과가 난다.
test('route-map driver finishes a direct one-time order of quantity 2 in one completion', async () => {
  const { runDeliveryTransaction } = require('../../../assets/js/delivery-transaction');
  const order = { name: '선택주문', orderType: 'once', status: 'active', remain: 2, total: 2, qty: 2, deliveredDates: [], onceDate: '2026-10-06' };
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'customers/direct-once'), { ...order, isDirect: true });
    await setDoc(doc(context.firestore(), 'customers/courier-once'), { ...order, isDirect: false });
  });
  const saved = async id => {
    let data;
    await env.withSecurityRulesDisabled(async context => { data = (await getDoc(doc(context.firestore(), `customers/${id}`))).data(); });
    return data;
  };
  const driverDb = env.authenticatedContext('driver', { firebase: { sign_in_provider: 'anonymous' } }).firestore();

  const completed = await assertSucceeds(runDeliveryTransaction(driverDb, 'direct-once', '2026-10-06', 'complete'));
  assert.equal(completed.changed, true);
  let now = await saved('direct-once');
  assert.equal(now.remain, 0);
  assert.equal(now.status, 'end');
  assert.deepEqual(now.deliveredDates, ['2026-10-06']);

  await assertSucceeds(runDeliveryTransaction(driverDb, 'direct-once', '2026-10-06', 'cancel'));
  now = await saved('direct-once');
  assert.equal(now.remain, 2);
  assert.equal(now.status, 'active');
  assert.deepEqual(now.deliveredDates, []);

  // 택배 주문은 기사 로그인으로 읽지도 고치지도 못한다. 지도에는 직배송만 뜬다.
  await assertFails(runDeliveryTransaction(driverDb, 'courier-once', '2026-10-06', 'complete'));
  assert.equal((await saved('courier-once')).remain, 2);
});
