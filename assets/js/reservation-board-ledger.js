(function () {
  'use strict';
  // 돌담명가 예약장 「💰 장부」: 선수금·외상. reservation-board.js 가 ctx(서버 부르기·말·창 열기)를 넘겨 붙인다.
  // 남은 금액은 서버가 기록을 다시 더하고 빼서 낸다. 이 화면은 저장 전에 미리 보여 주기만 한다.
  // 서버 규칙: functions/reservationBoardLedgerModel.js. 동작을 바꾸면 예약장 HELP 의 「💰 장부」와 직원 매뉴얼도 고친다.
  const QUICK = { small: [10000, 50000, 100000], big: [100000, 500000, 1000000] };
  const NEEDS_METHOD = ['deposit_in', 'credit_pay'];
  const BOOK_KEY = 'rb-ledger-book';
  const KST = 9 * 3600000;

  // ── 한/영을 안 바꾸고 친 글자 → 한글 (두벌식) ──
  // 「gksqlcrjstjf」 → 「한빛건설」. 컴퓨터에서는 웹페이지가 한/영 상태를 바꿀 수 없어서, 영문으로 친 것을
  // 알아보고 칸 아래에 「혹시 「한빛건설」?」을 띄운다. 자동으로 바꾸지 않는다(LG·CJ 같은 영문 이름이 있다).
  const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
  const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  const KEYS = { r: 'ㄱ', R: 'ㄲ', s: 'ㄴ', e: 'ㄷ', E: 'ㄸ', f: 'ㄹ', a: 'ㅁ', q: 'ㅂ', Q: 'ㅃ', t: 'ㅅ', T: 'ㅆ', d: 'ㅇ', w: 'ㅈ', W: 'ㅉ',
    c: 'ㅊ', z: 'ㅋ', x: 'ㅌ', v: 'ㅍ', g: 'ㅎ', k: 'ㅏ', o: 'ㅐ', i: 'ㅑ', O: 'ㅒ', j: 'ㅓ', p: 'ㅔ', u: 'ㅕ', P: 'ㅖ', h: 'ㅗ', y: 'ㅛ',
    n: 'ㅜ', b: 'ㅠ', m: 'ㅡ', l: 'ㅣ' };
  const VOWEL_PAIRS = { ㅗㅏ: 'ㅘ', ㅗㅐ: 'ㅙ', ㅗㅣ: 'ㅚ', ㅜㅓ: 'ㅝ', ㅜㅔ: 'ㅞ', ㅜㅣ: 'ㅟ', ㅡㅣ: 'ㅢ' };
  const FINAL_PAIRS = { ㄱㅅ: 'ㄳ', ㄴㅈ: 'ㄵ', ㄴㅎ: 'ㄶ', ㄹㄱ: 'ㄺ', ㄹㅁ: 'ㄻ', ㄹㅂ: 'ㄼ', ㄹㅅ: 'ㄽ', ㄹㅌ: 'ㄾ', ㄹㅍ: 'ㄿ', ㄹㅎ: 'ㅀ', ㅂㅅ: 'ㅄ' };
  const SPLIT_FINAL = Object.fromEntries(Object.entries(FINAL_PAIRS).map(([pair, joined]) => [joined, [pair[0], pair[1]]]));
  function toHangul(text) {
    let out = '', cho = '', jung = '', jong = '';
    const flush = () => {
      if (cho && jung) out += String.fromCharCode(0xac00 + (CHO.indexOf(cho) * 21 + JUNG.indexOf(jung)) * 28 + JONG.indexOf(jong));
      else out += cho + jung + jong;
      cho = ''; jung = ''; jong = '';
    };
    for (const ch of String(text)) {
      const jamo = KEYS[ch] || KEYS[ch.toLowerCase()];
      if (!jamo) { flush(); out += ch; continue; }
      if (JUNG.includes(jamo)) {
        if (jong) {
          // 받침이 다음 글자의 첫소리로 넘어간다(「갃+ㅏ」 → 「각사」)
          const [keep, move] = SPLIT_FINAL[jong] || ['', jong];
          jong = keep; flush(); cho = move; jung = jamo;
        } else if (jung && VOWEL_PAIRS[jung + jamo]) jung = VOWEL_PAIRS[jung + jamo];
        else if (cho && !jung) jung = jamo;
        else { flush(); jung = jamo; }
      } else if (cho && jung && !jong && JONG.includes(jamo)) jong = jamo;
      else if (jong && FINAL_PAIRS[jong + jamo]) jong = FINAL_PAIRS[jong + jamo];
      else { flush(); cho = jamo; }
    }
    flush();
    return out;
  }
  // 영문으로 친 부분이 두 글자 넘는 한글 낱자 없이 바뀌면 그 한글을 권한다. 아니면 ''(LG → ㅣㅎ 같은 것은 권하지 않는다).
  function hangulSuggestion(value) {
    const text = String(value || '');
    const runs = text.match(/[A-Za-z]+/g);
    if (!runs) return '';
    let syllables = 0;
    for (const run of runs) {
      const converted = toHangul(run);
      if (/[ㄱ-ㅣ]/.test(converted)) return '';
      syllables += converted.length;
    }
    if (syllables < 2) return '';
    return text.replace(/[A-Za-z]+/g, run => toHangul(run));
  }

  // 업체 이름·담당자·메모 칸은 lang="ko" 로 한국어 칸이라고 알린다. 안드로이드 크롬은 이 값을 자판에 넘겨서
  // 자판이 따르면 한글로 시작한다(아이폰 자판은 따르지 않는다. 마지막에 쓴 언어로 열린다).
  function create(ctx) {
    const { t, esc } = ctx;
    const LS = { book: ctx.store.get(BOOK_KEY) === 'credit' ? 'credit' : 'deposit', screen: 'list', list: null, today: '', error: '',
      query: '', showDone: false,
      // 목록 정렬(장부마다 따로, 이 휴대폰에 기억): base(선수금 최근 순 · 외상 오래된 순) · amount-desc · amount-asc · name
      sort: { deposit: ctx.store.get('rb-ledger-sort-deposit') || 'base', credit: ctx.store.get('rb-ledger-sort-credit') || 'base' }, accountId: '', account: null, log: null, logFilter: 'all', photo: null, busy: false, lastLoaded: 0,
      // 📅 장부 내역(달력 창): 보는 달, 받은 내역, 달력/목록, 고른 날짜, 목록 거르기
      month: { month: '', data: null, mode: 'cal', day: '', filter: 'all', loading: false, error: '' } };

    // ── 말 ──
    const TYPE = () => ({ deposit_in: t('입금'), deposit_use: t('사용'), credit_add: t('외상'), credit_pay: t('외상 받음') });
    const METHOD = () => ({ card: t('카드'), cash: t('현금'), transfer: t('이체'), other: t('기타') });
    const OVERFLOW = () => ({ ...METHOD(), credit: t('외상') });
    const REASONS = () => [t('잘못 적음'), t('두 번 적음'), t('손님이 취소'), t('기타')];
    const FIELD = () => ({ date: t('날짜'), amount: t('금액'), method: t('받은 방법'), memo: t('메모'), name: t('업체 이름'), contact: t('업체 담당자'), phone: t('연락처') });
    const NOTE = () => ({
      unclear_amount: t('금액 글씨가 흐려요. 맞는지 봐 주세요.'), unclear_name: t('이름 글씨가 흐려요. 맞는지 봐 주세요.'),
      unclear_date: t('날짜 글씨가 흐려요. 맞는지 봐 주세요.'), unclear_kind: t('사용인지 입금인지 글씨가 흐려요.'),
      unclear_method: t('받은 방법 글씨가 흐려요.'), unclear: t('글씨가 흐린 곳이 있어요. 맞는지 봐 주세요.'),
      no_date: t('날짜를 못 읽었어요.'), no_name: t('이름을 못 읽었어요.'), new_name: t('장부에 없는 이름이에요. 넣으면 새로 등록돼요.'),
      ambiguous: t('비슷한 업체가 여럿이에요. 골라 주세요.'), no_kind: t('사용·입금·외상 중 무엇인지 골라 주세요.'),
      no_amount: t('금액을 못 읽었어요.'), no_method: t('받은 방법을 골라 주세요.'),
      over: t('남은 선수금보다 많아요. 모자란 돈을 어떻게 했는지 골라 주세요.'), credit_first: t('외상이 남은 업체예요. 외상부터 받을지 골라 주세요.'),
    });

    // ── 숫자·날짜 ──
    const int = value => (Number.isSafeInteger(value) ? value : 0);
    const num = value => `${int(value) < 0 ? '−' : ''}${String(Math.abs(int(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    const won = value => t('{n}원', { n: num(value) });
    const digits = value => { const text = String(value || '').replace(/\D/g, '').replace(/^0+/, '').slice(0, 9); return text ? Number(text) : 0; };
    const addDays = (date, n) => { const v = new Date(`${date}T00:00:00Z`); v.setUTCDate(v.getUTCDate() + n); return v.toISOString().slice(0, 10); };
    const daysSince = date => Math.round((Date.parse(`${LS.today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
    const wd = date => ctx.wdName(new Date(`${date}T00:00:00Z`).getUTCDay());
    const short = date => (!date ? '' : ctx.isVi() ? `${wd(date)} ${Number(date.slice(8))}/${Number(date.slice(5, 7))}` : `${Number(date.slice(5, 7))}/${Number(date.slice(8))}(${wd(date)})`);
    const kstDay = iso => (iso ? new Date(Date.parse(iso) + KST).toISOString().slice(0, 10) : '');
    const kstTime = iso => (iso ? new Date(Date.parse(iso) + KST).toISOString().slice(11, 16) : '');
    const nameKey = name => String(name || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
    const today = () => LS.today || new Date(Date.now() + KST).toISOString().slice(0, 10);

    const accounts = () => LS.list?.accounts || [];
    const findAccount = id => accounts().find(row => row.id === id) || (LS.account?.account?.id === id ? LS.account.account : null);
    const summaryOf = id => (LS.account?.account?.id === id ? LS.account.account.summary : findAccount(id)?.summary) || { deposit: 0, credit: 0 };
    const limits = () => LS.list?.limits || { oldCreditDays: 21, ocrDailyLimit: 60, futureDays: 7 };

    // ── 불러오기 ──
    async function call(action, body, options) {
      try { return await ctx.api(action, body, options); } catch (err) { if (err.status === 403) ctx.fatal(err.message); throw err; }
    }
    async function load() {
      ctx.setLoading(true);
      try {
        const [list] = await Promise.all([call('ledgerList', {}),
          LS.screen === 'account' && LS.accountId ? loadAccount(LS.accountId, false) : null,
          LS.screen === 'log' ? loadLog(false) : null]);
        LS.list = list; LS.today = list.today; LS.error = ''; LS.lastLoaded = Date.now();
      } catch (err) {
        LS.error = err.message;
      } finally {
        ctx.setLoading(false); ctx.rerender();
      }
    }
    async function loadAccount(id, draw = true) {
      const result = await call('ledgerAccount', { accountId: id });
      LS.account = result; LS.today = result.today || LS.today;
      if (draw) ctx.rerender();
      return result;
    }
    async function loadLog(draw = true) {
      LS.log = (await call('ledgerLog', {})).logs;
      if (draw) ctx.rerender();
    }
    function go(screen, extra = {}) {
      Object.assign(LS, { screen, ...extra });
      ctx.rerender();
      window.scrollTo({ top: 0 });
    }

    // ── 목록 ──
    function books() {
      const totals = LS.list?.totals || { deposit: 0, depositCount: 0, credit: 0, creditCount: 0 };
      const button = (book, label, amount, sub) => `<button type="button" class="lg-book lg-book-${book}${LS.book === book ? ' is-on' : ''}" data-lg="book" data-book="${book}" aria-pressed="${LS.book === book}">
        <small>${label}</small><b>${esc(won(amount))}</b><span>${sub}</span></button>`;
      const m = LS.list?.thisMonth;
      const monthCard = m ? `<button type="button" class="lg-month" data-lg="month">
          <span class="lg-month-ic" aria-hidden="true">📅</span><span class="lg-month-text"><b>${esc(t('{m}월 장부 내역', { m: Number(m.month.slice(5)) }))}</b>
          <small>${t('받은 돈')} <em class="is-in">${esc(won(m.received))}</em> · ${t('쓴 돈')} <em class="is-use">${esc(won(m.used))}</em></small></span><span class="lg-month-go" aria-hidden="true">›</span></button>` : '';
      return `<div class="lg-books">${button('deposit', t('선수금'), totals.deposit, esc(t('남은 돈 · {n}곳', { n: totals.depositCount })))}${button('credit', t('외상'), totals.credit, esc(t('받을 돈 · {n}곳', { n: totals.creditCount })))}</div>
        ${monthCard}<div class="lg-tools"><button type="button" data-lg="photo">${t('📷 종이 사진으로 넣기')}</button><button type="button" data-lg="log">${t('🕘 고친·취소 기록')}</button></div>`;
    }
    function badge(text, kind) { return `<span class="lg-badge lg-badge-${kind}">${esc(text)}</span>`; }
    function depositRow(a) {
      const s = a.summary;
      const tag = s.hasDeposit && s.deposit === 0 ? badge(t('다 씀'), 'zero') : '';
      const last = s.lastDepositDate ? t('최근 {date} {what}', { date: short(s.lastDepositDate), what: TYPE()[s.lastDepositType] || '' }) : t('선수금 없음');
      return `<button type="button" class="lg-row${s.deposit > 0 ? '' : ' is-zero'}" data-lg="open" data-id="${esc(a.id)}">
        <span class="lg-row-main"><strong>${esc(a.name)}</strong>${tag}<small>${esc(last)}</small></span>
        <span class="lg-row-bal"><small>${t('남은 돈')}</small><b>${esc(won(s.deposit))}</b></span></button>`;
    }
    function creditRow(a) {
      const s = a.summary;
      if (s.credit <= 0) {
        return `<button type="button" class="lg-row is-zero" data-lg="open" data-id="${esc(a.id)}"><span class="lg-row-main"><strong>${esc(a.name)}</strong>${badge(t('다 받음'), 'zero')}<small>${esc(s.lastCreditDate ? t('최근 {date} {what}', { date: short(s.lastCreditDate), what: TYPE()[s.lastCreditType] || '' }) : '')}</small></span>
          <span class="lg-row-bal"><small>${t('받을 돈')}</small><b>${esc(won(0))}</b></span></button>`;
      }
      const days = s.creditSince ? daysSince(s.creditSince) : 0;
      const old = days >= limits().oldCreditDays ? badge(t('{n}주 넘음', { n: Math.floor(limits().oldCreditDays / 7) }), 'old') : '';
      const since = s.creditSince ? (s.creditSinceOverflow ? t('{date}부터 · 선수금 넘친 돈', { date: short(s.creditSince) }) : t('{date}부터 · {n}일 지남', { date: short(s.creditSince), n: Math.max(days, 0) })) : '';
      return `<button type="button" class="lg-row lg-row-owe" data-lg="open" data-id="${esc(a.id)}"><span class="lg-row-main"><strong>${esc(a.name)}</strong>${old}<small>${esc(since)}</small></span>
        <span class="lg-row-bal"><small>${t('받을 돈')}</small><b>${esc(won(s.credit))}</b></span></button>`;
    }
    function listView() {
      if (!LS.list) return `${LS.error ? `<p class="rb-error" role="alert">${esc(LS.error)}</p>` : ''}<div class="rb-empty">${t('장부를 불러오는 중…')}</div>`;
      const q = nameKey(LS.query);
      const match = a => !q || nameKey(a.name).includes(q);
      const sort = LS.sort[LS.book], key = LS.book === 'credit' ? 'credit' : 'deposit';
      const byName = (a, b) => a.name.localeCompare(b.name, 'ko');
      // 금액순·이름순을 고르면 그 순서만 따른다. 같은 금액이면 이름순.
      const pick = base => (sort === 'amount-desc' ? (a, b) => b.summary[key] - a.summary[key] || byName(a, b)
        : sort === 'amount-asc' ? (a, b) => a.summary[key] - b.summary[key] || byName(a, b) : sort === 'name' ? byName : base);
      const sortBar = `<div class="lg-sortbar" role="group" aria-label="${esc(t('정렬'))}">${[['base', LS.book === 'credit' ? t('오래된 순') : t('최근 순')],
        ['amount', sort === 'amount-asc' ? t('금액 적은 순 ↑') : t('금액 많은 순 ↓')], ['name', t('이름순')]]
        .map(([value, label]) => `<button type="button" data-lg="sort" data-s="${value}" aria-pressed="${value === 'amount' ? sort.startsWith('amount') : sort === value}">${label}</button>`).join('')}</div>`;
      let body;
      if (LS.book === 'deposit') {
        const rank = a => (a.summary.deposit > 0 ? 0 : a.summary.hasDeposit ? 1 : 2);
        const rows = accounts().filter(match).sort(pick((a, b) => rank(a) - rank(b) || (b.summary.lastDepositDate || '').localeCompare(a.summary.lastDepositDate || '') || byName(a, b)));
        // 선수금을 한 번도 받지 않은 업체(외상만 있는 손님 등)는 찾을 때 말고는 접어 둔다.
        const shown = q ? rows : rows.filter(a => rank(a) < 2), none = q ? [] : rows.filter(a => rank(a) === 2);
        body = `${shown.length ? shown.map(depositRow).join('') : `<div class="rb-empty">${q ? t('찾는 업체가 없습니다.') : t('아직 적은 업체가 없습니다.<br>아래 ＋ 새 업체 등록으로 시작하세요.')}</div>`}
          ${none.length ? `<button type="button" class="lg-more" data-lg="show-done" aria-expanded="${LS.showDone}">${esc(LS.showDone ? t('선수금 없는 업체 접기') : t('선수금 없는 업체 보기 ({n}곳) ›', { n: none.length }))}</button>${LS.showDone ? none.map(depositRow).join('') : ''}` : ''}`;
      } else {
        const open = accounts().filter(a => a.summary.credit > 0 && match(a)).sort(pick((a, b) => (a.summary.creditSince || '9').localeCompare(b.summary.creditSince || '9') || byName(a, b)));
        const done = accounts().filter(a => a.summary.hasCredit && a.summary.credit <= 0 && match(a)).sort(sort === 'name' ? byName : (a, b) => (b.summary.lastCreditDate || '').localeCompare(a.summary.lastCreditDate || ''));
        body = `${open.length ? open.map(creditRow).join('') : `<div class="rb-empty">${q ? t('찾는 업체가 없습니다.') : t('받을 외상이 없습니다.')}</div>`}
          ${done.length ? `<button type="button" class="lg-more" data-lg="show-done" aria-expanded="${LS.showDone}">${esc(LS.showDone ? t('다 받은 외상 접기') : t('다 받은 외상 보기 ({n}곳) ›', { n: done.length }))}</button>${LS.showDone ? done.map(creditRow).join('') : ''}` : ''}`;
      }
      return `${LS.error ? `<p class="rb-error" role="alert">${esc(LS.error)}</p>` : ''}${books()}
        <label class="lg-search"><span aria-hidden="true">🔍</span><input type="search" data-lg-search value="${esc(LS.query)}" placeholder="${esc(t('업체 이름으로 찾기'))}" autocomplete="off" enterkeyhint="search"></label>
        <div data-lg-results style="display:contents">${sortBar}${body}</div>
        <button type="button" class="rb-fab lg-fab${LS.book === 'credit' ? ' is-owe' : ''}" data-lg="${LS.book === 'credit' ? 'new-credit' : 'new-account'}">${LS.book === 'credit' ? t('＋ 외상 적기') : t('＋ 새 업체 등록')}</button>`;
    }

    // ── 업체 화면 ──
    function rowNote(row) {
      if (row.type === 'deposit_use' && row.overPaid) return t('그날 {bill} 중 {over}은 {method}로 받음', { bill: won(row.billAmount), over: won(row.overPaid.amount), method: METHOD()[row.overPaid.method] });
      if (row.type === 'deposit_use' && row.billAmount > row.amount) return t('그날 {bill} 중 모자란 {over}은 외상으로', { bill: won(row.billAmount), over: won(row.billAmount - row.amount) });
      if (row.type === 'credit_add' && row.origin === 'overflow') return t('선수금 넘친 돈 · 그날 {bill}', { bill: won(row.billAmount) });
      if (row.origin === 'deposit_first' && row.type === 'credit_pay') return t('입금 {bill} 중 외상부터 받음', { bill: won(row.billAmount) });
      if (row.origin === 'deposit_first' && row.type === 'deposit_in') return t('입금 {bill} 중 외상을 받고 남은 돈', { bill: won(row.billAmount) });
      return '';
    }
    function entryRow(row) {
      const plus = row.type === 'deposit_in' || row.type === 'credit_pay';
      const credit = row.book === 'credit';
      const amount = credit ? num(row.amount) : `${plus ? '+' : '−'}${num(row.amount)}`;
      const tags = [row.method ? `<span class="lg-tag lg-tag-in">${esc(METHOD()[row.method])}</span>` : '',
        credit && row.type === 'credit_add' ? `<span class="lg-tag lg-tag-owe">${t('외상')}</span>` : '',
        row.edited && !row.cancelled ? `<span class="lg-tag lg-tag-edit">${t('수정됨')}</span>` : '',
        row.source === 'photo' ? `<span class="lg-tag lg-tag-photo">${t('📷 사진')}</span>` : '',
        row.cancelled ? `<span class="lg-tag lg-tag-off">${t('취소됨')}</span>` : ''].join('');
      const who = row.cancelled ? t('취소 · {by}', { by: row.cancelledBy }) : row.createdBy;
      const note = rowNote(row);
      return `<button type="button" class="lg-entry ${plus ? 'is-in' : 'is-out'}${credit ? ' is-credit' : ''}${row.cancelled ? ' is-off' : ''}" data-lg="entry" data-id="${esc(row.id)}">
        <span class="lg-entry-d">${esc(`${Number(row.date.slice(5, 7))}/${Number(row.date.slice(8))}`)}<small>${esc(wd(row.date))}</small></span>
        <span class="lg-entry-what"><span class="lg-entry-type">${esc(TYPE()[row.type])}${tags}</span><small>${esc([row.memo, who].filter(Boolean).join(' · '))}</small>${note ? `<small class="lg-entry-note">${esc(note)}</small>` : ''}</span>
        <span class="lg-entry-amt"><b>${esc(amount)}</b><small>${esc(t('남음 {n}', { n: num(row.after) }))}</small></span></button>`;
    }
    function accountView() {
      const data = LS.account;
      const back = `<button type="button" class="lg-back" data-lg="back">‹ ${esc(t('장부'))} · ${LS.book === 'credit' ? t('외상') : t('선수금')}</button>`;
      if (!data || data.account.id !== LS.accountId) return `${back}<div class="rb-empty">${t('업체 장부를 불러오는 중…')}</div>`;
      const a = data.account, s = a.summary, credit = LS.book === 'credit';
      const tel = String(a.phone || '').replace(/[^\d+]/g, '');
      const info = [a.contact ? t('업체 담당 {name}', { name: a.contact }) : '', a.phone].filter(Boolean).map(text => `<span>${esc(text)}</span>`);
      const card = credit
        ? `<div class="lg-balance is-owe"><small>${t('남은 외상 (받을 돈)')}</small><b>${esc(won(s.credit))}</b><div><span>${t('외상')} <em>${esc(won(s.creditAdd))}</em></span><span>${t('받은 돈')} <em>${esc(won(s.creditPay))}</em></span></div></div>
          <div class="lg-two"><button type="button" class="lg-big is-pay" data-lg="pay"${s.credit > 0 ? '' : ' disabled'}>${t('외상 받기')}<small>${t('돈을 받았어요')}</small></button><button type="button" class="lg-big is-add" data-lg="credit">${t('＋ 외상 적기')}<small>${t('오늘 못 받았어요')}</small></button></div>`
        : `<div class="lg-balance"><small>${t('남은 선수금')}</small><b>${esc(won(s.deposit))}</b><div><span>${t('받은 돈')} <em>${esc(won(s.depositIn))}</em></span><span>${t('쓴 돈')} <em>${esc(won(s.depositUse))}</em></span></div></div>
          <div class="lg-two"><button type="button" class="lg-big is-use" data-lg="use">${t('－ 사용 기록')}<small>${t('방문해서 썼어요')}</small></button><button type="button" class="lg-big is-dep" data-lg="deposit">${t('＋ 입금')}<small>${t('선수금을 받았어요')}</small></button></div>`;
      // 다른 쪽 장부로 가는 길은 늘 둔다(외상만 있던 업체가 선수금을 처음 넣을 때도).
      const other = credit ? (s.hasDeposit ? t('선수금 {n} 보기 ›', { n: won(s.deposit) }) : t('선수금 보기 ›')) : (s.credit > 0 ? t('외상 {n}도 있습니다 ›', { n: won(s.credit) }) : t('외상 보기 ›'));
      const rows = data.rows[credit ? 'credit' : 'deposit'] || [];
      return `${back}<div class="lg-head"><div><h2>${esc(a.name)}</h2>${info.length ? `<p>${info.join(' · ')}</p>` : ''}</div>
          <div class="lg-head-acts">${tel ? `<a class="rb-call" href="tel:${esc(tel)}" aria-label="${esc(t('{name}에게 전화', { name: a.name }))}">☎</a>` : ''}<button type="button" class="lg-mini" data-lg="edit-account">${t('✎ 업체 정보')}</button></div></div>
        ${card}${other ? `<button type="button" class="lg-other" data-lg="switch-book">${esc(other)}</button>` : ''}
        <h3 class="lg-h3">${t('기록 (최근 순)')}</h3>
        ${rows.length ? rows.map(entryRow).join('') : `<div class="rb-empty">${credit ? t('외상 기록이 없습니다.') : t('선수금 기록이 없습니다.')}</div>`}`;
    }

    // ── 고친·취소 기록 ──
    function changeText(change) {
      const value = (field, v) => (field === 'amount' ? won(Number(v)) : field === 'method' ? METHOD()[v] || '—' : field === 'date' ? short(String(v)) : String(v ?? '') || '—');
      return t('{field} {from} → {to}', { field: FIELD()[change.field] || change.field, from: value(change.field, change.from), to: value(change.field, change.to) });
    }
    function balanceText(before, after) {
      const parts = [];
      if (before.deposit !== after.deposit) parts.push(t('남은 선수금 {from} → {to}', { from: num(before.deposit), to: num(after.deposit) }));
      if (before.credit !== after.credit) parts.push(t('남은 외상 {from} → {to}', { from: num(before.credit), to: num(after.credit) }));
      return parts.join(' · ');
    }
    function logView() {
      const back = `<button type="button" class="lg-back" data-lg="back">‹ ${t('장부')}</button><h2 class="lg-title">${t('고친·취소 기록')}</h2><p class="lg-sub">${t('누가 언제 무엇을 바꿨는지 모두 남아요. 지울 수 없어요.')}</p>`;
      if (!LS.log) return `${back}<div class="rb-empty">${t('기록을 불러오는 중…')}</div>`;
      const filters = [['all', t('전체')], ['cancel', t('취소')], ['edit', t('고침')], ['account', t('업체 정보')]];
      // 새 업체 등록은 「업체 정보」에서만 보인다(전체가 등록으로 덮이지 않게).
      const keep = row => (LS.logFilter === 'all' && row.kind !== 'account_new') || (LS.logFilter === 'cancel' ? ['cancel', 'restore'].includes(row.kind) : LS.logFilter === 'account' ? ['account', 'account_new'].includes(row.kind) : row.kind === LS.logFilter);
      const kinds = { cancel: [t('취소'), 'cancel'], restore: [t('되살림'), 'back'], edit: [t('고침'), 'edit'], account: [t('업체 정보'), 'info'], account_new: [t('새 업체'), 'info'] };
      const rows = LS.log.filter(keep);
      let day = '';
      const html = rows.map(row => {
        const d = kstDay(row.at);
        const head = d !== day ? `<h3 class="lg-day">${esc(d === LS.today ? t('오늘 {date}', { date: short(d) }) : short(d))}</h3>` : '';
        day = d;
        const [label, cls] = kinds[row.kind] || [row.kind, 'info'];
        const what = row.entryType ? `${esc(row.accountName)} · ${esc(short(row.entryDate))} ${esc(TYPE()[row.entryType])} ${row.kind === 'cancel' ? `<s>${esc(won(row.amount))}</s>` : esc(won(row.amount))}${row.groupCount > 1 ? ` <small>${esc(t('(함께 적힌 기록 {n}개)', { n: row.groupCount }))}</small>` : ''}` : esc(row.accountName);
        const lines = [row.changes.map(changeText).join(' · '), row.reason ? t('이유: {reason}', { reason: row.reason }) : '', balanceText(row.before, row.after)].filter(Boolean);
        return `${head}<div class="lg-log"><div class="lg-log-t"><b>${esc(`${kstTime(row.at)} ${row.by}`)}</b><span class="lg-k lg-k-${cls}">${esc(label)}</span></div>
          <p>${what}</p>${lines.length ? `<small>${esc(lines.join(' · '))}</small>` : ''}
          ${row.kind === 'cancel' && row.entryCancelled ? `<button type="button" class="lg-mini" data-lg="log-open" data-account="${esc(row.accountId)}" data-entry="${esc(row.entryId)}">${t('되살리기 ›')}</button>` : row.accountId && row.kind !== 'cancel' ? `<button type="button" class="lg-mini" data-lg="log-open" data-account="${esc(row.accountId)}" data-entry="">${t('업체 장부 보기 ›')}</button>` : ''}</div>`;
      }).join('');
      return `${back}<div class="rb-chips lg-chips">${filters.map(([key, label]) => `<button type="button" data-lg="log-filter" data-f="${key}" aria-pressed="${LS.logFilter === key}">${label}</button>`).join('')}</div>
        ${html || `<div class="rb-empty">${t('아직 고치거나 취소한 기록이 없습니다.')}</div>`}`;
    }

    // ── 종이 사진으로 넣기 ──
    function rowNeeds(row) {
      const notes = [];
      if (!row.date) notes.push('no_date');
      if (!row.accountId && !row.name) notes.push('no_name');
      if (!row.type) notes.push('no_kind');
      if (!row.amount) notes.push('no_amount');
      if (NEEDS_METHOD.includes(row.type) && !row.method) notes.push('no_method');
      return notes;
    }
    function photoRow(row, i) {
      const account = row.accountId ? findAccount(row.accountId) : null;
      const name = account ? account.name : row.name;
      const notes = row.done ? [] : [...new Set([...row.notes, ...rowNeeds(row)])];
      const ready = !rowNeeds(row).length;
      const mid = [TYPE()[row.type] || t('무엇인지 모름'), row.method ? METHOD()[row.method] : '', row.overflow ? t('모자란 돈 {how}', { how: OVERFLOW()[row.overflow] }) : '',
        row.payCreditFirst === true ? t('외상부터 받기') : row.payCreditFirst === false ? t('선수금으로 넣기') : '', row.memo].filter(Boolean).join(' · ');
      const paperName = row.name && account && nameKey(row.name) !== nameKey(account.name) ? `<small>${esc(t('종이: {text}', { text: row.name }))}</small>` : '';
      const paperAmount = row.amountText && row.amount && digits(row.amountText) !== row.amount ? `<small>${esc(t('종이: {text}', { text: row.amountText }))}</small>` : '';
      return `<div class="lg-read${row.done ? ' is-done' : notes.length || row.error ? ' is-warn' : ''}">
        <button type="button" class="lg-ck${row.checked ? ' is-on' : ''}" data-lg="row-check" data-i="${i}" aria-pressed="${row.checked}" aria-label="${esc(t('이 줄 넣기'))}"${row.done || !ready ? ' disabled' : ''}>${row.done ? '✓' : row.checked ? '✓' : ''}</button>
        <div class="lg-read-main"><b>${esc(row.date ? short(row.date) : t('날짜?'))} ${esc(name || t('이름?'))}</b>${paperName}<span>${esc(mid)}</span></div>
        <div class="lg-read-amt">${row.amount ? esc(won(row.amount)) : '?'}${paperAmount}</div>
        ${row.done ? `<p class="lg-read-note is-ok">${t('장부에 넣었어요')}</p>` : notes.length || row.error ? `<p class="lg-read-note">${esc([row.error, ...notes.map(code => NOTE()[code] || '')].filter(Boolean).join(' '))}<button type="button" data-lg="row-edit" data-i="${i}">${t('고치기')}</button></p>` : `<p class="lg-read-note is-plain"><button type="button" data-lg="row-edit" data-i="${i}">${t('고치기')}</button></p>`}
      </div>`;
    }
    function photoView() {
      const p = LS.photo || { stage: 'pick' };
      const back = `<button type="button" class="lg-back" data-lg="back">‹ ${t('장부')}</button><h2 class="lg-title">${t('종이 사진으로 넣기')}</h2>`;
      const pick = `<label class="lg-pick"><input type="file" accept="image/*" data-lg-file>${p.stage === 'review' ? t('📷 다시 찍기') : t('📷 사진 찍기 · 고르기')}</label>`;
      if (p.stage === 'reading') return `${back}<div class="lg-reading" role="status"><span class="lg-spin" aria-hidden="true"></span>${t('사진 속 글씨를 읽는 중입니다…<br>30초쯤 걸릴 수 있어요.')}</div>`;
      if (p.stage !== 'review') {
        return `${back}<p class="lg-sub">${t('종이에 적은 장부를 찍으면 날짜·업체·금액을 읽어 칸을 채웁니다. 맞는 줄만 체크해서 넣어요.')}</p>
          ${p.error ? `<p class="rb-error" role="alert">${esc(p.error)}</p>` : ''}${pick}
          <ul class="lg-tips"><li>${t('장부 한 쪽이 화면에 꽉 차게, 밝은 곳에서 찍어 주세요.')}</li><li>${t('손글씨는 다 맞게 읽지 못합니다. 흐린 글씨나 장부에 없는 이름은 노란색으로 표시하고 체크를 빼 둡니다.')}</li>
          <li>${esc(t('하루에 {n}번까지 읽을 수 있습니다.', { n: limits().ocrDailyLimit }))}</li></ul>`;
      }
      const count = p.rows.filter(row => row.checked && !row.done).length;
      return `${back}<p class="lg-sub">${t('맞는 줄만 체크해서 넣어요. 틀린 곳은 고치기를 눌러 고쳐요.')}</p>
        <div class="lg-photo"><img src="${esc(p.preview)}" alt="${esc(t('읽은 사진'))}"><div><b>${esc(t('{n}줄을 읽었어요', { n: p.rows.length }))}</b>${pick}</div></div>
        ${p.rows.length ? p.rows.map(photoRow).join('') : `<div class="rb-empty">${t('돈이 오간 줄을 찾지 못했습니다. 다시 찍거나 손으로 적어 주세요.')}</div>`}
        ${p.rows.some(row => !row.done) ? `<button type="button" class="lg-save-rows" data-lg="rows-save"${count && !LS.busy ? '' : ' disabled'}>${LS.busy ? t('넣는 중…') : esc(t('체크한 {n}줄 장부에 넣기', { n: count }))}</button>` : `<button type="button" class="lg-save-rows" data-lg="back">${t('장부로 돌아가기')}</button>`}
        <p class="lg-foot">${t('넣은 기록에는 이 사진이 같이 붙어 남아요')}</p>`;
    }
    // 긴 변 1600px JPEG 로 줄인다(서버 한 장 900KB 아래).
    async function shrink(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = url; });
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        let quality = 0.85, data = canvas.toDataURL('image/jpeg', quality);
        while (data.length * 0.75 > 850 * 1024 && quality > 0.4) { quality -= 0.1; data = canvas.toDataURL('image/jpeg', quality); }
        return data;
      } finally { URL.revokeObjectURL(url); }
    }
    async function readPhoto(file) {
      if (!ctx.ensureName()) return;
      LS.photo = { stage: 'reading' }; ctx.rerender();
      try {
        const preview = await shrink(file);
        if (!LS.list) LS.list = await call('ledgerList', {});
        const result = await call('ledgerPhotoRead', { requestId: ctx.uuid(), image: preview, mime: 'image/jpeg', by: ctx.me() }, { timeoutMs: 120000 });
        LS.photo = { stage: 'review', preview, photoId: result.photoId,
          rows: result.rows.map(row => ({ ...row, requestId: ctx.uuid(), done: false, error: '', overflow: '', payCreditFirst: undefined })) };
      } catch (err) {
        LS.photo = { stage: 'pick', error: err.message || t('사진을 읽지 못했습니다.') };
      }
      ctx.rerender();
    }
    // 체크한 줄을 하나씩 저장한다. 실패한 줄은 이유와 함께 남기고 나머지는 계속한다.
    async function saveRows() {
      const p = LS.photo;
      if (!p || LS.busy || !ctx.ensureName()) return;
      LS.busy = true; ctx.rerender();
      const summaries = new Map(accounts().map(a => [a.id, { ...a.summary }]));
      let saved = 0;
      for (const row of p.rows.filter(r => r.checked && !r.done)) {
        row.error = '';
        const s = row.accountId ? summaries.get(row.accountId) || { deposit: 0, credit: 0 } : { deposit: 0, credit: 0 };
        if (row.type === 'deposit_use' && row.amount > s.deposit && !row.overflow) { row.notes = [...new Set([...row.notes, 'over'])]; row.checked = false; continue; }
        if (row.type === 'deposit_in' && s.credit > 0 && typeof row.payCreditFirst !== 'boolean') { row.notes = [...new Set([...row.notes, 'credit_first'])]; row.checked = false; continue; }
        const entry = { type: row.type, date: row.date, amount: row.amount, method: row.method || '', memo: row.memo || '',
          ...(row.overflow ? { overflow: row.overflow } : {}), ...(typeof row.payCreditFirst === 'boolean' ? { payCreditFirst: row.payCreditFirst } : {}) };
        try {
          const result = await call('ledgerEntry', { requestId: row.requestId, photoId: p.photoId, by: ctx.me(), entry,
            ...(row.accountId ? { accountId: row.accountId } : { newAccount: { name: row.name } }) });
          // 처음 보는 이름으로 새로 등록됐으면, 같은 이름의 다음 줄도 그 업체로 넣는다.
          if (!row.accountId) p.rows.forEach(other => { if (!other.accountId && nameKey(other.name) === nameKey(row.name)) other.accountId = result.accountId; });
          if (result.summary) summaries.set(result.accountId, result.summary);
          row.done = true; row.checked = false; row.notes = []; saved += 1;
        } catch (err) {
          row.error = err.message;
          if (err.status === 403) break;
        }
      }
      LS.busy = false;
      if (saved) ctx.toast(t('{n}줄을 장부에 넣었습니다', { n: saved }));
      try { LS.list = await call('ledgerList', {}); } catch (_) { /* 목록은 다음에 */ }
      ctx.rerender();
    }

    function view() {
      if (LS.screen === 'account') return `<div class="lg">${accountView()}</div>`;
      if (LS.screen === 'log') return `<div class="lg">${logView()}</div>`;
      if (LS.screen === 'photo') return `<div class="lg">${photoView()}</div>`;
      return `<div class="lg">${listView()}</div>`;
    }

    // ── 창(아래에서 올라오는) ──
    const head = (title, sub = '') => `<div class="rb-sheet-head"><div><h2 id="rb-sheet-title" tabindex="-1">${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button type="button" class="rb-icon" data-close aria-label="${t('닫기')}">✕</button></div>`;
    const who = label => `<p class="lg-who"><span>${label}</span><b>👤 ${ctx.me() ? esc(ctx.me()) : t('이름을 먼저 적어 주세요')}</b></p>`;
    const radios = (name, pairs, current, cls = '') => pairs.map(([value, label]) => `<label${cls ? ` class="${cls}"` : ''}><input type="radio" name="${name}" value="${esc(value)}"${current === value ? ' checked' : ''}><span>${label}</span></label>`).join('');
    function whenBlock(legend, date = '') {
      const t0 = today(), y = addDays(t0, -1);
      const mode = !date || date === t0 ? 'today' : date === y ? 'yesterday' : 'other';
      return `<fieldset class="rb-seg lg-when"><legend>${legend}</legend>${radios('when', [['today', esc(t('오늘 {date}', { date: `${Number(t0.slice(5, 7))}/${Number(t0.slice(8))}` }))], ['yesterday', t('어제')], ['other', t('📅 다른 날')]], mode)}</fieldset>
        <label class="rb-field lg-other-date"${mode === 'other' ? '' : ' hidden'}><span>${t('날짜')}</span><input type="date" name="otherDate" value="${esc(date || t0)}" max="${addDays(t0, limits().futureDays)}"></label>`;
    }
    function moneyBlock(label, quick, extra = '') {
      return `<div class="rb-field"><span>${label}</span><div class="lg-money"><input name="amount" inputmode="numeric" autocomplete="off" placeholder="0" aria-label="${esc(label)}"><span>${t('원')}</span></div>
        <div class="lg-quick${extra ? ' has-all' : ''}">${extra}${quick.map(n => `<button type="button" data-lg="add" data-n="${n}">${esc(t('+{n}만', { n: n / 10000 }))}</button>`).join('')}<button type="button" data-lg="clear">${t('지우기')}</button></div></div>`;
    }
    const methodBlock = (legend, current = '') => `<fieldset class="rb-seg lg-method"><legend>${legend}</legend>${radios('method', Object.entries(METHOD()), current)}</fieldset>`;
    function entrySheet(sheet) {
      const type = sheet.entryType;
      const account = sheet.accountId ? findAccount(sheet.accountId) : null;
      const s = sheet.accountId ? summaryOf(sheet.accountId) : { deposit: 0, credit: 0 };
      const name = account?.name || '';
      const titles = { deposit_use: t('사용 기록 · {name}', { name }), deposit_in: t('선수금 입금 · {name}', { name }), credit_add: account ? t('외상 적기 · {name}', { name }) : t('외상 적기'), credit_pay: t('외상 받기 · {name}', { name }) };
      const subs = { deposit_use: t('지금 남은 선수금 {n}', { n: won(s.deposit) }), deposit_in: t('지금 남은 선수금 {n}', { n: won(s.deposit) }),
        credit_add: account ? t('지금 남은 외상 {n}', { n: won(s.credit) }) : t('먹고 나중에 내기로 한 돈'), credit_pay: t('지금 남은 외상 {n}', { n: won(s.credit) }) };
      const saves = { deposit_use: [t('사용 기록 저장'), ''], deposit_in: [t('입금 저장'), ' is-green'], credit_add: [t('외상 저장'), ' is-red'], credit_pay: [t('받은 돈 저장'), ' is-green'] };
      const picker = !account ? `<label class="rb-field"><span>${t('누구 외상인가요?')}</span><input name="who" lang="ko" list="lg-names" autocomplete="off" maxlength="40" placeholder="${esc(t('업체·손님 이름'))}" autofocus></label>
        <datalist id="lg-names">${accounts().map(a => `<option value="${esc(a.name)}"></option>`).join('')}</datalist><p class="lg-hint" data-lg-whohint></p>` : '';
      const first = type === 'deposit_in' && s.credit > 0 ? `<fieldset class="rb-seg lg-first"><legend>${esc(t('외상 {n}이 남아 있습니다. 이 돈으로 외상부터 받을까요?', { n: won(s.credit) }))}</legend>${radios('payFirst', [['yes', t('외상부터 받기')], ['no', t('선수금으로 넣기')]], '')}</fieldset>` : '';
      const over = type === 'deposit_use' ? `<div class="lg-over" hidden><p class="lg-calc is-warn" data-lg-overmsg></p><fieldset class="rb-seg lg-overflow"><legend data-lg-overlegend></legend>${radios('overflow', Object.entries(OVERFLOW()), '', '')}</fieldset></div>` : '';
      const label = { deposit_use: t('오늘 나온 금액'), deposit_in: t('받은 금액'), credit_add: t('외상 금액'), credit_pay: t('받은 금액') }[type];
      const all = type === 'credit_pay' ? `<button type="button" class="is-all" data-lg="all" data-n="${int(s.credit)}">${t('남은 외상 전부')}</button>` : '';
      return `${head(esc(titles[type]), esc(subs[type]))}
        <form class="rb-form lg-form" data-form="lg-entry" data-type="${type}" novalidate>
          ${picker}${type === 'credit_add' && (!account || !account.phone) ? `<label class="rb-field"><span>${t('연락처')} <small class="lg-opt">${t('(없어도 돼요)')}</small></span><input name="phone" maxlength="40" inputmode="tel" autocomplete="off" placeholder="010-0000-0000"></label>` : ''}
          ${whenBlock(type === 'deposit_use' || type === 'credit_add' ? t('언제 오셨나요?') : t('언제 받았나요?'))}
          ${moneyBlock(label, type === 'deposit_in' ? QUICK.big : QUICK.small, all)}
          ${first}${NEEDS_METHOD.includes(type) ? methodBlock(t('어떻게 받았나요?')) : ''}${over}
          <div class="lg-calc" data-lg-calc role="status"></div>
          <label class="rb-field"><span>${t('메모')} <small class="lg-opt">${t('(없어도 돼요)')}</small></span><input name="memo" lang="ko" maxlength="200" autocomplete="off" placeholder="${esc(type === 'deposit_use' || type === 'credit_add' ? t('예: 점심 회식 12명') : t('예: 송년회 예약금'))}"></label>
          ${who(t('적는 사람'))}<p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" data-close>${t('닫기')}</button><button type="submit" class="rb-primary${saves[type][1]}">${saves[type][0]}</button></div>
        </form>`;
    }
    function accountSheet(sheet) {
      const a = sheet.account;
      return `${head(a ? t('업체 정보 고치기') : t('새 업체 등록'), a ? '' : t('이름만 적어도 돼요. 선수금도 외상도 이 이름으로 적어요.'))}
        <form class="rb-form lg-form" data-form="lg-account" novalidate>
          <label class="rb-field"><span>${t('업체 이름')} <b>*</b></span><input name="name" lang="ko" value="${esc(a?.name || '')}" maxlength="40" autocomplete="off" required${a ? '' : ' autofocus'} placeholder="${esc(t('예: 한빛건설, 박사장님'))}"></label>
          <label class="rb-field"><span>${t('업체 담당자')} <small class="lg-opt">${t('(없어도 돼요)')}</small></span><input name="contact" lang="ko" value="${esc(a?.contact || '')}" maxlength="20" autocomplete="off" placeholder="${esc(t('예: 이부장'))}"></label>
          <label class="rb-field"><span>${t('연락처')} <small class="lg-opt">${t('(없어도 돼요)')}</small></span><input name="phone" value="${esc(a?.phone || '')}" maxlength="40" inputmode="tel" autocomplete="off" placeholder="010-0000-0000"></label>
          ${a ? '' : `<label class="lg-toggle"><input type="checkbox" name="withDeposit"><span>${t('지금 받은 선수금도 같이 적기')}</span></label>
            <div class="lg-first-deposit" hidden>${moneyBlock(t('받은 금액'), QUICK.big)}${methodBlock(t('어떻게 받았나요?'))}</div>`}
          ${who(a ? t('고치는 사람') : t('적는 사람'))}<p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" data-close>${t('닫기')}</button><button type="submit" class="rb-primary">${a ? t('저장') : t('업체 등록')}</button></div>
        </form>`;
    }
    function historyLines(entry) {
      const kinds = { create: t('처음 적음'), edit: t('고침'), cancel: t('취소함'), restore: t('되살림') };
      return entry.history.slice().reverse().map(item => {
        const detail = item.kind === 'create' ? won(item.amount) : item.kind === 'edit' ? item.changes.map(changeText).join(' · ') : item.reason ? t('이유: {reason}', { reason: item.reason }) : '';
        return `<div><b>${esc(`${short(kstDay(item.at))} ${kstTime(item.at)} · ${item.by}`)}</b> ${esc(kinds[item.kind] || item.kind)}${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
      }).join('');
    }
    function editSheet(sheet) {
      const entry = sheet.entry;
      const account = LS.account?.account;
      const head1 = head(esc(t('{what} 고치기', { what: TYPE()[entry.type] })), esc(`${account?.name || ''} · ${short(entry.date)}`));
      const note = rowNote(entry);
      const photo = entry.photoId ? `<button type="button" class="lg-mini" data-lg="photo-view" data-photo="${esc(entry.photoId)}">${t('📷 넣은 사진 보기')}</button>` : '';
      if (entry.cancelled) {
        return `${head1}<p class="lg-calc is-off">${esc(t('취소된 기록입니다 · {by}', { by: entry.cancelledBy }))}${entry.cancelReason ? ` · ${esc(t('이유: {reason}', { reason: entry.cancelReason }))}` : ''}</p>
          <div class="lg-recap"><b>${esc(TYPE()[entry.type])} ${esc(won(entry.amount))}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>
          <p class="lg-label">${t('이 기록을 바꾼 사람')}</p><div class="lg-hist">${historyLines(entry)}</div>${photo}
          <form class="rb-form" data-form="lg-restore">${who(t('되살리는 사람'))}<p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" data-close>${t('닫기')}</button><button type="submit" class="rb-primary">${t('되살리기')}</button></div></form>`;
      }
      return `${head1}
        <form class="rb-form lg-form" data-form="lg-edit" data-type="${entry.type}" novalidate>
          ${entry.split ? `<p class="lg-calc is-warn">${t('함께 나뉘어 적힌 기록이라 금액·날짜는 고칠 수 없습니다. 틀렸으면 이 기록을 취소하고 다시 적어 주세요.')}</p>${note ? `<p class="lg-hint">${esc(note)}</p>` : ''}`
            : `<label class="rb-field"><span>${t('날짜')}</span><input type="date" name="date" value="${esc(entry.date)}" max="${addDays(today(), limits().futureDays)}"></label>
            <div class="rb-field"><span>${t('금액')}</span><div class="lg-money"><input name="amount" inputmode="numeric" autocomplete="off" value="${esc(num(entry.amount))}" aria-label="${t('금액')}"><span>${t('원')}</span></div></div>`}
          ${NEEDS_METHOD.includes(entry.type) ? methodBlock(t('어떻게 받았나요?'), entry.method) : ''}
          <label class="rb-field"><span>${t('메모')}</span><input name="memo" lang="ko" value="${esc(entry.memo)}" maxlength="200" autocomplete="off"></label>
          <p class="lg-label">${t('이 기록을 바꾼 사람')}</p><div class="lg-hist">${historyLines(entry)}</div>${photo}
          ${who(t('고치는 사람'))}<p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" class="rb-danger" data-lg="cancel-ask">${t('이 기록 취소하기')}</button><button type="submit" class="rb-primary">${t('고친 내용 저장')}</button></div>
        </form>`;
    }
    function groupOf(entry) {
      const rows = [...(LS.account?.rows?.deposit || []), ...(LS.account?.rows?.credit || [])];
      return rows.filter(row => row.groupId === entry.groupId && !row.cancelled);
    }
    function cancelSheet(sheet) {
      const entry = sheet.entry;
      const group = groupOf(entry);
      const s = LS.account?.account?.summary || { deposit: 0, credit: 0 };
      const after = { ...s };
      for (const row of group) {
        const sign = row.type === 'deposit_in' || row.type === 'credit_add' ? -1 : 1;
        after[row.book] = int(after[row.book]) + sign * row.amount;
      }
      const others = group.filter(row => row.id !== entry.id).map(row => `${TYPE()[row.type]} ${won(row.amount)}`);
      const negative = after.deposit < 0 || after.credit < 0;
      return `${head(t('이 기록을 취소할까요?'), t('지우지 않고 줄을 그어 남겨요'))}
        <div class="lg-recap"><b>${esc(`${LS.account?.account?.name || ''} · ${short(entry.date)} ${TYPE()[entry.type]}`)}</b><div class="lg-recap-amt">${esc(won(entry.amount))}</div><small>${esc(t('{when} {by}이(가) 적음', { when: `${short(kstDay(entry.createdAt))} ${kstTime(entry.createdAt)}`, by: entry.createdBy }))}</small></div>
        ${others.length ? `<p class="lg-calc is-warn">${esc(t('함께 적힌 기록도 같이 취소됩니다: {list}', { list: others.join(', ') }))}</p>` : ''}
        <form class="rb-form" data-form="lg-cancel">
          <fieldset class="rb-seg lg-reasons"><legend>${t('왜 취소하나요?')} <small class="lg-opt">${t('(안 골라도 돼요)')}</small></legend>${radios('reason', REASONS().map(r => [r, esc(r)]), '')}</fieldset>
          <p class="lg-calc ${negative ? 'is-warn' : 'is-ok'}"><span class="lg-after">${esc(balanceText(s, after) || t('남은 금액은 그대로입니다'))}</span>${negative ? esc(t('이대로는 0원 아래로 내려가 취소할 수 없습니다. 이 업체의 다른 기록을 먼저 확인해 주세요.')) : ''}</p>
          ${who(t('취소하는 사람'))}<p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" data-lg="cancel-back">${t('그대로 두기')}</button><button type="submit" class="rb-primary is-red"${negative ? ' disabled' : ''}>${t('취소하기')}</button></div>
        </form>`;
    }
    function rowSheet(sheet) {
      const row = LS.photo.rows[sheet.index];
      const account = row.accountId ? findAccount(row.accountId) : null;
      const s = account ? account.summary : { deposit: 0, credit: 0 };
      const candidates = (row.candidates || []).map(findAccount).filter(Boolean);
      return `${head(t('읽은 줄 고치기'), row.name || row.amountText ? esc(t('종이: {text}', { text: [row.name, row.amountText].filter(Boolean).join(' ') })) : '')}
        <form class="rb-form lg-form" data-form="lg-row" data-i="${sheet.index}" novalidate>
          <label class="rb-field"><span>${t('날짜')}</span><input type="date" name="date" value="${esc(row.date)}" max="${addDays(today(), limits().futureDays)}"></label>
          <label class="rb-field"><span>${t('업체·손님 이름')}</span><input name="who" lang="ko" list="lg-names" value="${esc(account ? account.name : row.name)}" autocomplete="off" maxlength="40"></label>
          <datalist id="lg-names">${accounts().map(a => `<option value="${esc(a.name)}"></option>`).join('')}</datalist>
          ${candidates.length ? `<div class="rb-chips">${candidates.map(a => `<button type="button" data-lg="pick-name" data-name="${esc(a.name)}">${esc(a.name)}</button>`).join('')}</div>` : ''}
          <p class="lg-hint" data-lg-whohint></p>
          <fieldset class="rb-seg lg-kind"><legend>${t('무엇인가요?')}</legend>${radios('type', Object.entries(TYPE()), row.type)}</fieldset>
          <div class="rb-field"><span>${t('금액')}</span><div class="lg-money"><input name="amount" inputmode="numeric" autocomplete="off" value="${row.amount ? esc(num(row.amount)) : ''}" aria-label="${t('금액')}"><span>${t('원')}</span></div></div>
          ${methodBlock(t('어떻게 받았나요? (입금·외상 받음)'), row.method)}
          ${row.type === 'deposit_use' && account && row.amount > s.deposit ? `<fieldset class="rb-seg lg-overflow"><legend>${esc(t('모자란 {n}은 어떻게 했나요?', { n: won(row.amount - s.deposit) }))}</legend>${radios('overflow', Object.entries(OVERFLOW()), row.overflow)}</fieldset>` : ''}
          ${row.type === 'deposit_in' && s.credit > 0 ? `<fieldset class="rb-seg lg-first"><legend>${esc(t('외상 {n}이 남아 있습니다. 이 돈으로 외상부터 받을까요?', { n: won(s.credit) }))}</legend>${radios('payFirst', [['yes', t('외상부터 받기')], ['no', t('선수금으로 넣기')]], row.payCreditFirst === true ? 'yes' : row.payCreditFirst === false ? 'no' : '')}</fieldset>` : ''}
          <label class="rb-field"><span>${t('메모')}</span><input name="memo" lang="ko" value="${esc(row.memo)}" maxlength="200" autocomplete="off"></label>
          <p class="rb-form-error" role="alert"></p>
          <div class="rb-actions lg-acts"><button type="button" data-lg="row-drop" data-i="${sheet.index}">${t('이 줄 빼기')}</button><button type="submit" class="rb-primary">${t('맞아요')}</button></div>
        </form>`;
    }
    // ── 📅 장부 내역(달력 창) ──
    const shiftMonth = (month, n) => { const v = new Date(`${month}-01T00:00:00Z`); v.setUTCMonth(v.getUTCMonth() + n); return v.toISOString().slice(0, 7); };
    const monthDays = month => { const v = new Date(`${month}-01T00:00:00Z`); v.setUTCMonth(v.getUTCMonth() + 1, 0); return v.getUTCDate(); };
    // 달력 칸의 작은 금액: 150,000 → 15만, 1,000,000 → 100만 (베트남어는 150k)
    function compact(value) {
      const n = int(value);
      if (ctx.isVi()) return `${num(Math.round(n / 1000))}k`;
      if (n < 10000) return t('{n}천', { n: Math.round(n / 1000) || 1 });
      return t('{n}만', { n: String(Math.round(n / 1000) / 10).replace(/\.0$/, '') });
    }
    const kindOf = type => (NEEDS_METHOD.includes(type) ? 'in' : type === 'deposit_use' ? 'use' : 'owe');
    function monthRow(e) {
      const kind = kindOf(e.type), sign = kind === 'in' ? '+' : kind === 'use' ? '−' : '';
      const sub = [e.method ? METHOD()[e.method] : '', e.memo, e.cancelled ? t('취소 · {by}', { by: e.cancelledBy }) : e.createdBy].filter(Boolean).join(' · ');
      return `<button type="button" class="lg-mrow is-${kind}${e.cancelled ? ' is-off' : ''}" data-lg="month-entry" data-account="${esc(e.accountId)}" data-entry="${esc(e.id)}">
        <span class="lg-mrow-main"><b>${esc(e.accountName || t('이름 없음'))}</b><span class="lg-mk is-${e.cancelled ? 'off' : kind}">${esc(e.cancelled ? t('취소됨') : TYPE()[e.type])}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <span class="lg-mrow-amt">${esc(sign + num(e.amount))}</span></button>`;
    }
    function dayLine(day) {
      if (!day) return '';
      return [day.received ? `+${num(day.received)}` : '', day.used ? `−${num(day.used)}` : '', day.credit ? t('외상 {n}', { n: num(day.credit) }) : ''].filter(Boolean).join(' · ');
    }
    function monthSheet() {
      const mv = LS.month, data = mv.data && mv.data.month === mv.month ? mv.data : null;
      const [y, m] = mv.month.split('-').map(Number);
      const nav = `<div class="lg-mnav"><button type="button" class="rb-icon" data-lg="month-prev" aria-label="${esc(t('지난 달'))}">‹</button><span>${esc(t('{y}년 {m}월', { y, m }))}</span><button type="button" class="rb-icon" data-lg="month-next" aria-label="${esc(t('다음 달'))}">›</button></div>`;
      const top = head(t('📅 장부 내역'), t('돈이 오간 날짜로 모아 봅니다. 취소한 기록은 합계에서 빠집니다.'));
      if (!data) return `${top}${nav}${mv.error ? `<p class="rb-error" role="alert">${esc(mv.error)}</p>` : `<div class="rb-empty">${t('장부를 불러오는 중…')}</div>`}`;
      const T = data.totals, P = data.paid;
      const tile = (cls, label, total) => `<div class="is-${cls}"><small>${label}</small><b>${esc(num(total.amount))}<em>${esc(t('{n}건', { n: total.count }))}</em></b></div>`;
      const sums = `<div class="lg-msum">${tile('in', t('선수금 받음'), T.depositIn)}${tile('use', t('선수금 씀'), T.depositUse)}${tile('owe', t('외상 생김'), T.creditAdd)}${tile('in', t('외상 받음'), T.creditPay)}</div>
        <div class="lg-mpaid"><b>${esc(t('이 달 받은 돈 {n}', { n: won(P.total) }))}</b><span>${Object.entries(METHOD()).map(([key, label]) => `<span>${esc(label)} ${esc(num(P[key]))}</span>`).join('')}</span></div>`;
      const mode = `<div class="lg-mmode" role="group"><button type="button" data-lg="month-mode" data-mode="cal" aria-pressed="${mv.mode === 'cal'}">${t('📅 달력')}</button><button type="button" data-lg="month-mode" data-mode="list" aria-pressed="${mv.mode === 'list'}">${t('📋 목록')}</button></div>`;
      let body;
      if (mv.mode === 'cal') {
        const first = new Date(`${mv.month}-01T00:00:00Z`).getUTCDay();
        const cells = Array.from({ length: 7 }, (_, i) => `<span class="lg-mwd${i === 0 ? ' is-sun' : i === 6 ? ' is-sat' : ''}">${esc(ctx.wdName(i))}</span>`)
          .concat(Array.from({ length: first }, () => '<span class="lg-mday is-blank"></span>'));
        for (let d = 1; d <= monthDays(mv.month); d++) {
          const date = `${mv.month}-${String(d).padStart(2, '0')}`, day = data.days[date], w = (first + d - 1) % 7;
          cells.push(`<button type="button" class="lg-mday${w === 0 ? ' is-sun' : w === 6 ? ' is-sat' : ''}${date === data.today ? ' is-today' : ''}${date === mv.day ? ' is-sel' : ''}${day ? ' has' : ''}" data-lg="month-day" data-date="${date}" aria-pressed="${date === mv.day}" aria-label="${esc(`${short(date)} ${dayLine(day)}`)}">
            <span class="n">${d}</span>${day?.received ? `<i class="is-in">+${esc(compact(day.received))}</i>` : ''}${day?.used ? `<i class="is-use">−${esc(compact(day.used))}</i>` : ''}${day?.credit ? `<i class="is-owe">${esc(t('외 {n}', { n: compact(day.credit) }))}</i>` : ''}</button>`);
        }
        const rows = data.entries.filter(e => e.date === mv.day);
        body = `<div class="lg-mcal">${cells.join('')}</div>
          <p class="lg-mh"><span>${esc(`${short(mv.day)}${mv.day === data.today ? ` · ${t('오늘')}` : ''}`)}</span><span>${esc(dayLine(data.days[mv.day]))}</span></p>
          ${rows.length ? rows.map(monthRow).join('') : `<p class="rb-none">${t('이 날 적은 기록이 없습니다.')}</p>`}`;
      } else {
        const filters = [['all', t('전체'), () => true], ['in', t('받은 돈'), e => kindOf(e.type) === 'in'], ['use', t('쓴 돈'), e => e.type === 'deposit_use'], ['owe', t('외상'), e => e.type === 'credit_add']];
        const keep = (filters.find(([key]) => key === mv.filter) || filters[0])[2];
        const rows = data.entries.filter(e => keep(e) && (mv.filter === 'all' || !e.cancelled));
        let day = '';
        const list = rows.map(e => {
          const headLine = e.date !== day ? `<p class="lg-mh"><span>${esc(`${short(e.date)}${e.date === data.today ? ` · ${t('오늘')}` : ''}`)}</span><span>${esc(dayLine(data.days[e.date]))}</span></p>` : '';
          day = e.date;
          return headLine + monthRow(e);
        }).join('');
        body = `<div class="rb-chips lg-chips">${filters.map(([key, label, test]) => `<button type="button" data-lg="month-filter" data-f="${key}" aria-pressed="${mv.filter === key}">${esc(label)} ${data.entries.filter(e => test(e) && (key === 'all' || !e.cancelled)).length}</button>`).join('')}</div>
          ${list || `<p class="rb-none">${t('이 달에 적은 기록이 없습니다.')}</p>`}`;
      }
      return `${top}${nav}${mv.error ? `<p class="rb-error" role="alert">${esc(mv.error)}</p>` : ''}${sums}${mode}${body}`;
    }
    async function loadMonth() {
      const mv = LS.month, month = mv.month;
      mv.error = '';
      try {
        const data = await call('ledgerMonth', { month });
        if (LS.month.month !== month) return;
        mv.data = data; LS.today = data.today || LS.today;
        if (!mv.day || mv.day.slice(0, 7) !== month) {
          const dates = Object.keys(data.days).sort();
          mv.day = data.today.slice(0, 7) === month ? data.today : dates.at(-1) || `${month}-01`;
        }
      } catch (err) { mv.error = err.message; }
      if (ctx.sheet()?.type === 'lg-month') ctx.redrawSheet();
    }
    function openMonth(month) {
      Object.assign(LS.month, { month, error: '' });
      if (ctx.sheet()?.type === 'lg-month') ctx.redrawSheet(); else ctx.openSheet({ type: 'lg-month' });
      loadMonth();
    }

    function sheetHtml(sheet) {
      if (sheet.type === 'lg-month') return monthSheet();
      if (sheet.type === 'lg-entry') return entrySheet(sheet);
      if (sheet.type === 'lg-account') return accountSheet(sheet);
      if (sheet.type === 'lg-edit') return editSheet(sheet);
      if (sheet.type === 'lg-cancel') return cancelSheet(sheet);
      if (sheet.type === 'lg-row') return rowSheet(sheet);
      if (sheet.type === 'lg-photo-view') {
        return `${head(t('넣은 사진'), sheet.meta ? esc(sheet.meta) : '')}${sheet.image ? `<img class="lg-photo-full" src="${esc(sheet.image)}" alt="${esc(t('넣은 사진'))}">` : `<div class="rb-empty">${esc(sheet.error || t('사진을 불러오는 중…'))}</div>`}`;
      }
      return '';
    }

    // ── 창 안 미리보기 ──
    function whenDate(form) {
      const mode = form.querySelector('[name="when"]:checked')?.value || 'today';
      return mode === 'yesterday' ? addDays(today(), -1) : mode === 'other' ? form.elements.otherDate?.value || '' : today();
    }
    function formAccount(form, sheet) {
      if (sheet.accountId) return { id: sheet.accountId, name: findAccount(sheet.accountId)?.name || '', summary: summaryOf(sheet.accountId) };
      const typed = String(form.elements.who?.value || '').trim();
      const found = accounts().find(a => nameKey(a.name) === nameKey(typed));
      return found ? { id: found.id, name: found.name, phone: found.phone || '', summary: found.summary } : { id: '', name: typed, phone: '', summary: { deposit: 0, credit: 0 } };
    }
    function preview(form) {
      const sheet = ctx.sheet();
      if (!sheet) return;
      if (form.dataset.form === 'lg-account') { const box = form.querySelector('.lg-first-deposit'); if (box) box.hidden = !form.elements.withDeposit.checked; return; }
      if (form.dataset.form !== 'lg-entry') return;
      const type = form.dataset.type, amount = digits(form.elements.amount.value);
      const calc = form.querySelector('[data-lg-calc]');
      const other = form.querySelector('.lg-other-date');
      if (other) other.hidden = form.querySelector('[name="when"]:checked')?.value !== 'other';
      const a = formAccount(form, sheet), s = a.summary;
      const hint = form.querySelector('[data-lg-whohint]');
      if (hint) hint.textContent = !a.name ? '' : a.id ? `${t('장부에 있는 이름입니다 · 지금 외상 {n}', { n: won(s.credit) })}${a.phone ? ` · ${a.phone}` : ''}` : t('처음 보는 이름이라 새로 등록하고 적습니다.');
      // 이미 연락처가 있는 업체를 고르면 연락처 칸에 그 번호를 흐리게 보여 준다(새로 적으면 업체 연락처가 바뀐다).
      if (form.elements.phone && !sheet.accountId) form.elements.phone.placeholder = a.phone || '010-0000-0000';
      let html = '', cls = 'is-ok';
      if (type === 'deposit_use') {
        const box = form.querySelector('.lg-over');
        const over = Math.max(amount - Math.max(s.deposit, 0), 0);
        box.hidden = !(amount && over > 0);
        const how = form.querySelector('[name="overflow"]:checked')?.value || '';
        if (amount && over > 0) {
          form.querySelector('[data-lg-overmsg]').textContent = s.deposit > 0 ? t('남은 선수금 {dep}을 다 쓰고 {over}이 모자라요.', { dep: won(s.deposit), over: won(over) }) : t('남은 선수금이 없어요. 나온 {over}을 어떻게 했나요?', { over: won(over) });
          form.querySelector('[data-lg-overlegend]').textContent = t('모자란 {n}은 어떻게 했나요?', { n: won(over) });
          if (how === 'credit') { cls = 'is-owe'; html = `${esc(t('{n}은 {name} 외상으로 적어 둡니다. 장부 › 외상에서 볼 수 있어요.', { n: won(over), name: a.name }))}<span class="lg-after">${esc(t('저장하면 선수금 0원 · 외상 {n}', { n: won(s.credit + over) }))}</span>`; }
          else if (how && s.deposit <= 0) { cls = 'is-warn'; html = esc(t('남은 선수금이 없어 장부에 적을 것이 없습니다. 못 받았으면 외상을 고르세요.')); }
          else if (how) html = `${esc(t('{n}은 {how}로 받은 것으로 적어 둡니다.', { n: won(over), how: OVERFLOW()[how] }))}<span class="lg-after">${esc(t('저장하면 남은 선수금 {from} → 0원', { from: num(s.deposit) }))}</span>`;
        } else if (amount) html = `${esc(t('선수금에서 {n}을 뺍니다. 따로 받을 돈은 없어요.', { n: won(amount) }))}<span class="lg-after">${esc(t('저장하면 남은 선수금 {from} → {to}원', { from: num(s.deposit), to: num(s.deposit - amount) }))}</span>`;
      } else if (type === 'deposit_in' && amount) {
        const first = form.querySelector('[name="payFirst"]:checked')?.value;
        if (s.credit > 0 && first === 'yes') {
          const pay = Math.min(amount, s.credit), rest = amount - pay;
          html = `${esc(rest ? t('외상 {pay}을 받고, 남은 {rest}은 선수금으로 넣습니다.', { pay: won(pay), rest: won(rest) }) : t('{pay}을 모두 외상 받은 돈으로 적습니다.', { pay: won(pay) }))}<span class="lg-after">${esc(t('저장하면 외상 {from} → {to}원', { from: num(s.credit), to: num(s.credit - pay) }))}${rest ? ` · ${esc(t('선수금 {from} → {to}원', { from: num(s.deposit), to: num(s.deposit + rest) }))}` : ''}</span>`;
        } else html = `<span class="lg-after">${esc(t('저장하면 남은 선수금 {from} → {to}원', { from: num(s.deposit), to: num(s.deposit + amount) }))}</span>`;
      } else if (type === 'credit_add' && amount) {
        cls = 'is-owe'; html = `<span class="lg-after">${esc(t('저장하면 {name} 외상 {from} → {to}원', { name: a.name || '…', from: num(s.credit), to: num(s.credit + amount) }))}</span>`;
      } else if (type === 'credit_pay' && amount) {
        if (amount > s.credit) { cls = 'is-warn'; html = esc(t('남은 외상 {n}보다 많이 받을 수 없습니다. 넘는 돈은 선수금 입금으로 따로 적어 주세요.', { n: won(s.credit) })); }
        else html = `${amount === s.credit ? esc(t('{name} 외상을 다 받아요.', { name: a.name })) : ''}<span class="lg-after">${esc(t('저장하면 남은 외상 {from} → {to}원', { from: num(s.credit), to: num(s.credit - amount) }))}</span>`;
      }
      calc.className = `lg-calc ${cls}`; calc.innerHTML = html;
    }
    function formatMoney(input) {
      const value = digits(input.value);
      input.value = value ? num(value) : '';
    }

    // ── 저장 ──
    async function submit(form) {
      const sheet = ctx.sheet();
      const button = form.querySelector('[type="submit"]'), errorBox = form.querySelector('.rb-form-error');
      const fail = message => { if (errorBox) errorBox.textContent = message; };
      if (!sheet || button?.disabled) return;
      // 창을 닫지 않고 알린다(적던 내용이 날아가지 않게). 이름은 오른쪽 위에서 적는다.
      if (!ctx.me()) { fail(t('오른쪽 위 👤 내 이름을 먼저 적어 주세요. 누가 적었는지 장부에 남습니다.')); return; }
      const kind = form.dataset.form;
      if (kind === 'lg-row') { saveRowEdit(form, sheet); return; }
      button.disabled = true; fail('');
      try {
        if (kind === 'lg-entry') {
          const type = form.dataset.type, amount = digits(form.elements.amount.value), date = whenDate(form);
          const a = formAccount(form, sheet);
          if (!sheet.accountId && !a.name) throw new Error(t('누구 외상인지 이름을 적어 주세요.'));
          if (!date) throw new Error(t('날짜를 골라 주세요.'));
          if (!amount) throw new Error(t('금액을 적어 주세요.'));
          const entry = { type, date, amount, memo: form.elements.memo.value };
          if (NEEDS_METHOD.includes(type)) { entry.method = form.querySelector('[name="method"]:checked')?.value || ''; if (!entry.method) throw new Error(t('어떻게 받았는지 골라 주세요.')); }
          if (type === 'deposit_use') { const how = form.querySelector('[name="overflow"]:checked')?.value; if (how && !form.querySelector('.lg-over').hidden) entry.overflow = how; }
          if (type === 'deposit_in' && a.summary.credit > 0) { const first = form.querySelector('[name="payFirst"]:checked')?.value; if (!first) throw new Error(t('외상부터 받을지 골라 주세요.')); entry.payCreditFirst = first === 'yes'; }
          const phone = String(form.elements.phone?.value || '').trim();
          const result = await call('ledgerEntry', { requestId: sheet.requestId, by: ctx.me(), entry, ...(phone ? { phone } : {}),
            ...(a.id ? { accountId: a.id, expected: { deposit: a.summary.deposit, credit: a.summary.credit } } : { newAccount: { name: a.name } }) });
          ctx.toast(t('저장했습니다'));
          ctx.closeSheet();
          if (!sheet.accountId && result.accountId) { LS.accountId = result.accountId; LS.screen = 'account'; LS.book = 'credit'; ctx.store.set(BOOK_KEY, 'credit'); }
        } else if (kind === 'lg-account') {
          const account = { name: form.elements.name.value, contact: form.elements.contact.value, phone: form.elements.phone.value };
          if (!account.name.trim()) throw new Error(t('업체 이름을 적어 주세요.'));
          if (sheet.account) {
            await call('ledgerAccountSave', { id: sheet.account.id, revision: sheet.account.revision, account, by: ctx.me() });
          } else {
            const body = { requestId: sheet.requestId, account, by: ctx.me() };
            if (form.elements.withDeposit?.checked) {
              const amount = digits(form.elements.amount.value), method = form.querySelector('[name="method"]:checked')?.value || '';
              if (!amount) throw new Error(t('받은 금액을 적어 주세요.'));
              if (!method) throw new Error(t('어떻게 받았는지 골라 주세요.'));
              body.firstDeposit = { amount, method, date: today(), memo: '' };
            }
            const result = await call('ledgerAccountSave', body);
            LS.accountId = result.accountId; LS.screen = 'account'; LS.book = 'deposit'; ctx.store.set(BOOK_KEY, 'deposit');
          }
          ctx.toast(t('저장했습니다')); ctx.closeSheet();
        } else if (kind === 'lg-edit') {
          const entry = sheet.entry, value = { memo: form.elements.memo.value };
          if (form.elements.date) value.date = form.elements.date.value;
          if (form.elements.amount) { value.amount = digits(form.elements.amount.value); if (!value.amount) throw new Error(t('금액을 적어 주세요.')); }
          if (NEEDS_METHOD.includes(entry.type)) value.method = form.querySelector('[name="method"]:checked')?.value || entry.method;
          const result = await call('ledgerEdit', { id: entry.id, revision: entry.revision, entry: value, by: ctx.me() });
          ctx.toast(result.unchanged ? t('바뀐 내용이 없습니다') : t('고쳤습니다')); ctx.closeSheet();
        } else if (kind === 'lg-cancel') {
          const reason = form.querySelector('[name="reason"]:checked')?.value || '';
          await call('ledgerCancel', { id: sheet.entry.id, revision: sheet.entry.revision, reason, by: ctx.me() });
          ctx.toast(t('취소했습니다. 기록은 줄을 그어 남겨 둡니다')); ctx.closeSheet();
        } else if (kind === 'lg-restore') {
          await call('ledgerCancel', { id: sheet.entry.id, revision: sheet.entry.revision, restore: true, by: ctx.me() });
          ctx.toast(t('되살렸습니다')); ctx.closeSheet();
        }
        await refresh();
      } catch (err) {
        fail(err.message);
        if (button) button.disabled = false;
        if (err.status === 409 || err.status === 404) refresh();
      }
    }
    async function refresh() {
      ctx.rerender();
      try {
        const [list] = await Promise.all([call('ledgerList', {}), LS.screen === 'account' && LS.accountId ? loadAccount(LS.accountId, false) : null, LS.screen === 'log' ? loadLog(false) : null]);
        LS.list = list; LS.today = list.today; LS.error = '';
      } catch (err) { LS.error = err.message; }
      ctx.rerender();
    }
    function saveRowEdit(form, sheet) {
      const row = LS.photo.rows[sheet.index];
      const typed = String(form.elements.who.value || '').trim();
      const found = accounts().find(a => nameKey(a.name) === nameKey(typed));
      const type = form.querySelector('[name="type"]:checked')?.value || '';
      const amount = digits(form.elements.amount.value);
      const method = form.querySelector('[name="method"]:checked')?.value || '';
      const errorBox = form.querySelector('.rb-form-error');
      const missing = !form.elements.date.value ? t('날짜를 골라 주세요.') : !typed ? t('이름을 적어 주세요.') : !type ? t('무엇인지 골라 주세요.') : !amount ? t('금액을 적어 주세요.') : NEEDS_METHOD.includes(type) && !method ? t('어떻게 받았는지 골라 주세요.') : '';
      if (missing) { errorBox.textContent = missing; return; }
      const overflow = form.querySelector('[name="overflow"]:checked')?.value || '';
      const first = form.querySelector('[name="payFirst"]:checked')?.value;
      Object.assign(row, { date: form.elements.date.value, accountId: found ? found.id : '', name: found ? found.name : typed, type, amount, memo: form.elements.memo.value.trim(),
        method: NEEDS_METHOD.includes(type) ? method : '', overflow: type === 'deposit_use' ? overflow : '', payCreditFirst: type === 'deposit_in' && first ? first === 'yes' : undefined,
        notes: found ? [] : ['new_name'], error: '', checked: true, candidates: [] });
      // 고친 뒤에도 정할 것이 남았으면(모자란 돈·외상부터) 다시 연다.
      const s = found ? found.summary : { deposit: 0, credit: 0 };
      if ((type === 'deposit_use' && found && amount > s.deposit && !overflow) || (type === 'deposit_in' && s.credit > 0 && !first)) {
        ctx.closeSheet(); ctx.openSheet({ type: 'lg-row', index: sheet.index }); return;
      }
      ctx.closeSheet(); ctx.rerender();
    }

    // ── 누르기 ──
    async function openAccount(id, book) {
      if (book) { LS.book = book; ctx.store.set(BOOK_KEY, book); }
      LS.account = LS.account?.account?.id === id ? LS.account : null;
      go('account', { accountId: id });
      try { await loadAccount(id); } catch (err) { LS.error = err.message; go('list'); }
    }
    function findEntry(id) {
      return [...(LS.account?.rows?.deposit || []), ...(LS.account?.rows?.credit || [])].find(row => row.id === id);
    }
    async function click(target) {
      const { lg } = target.dataset;
      const sheet = ctx.sheet();
      const form = target.closest('form');
      if (lg === 'add' || lg === 'all' || lg === 'clear') {
        const input = form?.elements.amount;
        if (!input) return;
        input.value = lg === 'clear' ? '' : num(lg === 'all' ? Number(target.dataset.n) : digits(input.value) + Number(target.dataset.n));
        preview(form); return;
      }
      if (lg === 'pick-name') { form.elements.who.value = target.dataset.name; return; }
      if (lg === 'hangul') {
        const input = form?.elements[target.dataset.for];
        if (input) { input.value = target.dataset.text; target.remove(); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); }
        return;
      }
      if (lg === 'cancel-ask') { ctx.closeSheet(); ctx.openSheet({ type: 'lg-cancel', entry: sheet.entry }); return; }
      if (lg === 'cancel-back') { ctx.closeSheet(); ctx.openSheet({ type: 'lg-edit', entry: sheet.entry }); return; }
      if (lg === 'row-drop') { LS.photo.rows.splice(Number(target.dataset.i), 1); ctx.closeSheet(); ctx.rerender(); return; }
      if (lg === 'photo-view') {
        const id = target.dataset.photo;
        ctx.closeSheet(); ctx.openSheet({ type: 'lg-photo-view', image: '' });
        try {
          const result = await call('ledgerPhoto', { photoId: id });
          if (ctx.sheet()?.type === 'lg-photo-view') { ctx.closeSheet(); ctx.openSheet({ type: 'lg-photo-view', image: `data:${result.mime};base64,${result.image}`, meta: t('{by} · {when}', { by: result.createdBy, when: `${short(kstDay(result.createdAt))} ${kstTime(result.createdAt)}` }) }); }
        } catch (err) { if (ctx.sheet()?.type === 'lg-photo-view') { ctx.closeSheet(); ctx.openSheet({ type: 'lg-photo-view', error: err.message }); } }
        return;
      }
      const actions = {
        month: () => openMonth(LS.list?.thisMonth?.month || today().slice(0, 7)),
        'month-prev': () => openMonth(shiftMonth(LS.month.month, -1)),
        'month-next': () => openMonth(shiftMonth(LS.month.month, 1)),
        'month-mode': () => { LS.month.mode = target.dataset.mode === 'list' ? 'list' : 'cal'; ctx.redrawSheet(); },
        'month-day': () => { LS.month.day = target.dataset.date; ctx.redrawSheet(); },
        'month-filter': () => { LS.month.filter = target.dataset.f; ctx.redrawSheet(); },
        // 기록을 누르면 그 업체 장부로 가서 그 기록을 연다(고치기·취소).
        'month-entry': async () => {
          ctx.closeSheet();
          await openAccount(target.dataset.account);
          const found = findEntry(target.dataset.entry);
          if (found) { LS.book = found.book; ctx.store.set(BOOK_KEY, found.book); ctx.rerender(); ctx.openSheet({ type: 'lg-edit', entry: found }); }
        },
        // 금액순은 한 번 더 누르면 반대(많은 순 ↔ 적은 순)
        sort: () => {
          const now = LS.sort[LS.book], s = target.dataset.s;
          LS.sort[LS.book] = s === 'amount' ? (now === 'amount-desc' ? 'amount-asc' : 'amount-desc') : s;
          ctx.store.set(`rb-ledger-sort-${LS.book}`, LS.sort[LS.book]); ctx.rerender();
        },
        book: () => { LS.book = target.dataset.book; ctx.store.set(BOOK_KEY, LS.book); ctx.rerender(); },
        photo: () => { if (ctx.ensureName()) go('photo', { photo: LS.photo?.stage === 'review' && LS.photo.rows.some(row => !row.done) ? LS.photo : { stage: 'pick' } }); },
        log: () => { go('log', { log: LS.log }); loadLog().catch(err => { LS.error = err.message; ctx.rerender(); }); },
        back: () => { go(LS.screen === 'account' && LS.fromLog ? 'log' : 'list', { fromLog: false }); },
        open: () => openAccount(target.dataset.id),
        'show-done': () => { LS.showDone = !LS.showDone; ctx.rerender(); },
        'switch-book': () => { LS.book = LS.book === 'credit' ? 'deposit' : 'credit'; ctx.store.set(BOOK_KEY, LS.book); ctx.rerender(); },
        'new-account': () => { if (ctx.ensureName()) ctx.openSheet({ type: 'lg-account', account: null, requestId: ctx.uuid() }); },
        'new-credit': () => { if (ctx.ensureName()) ctx.openSheet({ type: 'lg-entry', entryType: 'credit_add', accountId: '', requestId: ctx.uuid() }); },
        'edit-account': () => { if (ctx.ensureName()) ctx.openSheet({ type: 'lg-account', account: LS.account.account }); },
        use: () => entry('deposit_use'), deposit: () => entry('deposit_in'), credit: () => entry('credit_add'), pay: () => entry('credit_pay'),
        entry: () => { const found = findEntry(target.dataset.id); if (found) ctx.openSheet({ type: 'lg-edit', entry: found }); },
        'log-filter': () => { LS.logFilter = target.dataset.f; ctx.rerender(); },
        'log-open': async () => {
          LS.fromLog = true;
          await openAccount(target.dataset.account);
          const found = target.dataset.entry && findEntry(target.dataset.entry);
          if (found) { LS.book = found.book; ctx.rerender(); ctx.openSheet({ type: 'lg-edit', entry: found }); }
        },
        'row-check': () => { const row = LS.photo.rows[Number(target.dataset.i)]; row.checked = !row.checked; ctx.rerender(); },
        'row-edit': () => ctx.openSheet({ type: 'lg-row', index: Number(target.dataset.i) }),
        'rows-save': () => saveRows(),
      };
      await actions[lg]?.();
    }
    function entry(type) {
      if (!ctx.ensureName()) return;
      ctx.openSheet({ type: 'lg-entry', entryType: type, accountId: LS.accountId, requestId: ctx.uuid() });
    }
    function input(event) {
      const el = event.target;
      if (el.matches('[data-lg-search]')) {
        // 찾기 칸은 그대로 두고 아래 목록만 바꾼다. 칸을 새로 그리면 한글 조합이 끊겨 「ㄱㅣ」처럼 낱자로 쳐진다.
        LS.query = el.value;
        const box = document.querySelector('[data-lg-results]');
        const fresh = box ? Object.assign(document.createElement('div'), { innerHTML: listView() }).querySelector('[data-lg-results]') : null;
        if (box && fresh) { box.innerHTML = fresh.innerHTML; return; }
        const pos = el.selectionStart;
        ctx.rerender();
        const again = document.querySelector('[data-lg-search]');
        if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) { /* type=search */ } }
        return;
      }
      if (el.name === 'amount') formatMoney(el);
      if (el.lang === 'ko' && el.form) suggestHangul(el);
      if (el.form) preview(el.form);
    }
    function suggestHangul(el) {
      const field = el.closest('.rb-field') || el;
      let chip = el.form.querySelector(`[data-lg="hangul"][data-for="${el.name}"]`);
      const text = hangulSuggestion(el.value);
      if (!text) { chip?.remove(); return; }
      if (!chip) {
        chip = document.createElement('button');
        chip.type = 'button'; chip.className = 'lg-hangul'; chip.dataset.lg = 'hangul'; chip.dataset.for = el.name;
        field.insertAdjacentElement('afterend', chip);
      }
      chip.dataset.text = text;
      chip.textContent = t('혹시 「{text}」? 누르면 바꿔요', { text });
    }
    function change(event) {
      const el = event.target;
      if (el.matches('[data-lg-file]')) { const file = el.files?.[0]; if (file) readPhoto(file); return; }
      if (el.form) preview(el.form);
    }
    function opened() {
      const form = ctx.layer.querySelector('form.lg-form');
      if (form) preview(form);
    }
    return { view, load, click, sheetHtml, submit, input, change, opened, lastLoaded: () => LS.lastLoaded };
  }

  const api = { create, QUICK, toHangul, hangulSuggestion };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object') window.ReservationLedger = api;
})();
