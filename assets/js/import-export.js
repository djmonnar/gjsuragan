// ════════════════════════════════════════
// 택배 내보내기
// ════════════════════════════════════════
function genExport(){
  const date=document.getElementById('expDate').value, sf=document.getElementById('expSet').value, tf=document.getElementById('expType').value;
  if(!date){toast('날짜를 선택해주세요','er');return;}
  let list=listFor(date);
  if(sf) list=list.filter(c=>c.set===sf);
  if(tf) list=list.filter(c=>c.orderType===tf);
  const tb=document.getElementById('expTbl');
  if(!list.length){
    document.getElementById('expTxt').textContent='해당 날짜 배송 없음.';
    tb.innerHTML=`<tr><td colspan="6"><div class="empty">배송 건 없음</div></td></tr>`;
    return;
  }
  tb.innerHTML=list.map((c,i)=>`<tr>
    <td style="color:var(--text3);">${i+1}</td><td style="white-space:nowrap;"><strong>${escHtml(c.name)}</strong></td>
    <td style="white-space:nowrap;">${escHtml(c.phone)}</td>
    <td style="font-size:11px;">${escHtml(c.addr)}</td>
    <td><span class="badge ${productBadgeClass(c.productId||c.set)}">${escHtml(productLabel(c.productId||c.set))}</span></td>
    <td style="font-size:11px;color:var(--text2);">${escHtml(c.request||'')}</td>
  </tr>`).join('');
  const directList  = list.filter(c=>c.isDirect);
  const courierList = list.filter(c=>!c.isDirect);
  let txt=`===== 궁중수라간 발송 목록 =====\n날짜  : ${date} (${DAYS[dow(date)]}요일)\n총 ${list.length}건 (직배송 ${directList.length}건 / 택배 ${courierList.length}건)\n생성  : ${new Date().toLocaleString('ko-KR')}\n`;

  if(directList.length){
    txt+=`\n${'━'.repeat(40)}\n🚗 직배송 (${directList.length}건)\n${'─'.repeat(40)}`;
    directList.forEach((c,i)=>{
      txt+=`\n[직${String(i+1).padStart(2,'0')}] ${c.name}\n     전화: ${c.phone}\n     주소: ${c.addr}\n     상품: ${productLabel(c.productId||c.set)}`;
      if(c.qty&&c.qty>1) txt+=` x${c.qty}개`;
      if(c.door)    txt+=`\n     현관: ${c.door}`;
      if(c.request) txt+=`\n     요청: ${c.request}`;
      txt+='\n';
    });
  }
  if(courierList.length){
    txt+=`\n${'━'.repeat(40)}\n택배 (${courierList.length}건)\n${'─'.repeat(40)}`;
    courierList.forEach((c,i)=>{
      txt+=`\n[택${String(i+1).padStart(2,'0')}] ${c.name} (${c.orderType==='once'?'선택':'정기'})\n     전화: ${c.phone}\n     주소: ${c.addr}\n     상품: ${productLabel(c.productId||c.set)}`;
      if(c.qty&&c.qty>1) txt+=` x${c.qty}개`;
      if(c.door)    txt+=`\n     현관: ${c.door}`;
      if(c.request) txt+=`\n     요청: ${c.request}`;
      txt+='\n';
    });
  }
  txt+=`\n${'━'.repeat(40)}\nEND`;
  document.getElementById('expTxt').textContent=txt;
}
function copyExp(){navigator.clipboard.writeText(document.getElementById('expTxt').textContent).then(()=>toast('복사됨!','ok'));}
function dlExp(){
  const date=document.getElementById('expDate').value||todayStr();
  const blob=new Blob([document.getElementById('expTxt').textContent],{type:'text/plain;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`궁중수라간_발송목록_${date}.txt`;a.click();
  toast('파일 저장 완료','ok');
}

function openImwebPasteTool(){
  goTab('import');
  setTimeout(()=>{
    const area=document.getElementById('pasteArea');
    if(area){
      area.focus();
      area.scrollIntoView({behavior:'smooth',block:'center'});
    }
  },80);
}

// ════════════════════════════════════════
// 텍스트 파싱
// ════════════════════════════════════════
function parseText(){
  const raw=document.getElementById('pasteArea').value.trim();
  if(!raw){toast('텍스트를 붙여넣어 주세요','er');return;}
  const lines=raw.split('\n').map(l=>l.trim()).filter(Boolean);

  const phoneReg=/01[016789]-?\d{3,4}-?\d{4}/;
  const addrReg=/\(?\d{5}\)?\s+.+/;
  const keyLabels='이름|주문자|수령자|연락처|휴대폰|전화|주소|배송지|공동\\s*현관\\s*비밀번호|공동\\s*현관|현관번호|현관|비밀번호|요청사항|특이사항|메모|내부\\s*메모|상품|세트|배송\\s*주기|주기|배송\\s*일정|일정|총\\s*구독\\s*횟수|총\\s*횟수|횟수|시작일|배송방식|상태|주문번호|총\\s*결제\\s*금액|최종\\s*주문\\s*금액|결제\\s*금액|총\\s*금액';
  function cleanParsedValue(v){
    return String(v||'')
      .replace(/\s+/g,' ')
      .replace(/^\s*[:：]\s*/,'')
      .trim();
  }
  function stripFieldLabel(v){
    return cleanParsedValue(v).replace(new RegExp(`^\\s*(?:${keyLabels})\\s*[:：]\\s*`,'i'),'').trim();
  }
  function normalizeDoorValue(v){
    return cleanParsedValue(v)
      .replace(/^(?:공동\s*)?현관\s*비밀번호\s*[:：]?\s*/i,'')
      .replace(/^비밀번호\s*[:：]?\s*/i,'')
      .split(/[|｜]|\s{2,}|\n/)[0]
      .trim();
  }
  function explicitField(labelRe){
    const re=new RegExp(`(?:^|\\n)\\s*(?:${labelRe})\\s*[:：]\\s*([\\s\\S]*?)(?=(?:\\n\\s*(?:${keyLabels})\\s*[:：])|(?:\\s+(?:${keyLabels})\\s*[:：])|$)`,'i');
    const m=raw.match(re);
    return m ? cleanParsedValue(m[1]) : '';
  }
  function phoneDigits(phone){
    return String(phone||'').replace(/\D/g,'');
  }
  function findExistingCustomerByNamePhone(name, phone){
    const n=String(name||'').trim();
    const p=phoneDigits(phone);
    const source=Array.isArray(window.custs) ? window.custs : (typeof custs !== 'undefined' && Array.isArray(custs) ? custs : []);
    if(!n||!p||!source.length) return null;
    return source.find(c=>String(c.name||'').trim()===n&&phoneDigits(c.phone)===p) || null;
  }
  const explicitAmountText = explicitField('총\\s*결제\\s*금액|최종\\s*주문\\s*금액|결제\\s*금액|총\\s*금액')
    || (raw.match(/(?:총\s*결제\s*금액|최종\s*주문\s*금액|결제\s*금액|총\s*금액)\s*[:：]?\s*([₩\d][\d,]*\s*원?)/i)?.[1] || '');
  const parsedAmount = normalizeOrderAmount(explicitAmountText);

  // ── 전화번호: 마지막 등장 번호 (배송지 정보 기준) ──
  const allPhones=[];
  for(let i=0;i<lines.length;i++){
    const m=lines[i].match(phoneReg);
    if(m) allPhones.push({phone:m[0],idx:i});
  }
  const explicitPhone=explicitField('연락처|휴대폰|전화');
  const mainPhone = explicitPhone.match(phoneReg)?.[0] || (allPhones.length ? allPhones[allPhones.length-1].phone : '');
  const lastPhoneIdx = allPhones.length ? allPhones[allPhones.length-1].idx : -1;

  // ── 이름: 마지막 전화번호 바로 위 줄 ──
  let mainName=stripFieldLabel(explicitField('이름|주문자|수령자'));
  if(lastPhoneIdx>0){
    let cand=lines[lastPhoneIdx-1].replace(/\s*\(비회원\)\s*/g,'').trim();
    cand=stripFieldLabel(cand);
    if(!mainName&&!/[0-9]{6,}|오전|오후|취소|완료|주문|배송|결제|원$/.test(cand)&&cand.length>=1&&cand.length<=15)
      mainName=cand;
  }

  // ── 주소 ──
  let mainAddr=stripFieldLabel(explicitField('주소|배송지'));
  for(const l of lines){
    if(!mainAddr&&addrReg.test(l)){ mainAddr=l.replace(/^\(?\d{5}\)?\s*/,'').trim(); break; }
  }

  // ── 파이프(|) 구분 옵션 라인 파싱 ──
  // 형식: "현관비밀번호(없으면 x): #1303#|세트 선택(필수): B세트|횟수 선택(필수): 주 1회(총 4회)|배송 요일 선택: 수요일 조리 - 수요일 도착"
  const DAYS_KO={'월':1,'화':2,'수':3,'목':4,'금':5,'토':6,'일':0};
  let opts={};
  function fmtDate(dt){
    return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
  }
  function sameDay(a,b){
    return a&&b&&a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate();
  }
  function daysFromText(text){
    const out=[];
    const chars=String(text||'').match(/[월화수목금토일]/g)||[];
    chars.forEach(ch=>{
      const day=DAYS_KO[ch];
      if(day!==undefined&&!out.includes(day)) out.push(day);
    });
    return out;
  }
  function sameDays(a,b){
    return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
  }
  function parseScheduleOption(val){
    const s=String(val||'').trim();
    if(!s) return null;
    const parts=s.split(/\s*(?:->|→|[-–—~])\s*/).filter(Boolean);
    const cookPart=parts.find(p=>/조리/.test(p))||parts[0]||s;
    const arrivePart=parts.find(p=>/도착|배송/.test(p))||parts[1]||'';
    const cookDays=daysFromText(cookPart);
    const arriveDays=daysFromText(arrivePart);
    if(!cookDays.length&&!arriveDays.length) return null;
    return {
      cookDays:cookDays.length?cookDays:arriveDays,
      arriveDays:arriveDays.length?arriveDays:cookDays,
    };
  }
  function nextScheduleDate(base, days, forceFuture){
    if(!Array.isArray(days)||!days.length) return '';
    const start=new Date(base.getFullYear(), base.getMonth(), base.getDate());
    for(let offset=0;offset<14;offset++){
      const dt=new Date(start);
      dt.setDate(start.getDate()+offset);
      if(days.includes(dt.getDay())){
        if(forceFuture&&sameDay(dt,start)) continue;
        return fmtDate(dt);
      }
    }
    return '';
  }
  function parseOrderBaseDate(){
    for(const l of lines){
      let m=l.match(/^(\d{2})-(\d{2})-(\d{2})\s*(오전|오후)?\s*(\d{1,2})?:?(\d{2})?/);
      if(m){
        const year=2000+parseInt(m[1],10);
        const month=parseInt(m[2],10);
        const day=parseInt(m[3],10);
        let hour=parseInt(m[5]||'0',10);
        const minute=parseInt(m[6]||'0',10);
        if(m[4]==='오후'&&hour<12) hour+=12;
        if(m[4]==='오전'&&hour===12) hour=0;
        const dt=new Date(year, month-1, day, hour, minute);
        if(dt.getFullYear()===year&&dt.getMonth()+1===month&&dt.getDate()===day) return dt;
      }
      m=l.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if(m){
        const dt=new Date(parseInt(m[1],10), parseInt(m[2],10)-1, parseInt(m[3],10));
        if(!Number.isNaN(dt.getTime())) return dt;
      }
    }
    return new Date();
  }
  function parseHopeDateValue(val){
    const s=String(val||'').trim();
    const base=parseOrderBaseDate();
    let y=base.getFullYear();
    let mo=null, d=null;
    let dayOnly=false;
    let m=s.match(/(\d{1,2})월[\s\.\-]*(\d{1,2})일/)
       || s.match(/^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?:\D.*)?$/);
    if(m){
      mo=parseInt(m[1],10);
      d=parseInt(m[2],10);
    } else {
      m=s.match(/^(\d{1,2})\s*일(?:\D.*)?$/);
      if(m){
        mo=base.getMonth()+1;
        d=parseInt(m[1],10);
        dayOnly=true;
      }
    }
    if(!mo||!d) return '';
    if(dayOnly){
      const candidate=new Date(y, mo-1, d);
      const baseDate=new Date(base.getFullYear(), base.getMonth(), base.getDate());
      if(candidate<baseDate){
        mo++;
        if(mo>12){ mo=1; y++; }
      }
    }
    const dt=new Date(y, mo-1, d);
    if(dt.getFullYear()!==y||dt.getMonth()+1!==mo||dt.getDate()!==d) return '';
    return `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
  }
  for(const l of lines){
    if(!l.includes('|')||!l.includes(':')) continue;
    const segs=l.split('|').map(s=>s.trim());
    if(segs.length<2) continue;
    for(const seg of segs){
      const ci=seg.indexOf(':');
      if(ci===-1) continue;
      const key=seg.slice(0,ci).replace(/\([^)]*\)/g,'').trim();
      const val=seg.slice(ci+1).trim();
      if(/배송\s*희망\s*(날짜|일)|배송희망(날짜|일)/i.test(key)){
        const date=parseHopeDateValue(val);
        if(date) opts.onceDate=date;
        opts.isDirect=true;
      } else if(/현관|비밀번호/i.test(key)){
        if(val) opts.door=normalizeDoorValue(val);
      } else if(/세트\s*선택|상품/i.test(key)){
        const sm=val.match(/([ABC])세트/i); if(sm) opts.set=sm[1].toUpperCase();
      } else if(/횟수|주기/i.test(key)){
        const fm=val.match(/주\s*(\d+)\s*회/i); if(fm) opts.type=parseInt(fm[1]);
        const tm=val.match(/총\s*(\d+)\s*회/i); if(tm) opts.total=parseInt(tm[1]);
      } else if(/배송\s*요일/i.test(key)){
        const parsed=parseScheduleOption(val);
        if(parsed){
          opts.cookDays=parsed.cookDays;
          opts.arriveDays=parsed.arriveDays;
          opts.isDirect=sameDays(parsed.cookDays, parsed.arriveDays);
        }
      }
    }
    if(opts.door||opts.set||opts.type||opts.onceDate) break; // 옵션 라인 찾았으면 중단
  }
  const explicitSet=explicitField('세트|상품');
  if(explicitSet&&!opts.set){
    const sm=explicitSet.match(/([ABC])\s*세트/i);
    if(sm) opts.set=sm[1].toUpperCase();
  }
  const explicitFreq=explicitField('배송\\s*주기|주기');
  if(explicitFreq&&!opts.type){
    const fm=explicitFreq.match(/주\s*(\d+)\s*회/i) || explicitFreq.match(/(\d+)\s*회/);
    if(fm) opts.type=parseInt(fm[1],10);
  }
  const explicitTotal=explicitField('총\\s*구독\\s*횟수|총\\s*횟수|횟수');
  if(explicitTotal&&!opts.total){
    const tm=explicitTotal.match(/(\d+)\s*회?/) || explicitTotal.match(/^(\d+)$/);
    if(tm) opts.total=parseInt(tm[1],10);
  }
  const explicitSchedule=explicitField('배송\\s*일정|일정');
  if(explicitSchedule&&!opts.cookDays){
    const parsed=parseScheduleOption(explicitSchedule);
    if(parsed){
      opts.cookDays=parsed.cookDays;
      opts.arriveDays=parsed.arriveDays;
      opts.isDirect=sameDays(parsed.cookDays, parsed.arriveDays);
    }
  }
  const explicitStart=explicitField('시작일');
  if(explicitStart){
    const startDate=parseHopeDateValue(explicitStart) || (explicitStart.match(/^\d{4}-\d{2}-\d{2}$/) ? explicitStart : '');
    if(startDate) opts.startDate=startDate;
  }
  const explicitDeliveryMethod=explicitField('배송방식');
  if(/직접\s*배송|직배송/.test(explicitDeliveryMethod)) opts.isDirect=true;
  if(/택배/.test(explicitDeliveryMethod)) opts.isDirect=false;
  // SCH 인덱스 역산 (모달 자동선택용)
  if(opts.type&&opts.cookDays){
    const schList=SCH[String(opts.type)]||[];
    const idx=schList.findIndex(s=>s.c.join(',')===opts.cookDays.join(','));
    if(idx!==-1) opts.schIdx=idx;
    if(opts.isDirect) opts.arriveDays=[...opts.cookDays];
  }

  // ── 현관번호 / 요청사항 ──
  let door=opts.door||normalizeDoorValue(explicitField('공동\\s*현관\\s*비밀번호|공동\\s*현관|현관번호|현관|비밀번호')), request=stripFieldLabel(explicitField('요청사항|특이사항'));
  for(let i=0;i<lines.length;i++){
    const l=lines[i];
    if(/공동\s*현관|현관|비밀번호/i.test(l)&&!door){
      const fullText=l+' '+(lines[i+1]||'');
      // "현관[...]: 값" 형태에서 콜론 뒤 값 추출, | 구분자에서 멈춤
      const m=fullText.match(/공동\s*현관[^:：\n]*[:：]\s*(.+)/i)
             ||fullText.match(/현관[^:：\n]*[:：]\s*(.+)/i)
             ||fullText.match(/비밀번호[^:：\n]*[:：]\s*(.+)/i);
      if(m){
        door=normalizeDoorValue(m[1]);
      } else {
        door=normalizeDoorValue(fullText);
      }
    }
    if(!request&&/배송\s*전|미리\s*연락|부재|문\s*앞|두고\s*가|놓아/i.test(l)) request=l;
  }
  if(/^-+$/.test(door)) door='';
  if(/^-+$/.test(request)) request='';

  // ── 공통 주문번호 ──
  let parsedOrderNum='';
  for(const l of lines){
    if(/^\d{15,20}$/.test(l)){ parsedOrderNum=l; break; }
  }
  if(!parsedOrderNum){
    const om=raw.match(/주문\s*번호\s*[:：]?\s*(\d{12,20})/) || raw.match(/주문번호\s*[:：]?\s*(\d{12,20})/);
    if(om) parsedOrderNum=om[1];
  }
  parsedOrderNum=stripFieldLabel(explicitField('주문번호'))||parsedOrderNum;

  // ── 복수 주문 감지: "-001", "-002" 등 섹션번호로 분리 ──
  // 섹션번호 패턴: 주문번호-001, 주문번호-002 ...
  const sectionPat=/^\d{10,}-\d{3}$/;
  const sectionIdxs=[];
  for(let i=0;i<lines.length;i++){
    if(sectionPat.test(lines[i])) sectionIdxs.push(i);
  }

  // 날짜 파싱 헬퍼: "3월 27일 금요일" → "2026-03-27"
  function parseDateKo(str){
    const m=str.match(/(\d{1,2})월[\s\.\-]*(\d{1,2})일/);
    if(!m) return parseHopeDateValue(str);
    const y=new Date().getFullYear();
    const mo=String(m[1]).padStart(2,'0');
    const d=String(m[2]).padStart(2,'0');
    return `${y}-${mo}-${d}`;
  }

  // 상품ID 파싱 헬퍼
  function parseProduct(str){
    if(/[ABC]세트/i.test(str)){
      const m=str.match(/([ABC])세트/i); return m?m[1].toUpperCase():'';
    }
    if(/수제.*돼지.*갈비|돼지.*양념.*갈비|수제양념돼지갈비/i.test(str)) return 'pork_rib';
    if(/양념.*LA.*갈비|LA.*갈비|라갈비/i.test(str)) return 'beef_la';
    return '';
  }

  // ── 섹션이 2개 이상 → 복수 주문 ──
  if(sectionIdxs.length>=2){
    const orders=[];
    for(let si=0;si<sectionIdxs.length;si++){
      const from=sectionIdxs[si];
      const to=si+1<sectionIdxs.length ? sectionIdxs[si+1] : lines.length;
      const seg=lines.slice(from,to);
      // 날짜: "3월 XX일" 패턴
      let onceDate=''; let prodId=''; let qty=1;
      for(const l of seg){
        if(!onceDate) onceDate=parseDateKo(l);
        if(!prodId) prodId=parseProduct(l);
        const qm=l.match(/^(\d+)\s*개$/);
        if(qm) qty=parseInt(qm[1])||1;
      }
      if(prodId||onceDate) orders.push({onceDate,prodId,qty});
    }
    // 복수주문 결과 표시
    parsedData={
      _multi: true,
      orders,
      name: mainName, phone: mainPhone,
      addr: mainAddr, door, request, orderNum:parsedOrderNum, orderAmount:parsedAmount,
    };
    // 미리보기
    let rowsHtml=`
      <div style="font-size:11px;font-weight:700;color:var(--text3);margin-bottom:8px;">${orders.length}건의 주문이 감지되었습니다</div>
      <div class="prr"><div class="prk">이름</div><div class="prv">${escHtml(mainName||'(미인식)')}</div></div>
      <div class="prr"><div class="prk">연락처</div><div class="prv">${escHtml(mainPhone||'(미인식)')}</div></div>
      <div class="prr"><div class="prk">주소</div><div class="prv">${escHtml(mainAddr||'(미인식)')}</div></div>
      <div class="prr"><div class="prk">현관번호</div><div class="prv">${escHtml(door||'—')}</div></div>
      <div class="prr"><div class="prk">요청사항</div><div class="prv">${escHtml(request||'—')}</div></div>
      <div class="prr"><div class="prk">주문번호</div><div class="prv">${escHtml(parsedOrderNum||'(미인식)')}</div></div>
      <div class="prr"><div class="prk">총 주문금액</div><div class="prv">${parsedAmount === null ? '(미인식)' : orderSalesWon(parsedAmount)}</div></div>
      <div style="height:1px;background:var(--border);margin:8px 0;"></div>`;
    orders.forEach((o,i)=>{
      rowsHtml+=`
      <div style="background:var(--bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px;">
        <div style="font-size:11px;font-weight:700;color:var(--accent);margin-bottom:4px;">주문 ${i+1}</div>
        <div class="prr"><div class="prk">배송일</div><div class="prv">${escHtml(o.onceDate||'(미인식)')}</div></div>
        <div class="prr"><div class="prk">상품</div><div class="prv">${escHtml(o.prodId?productLabel(o.prodId):'(미인식)')}</div></div>
        <div class="prr"><div class="prk">수량</div><div class="prv">${o.qty}개</div></div>
      </div>`;
    });
    document.getElementById('parseRows').innerHTML=rowsHtml;
    document.getElementById('parseResult').classList.add('on');
    toast(`${orders.length}건 복수 주문 감지! 확인 후 등록하세요`,'info');
    return;
  }

  // ── 단일 주문 파싱 ──
  // 주문번호는 복수 주문보다 앞에서 공통 파싱함
  const explicitMemo=stripFieldLabel(explicitField('메모|내부\\s*메모'));
  if(!parsedOrderNum&&explicitMemo){
    const mm=explicitMemo.match(/주문\s*번호\s*[:：]?\s*(\d{12,20})/) || explicitMemo.match(/주문번호\s*[:：]?\s*(\d{12,20})/);
    if(mm) parsedOrderNum=mm[1];
  }
  const orderStatus=stripFieldLabel(explicitField('상태'))||(lines.find(l=>/배송\s*보류|배송\s*중|배송\s*완료|결제\s*완료|입금\s*완료|취소|환불/.test(l))||'').trim();
  const isDirectByText=lines.some(l=>/직접\s*배송|직배송/.test(l));
  const p={name:mainName,phone:mainPhone,addr:mainAddr,door,request,set:'',productId:'',qty:1,orderType:'once',orderNum:parsedOrderNum,orderAmount:parsedAmount};

  for(let i=0;i<lines.length;i++){
    const l=lines[i];
    if(!p.set&&/[ABC]세트/i.test(l)){const m=l.match(/([ABC])세트/i);if(m)p.set=m[1].toUpperCase();}
    if(!p.productId){
      if(/수제.*돼지.*갈비|돼지.*양념.*갈비|수제양념돼지갈비|돼지갈비/i.test(l)) p.productId='pork_rib';
      else if(/양념.*LA.*갈비|LA.*갈비|라갈비/i.test(l)) p.productId='beef_la';
    }
    if(!p.qty||p.qty===1){
      const qm=l.match(/^(\d+)\s*개$/) || l.match(/수량\s*[:：]?\s*(\d+)/);
      if(qm) p.qty=parseInt(qm[1])||1;
    }
    if(/정기/.test(l)) p.orderType='sub';
  }
  if(p.productId&&!p.set) p.set=p.productId;
  else if(p.set&&!p.productId&&['A','B','C'].includes(p.set)) p.productId=p.set;

  // ── opts(파이프 옵션) 데이터 병합 ──
  if(opts.set)    { p.set=opts.set; p.productId=opts.set; }
  if(opts.type)   { p.type=opts.type; p.orderType='sub'; }
  if(opts.total)  p.total=opts.total;
  if(opts.cookDays)  p.cookDays=opts.cookDays;
  if(opts.arriveDays) p.arriveDays=opts.arriveDays;
  if(opts.isDirect!==undefined) p.isDirect=opts.isDirect;
  if(opts.schIdx!==undefined)   p.schIdx=opts.schIdx;
  if(opts.onceDate) p.onceDate=opts.onceDate;
  if(opts.startDate) p.startDate=opts.startDate;
  if(isDirectByText) p.isDirect=true;
  if(p.type) p.orderType='sub';
  if(p.orderType==='sub'&&p.type&&p.cookDays&&!p.startDate){
    const baseDate=parseOrderBaseDate();
    const deliveryDays=p.isDirect?p.cookDays:(p.arriveDays&&p.arriveDays.length?p.arriveDays:p.cookDays);
    p.startDate=nextScheduleDate(baseDate, deliveryDays, true);
  }
  const existing=findExistingCustomerByNamePhone(p.name, p.phone);
  if(existing){
    if(!p.addr) p.addr=existing.addr||'';
    if(!p.door) p.door=existing.door||'';
    if(!p.request) p.request=existing.request||'';
    p._existingCustomer=true;
  }
  if(explicitMemo){
    let memoText=explicitMemo.replace(/\s*\/\s*$/,'').trim();
    if(parsedOrderNum&&!new RegExp(parsedOrderNum).test(memoText)) memoText=[memoText, `주문번호: ${parsedOrderNum}`].filter(Boolean).join(' / ');
    p.memo=/아임웹\s*수동등록/.test(memoText) ? memoText : ['아임웹 수동등록', memoText].filter(Boolean).join(' / ');
  } else if(orderStatus||parsedOrderNum){
    p.memo=['아임웹 수동등록', orderStatus, parsedOrderNum?`주문번호: ${parsedOrderNum}`:''].filter(Boolean).join(' / ');
  }

  parsedData=p;
  const prodDisplay=p.productId?productLabel(p.productId):(p.set?p.set+'세트':'(직접 선택)');
  const previewRows=[
    ['이름',p.name||'(미인식)'],['연락처',p.phone||'(미인식)'],
    ['주소',p.addr||'(미인식)'],['현관번호',p.door||'—'],
    ['요청사항',p.request||'—'],['상품',prodDisplay],
    ['수량',p.qty+'개'],['유형',p.orderType==='sub'?'정기배송':'선택주문'],
    ['총 주문금액',p.orderAmount === null ? '(미인식)' : orderSalesWon(p.orderAmount)],
  ];
  if(p.orderType==='sub'){
    previewRows.push(['주기',p.type?`주 ${p.type}회 / 총 ${p.total||''}회`:'(미인식)']);
    previewRows.push(['시작일',p.startDate||'(확인 필요)']);
  }
  if(p.isDirect!==undefined) previewRows.push(['배송방식',p.isDirect?'직배송':'택배']);
  if(p.memo) previewRows.push(['메모',p.memo]);
  document.getElementById('parseRows').innerHTML=previewRows.map(([k,v])=>`<div class="prr"><div class="prk">${escHtml(k)}</div><div class="prv">${escHtml(v)}</div></div>`).join('');
  document.getElementById('parseResult').classList.add('on');
  toast('인식 완료. 확인 후 등록하세요','info');
}

// 파싱 후 모달 열기
function regParsed(){
  if(!parsedData){ toast('먼저 분석을 실행하세요','er'); return; }
  const p = parsedData;
  const t = todayStr();

  // 공통 기본 정보 채우기
  document.getElementById('pm-name').value  = p.name  || '';
  document.getElementById('pm-phone').value = p.phone || '';
  document.getElementById('pm-addr').value  = p.addr  || '';
  document.getElementById('pm-door').value  = p.door  || '';
  document.getElementById('pm-req').value   = p.request || '';
  document.getElementById('pm-memo').value  = p.memo || '';
  document.getElementById('pm-amount').value = p.orderAmount === null || p.orderAmount === undefined ? '' : p.orderAmount;

  if(p._multi){
    // ── 복수 주문 모드 ──
    document.getElementById('parseMTitle').textContent = `주문 확인 및 수정 (${p.orders.length}건)`;
    document.getElementById('pm-single').style.display = 'none';
    document.getElementById('pm-multi').style.display  = 'block';
    renderPmOrderList(p.orders);
  } else {
    // ── 단일 주문 모드 ──
    document.getElementById('parseMTitle').textContent = '주문 확인 및 수정';
    document.getElementById('pm-single').style.display = 'block';
    document.getElementById('pm-multi').style.display  = 'none';
    const ot = p.orderType || 'once';
    pmSetOrderType(ot);
    if(ot === 'once'){
      document.getElementById('pm-prod').value  = p.productId || p.set || '';
      document.getElementById('pm-date').value  = p.onceDate  || t;
      document.getElementById('pm-qty').value   = p.qty || 1;
    } else {
      document.getElementById('pm-set').value   = p.set || '';
      document.getElementById('pm-total').value = p.total || 12;
      document.getElementById('pm-start').value = p.startDate || t;
      // 파이프 옵션에서 주기·일정 파싱된 경우 자동 선택
      if(p.type){
        const freqEl=document.getElementById('pm-freq');
        if(freqEl){ freqEl.value=String(p.type); pmUpdSch(); }
        if(p.schIdx!==undefined){
          const schedEl=document.getElementById('pm-sched');
          if(schedEl) schedEl.value=String(p.schIdx);
        }
      }
    }
  }
  // 주문번호·직배송 채우기
  const pmOn = document.getElementById('pm-ordernum');
  const pmDr = document.getElementById('pm-direct');
  if(pmOn) pmOn.value = p.orderNum||'';
  if(pmDr) pmDr.checked = !!(p.isDirect);
  openM('parseM');
}

// 복수주문 목록 렌더링
function renderPmOrderList(orders){
  const wrap = document.getElementById('pm-order-list');
  wrap.innerHTML = orders.map((o,i) => `
    <div class="pm-order-item" id="pm-ord-${i}" style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:8px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
        <span style="font-size:12px;font-weight:700;color:var(--accent);">주문 ${i+1}</span>
        <button class="btn btn-d sm" onclick="pmRemoveOrder(${i})">✕ 제외</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 80px;gap:10px;">
        <div class="fgrp">
          <div class="flab">상품 *</div>
          <select class="inp" id="pm-ord-prod-${i}">
            <option value="">선택</option>
            <optgroup label="반찬 세트">
              <option value="A" ${o.prodId==='A'?'selected':''}>A세트</option>
              <option value="B" ${o.prodId==='B'?'selected':''}>B세트</option>
              <option value="C" ${o.prodId==='C'?'selected':''}>C세트</option>
            </optgroup>
            <optgroup label="단품 상품">
              <option value="pork_rib" ${o.prodId==='pork_rib'?'selected':''}>수제 돼지양념갈비</option>
              <option value="beef_la"  ${o.prodId==='beef_la' ?'selected':''}>양념 LA갈비</option>
            </optgroup>
          </select>
        </div>
        <div class="fgrp">
          <div class="flab">배송 예정일 *</div>
          <input type="date" class="inp" id="pm-ord-date-${i}" value="${escHtml(o.onceDate||'')}">
        </div>
        <div class="fgrp">
          <div class="flab">수량</div>
          <input type="number" class="inp" id="pm-ord-qty-${i}" value="${escHtml(o.qty||1)}" min="1" max="99" style="text-align:center;font-weight:700;">
        </div>
      </div>
    </div>`).join('');
  // 인덱스 저장
  wrap.dataset.count = orders.length;
}

function pmRemoveOrder(i){
  const item = document.getElementById('pm-ord-'+i);
  if(item) item.remove();
  // 남은 건수 표시 업데이트
  const remaining = document.querySelectorAll('[id^="pm-ord-"][id$="-0"], [id^="pm-ord-prod-"]').length;
}

function pmAddOrder(){
  const wrap = document.getElementById('pm-order-list');
  const i = parseInt(wrap.dataset.count || 0);
  wrap.dataset.count = i+1;
  const div = document.createElement('div');
  div.innerHTML = `
    <div class="pm-order-item" id="pm-ord-${i}" style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:8px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
        <span style="font-size:12px;font-weight:700;color:var(--accent);">주문 추가</span>
        <button class="btn btn-d sm" onclick="pmRemoveOrder(${i})">✕ 제외</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 80px;gap:10px;">
        <div class="fgrp"><div class="flab">상품 *</div>
          <select class="inp" id="pm-ord-prod-${i}">
            <option value="">선택</option>
            <optgroup label="반찬 세트">
              <option value="A">A세트</option><option value="B">B세트</option><option value="C">C세트</option>
            </optgroup>
            <optgroup label="단품 상품">
              <option value="pork_rib">수제 돼지양념갈비</option>
              <option value="beef_la">양념 LA갈비</option>
            </optgroup>
          </select>
        </div>
        <div class="fgrp"><div class="flab">배송 예정일 *</div>
          <input type="date" class="inp" id="pm-ord-date-${i}" value="${todayStr()}">
        </div>
        <div class="fgrp"><div class="flab">수량</div>
          <input type="number" class="inp" id="pm-ord-qty-${i}" value="1" min="1" max="99" style="text-align:center;font-weight:700;">
        </div>
      </div>
    </div>`;
  wrap.appendChild(div.firstElementChild);
}

// 단일주문 유형 전환
function pmSetOrderType(ot){
  const isOnce = ot==='once';
  document.getElementById('pm-prod-wrap').style.display  = isOnce?'':'none';
  document.getElementById('pm-date-wrap').style.display  = isOnce?'':'none';
  document.getElementById('pm-qty-wrap').style.display   = isOnce?'':'none';
  document.getElementById('pm-set-wrap').style.display   = isOnce?'none':'';
  document.getElementById('pm-freq-wrap').style.display  = isOnce?'none':'';
  document.getElementById('pm-sched-wrap').style.display = isOnce?'none':'';
  document.getElementById('pm-total-wrap').style.display = isOnce?'none':'';
  document.getElementById('pm-start-wrap').style.display = isOnce?'none':'';
}

function pmChangeQty(d){
  const el=document.getElementById('pm-qty');
  el.value=Math.max(1,Math.min(99,(parseInt(el.value)||1)+d));
}

function pmUpdSch(){
  const tp=document.getElementById('pm-freq').value;
  const sel=document.getElementById('pm-sched');
  sel.innerHTML='';
  if(!tp){sel.innerHTML='<option>주기를 먼저 선택하세요</option>';return;}
  SCH[tp].forEach((sc,i)=>{const o=document.createElement('option');o.value=i;o.textContent=sc.l;sel.appendChild(o);});
}

// 최종 저장
async function saveParsed(){
  const name  = document.getElementById('pm-name').value.trim();
  const phone = document.getElementById('pm-phone').value.trim();
  const addr  = document.getElementById('pm-addr').value.trim();
  const door  = document.getElementById('pm-door').value.trim();
  const req   = document.getElementById('pm-req').value.trim();
  const memo  = document.getElementById('pm-memo').value.trim();
  const orderAmountRaw = document.getElementById('pm-amount')?.value.trim() || '';
  const orderAmount = normalizeOrderAmount(orderAmountRaw);

  if(!name) { toast('주문자명을 입력하세요','er'); return; }
  if(!phone){ toast('연락처를 입력하세요','er'); return; }
  if(!addr) { toast('주소를 입력하세요','er'); return; }
  if(orderAmountRaw !== '' && orderAmount === null){ toast('총 주문금액을 숫자로 입력하세요','er'); return; }

  const isDirect = document.getElementById('pm-direct')?.checked||false;
  if(typeof confirmDeliveryTypeForArea === 'function' && !confirmDeliveryTypeForArea(addr, isDirect)) return;
  const orderNum = document.getElementById('pm-ordernum')?.value.trim()||'';
  const base = {
    name, phone, addr, door, request:req, memo:memo||'자동 등록 (텍스트 파싱)',
    status:'active', deliveredDates:[], createdAt:new Date().toISOString(),
    isDirect, orderNum,
    orderDate:normalizeDateInputValue(orderNum) || todayStr(),
    orderSource:'imweb_text',
  };

  const isMulti = document.getElementById('pm-multi').style.display !== 'none';

  if(isMulti){
    // 복수 주문 수집
    const items = document.querySelectorAll('#pm-order-list .pm-order-item');
    if(!items.length){ toast('등록할 주문이 없습니다','er'); return; }
    let ok=0, errs=[], amountAssigned=false;
    for(const item of items){
      const id = item.id.replace('pm-ord-','');
      const prod  = document.getElementById('pm-ord-prod-'+id)?.value||'';
      const date  = document.getElementById('pm-ord-date-'+id)?.value||'';
      const qty   = parseInt(document.getElementById('pm-ord-qty-'+id)?.value)||1;
      if(!prod){ errs.push(`주문${parseInt(id)+1}: 상품 미선택`); continue; }
      if(!date){ errs.push(`주문${parseInt(id)+1}: 날짜 미입력`); continue; }
      const data={
        ...base, orderType:'once', set:prod, productId:prod,
        total:qty, remain:qty, qty,
        onceDate:date, startDate:date,
        scheduleName:productLabel(prod)+(qty>1?' x'+qty+'개':''),
        arriveDays:[], cookDays:[],
      };
      if(orderAmount !== null && !amountAssigned) data.orderAmount = orderAmount;
      let stored = false;
      try{ await window.__DB.collection('customers').add(data); ok++; stored = true; }
      catch(e){ errs.push('저장 오류: '+e.message); }
      if(stored && data.orderAmount !== undefined) amountAssigned = true;
    }
    if(errs.length) toast(errs.join(' / '),'er');
    if(ok>0){ closeM('parseM'); clearParse(); toast(name+' '+ok+'건 등록 완료!','ok'); }

  } else {
    // 단일 주문
    const isSub = document.getElementById('pm-set-wrap').style.display !== 'none';
    let data = {...base, orderType: isSub?'sub':'once'};
    if(orderAmount !== null) data.orderAmount = orderAmount;

    if(isSub){
      const s   = document.getElementById('pm-set').value;
      const tp  = document.getElementById('pm-freq').value;
      const si  = document.getElementById('pm-sched').value;
      const tot = parseInt(document.getElementById('pm-total').value)||0;
      const sd  = document.getElementById('pm-start').value;
      if(!s)  { toast('세트를 선택하세요','er'); return; }
      if(!tp) { toast('배송 주기를 선택하세요','er'); return; }
      if(si===''){ toast('배송 일정을 선택하세요','er'); return; }
      if(!tot){ toast('총 구독 횟수를 입력하세요','er'); return; }
      if(!sd) { toast('시작일을 선택하세요','er'); return; }
      const sch=SCH[tp][parseInt(si)];
      Object.assign(data,{set:s,productId:s,type:parseInt(tp),
        scheduleName:sch.l, cookDays:sch.c, arriveDays:sch.a,
        total:tot, remain:tot, startDate:sd});
    } else {
      const prod = document.getElementById('pm-prod').value;
      const date = document.getElementById('pm-date').value;
      const qty  = parseInt(document.getElementById('pm-qty').value)||1;
      if(!prod){ toast('상품을 선택하세요','er'); return; }
      if(!date){ toast('배송 예정일을 입력하세요','er'); return; }
      Object.assign(data,{set:prod, productId:prod,
        total:qty, remain:qty, qty,
        onceDate:date, startDate:date,
        scheduleName:productLabel(prod)+(qty>1?' x'+qty+'개':''),
        arriveDays:[], cookDays:[]});
    }
    try{
      await window.__DB.collection('customers').add(data);
      closeM('parseM'); clearParse(); toast(name+' 등록 완료!','ok');
    } catch(e){ toast('등록 오류: '+e.message,'er'); }
  }
}

function clearParse(){
  document.getElementById('pasteArea').value='';
  document.getElementById('parseResult').classList.remove('on');
  parsedData=null;
  const amount = document.getElementById('pm-amount');
  if(amount) amount.value='';
}

// ════════════════════════════════════════
// 엑셀 (스마트스토어 양식 기준)
// 컬럼 인덱스 (0-based):
//  0:판매채널  1:주문번호  2:주문상태  3:총품목합계  4:총할인  5:총배송비
//  6:총포인트  7:최종주문금액  8:주문자이름  9:이메일  10:주문자번호
//  11:배송방식  12:배송비결제  13:송장번호  14:주문섹션번호  15:주문섹션품목번호
//  16:구매수량  17:상품명  18:옵션명  19:판매가  ...
//  24:수령자명  25:수령자전화  26:국가코드  27:우편번호  28:주소  29:상세주소
//  30:배송메모  31:택배사명  32:취소사유  33:반품사유  34:취소상세  35:반품상세
//  36:주문일  37:상품고유번호
// ════════════════════════════════════════

function parseXlRow(r){
  // 세트 파싱 (상품명·옵션명에서 A/B/C세트 추출)
  const productName = String(r[17]||r[18]||'');
  const optionName  = String(r[18]||'');
  let set = '';
  const setMatch = (productName+' '+optionName).match(/([ABC])세트/i);
  if(setMatch) set = setMatch[1].toUpperCase();

  // 주문유형 (상품명 or 옵션명에서 정기/선택 판별)
  const isRegular = /정기/.test(productName+optionName);

  // 주소 합치기 (주소 + 상세주소)
  const addr = [String(r[28]||''), String(r[29]||'')].filter(Boolean).join(' ').trim();

  // 수령자명: 24번. 없으면 주문자(8번)
  const name = String(r[24]||r[8]||'').trim();

  // 전화: 25번(수령자). 없으면 주문자(10번)
  const phone = String(r[25]||r[10]||'').trim();

  // 배송메모: 30번
  const request = String(r[30]||'').trim();

  // 주문번호: 1번 (섹션품목번호 15번)
  const orderNum = String(r[15]||r[1]||'').trim();

  // 주문상태
  const status = String(r[2]||'').trim();
  const orderAmount = normalizeOrderAmount(r[7]);
  const orderDate = normalizeDateInputValue(r[36]) || normalizeDateInputValue(orderNum);

  // 현관비밀번호: 배송메모에서 추출 시도
  let door = '';
  const doorMatch = request.match(/공동\s*현관\s*비밀번호(?:\([^)]*\))?\s*[:：]?\s*([^|｜\n]+)/i)
    || request.match(/공동\s*현관\s*[:：]?\s*([^|｜\n]+)/i)
    || request.match(/현관\s*비밀번호(?:\([^)]*\))?\s*[:：]?\s*([^|｜\n]+)/i)
    || request.match(/비밀번호\s*[:：]?\s*([^|｜\n]+)/i);
  if(doorMatch) door = String(doorMatch[1] || '').trim();

  return { name, phone, addr, door, request, set, orderType: isRegular?'sub':'once', orderNum, orderStatus: status, orderAmount, orderDate };
}

function dzOver(e){e.preventDefault();document.getElementById('dz').classList.add('drag');}
function dzLeave(){document.getElementById('dz').classList.remove('drag');}
function dzDrop(e){e.preventDefault();dzLeave();const f=e.dataTransfer.files[0];if(f)procXl(f);}
function readXl(inp){if(inp.files[0])procXl(inp.files[0]);}

function procXl(file){
  const r=new FileReader();
  r.onload=e=>{
    try{
      const wb=XLSX.read(e.target.result,{type:'binary'});
      const ws=wb.Sheets[wb.SheetNames[0]];
      const rows=XLSX.utils.sheet_to_json(ws,{header:1,defval:''});

      // 1행 = 헤더, 2행부터 데이터. 이름(수령자) 있는 행만
      const dataRows = rows.slice(1).filter(r => String(r[24]||r[8]||'').trim());
      xlData = dataRows.map(parseXlRow);

      // 중복제거: 같은 이름+연락처 조합
      const seen = new Set();
      xlData = xlData.filter(c => {
        const key = c.name+'|'+c.phone;
        if(seen.has(key)) return false;
        seen.add(key); return true;
      });

      document.getElementById('xlCnt').textContent = xlData.length+'건';
      renderXlPreview();
      document.getElementById('xlWrap').style.display='block';
      toast(xlData.length+'건 인식됨 (중복 제거 완료)','info');
    }catch(err){ toast('엑셀 오류: '+err.message,'er'); }
  };
  r.readAsBinaryString(file);
}

function renderXlPreview(){
  document.getElementById('xlPrev').innerHTML = xlData.map((c,i)=>`
    <tr id="xlrow-${i}">
      <td>${i+1}</td>
      <td><strong>${escHtml(c.name)}</strong></td>
      <td style="white-space:nowrap;">${escHtml(c.phone)}</td>
      <td style="font-size:11px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(c.addr)}">${escHtml(c.addr)}</td>
      <td>
        <select class="inp inp-sm" onchange="xlData[${i}].set=this.value" style="width:80px;">
          <option value="" ${!c.set?'selected':''}>미정</option>
          <option value="A" ${c.set==='A'?'selected':''}>A세트</option>
          <option value="B" ${c.set==='B'?'selected':''}>B세트</option>
          <option value="C" ${c.set==='C'?'selected':''}>C세트</option>
        </select>
      </td>
      <td><span class="badge ${c.orderType==='sub'?'b-sub':'b-once'}">${c.orderType==='sub'?'정기':'선택'}</span></td>
      <td>${c.orderAmount === null ? '<span class="badge sales-amount-missing">미입력</span>' : `<strong>${orderSalesWon(c.orderAmount)}</strong>`}</td>
      <td style="font-size:11px;color:var(--text3);max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(c.request)}">${escHtml(c.request||'—')}</td>
      <td>
        <button class="btn btn-d sm" onclick="xlData.splice(${i},1);renderXlPreview();document.getElementById('xlCnt').textContent=xlData.length+'건';">✕</button>
      </td>
    </tr>`).join('');
}

async function regXl(){
  if(!xlData.length){ toast('데이터 없음','er'); return; }
  const noSet = xlData.filter(c=>!c.set);
  if(noSet.length){
    toast(`세트 미선택 ${noSet.length}건이 있습니다. 모두 선택 후 등록하세요.`,'er'); return;
  }
  if(!confirm(xlData.length+'건을 모두 등록하시겠습니까?')) return;
  const t=todayStr(); let ok=0;
  try{
    for(const c of xlData){
      const data={
        name:c.name, phone:c.phone, addr:c.addr, door:c.door||'',
        request:c.request||'', set:c.set, memo:`주문번호: ${c.orderNum||''}`,
        status:'active', deliveredDates:[], createdAt:new Date().toISOString(),
        orderNum:c.orderNum||'', orderDate:c.orderDate||t, orderSource:'excel_import',
        orderType:c.orderType, total:1, remain:1,
        scheduleName:c.orderType==='sub'?'정기배송':'선택주문 (1회)',
        arriveDays:[], startDate:t, onceDate:c.orderType==='once'?t:''
      };
      if(c.orderAmount !== null) data.orderAmount = c.orderAmount;
      await window.__DB.collection('customers').add(data); ok++;
    }
    toast(ok+'건 등록 완료!','ok');
    resetXl();
  }catch(e){ toast(`오류 (${ok}건 완료 후 중단): `+e.message,'er'); }
}

function resetXl(){
  xlData=[];
  document.getElementById('xlWrap').style.display='none';
  document.getElementById('xlf').value='';
  document.getElementById('xlPrev').innerHTML='';
  document.getElementById('xlCnt').textContent='';
  toast('초기화 완료','ok');
}
