// 홈페이지(gjsuragan.co.kr, 아임웹)에 보이는 반찬배송 식단표.
// 아임웹에는 아래 고정 코드만 한 번 넣어 둔다. 식단은 식단표 편집기(editor.html)의 「홈페이지에 반영」을 누를 때
// Firebase(publicMenus/current)에 올라가고, 이 파일이 그것을 읽어 그린다. 그래서 식단을 바꿔도 아임웹은 건드리지 않는다.
//   <div id="ksura-wrap"><div id="ksura-render-area">식단표를 불러오는 중입니다…</div></div>
//   <script src="https://djmonnar.github.io/gjsuragan/assets/js/menu-widget.js"></script>
// 전체 고정 코드는 imwebmanual.html 의 「홈페이지 식단표」 부록에 있다.
// 화면은 예전에 편집기가 만들어 주던 아임웹 코드와 똑같이 그린다(클래스 이름·CSS·카드 배치 그대로).
// 처음 보여 주는 달은 오늘 날짜로 고른다: 오늘 이후 가장 가까운 식단이 있는 달 → 이번 달 → 마지막 달.
// Firebase 에 아직 식단표가 없거나(처음 설치 직후) 규칙 배포 전이면, 고정 코드로 바꾸기 전 아임웹에 있던 식단표
// (assets/data/homepage-menu-initial.json)를 보여 준다. 편집기를 처음 열면 이것이 Firebase 의 첫 식단표로 들어간다.
(function(root, factory){
  'use strict';
  const api = factory();
  if(typeof module === 'object' && module.exports){ module.exports = api; return; }
  root.GjsMenuWidget = api;
  api.boot();
})(typeof window !== 'undefined' ? window : this, function(){
  'use strict';

  const PROJECT_ID = 'gjsuragan-60505';
  const DOC_URL = 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID + '/databases/(default)/documents/publicMenus/current';
  const DEFAULT_INITIAL_URL = 'https://djmonnar.github.io/gjsuragan/assets/data/homepage-menu-initial.json';
  const SCRIPT_SRC = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || '';
  const INITIAL_URL = (() => {
    try{ return SCRIPT_SRC ? new URL('../data/homepage-menu-initial.json', SCRIPT_SRC).href : DEFAULT_INITIAL_URL; }
    catch(err){ return DEFAULT_INITIAL_URL; }
  })();
  const CACHE_KEY = 'gjs-menu-widget:v1';
  const FETCH_TIMEOUT_MS = 10000;
  const LOADING_TEXT = '식단표를 불러오는 중입니다…';
  const FAIL_TEXT = '식단표를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.';
  const EMPTY_TEXT = '등록된 식단표가 없습니다.';

  const CSS = `
#ksura-wrap{font-family:'Gowun Batang',serif;background-color:#FDFCF8;padding:20px;max-width:1600px;margin:0 auto;color:#4A3B32;word-break:keep-all;}
#ksura-wrap *{box-sizing:border-box;}
.ksura-month-tabs{display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-bottom:20px;}
.ksura-month-tab{padding:10px 16px;border-radius:999px;border:1px solid #E5E7EB;background:#fff;color:#6B7280;font-family:inherit;font-size:13px;font-weight:700;cursor:pointer;transition:.15s;}
.ksura-month-tab:hover{background:#FFF7ED;border-color:#FDBA74;color:#C2410C;}
.ksura-month-tab.on{background:#EA580C;color:#fff;border-color:#EA580C;box-shadow:0 4px 10px rgba(234,88,12,.18);}
.ksura-header{text-align:center;margin-bottom:40px;}
.ksura-info{display:inline-flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:12px;font-size:18px;color:#796B5F;}
.ksura-info b{color:#EA580C;}
.ksura-delivery-notice{display:flex;align-items:center;gap:8px;background:#fff;padding:6px 16px;border-radius:12px;border:1px solid #F5F5F4;box-shadow:0 2px 4px rgba(0,0,0,.02);}
.ksura-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:16px;margin-bottom:24px;font-size:15px;color:#6C5E52;}
.ksura-legend div{display:flex;align-items:center;gap:8px;}
.ksura-grid{display:grid;gap:16px;grid-template-columns:repeat(5,minmax(0,1fr));}
.ksura-dummy{display:block;visibility:hidden;height:100px;}
@media(max-width:768px){.ksura-grid{grid-template-columns:1fr;}.ksura-dummy{display:none;}}
.ksura-card{display:flex;flex-direction:column;background:#fff;border:1px solid #E8E1DA;border-radius:16px;overflow:hidden;transition:.3s;height:100%;}
.ksura-holiday-card{background:#FFFBEB;border-style:dashed;border-color:#FBBF24;}
.ksura-holiday-card .ksura-card-head{background:#FFF7ED;}
.ksura-holiday-body{display:flex;align-items:center;justify-content:center;text-align:center;min-height:210px;padding:28px 18px;color:#92400E;font-family:Arial,'Malgun Gothic',sans-serif;}
.ksura-holiday-title{font-size:19px;font-weight:900;margin-bottom:8px;color:#9A3412;}
.ksura-holiday-sub{font-size:13px;font-weight:700;color:#B45309;}
.ksura-card:hover{border-color:#FED7AA;box-shadow:0 10px 20px rgba(253,186,116,.15);transform:translateY(-2px);}
.ksura-card-head{display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid #F5F2ED;}
.ksura-date{font-size:20px;font-weight:bold;}
.ksura-badge{display:flex;align-items:center;gap:6px;background:#FFF7ED;color:#C2410C;padding:4px 10px;border-radius:6px;font-size:13px;font-weight:bold;border:1px solid #FFEDD5;}
.ksura-card-body{display:flex;flex-direction:column;justify-content:space-between;flex:1;padding:20px;}
.ksura-main{font-size:20px;font-weight:bold;color:#5C3A21;line-height:1.3;margin-bottom:16px;display:flex;align-items:flex-start;gap:6px;}
.ksura-menu-list{border-top:1px dashed #E8E1DA;padding-top:16px;display:flex;flex-direction:column;gap:12px;}
.ksura-menu-item{display:flex;align-items:flex-start;gap:10px;}
.ksura-soup{font-size:16px;font-weight:bold;color:#6B5A4E;}
.ksura-sides{display:flex;flex-direction:column;gap:6px;width:100%;font-size:15px;color:#4A443E;}
.ksura-salad{background:#F0FDF4;margin:20px -20px -20px -20px;padding:12px 20px;border-top:1px solid #DCFCE7;display:flex;align-items:flex-start;gap:8px;font-size:15px;font-weight:bold;color:#14532D;line-height:1.4;}
.ksura-origin-box{background-color:#F9F8F6;border:1px solid #E8E1DA;border-radius:12px;padding:24px;margin-top:40px;color:#6C5E52;}
.ksura-origin-title{font-size:17px;font-weight:bold;color:#4A3B32;margin-bottom:16px;display:flex;align-items:center;gap:8px;}
.ksura-origin-list{font-size:14px;line-height:1.8;display:grid;grid-template-columns:1fr;gap:8px 16px;}
@media(min-width:768px){.ksura-origin-list{grid-template-columns:repeat(2,1fr);}}
.ksura-origin-item{display:flex;align-items:flex-start;gap:6px;}
.ksura-origin-label{font-weight:bold;color:#5C3A21;min-width:75px;flex-shrink:0;}
.ksura-notice{text-align:center;margin-top:32px;padding:14px 18px;background:#FFF7ED;border:1px solid #FDBA74;border-radius:12px;font-size:15px;font-weight:bold;color:#C2410C;}
.ksura-footer{text-align:center;margin-top:40px;font-size:16px;color:#8C7E72;}
.ksura-line{width:60px;height:4px;background:#FED7AA;margin:16px auto;border-radius:4px;}
.ksura-tel{font-size:22px;font-weight:bold;color:#4A3B32;margin-top:8px;}
.ksura-print-btn{background-color:#EA580C;color:white;border:none;padding:8px 16px;border-radius:8px;font-family:inherit;font-size:15px;font-weight:bold;cursor:pointer;display:inline-flex;align-items:center;gap:6px;margin-left:8px;}
.ksura-print-btn:hover{background-color:#C2410C;}
.ksura-state{text-align:center;padding:48px 16px;font-size:16px;color:#796B5F;}
.ksura-retry-btn{margin-top:14px;background:#fff;color:#C2410C;border:1px solid #FDBA74;padding:8px 18px;border-radius:999px;font-family:inherit;font-size:14px;font-weight:bold;cursor:pointer;}
@media print{@page{size:A4 landscape;margin:10mm;}.ksura-print-btn{display:none!important;}*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;}.ksura-grid{grid-template-columns:repeat(5,1fr)!important;gap:8px;}.ksura-dummy{display:block!important;visibility:hidden;}}
`;

  const IC = {
    truck:'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#EA580C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>',
    main:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8B5E3C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z"/><line x1="6" y1="17" x2="18" y2="17"/></svg>',
    soup:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#A47C5A" stroke-width="2"><path d="M12 21a9 9 0 0 0 9-9H3a9 9 0 0 0 9 9Z"/><path d="M7 21v-8a3 3 0 0 1 6 0v8"/><path d="M12 21v-8"/></svg>',
    dot:'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#A89F91" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="2"/></svg>',
    leaf:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#15803d" stroke-width="2" style="flex-shrink:0;margin-top:2px;"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.77 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
    info:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    print:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>'
  };
  const DOW_KO = ['일','월','화','수','목','금','토'];
  const HOLIDAY_WORDS = /공휴일|휴무|휴일|휴가|어린이날|부처님|석가탄신|현충일|광복절|개천절|한글날|성탄절|크리스마스|설날|추석|선거일|근로자의날|노동절/;

  function escapeHtml(str){
    return String(str ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  }
  function asText(value){
    return value === null || value === undefined ? '' : String(value);
  }
  function parseDateParts(str, fallbackYear, fallbackMonth){
    const raw = asText(str).replace(/ /g,' ').replace(/\s+/g,' ').trim();
    if(!raw) return null;
    let year = fallbackYear, month = fallbackMonth, day = null;
    let m = raw.match(/(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
    if(m){ year = parseInt(m[1],10); month = parseInt(m[2],10); day = parseInt(m[3],10); }
    else{
      m = raw.match(/(\d{1,2})[/.-](\d{1,2})/);
      if(m){ month = parseInt(m[1],10); day = parseInt(m[2],10); }
      else{
        m = raw.match(/(\d{1,2})월\s*(\d{1,2})일/);
        if(m){ month = parseInt(m[1],10); day = parseInt(m[2],10); }
      }
    }
    if(!year || !month || !day) return null;
    const dt = new Date(year, month - 1, day);
    if(dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return null;
    return { year, month, day, date:dt };
  }
  function getDateKey(dt){
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2,'0') + '-' + String(dt.getDate()).padStart(2,'0');
  }
  function monthDayKey(dt){
    return String(dt.getMonth() + 1).padStart(2,'0') + '-' + String(dt.getDate()).padStart(2,'0');
  }
  function has(obj, key){
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  // 휴무일 표는 편집기가 반영할 때 같이 올린다(법정 공휴일 + 관리자 페이지의 자체 휴무일).
  function holidays(payload){
    return {
      fixed: (payload && payload.closedFixed && typeof payload.closedFixed === 'object') ? payload.closedFixed : {},
      dated: (payload && payload.closedDated && typeof payload.closedDated === 'object') ? payload.closedDated : {}
    };
  }
  function isBusinessClosedDate(dt, h){
    return has(h.fixed, monthDayKey(dt)) || has(h.dated, getDateKey(dt));
  }
  function getBusinessClosedName(dt, h){
    return asText(h.dated[getDateKey(dt)] || h.fixed[monthDayKey(dt)] || '공휴일');
  }
  function looksLikeHolidayEntry(entry){
    const text = [entry && entry.main, entry && entry.soup, entry && entry.salad].concat((entry && Array.isArray(entry.sides)) ? entry.sides : []).map(asText).join(' ');
    return HOLIDAY_WORDS.test(text);
  }
  function holidayLabelFor(dt, entry, h){
    if(isBusinessClosedDate(dt, h)) return getBusinessClosedName(dt, h);
    const text = asText((entry && (entry.main || entry.soup || entry.salad)) || '').replace(/\s+/g, ' ').trim();
    return text || '휴무';
  }
  function shouldSkipMenuEntry(entry, fallbackYear, fallbackMonth, h){
    const parsed = parseDateParts(entry && entry.date, fallbackYear, fallbackMonth);
    return !!(parsed && isBusinessClosedDate(parsed.date, h)) || looksLikeHolidayEntry(entry || {});
  }
  function getCalendarGridStart(date){
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = start.getDay();
    start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
    return start;
  }
  function isWeekdayDate(dt){
    const day = dt.getDay();
    return day >= 1 && day <= 5;
  }
  // 마지막 식단 뒤로 같은 주 평일이 휴무면 거기까지 칸을 늘린다(목요일까지 식단, 금요일 성탄절 → 금요일 휴무 카드).
  // 휴무가 아닌 날을 만나면 멈춘다. 다음 주로는 넘어가지 않는다. editor.html 과 같게.
  function gridEndWithClosedDays(lastDate, isClosed){
    const end = new Date(lastDate.getFullYear(), lastDate.getMonth(), lastDate.getDate());
    for(;;){
      const next = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
      if(!isWeekdayDate(next) || !isClosed(next)) return end;
      end.setTime(next.getTime());
    }
  }
  function monthShortLabel(monthObj){ return monthObj.month + '월'; }

  // 받아 온 식단표를 그릴 수 있는 모양으로 다듬는다. 이상한 값이 와도 화면이 깨지지 않게 한다.
  function normalizePayload(raw){
    if(!raw || typeof raw !== 'object' || !Array.isArray(raw.months)) return null;
    const months = raw.months
      .filter(m => m && typeof m === 'object')
      .map((m, index) => ({
        id: asText(m.id) || ('m' + index),
        year: parseInt(m.year, 10) || 0,
        month: parseInt(m.month, 10) || 0,
        title: asText(m.title),
        menuData: Array.isArray(m.menuData) ? m.menuData.filter(e => e && typeof e === 'object') : []
      }));
    const shared = (raw.sharedSettings && typeof raw.sharedSettings === 'object') ? raw.sharedSettings : {};
    return {
      months,
      sharedSettings: {
        tel: asText(shared.tel),
        footerText: asText(shared.footerText),
        noticeText: asText(shared.noticeText),
        originItems: Array.isArray(shared.originItems) ? shared.originItems.filter(o => o && typeof o === 'object').map(o => ({ label:asText(o.label), value:asText(o.value) })) : []
      },
      closedFixed: holidays(raw).fixed,
      closedDated: holidays(raw).dated
    };
  }

  function isNotPublishedYet(status){
    return status === 404 || status === 403;
  }

  // Firestore REST 응답({fields:{payloadJson:{stringValue}}})에서 식단표를 꺼낸다.
  function payloadFromFirestoreDoc(doc){
    const text = doc && doc.fields && doc.fields.payloadJson && doc.fields.payloadJson.stringValue;
    if(typeof text !== 'string' || !text) return null;
    try{ return normalizePayload(JSON.parse(text)); }catch(err){ return null; }
  }

  function startOfDay(date){
    const d = new Date(date.getTime());
    d.setHours(0,0,0,0);
    return d;
  }
  // 처음 보여 줄 달: 오늘 이후 가장 가까운 식단(휴무 제외)이 있는 달 → 이번 달 → 마지막 달.
  function pickDefaultMonthId(payload, today){
    const months = (payload && payload.months) || [];
    if(!months.length) return '';
    const h = holidays(payload);
    const t = startOfDay(today || new Date());
    let best = null;
    months.forEach(m => {
      (m.menuData || []).forEach(entry => {
        if(shouldSkipMenuEntry(entry, m.year, m.month, h)) return;
        const p = parseDateParts(entry.date, m.year, m.month);
        if(p && p.date >= t && (!best || p.date < best.date)) best = { date:p.date, id:m.id };
      });
    });
    if(best) return best.id;
    const current = months.find(m => m.year === t.getFullYear() && m.month === t.getMonth() + 1);
    return (current || months[months.length - 1]).id;
  }

  function renderCard(day){
    const sides = Array.isArray(day.sides) ? day.sides : [];
    return '<div class="ksura-card"><div class="ksura-card-head"><span class="ksura-date">' + escapeHtml(day.date) + '</span><div class="ksura-badge">' + IC.truck + ' ' + escapeHtml(day.arrival || '') + ' 도착</div></div><div class="ksura-card-body"><div><div class="ksura-main">' + IC.main + '<span>' + escapeHtml(day.main || '') + '</span></div><div class="ksura-menu-list"><div class="ksura-menu-item">' + IC.soup + '<div class="ksura-soup">' + escapeHtml(day.soup || '') + '</div></div><div class="ksura-menu-item">' + IC.dot + '<div class="ksura-sides">' + sides.map(s => '<span>· ' + escapeHtml(s) + '</span>').join('') + '</div></div></div></div><div class="ksura-salad">' + IC.leaf + '<span>' + escapeHtml(day.salad || '') + '</span></div></div></div>';
  }
  function renderHolidayCard(dt, label){
    return '<div class="ksura-card ksura-holiday-card"><div class="ksura-card-head"><span class="ksura-date">' + escapeHtml((dt.getMonth() + 1) + '/' + dt.getDate() + ' (' + DOW_KO[dt.getDay()] + ')') + '</span></div><div class="ksura-holiday-body"><div><div class="ksura-holiday-title">' + escapeHtml(label) + ' 휴무</div><div class="ksura-holiday-sub">이날은 식단을 운영하지 않습니다.</div></div></div></div>';
  }

  // 한 달 카드: 월~금 칸에 맞춰 놓고, 식단이 없는 휴무일은 휴무 카드, 그 밖의 빈 날은 빈 칸.
  function buildCards(selected, h){
    const valid = (selected.menuData || []).filter(day => !shouldSkipMenuEntry(day, selected.year, selected.month, h));
    const parsedItems = valid.map(day => ({ day, parsed:parseDateParts(day.date, selected.year, selected.month) })).filter(item => item.parsed);
    const unparsed = valid.filter(day => !parseDateParts(day.date, selected.year, selected.month));
    const closedLabels = new Map();
    (selected.menuData || []).forEach(day => {
      if(!shouldSkipMenuEntry(day, selected.year, selected.month, h)) return;
      const p = parseDateParts(day.date, selected.year, selected.month);
      if(p) closedLabels.set(getDateKey(p.date), holidayLabelFor(p.date, day, h));
    });
    if(!parsedItems.length) return unparsed.map(renderCard).join('');
    parsedItems.sort((a, b) => a.parsed.date - b.parsed.date);
    const byDate = new Map(parsedItems.map(item => [getDateKey(item.parsed.date), item.day]));
    const start = getCalendarGridStart(parsedItems[0].parsed.date);
    const end = gridEndWithClosedDays(parsedItems[parsedItems.length - 1].parsed.date, dt => closedLabels.has(getDateKey(dt)) || isBusinessClosedDate(dt, h));
    let cards = '';
    for(let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)){
      if(!isWeekdayDate(cursor)) continue;
      const entry = byDate.get(getDateKey(cursor));
      const closedLabel = closedLabels.get(getDateKey(cursor)) || (isBusinessClosedDate(cursor, h) ? getBusinessClosedName(cursor, h) : '');
      cards += entry ? renderCard(entry) : (closedLabel ? renderHolidayCard(cursor, closedLabel) : '<div class="ksura-dummy"></div>');
    }
    return cards + unparsed.map(renderCard).join('');
  }

  function renderHtml(payload, activeMonthId){
    if(!payload || !payload.months || !payload.months.length) return '<div class="ksura-state">' + EMPTY_TEXT + '</div>';
    const h = holidays(payload);
    const shared = payload.sharedSettings || {};
    const selected = payload.months.find(m => m.id === activeMonthId) || payload.months[0];
    const tabs = payload.months.length > 1
      ? '<div class="ksura-month-tabs">' + payload.months.map(month => '<button type="button" class="ksura-month-tab' + (month.id === selected.id ? ' on' : '') + '" data-ksura-month="' + escapeHtml(month.id) + '">' + escapeHtml(monthShortLabel(month)) + '</button>').join('') + '</div>'
      : '';
    const notice = shared.noticeText ? '<div class="ksura-notice">' + escapeHtml(shared.noticeText) + '</div>' : '';
    const originItems = shared.originItems || [];
    const origin = originItems.length
      ? '<div class="ksura-origin-box"><div class="ksura-origin-title">' + IC.info + ' 원산지 표기 안내</div><div class="ksura-origin-list">' + originItems.map(o => '<div class="ksura-origin-item"><span class="ksura-origin-label">' + escapeHtml(o.label) + '</span><span>' + escapeHtml(o.value) + '</span></div>').join('') + '</div></div>'
      : '';
    return tabs +
      '<div class="ksura-header"><div class="ksura-info"><span style="font-weight:bold;border-bottom:2px solid #FED7AA;padding-bottom:2px;">' + escapeHtml(selected.title) + '</span> | <div class="ksura-delivery-notice">' + IC.truck + ' 오늘 조리해서 <b>내일 식탁으로</b></div><button type="button" class="ksura-print-btn" data-ksura-print>' + IC.print + ' 인쇄하기</button></div></div>' +
      '<div class="ksura-legend"><div style="color:#5C3A21;font-weight:bold;display:flex;align-items:center;gap:6px;">' + IC.main + ' 메인요리</div><div>' + IC.soup + ' 국</div><div>' + IC.dot + ' 반찬</div><div>' + IC.leaf + ' 매일 샐러드</div></div>' +
      '<div class="ksura-grid">' + buildCards(selected, h) + '</div>' +
      notice +
      origin +
      '<div class="ksura-footer">' + escapeHtml(shared.footerText || '') + '<div class="ksura-line"></div><div class="ksura-tel">' + escapeHtml(shared.tel || '') + '</div></div>';
  }

  // ── 브라우저에서만 쓰는 부분 ───────────────────────────────────────────
  function readCache(){
    try{
      const saved = JSON.parse(window.localStorage.getItem(CACHE_KEY) || 'null');
      return saved && typeof saved.payloadJson === 'string' ? normalizePayload(JSON.parse(saved.payloadJson)) : null;
    }catch(err){ return null; }
  }
  function writeCache(doc){
    try{
      const text = doc.fields.payloadJson.stringValue;
      window.localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt:Date.now(), payloadJson:text }));
    }catch(err){ /* 저장 못 해도 화면은 그린다 */ }
  }
  async function fetchInitial(signal){
    const response = await fetch(INITIAL_URL, { cache:'no-cache', signal });
    if(!response.ok) throw new Error('HTTP ' + response.status);
    const payload = normalizePayload(await response.json());
    if(!payload) throw new Error('식단표 형식이 올바르지 않습니다');
    return payload;
  }
  async function fetchPublished(){
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;
    const signal = controller ? controller.signal : undefined;
    try{
      const response = await fetch(DOC_URL, { cache:'no-store', signal });
      // 404: 아직 한 번도 반영하지 않았다 / 403: 규칙 배포 전. 고정 코드로 바꾸기 전 식단표를 보여 준다.
      // (인터넷이 끊긴 때는 여기로 오지 않는다. 지난 식단표를 새것처럼 보이지 않게.)
      if(isNotPublishedYet(response.status)) return { payload:await fetchInitial(signal), doc:null };
      if(!response.ok) throw new Error('HTTP ' + response.status);
      const doc = await response.json();
      const payload = payloadFromFirestoreDoc(doc);
      if(!payload) throw new Error('식단표 형식이 올바르지 않습니다');
      return { payload, doc };
    }finally{
      if(timer) clearTimeout(timer);
    }
  }

  function injectStyle(){
    if(document.getElementById('gjs-menu-widget-style')) return;
    const style = document.createElement('style');
    style.id = 'gjs-menu-widget-style';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
    if(!document.querySelector('link[href*="Gowun+Batang"]')){
      const font = document.createElement('link');
      font.rel = 'stylesheet';
      font.href = 'https://fonts.googleapis.com/css2?family=Gowun+Batang:wght@400;700&display=swap';
      (document.head || document.documentElement).appendChild(font);
    }
  }

  function mount(area){
    if(area.__gjsMenuMounted) return;
    area.__gjsMenuMounted = true;
    let payload = null;
    let activeMonthId = '';
    const draw = () => { area.innerHTML = renderHtml(payload, activeMonthId); };
    const showState = (text, retry) => {
      area.innerHTML = '<div class="ksura-state">' + escapeHtml(text) + (retry ? '<div><button type="button" class="ksura-retry-btn" data-ksura-retry>다시 불러오기</button></div>' : '') + '</div>';
    };
    area.addEventListener('click', event => {
      const target = event.target && event.target.closest ? event.target.closest('[data-ksura-month],[data-ksura-print],[data-ksura-retry]') : null;
      if(!target) return;
      if(target.hasAttribute('data-ksura-month')){
        activeMonthId = target.getAttribute('data-ksura-month');
        draw();
      } else if(target.hasAttribute('data-ksura-print')){
        window.print();
      } else {
        load();
      }
    });
    async function load(){
      showState(LOADING_TEXT, false);
      try{
        const result = await fetchPublished();
        payload = result.payload;
        if(result.doc) writeCache(result.doc);
      }catch(err){
        // 인터넷이 잠깐 끊겼으면 이 손님이 전에 본 식단표라도 보여 준다.
        payload = readCache();
        if(!payload){ showState(FAIL_TEXT, true); return; }
      }
      activeMonthId = pickDefaultMonthId(payload, new Date());
      draw();
    }
    load();
  }

  function init(){
    injectStyle();
    document.querySelectorAll('#ksura-render-area, [data-gjs-menu]').forEach(mount);
  }

  function boot(){
    if(typeof document === 'undefined') return;
    if(window.__gjsMenuWidgetLoaded){ init(); return; }
    window.__gjsMenuWidgetLoaded = true;
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  return {
    DOC_URL,
    INITIAL_URL,
    CSS,
    isNotPublishedYet,
    boot,
    normalizePayload,
    payloadFromFirestoreDoc,
    pickDefaultMonthId,
    renderHtml,
    parseDateParts
  };
});
