// 주간 수라상 식단표 그림(상세페이지용). 예전 menu.html 이 하던 일을 식단표 편집기가 한다.
// 편집기에 든 식단으로 월~금 다섯 칸을 채우고, 예전 menu.html 과 같은 마크업·글꼴로
// iframe 안에 그린 뒤 html-to-image 로 1720×2200 PNG 를 만든다.
// 예전처럼 카톡 캡처를 AI 로 읽거나 손으로 다시 칠 필요가 없다.
(function(root, factory){
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.GjsWeeklyMenu = api;
})(typeof self !== 'undefined' ? self : this, function(){
  const DOW = ['일','월','화','수','목','금','토'];
  const DAY_IDS = ['mon','tue','wed','thu','fri'];
  const DAY_NAMES = ['월요일','화요일','수요일','목요일','금요일'];
  const WIDTH = 860;
  const HEIGHT = 1100;
  const PIXEL_RATIO = 2;
  const BACKGROUND = '#FAF8F5';
  const TAILWIND_URL = 'https://cdn.tailwindcss.com';
  const HTML_TO_IMAGE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html-to-image/1.11.11/html-to-image.min.js';
  const PRETENDARD_URL = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/static/pretendard.css';

  const text = value => (value === null || value === undefined ? '' : String(value)).replace(/\s+/g, ' ').trim();
  function escapeHtml(value){
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function startOfDay(date){
    const d = new Date(date.getTime());
    d.setHours(0, 0, 0, 0);
    return d;
  }
  function addDays(date, days){
    const d = new Date(date.getTime());
    d.setDate(d.getDate() + days);
    return d;
  }
  function mondayOf(date){
    const d = startOfDay(date);
    const dow = d.getDay();
    return addDays(d, dow === 0 ? -6 : 1 - dow);
  }
  function dateKey(date){
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }
  // 편집기와 같은 표기: 12/7 (월)
  function formatDate(date){
    return (date.getMonth() + 1) + '/' + date.getDate() + ' (' + DOW[date.getDay()] + ')';
  }
  function arrivalText(entry, date){
    const arrival = text(entry && entry.arrival);
    if(!arrival) return formatDate(addDays(date, 1)) + ' 도착';
    return /도착$/.test(arrival) ? arrival : arrival + ' 도착';
  }
  // 휴무 카드 문구. 이름이 없으면 예전 menu.html 의 기본 문구.
  function holidayMessage(label){
    const name = text(label).replace(/[.。]+$/, '');
    if(!name) return '공휴일로 인하여 휴무입니다.';
    return /휴무|휴가|휴일|쉽니다/.test(name) ? name + '입니다.' : name + ' 휴무입니다.';
  }

  // items: [{date: Date, entry}] — 편집기 모든 달의 식단.
  // opts.closedName(date): 법정·자체 휴무일이면 이름, 아니면 ''.
  // opts.looksLikeHoliday(entry): 「휴무」처럼 적어 둔 식단인지.
  // opts.holidayLabel(date, entry): 휴무 카드에 쓸 이름.
  function buildWeeks(items, opts){
    const options = opts || {};
    const closedName = options.closedName || (() => '');
    const looksLikeHoliday = options.looksLikeHoliday || (() => false);
    const holidayLabel = options.holidayLabel || ((date, entry) => closedName(date) || text(entry && entry.main));
    const byDate = new Map();
    const mondays = new Map();
    (items || []).forEach(item => {
      if(!item || !(item.date instanceof Date) || isNaN(item.date)) return;
      const day = startOfDay(item.date);
      const dow = day.getDay();
      if(dow === 0 || dow === 6) return;
      const key = dateKey(day);
      if(!byDate.has(key)) byDate.set(key, item.entry || {});
      const monday = mondayOf(day);
      mondays.set(dateKey(monday), monday);
    });
    return [...mondays.values()].sort((a, b) => a - b).map(monday => {
      const days = DAY_IDS.map((id, index) => {
        const date = addDays(monday, index);
        const entry = byDate.get(dateKey(date));
        const base = { id, dayName: DAY_NAMES[index], isEmpty: false, date: formatDate(date), arrival: '', isHoliday: false, holidayMessage: '', main: '', soup: '', sides: '', salad: '' };
        if(closedName(date) || (entry && looksLikeHoliday(entry))){
          return { ...base, isHoliday: true, holidayMessage: holidayMessage(holidayLabel(date, entry)) };
        }
        if(!entry) return { ...base, isEmpty: true };
        return {
          ...base,
          arrival: arrivalText(entry, date),
          main: text(entry.main),
          soup: text(entry.soup),
          sides: (Array.isArray(entry.sides) ? entry.sides : String(entry.sides || '').split(',')).map(text).filter(Boolean).join(', '),
          salad: text(entry.salad)
        };
      });
      const friday = addDays(monday, 4);
      return { key: dateKey(monday), monday, days, label: formatDate(monday) + ' ~ ' + formatDate(friday) };
    });
  }

  // 오늘이 든 주 → 그다음 주 → 마지막 주 순서로 처음 보여 줄 주를 고른다.
  function defaultWeekIndex(weeks, today){
    if(!weeks || !weeks.length) return -1;
    const now = startOfDay(today || new Date());
    const index = weeks.findIndex(week => addDays(week.monday, 4) >= now);
    return index >= 0 ? index : weeks.length - 1;
  }
  function relativeLabel(week, today){
    const diff = Math.round((week.monday - mondayOf(today || new Date())) / 86400000 / 7);
    if(diff === 0) return '이번 주';
    if(diff === 1) return '다음 주';
    if(diff === -1) return '지난주';
    return '';
  }
  function fileName(week){
    return '궁중수라간_주간식단표_' + (week && week.key ? week.key : dateKey(new Date())) + '.png';
  }

  // ── 예전 menu.html 의 카드 마크업 그대로(글자만 이스케이프) ──
  function cardHtml(menu){
    if(menu.isEmpty){
      return `
                        <div class="bg-transparent rounded-2xl border-2 border-dashed border-[#E5E7EB] flex flex-col items-center justify-center h-[285px] opacity-70">
                            <span class="text-gray-300 text-sm font-semibold tracking-widest">공 란</span>
                        </div>
                    `;
    }
    let cardBodyHTML = '';
    if(menu.isHoliday){
      cardBodyHTML = `
                        <div class="flex-1 flex flex-col items-center justify-center bg-[#FAF8F5] rounded-xl border border-dashed border-[#D97706] mb-1 p-4 text-center">
                            <div class="text-[32px] mb-2">🏖️</div>
                            <div class="text-[17px] font-extrabold text-[#2D2A26] mb-1 whitespace-nowrap">휴무 안내</div>
                            <div class="text-[14px] font-medium text-[#6B655E] whitespace-nowrap">${escapeHtml(menu.holidayMessage || '휴무입니다.')}</div>
                        </div>
                    `;
    } else {
      const sidesArray = menu.sides ? menu.sides.split(',').map(s => s.trim()).filter(s => s.length > 0) : [];
      const sidesHTML = sidesArray.map(side => `
                        <li class="flex items-start text-[14.5px] text-[#4A4540] leading-tight mb-[4px]">
                            <span class="w-[4px] h-[4px] bg-[#9CA3AF] rounded-full mr-2.5 mt-[7.5px] shrink-0"></span>
                            <span class="flex-1 whitespace-nowrap overflow-visible">${escapeHtml(side)}</span>
                        </li>
                    `).join('');
      cardBodyHTML = `
                        <div class="flex flex-col gap-3 flex-1 mb-2">
                            <div class="flex items-center">
                                <span class="bg-[#EBF5FF] text-[#0369A1] font-bold text-[13.5px] w-[52px] h-[26px] flex items-center justify-center rounded-md shrink-0 mr-3">메인</span>
                                <span class="text-[16px] font-bold text-[#1e293b] whitespace-nowrap overflow-visible mt-[1px]">${escapeHtml(menu.main)}</span>
                            </div>
                            <div class="flex items-center">
                                <span class="bg-[#F0FDF4] text-[#15803D] font-bold text-[13.5px] w-[52px] h-[26px] flex items-center justify-center rounded-md shrink-0 mr-3">국물</span>
                                <span class="text-[15.5px] font-bold text-[#334155] whitespace-nowrap overflow-visible mt-[1px]">${escapeHtml(menu.soup)}</span>
                            </div>
                            <div class="flex items-start">
                                <span class="bg-[#F3F4F6] text-[#4B5563] font-bold text-[13.5px] w-[52px] h-[26px] flex items-center justify-center rounded-md shrink-0 mr-3">반찬</span>
                                <ul class="flex flex-col w-full pt-[2px]">${sidesHTML}</ul>
                            </div>
                        </div>
                        <div class="mt-auto bg-[#F8FAFCEE] rounded-xl px-4 py-3 flex items-center border border-slate-100">
                            <span class="bg-[#F1F5F9] text-[#475569] font-bold text-[13px] w-[52px] h-[26px] flex items-center justify-center rounded-md shrink-0 mr-3">샐러드</span>
                            <span class="text-[14.5px] font-bold text-[#334155] whitespace-nowrap overflow-visible mt-[1px]">${escapeHtml(menu.salad)}</span>
                        </div>
                    `;
    }
    return `
                    <div class="bg-white rounded-2xl p-5 shadow-[0_4px_20px_rgba(0,0,0,0.03)] border ${menu.isHoliday ? 'border-red-100' : 'border-[#F0EBE1]'} flex flex-col h-[285px]">
                        <div class="flex justify-between items-center mb-3">
                            <h2 class="text-[22px] font-bold ${menu.isHoliday ? 'text-[#8C8273]' : 'text-[#2D2A26]'} tracking-tight whitespace-nowrap">${escapeHtml(menu.date)}</h2>
                            ${menu.isHoliday ? '' : `
                            <span class="bg-[#FFF8F0] text-[#D97706] text-[13px] font-bold px-3 py-1.5 rounded-full flex items-center justify-center gap-1 border border-[#FDE6D5] whitespace-nowrap shrink-0">
                                🚚 ${escapeHtml(menu.arrival)}
                            </span>
                            `}
                        </div>
                        <hr class="border-t border-dashed border-gray-200 mb-3">
                        ${cardBodyHTML}
                    </div>
                `;
  }
  const BRAND_CARD = `
                <div class="bg-[#2D2A26] rounded-2xl p-5 shadow-lg flex flex-col justify-center items-center text-center h-[285px]">
                    <div class="w-10 h-10 bg-[#D97706] rounded-full flex items-center justify-center mb-3 text-white text-xl">🍲</div>
                    <h3 class="text-white text-[19px] font-bold mb-2.5 whitespace-nowrap">건강한 한 주의 시작</h3>
                    <p class="text-[#D1D5DB] text-[14px] leading-relaxed break-keep">
                        궁중수라간은 신선한 식재료와 정성 어린 조리로 고객님의 식탁에 품격을 더합니다.<br><br>
                        <span class="text-[#FDE6D5] font-semibold">정기 구독으로 매일 새로운<br>맛의 즐거움을 경험하세요.</span>
                    </p>
                </div>
            `;
  function cardsHtml(days){
    return (days || []).map(cardHtml).join('') + BRAND_CARD;
  }
  function pageHtml(days){
    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<script src="${TAILWIND_URL}"></script>
<script src="${HTML_TO_IMAGE_URL}"></script>
<style>
@import url('${PRETENDARD_URL}');
html,body{margin:0;padding:0;background:transparent;}
body{font-family:'Pretendard', -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Helvetica Neue', 'Segoe UI', 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif;}
#capture-area{width:${WIDTH}px;height:${HEIGHT}px;background-color:${BACKGROUND};position:relative;flex-shrink:0;padding-bottom:20px;word-break:keep-all;}
</style>
</head>
<body>
<div id="capture-area">
  <div class="h-[120px] flex flex-col items-center justify-center border-b border-[#E8E4DF] mb-6 relative">
    <h1 class="text-[32px] font-extrabold text-[#2D2A26] tracking-tight mb-1.5 whitespace-nowrap">
      주간 수라상 식단표
    </h1>
    <p class="text-[#6B655E] text-[16px] font-medium whitespace-nowrap">정성을 다해 담아낸 궁중수라간의 건강한 한 끼</p>
    <div class="absolute bottom-0 left-1/2 transform -translate-x-1/2 w-24 h-1 bg-[#D97706]"></div>
  </div>
  <div class="px-8 grid grid-cols-2 gap-x-6 gap-y-4" id="menu-grid">${cardsHtml(days)}</div>
</div>
</body>
</html>`;
  }

  // ── 브라우저 ──
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  function frameLoaded(iframe){
    return new Promise(resolve => {
      const done = () => { iframe.removeEventListener('load', done); resolve(); };
      iframe.addEventListener('load', done);
    });
  }
  // iframe 에 그리고, Tailwind 스타일·글꼴이 다 들어올 때까지 기다린다.
  async function mount(iframe, days, timeoutMs){
    const loaded = frameLoaded(iframe);
    iframe.srcdoc = pageHtml(days);
    await loaded;
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const limit = Date.now() + (timeoutMs || 15000);
    while(Date.now() < limit){
      const grid = doc && doc.getElementById('menu-grid');
      if(grid && win.getComputedStyle(grid).display === 'grid' && win.htmlToImage) break;
      await wait(100);
    }
    const grid = doc && doc.getElementById('menu-grid');
    if(!grid || win.getComputedStyle(grid).display !== 'grid' || !win.htmlToImage){
      throw new Error('그림 도구(Tailwind·html-to-image)를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
    try{
      await Promise.all(['500', '600', '700', '800'].map(weight => doc.fonts.load(weight + ' 16px Pretendard')));
      await doc.fonts.ready;
    }catch(err){ /* 글꼴을 못 받아도 기본 글꼴로 그린다 */ }
    await wait(300);
    return doc.getElementById('capture-area');
  }
  async function toBlob(iframe){
    const win = iframe.contentWindow;
    const area = iframe.contentDocument && iframe.contentDocument.getElementById('capture-area');
    if(!area || !win.htmlToImage) throw new Error('미리보기를 먼저 그려야 합니다.');
    const blob = await win.htmlToImage.toBlob(area, {
      pixelRatio: PIXEL_RATIO,
      backgroundColor: BACKGROUND,
      style: { transform: 'none' },
      cacheBust: true
    });
    if(!blob) throw new Error('그림을 만들지 못했습니다.');
    return blob;
  }
  async function download(iframe, name){
    const blob = await toBlob(iframe);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return blob;
  }

  return {
    WIDTH, HEIGHT, PIXEL_RATIO, DAY_IDS,
    buildWeeks, defaultWeekIndex, relativeLabel, holidayMessage, formatDate, fileName,
    cardsHtml, pageHtml, mount, toBlob, download
  };
});
