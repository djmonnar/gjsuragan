'use strict';

// 로젠 고정 IP 통로. api 함수 설정(functions/index.js), 처음 한 번 옮기는 워크플로
// (scripts/logen-egress.py), 관리자 화면 「로젠 연결 확인」과 매뉴얼의 값이 서로 같은지 본다.
// 하나만 바꾸면 switch 가 다른 통로를 붙이거나, 확인 화면이 엉뚱한 IP 를 맞다고 한다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(rootDir, file), 'utf8');
const functionsSource = read('functions/index.js');
const egressScript = read('scripts/logen-egress.py');
const workflow = read('.github/workflows/logen-egress.yml');
const deployWorkflow = read('.github/workflows/deploy-functions.yml');
const logenSource = read('assets/js/logen.js');
const indexHtml = read('index.html');
const manualPart = read('src/index/parts/38-page-manual.html');
const egressDoc = read('docs/logen-egress.md');

function pyConst(name) {
  const match = egressScript.match(new RegExp(`^${name} = '([^']*)'$`, 'm'));
  assert.ok(match, `scripts/logen-egress.py 에 ${name} 이 없습니다`);
  return match[1];
}

const LOGEN_EGRESS_IP = functionsSource.match(/const LOGEN_EGRESS_IP = '([^']+)';/)?.[1];

test('api 함수는 커넥터 없이 Direct VPC 로 모든 트래픽을 내보낸다', () => {
  const { api } = require('../../index.js');
  const vpc = api.__endpoint.vpc;
  assert.deepEqual(vpc, {
    egressSettings: 'ALL_TRAFFIC',
    networkInterfaces: [{ network: 'default', subnetwork: 'default' }]
  });
  assert.equal('connector' in vpc, false);
  assert.doesNotMatch(functionsSource, /vpcConnector\s*:/, '커넥터와 Direct VPC 는 같이 쓸 수 없다');
});

test('옮기는 워크플로가 붙이는 통로가 함수 코드와 같다', () => {
  const { api } = require('../../index.js');
  const [iface] = api.__endpoint.vpc.networkInterfaces;
  assert.equal(pyConst('NETWORK'), iface.network);
  assert.equal(pyConst('SUBNETWORK'), iface.subnetwork);
  assert.equal(pyConst('DIRECT_VPC_EGRESS'), `VPC_EGRESS_${api.__endpoint.vpc.egressSettings}`);
  assert.equal(pyConst('PROJECT'), 'gjsuragan-60505');
  assert.equal(pyConst('REGION'), api.__endpoint.region[0]);
  assert.equal(pyConst('FUNCTION'), 'api');
});

test('로젠 등록 IP 는 함수·워크플로·매뉴얼·문서가 모두 같다', () => {
  assert.match(LOGEN_EGRESS_IP || '', /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(pyConst('LOGEN_EGRESS_IP'), LOGEN_EGRESS_IP);
  assert.ok(manualPart.includes(`고정 IP(${LOGEN_EGRESS_IP})`), '화면 안 매뉴얼의 IP 가 코드와 다릅니다');
  assert.ok(indexHtml.includes(`고정 IP(${LOGEN_EGRESS_IP})`), 'index.html 을 다시 빌드하세요');
  assert.ok(egressDoc.includes(LOGEN_EGRESS_IP));
});

test('switch 는 커넥터 칸과 Direct VPC 칸을 한 번에 고친다', () => {
  for (const field of ['vpcConnector', 'vpcConnectorEgressSettings', 'directVpcNetworkInterface', 'directVpcEgress']) {
    assert.ok(egressScript.includes(`'serviceConfig.${field}'`), `updateMask 에 ${field} 가 빠졌습니다`);
  }
  const switchBody = egressScript.slice(egressScript.indexOf('def switch('), egressScript.indexOf('def rollback('));
  assert.match(switchBody, /'vpcConnector': ''/);
  assert.match(switchBody, /nat_problem\(router\)/, 'NAT 가 서브넷을 고정 IP 로 내보내는지 먼저 본다');
  const deleteBody = egressScript.slice(egressScript.indexOf('def delete_connector('), egressScript.indexOf('ACTIONS = {'));
  assert.ok(deleteBody.indexOf('uses_old_connector') < deleteBody.indexOf("call('DELETE'"), '쓰는 함수가 있으면 지우지 않는다');
  assert.ok(deleteBody.indexOf('uses_target_direct_vpc') < deleteBody.indexOf("call('DELETE'"));
});

test('워크플로는 버튼으로 mode 를 고르고, 토큰을 가리고, 함수 배포와 겹치지 않는다', () => {
  for (const mode of ['status', 'switch', 'rollback', 'delete-connector']) {
    assert.match(workflow, new RegExp(`^\\s+- ${mode}$`, 'm'));
  }
  assert.match(workflow, /default: 'status'/);
  assert.match(workflow, /python3 scripts\/logen-egress\.py "\$MODE"/);
  assert.ok(workflow.indexOf('::add-mask::$GCP_ACCESS_TOKEN') < workflow.indexOf('python3 scripts/logen-egress.py'));
  const group = text => text.match(/concurrency:\s*\n\s*group: ([^\n]+)/)?.[1].trim();
  assert.equal(group(workflow), group(deployWorkflow));
});

test('「로젠 연결 확인」은 관리자 토큰 검사 뒤에 있고 로젠에 아무것도 보내지 않는다', () => {
  const routeAt = functionsSource.indexOf("pathname === '/api/logen/check'");
  const adminCheckAt = functionsSource.indexOf('await verifyAdminRequest(req)');
  assert.notEqual(routeAt, -1);
  assert.ok(adminCheckAt !== -1 && adminCheckAt < routeAt);
  const start = functionsSource.indexOf('async function handleLogenConnectionCheck(');
  const body = functionsSource.slice(start, functionsSource.indexOf('async function handleLogenHealth('));
  assert.match(body, /logenClient\.contractFares\(\)/);
  assert.doesNotMatch(body, /registerOrders|register-orders|inquirySlip/);
});

test('관리자 화면 택배 칸에 버튼이 있고 새 logen.js 를 싣는다', () => {
  assert.match(indexHtml, /onclick="checkLogenConnection\(\)"[^>]*>🔌 로젠 연결 확인</);
  assert.match(indexHtml, /assets\/js\/logen\.js\?v=20261203-direct-vpc/);
  assert.match(manualPart, /🔌 로젠 연결 확인/);
});

function loadLogenMessage() {
  const context = { window: {}, localStorage: { getItem: () => null }, console };
  vm.createContext(context);
  vm.runInContext(`${logenSource}\nthis.logenCheckMessage = logenCheckMessage;`, context);
  return context.logenCheckMessage;
}

test('확인 결과 문구: 정상, IP 다름, 로젠 거절, 빈 응답', () => {
  const message = loadLogenMessage();
  const ok = message({ egressIp: LOGEN_EGRESS_IP, expectedIp: LOGEN_EGRESS_IP, ipMatches: true, logenOk: true, env: 'production' });
  assert.match(ok, /^✅ 로젠 연결 정상/);
  assert.ok(ok.includes(LOGEN_EGRESS_IP));

  const wrongIp = message({ egressIp: '1.2.3.4', expectedIp: LOGEN_EGRESS_IP, ipMatches: false, logenOk: false, logenError: 'Logen HTTP 401' });
  assert.match(wrongIp, /^⚠/);
  assert.ok(wrongIp.includes('1.2.3.4') && wrongIp.includes(LOGEN_EGRESS_IP));
  assert.match(wrongIp, /Logen HTTP 401/);

  const refused = message({ egressIp: LOGEN_EGRESS_IP, expectedIp: LOGEN_EGRESS_IP, ipMatches: true, logenOk: false, sttsCd: 'FAIL', sttsMsg: '인증 실패' });
  assert.match(refused, /^⚠/);
  assert.match(refused, /FAIL 인증 실패/);

  for (const text of [ok, wrongIp, refused, message({}), message(null)]) {
    assert.doesNotMatch(text, /undefined|null|NaN/);
  }
  assert.match(message({}), /알 수 없음/);
});
