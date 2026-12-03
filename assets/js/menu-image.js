// 메뉴 이미지(상품 등록용 1200×1200 PNG). 식단표 편집기(editor.html)와 메뉴 템플릿 생성기(템플릿.html)가 같이 쓴다.
// 그림 그리는 코드는 템플릿.html 에 있던 renderMenuCanvas 를 그대로 옮겼다(글자·색·자리 같음).
// 편집기는 식단 칸(date·arrival·main·soup·sides·salad)을 fromEntry 로 바꿔 넣는다. 스크린샷·붙여넣기가 필요 없다.
(function(root, factory){
  'use strict';
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.GjsMenuImage = api;
})(typeof window !== 'undefined' ? window : this, function(){
  'use strict';

  const FONT_FAMILY = 'Noto Sans KR';
  const FONT_WEIGHTS = ['500', '700', '800'];

  // 편집기 식단 한 칸 → 이미지에 넣을 글자
  function fromEntry(entry){
    const text = value => (value === null || value === undefined ? '' : String(value)).replace(/\s+/g, ' ').trim();
    const arrival = text(entry && entry.arrival);
    return {
      date: text(entry && entry.date),
      delivery: arrival ? arrival + ' 도착' : '',
      main1: text(entry && entry.main),
      main2: text(entry && entry.soup),
      sides: (Array.isArray(entry && entry.sides) ? entry.sides : []).map(text).filter(Boolean).join('\n'),
      bottom: text(entry && entry.salad)
    };
  }

  // 템플릿.html 과 같은 파일 이름: 메뉴_01_127월.png
  function fileName(menu, index){
    const safeDateStr = String(menu && menu.date || '').replace(/[\/\(\)\s]/g, '');
    const prefix = Number.isInteger(index) ? String(index + 1).padStart(2, '0') + '_' : '';
    return '메뉴_' + prefix + safeDateStr + '.png';
  }

  // 그리기 전에 글꼴을 받아 둔다(안 받으면 다른 글꼴로 그려져 글자가 깨져 보인다).
  async function ensureFonts(){
    if(typeof document === 'undefined' || !document.fonts) return;
    await Promise.all(FONT_WEIGHTS.map(weight => document.fonts.load(weight + ' 16px "' + FONT_FAMILY + '"', '가나다').catch(() => null)));
    await document.fonts.ready;
  }

  function renderMenuCanvas(menu) {
      const scale = 3;
      const canvas = document.createElement('canvas');
      canvas.width = 400 * scale;
      canvas.height = 400 * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);

      function roundRect(x, y, w, h, radius) {
          ctx.beginPath();
          ctx.moveTo(x + radius, y);
          ctx.lineTo(x + w - radius, y);
          ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
          ctx.lineTo(x + w, y + h - radius);
          ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
          ctx.lineTo(x + radius, y + h);
          ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
          ctx.lineTo(x, y + radius);
          ctx.quadraticCurveTo(x, y, x + radius, y);
          ctx.closePath();
      }

      function fillTextAutoFit(text, x, y, maxWidth, defaultSize, fontStyle, color) {
          let fontSize = defaultSize;
          ctx.font = `${fontStyle} ${fontSize}px "Noto Sans KR"`;

          while (ctx.measureText(text).width > maxWidth && fontSize > 12) {
              fontSize -= 0.5;
              ctx.font = `${fontStyle} ${fontSize}px "Noto Sans KR"`;
          }

          let fitText = text;
          if (ctx.measureText(fitText).width > maxWidth) {
               while(ctx.measureText(fitText + '...').width > maxWidth && fitText.length > 0) {
                   fitText = fitText.slice(0, -1);
               }
               fitText += '...';
          }

          ctx.fillStyle = color;
          ctx.fillText(fitText, x, y);
      }

      // 1. 배경 및 외곽선
      roundRect(1, 1, 398, 398, 16);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.clip();

      // 2. 헤더
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 400, 60);

      ctx.fillStyle = '#1f2937';
      ctx.font = '800 24px "Noto Sans KR"';
      ctx.textBaseline = 'middle';
      ctx.fillText(menu.date, 20, 30);

      const deliveryText = menu.delivery;
      ctx.font = '700 14px "Noto Sans KR"';
      const badgeWidth = ctx.measureText(deliveryText).width + 36;
      const badgeX = 400 - 20 - badgeWidth;

      roundRect(badgeX, 15, badgeWidth, 30, 15);
      ctx.fillStyle = '#fff7ed';
      ctx.fill();
      ctx.strokeStyle = '#ffedd5';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#ea580c';
      ctx.font = '13px "Segoe UI Emoji", sans-serif';
      ctx.fillText('🚚', badgeX + 10, 30);
      ctx.font = '700 14px "Noto Sans KR"';
      ctx.fillText(deliveryText, badgeX + 28, 30);

      ctx.beginPath();
      ctx.moveTo(0, 60);
      ctx.lineTo(400, 60);
      ctx.strokeStyle = '#f3f4f6';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 3. 메인
      roundRect(20, 85, 42, 24, 6);
      ctx.fillStyle = '#eff6ff';
      ctx.fill();
      ctx.fillStyle = '#2563eb';
      ctx.font = '800 12px "Noto Sans KR"';
      ctx.fillText('메인', 29, 97);
      fillTextAutoFit(menu.main1, 72, 97, 296, 24, '800', '#111827');

      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(20, 125);
      ctx.lineTo(380, 125);
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      // 4. 국물
      roundRect(20, 142, 42, 24, 6);
      ctx.fillStyle = '#eff6ff';
      ctx.fill();
      ctx.fillStyle = '#2563eb';
      ctx.font = '800 12px "Noto Sans KR"';
      ctx.fillText('국물', 29, 154);
      fillTextAutoFit(menu.main2, 72, 154, 296, 22, '700', '#1f2937');

      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(20, 184);
      ctx.lineTo(380, 184);
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      // 5. 반찬 (1열 4행 구조로 변경)
      roundRect(20, 200, 42, 24, 6);
      ctx.fillStyle = '#eff6ff';
      ctx.fill();
      ctx.fillStyle = '#2563eb';
      ctx.font = '800 12px "Noto Sans KR"';
      ctx.fillText('반찬', 29, 212);

      const sideLines = menu.sides.split('\n').map(l => l.trim()).filter(l => l !== '');

      let startY = 212;
      for (let i = 0; i < sideLines.length; i++) {
          const xBase = 72; // 모든 반찬의 X 좌표를 동일하게 설정 (1열 구조)
          const y = startY + (i * 30); // 세로로만 쌓음

          if (y > 330) break; // 하단 영역 침범 방지

          ctx.beginPath();
          ctx.arc(xBase + 3, y, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = '#9ca3af';
          ctx.fill();

          // 가로 폭을 넓게(296px) 사용하여 긴 이름도 잘 수용하도록 함
          fillTextAutoFit(sideLines[i], xBase + 12, y, 296, 16, '700', '#4b5563');
      }

      // 6. 하단 샐러드
      ctx.fillStyle = '#f0fdf4';
      ctx.globalAlpha = 0.5;
      ctx.fillRect(0, 340, 400, 60);
      ctx.globalAlpha = 1.0;

      ctx.beginPath();
      ctx.moveTo(0, 340);
      ctx.lineTo(400, 340);
      ctx.strokeStyle = '#dcfce7';
      ctx.lineWidth = 1;
      ctx.stroke();

      roundRect(20, 358, 50, 24, 6);
      ctx.fillStyle = '#dcfce7';
      ctx.fill();
      ctx.fillStyle = '#15803d';
      ctx.font = '800 12px "Noto Sans KR"';
      ctx.fillText('샐러드', 27, 370);
      fillTextAutoFit(menu.bottom, 80, 370, 290, 20, '800', '#166534');

      return canvas;
  }

  function render(menu){
    return renderMenuCanvas(menu);
  }

  function toBlob(canvas){
    return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('이미지를 만들지 못했습니다'))), 'image/png'));
  }

  // data: 주소보다 파일 이름이 잘 지켜지고 큰 그림도 가벼운 임시 주소(blob:)로 받는다.
  async function download(canvas, name){
    const url = URL.createObjectURL(await toBlob(canvas));
    const link = document.createElement('a');
    link.download = name;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  return { FONT_FAMILY, FONT_WEIGHTS, fromEntry, fileName, ensureFonts, render, toBlob, download };
});
