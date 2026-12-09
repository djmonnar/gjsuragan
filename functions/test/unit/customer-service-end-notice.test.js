'use strict';

// 월식 고객 화면(customer.html)의 서비스 종료 안내 팝업.
// 안내문은 원문 그대로여야 하고, [그만보기]만 localStorage 에 기록하며,
// 저장이 막힌 브라우저에서도 예외 없이 동작해야 한다.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '../../..');
const customerSource = fs.readFileSync(path.join(rootDir, 'customer.html'), 'utf8');

const ORIGINAL = [
  '안녕하세요. 궁중수라간입니다.',
  '그동안 저희 궁중수라간 월식 도시락을 믿고 이용해 주신 고객님들께 진심으로 감사드립니다.',
  '오랜 고민 끝에 반찬 구독 사업에 집중하고자 2026년 12월 31일을 마지막으로 월식 도시락 배달 서비스를 종료하게 되었습니다.',
  '꾸준히 이용해 주신 고객님들께 서비스 종료로 인해 불편을 드리게 되어 진심으로 죄송합니다.',
  '남은 기간 동안에도 마지막까지 변함없이 정성을 다해 식사를 준비하겠습니다.',
  '월식 도시락 서비스는 종료되지만, 별도로 운영 중인 가정용 반찬 구독 서비스는 지속적으로 운영될 예정입니다.',
  '반찬 구독에 관심 있으신 고객님께서는 아래 홈페이지를 참고해 주시면 감사하겠습니다.',
  '■ 반찬 구독 홈페이지\nhttps://gjsuragan.co.kr/',
  '그동안 궁중수라간과 함께해 주신 모든 고객님께 다시 한번 깊이 감사드리며, 보내주신 사랑과 성원을 잊지 않겠습니다.',
  '항상 건강하시고 행복하시길 바랍니다.',
  '궁중수라간 드림',
];

function noticeBlock() {
  const start = customerSource.indexOf('id="service-end-notice-modal"');
  assert.notEqual(start, -1, '서비스 종료 안내 팝업이 없습니다.');
  const end = customerSource.indexOf('</script>', start);
  return customerSource.slice(start, end);
}

test('안내문이 원문 그대로 문단별로 들어 있다', () => {
  const block = noticeBlock();
  const body = block.slice(block.indexOf('class="service-end-body"'), block.indexOf('class="service-end-actions"'));
  const paragraphs = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(m =>
    m[1].replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').trim());
  assert.deepEqual(paragraphs, ORIGINAL);
});

test('홈페이지 주소는 새 탭 링크이고 닫기·그만보기 버튼이 있다', () => {
  const block = noticeBlock();
  assert.match(block, /<a href="https:\/\/gjsuragan\.co\.kr\/" target="_blank" rel="noopener">https:\/\/gjsuragan\.co\.kr\/<\/a>/);
  assert.match(block, /onclick="closeServiceEndNotice\(\)">닫기<\/button>/);
  assert.match(block, /onclick="hideServiceEndNoticeForever\(\)">그만보기<\/button>/);
});

function runScript(storage) {
  const block = noticeBlock();
  const script = block.slice(block.indexOf('<script>') + '<script>'.length);
  const classes = new Set();
  const modal = { classList: { add: c => classes.add(c), remove: c => classes.delete(c) } };
  const context = {
    localStorage: storage,
    document: { getElementById: id => (id === 'service-end-notice-modal' ? modal : null) },
  };
  vm.createContext(context);
  vm.runInContext(script + '\n;this.close = closeServiceEndNotice; this.hide = hideServiceEndNoticeForever;', context);
  return { isOpen: () => classes.has('open'), close: context.close, hide: context.hide };
}

function memoryStorage() {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
}

test('닫기는 이번만 닫고, 그만보기 뒤에는 다시 열어도 뜨지 않는다', () => {
  const storage = memoryStorage();
  const first = runScript(storage);
  assert.equal(first.isOpen(), true);
  first.close();
  assert.equal(first.isOpen(), false);

  const second = runScript(storage);
  assert.equal(second.isOpen(), true, '닫기만 했으면 다음에 또 뜬다');
  second.hide();
  assert.equal(second.isOpen(), false);

  assert.equal(runScript(storage).isOpen(), false, '그만보기 뒤에는 안 뜬다');
});

test('저장소가 막혀도 예외 없이 뜨고 닫힌다', () => {
  const blocked = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
  };
  const page = runScript(blocked);
  assert.equal(page.isOpen(), true);
  assert.doesNotThrow(() => page.hide());
  assert.equal(page.isOpen(), false);
});
