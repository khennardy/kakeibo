// 月のレポートをPDFにする（印刷の画面を使わない。iPhoneのホーム画面のアプリでも動く）
// 画面と同じ書体でキャンバスに描き、ページごとのJPEG画像を小さなPDFにまとめます。外部には何も送りません。

const A4 = { w: 595.28, h: 841.89 }; // PDFの単位（ポイント）
const enc = new TextEncoder();

// JPEG画像（Uint8Array）のページを並べたPDFを作る
export function buildPdf(pages) {
  const parts = [];
  const offsets = [];
  let size = 0;
  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    parts.push(bytes);
    size += bytes.length;
  };
  const obj = (n, body) => { offsets[n] = size; push(`${n} 0 obj\n`); for (const b of body) push(b); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = pages.map((_, i) => 3 + i * 3);
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, [`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`]);
  pages.forEach((p, i) => {
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const contentId = pageId + 2;
    const content = `q ${A4.w} 0 0 ${A4.h} 0 0 cm /Im0 Do Q`;
    obj(pageId, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`]);
    obj(imgId, [`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, '\nendstream']);
    obj(contentId, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
  });
  const count = 3 + pages.length * 3;
  const xref = size;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(size);
  let at = 0;
  for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}

function dataUrlToBytes(url) {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// レポートの内容（見出し・表）をA4のページに描く
// doc = { title, sub, totals: [[k, v]], sections: [{ title, head: [..], align: ['l','r',..], widths: [..], rows: [[..]], over: [rowIndex..] }], foot }
export function renderReportPages(doc, { font = '"Zen Kaku Gothic New", "Hiragino Sans", sans-serif' } = {}) {
  const S = 2; // 1ポイント = 2ピクセル（文字をくっきりさせる）
  const W = Math.round(A4.w * S);
  const H = Math.round(A4.h * S);
  const M = 40 * S; // 余白
  const ink = '#151515';
  const muted = '#666670';
  const line = '#dddde2';
  const pages = [];
  let ctx;
  let canvas;
  let y;

  const newPage = () => {
    if (canvas) pages.push(canvas);
    canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    y = M;
  };
  const text = (t, x, yy, size, { weight = 500, color = ink, align = 'left', maxW } = {}) => {
    ctx.font = `${weight} ${size * S}px ${font}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let s = String(t ?? '');
    if (maxW) {
      while (s.length > 1 && ctx.measureText(s).width > maxW) s = s.slice(0, -1);
      if (s !== String(t ?? '')) s = `${s.slice(0, -1)}…`;
    }
    ctx.fillText(s, x, yy);
  };
  const need = (h) => { if (y + h > H - M) newPage(); };

  newPage();
  text(doc.title, M, y + 22 * S, 22, { weight: 700 });
  y += 30 * S;
  text(doc.sub, M, y + 10 * S, 10, { color: muted });
  y += 24 * S;

  // 合計のマス
  if (doc.totals.length) {
    const gap = 8 * S;
    const bw = (W - 2 * M - gap * (doc.totals.length - 1)) / doc.totals.length;
    doc.totals.forEach(([k, v], i) => {
      const x = M + i * (bw + gap);
      ctx.strokeStyle = line;
      ctx.lineWidth = S;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, bw, 46 * S, 6 * S) : ctx.rect(x, y, bw, 46 * S);
      ctx.stroke();
      text(k, x + 10 * S, y + 16 * S, 9, { color: muted, maxW: bw - 20 * S });
      text(v, x + 10 * S, y + 36 * S, 14, { weight: 700, maxW: bw - 20 * S });
    });
    y += 62 * S;
  }

  for (const sec of doc.sections) {
    need(60 * S);
    text(sec.title, M, y + 14 * S, 13, { weight: 700 });
    y += 20 * S;
    ctx.fillStyle = ink;
    ctx.fillRect(M, y, W - 2 * M, 1.5 * S);
    y += 4 * S;
    if (!sec.rows.length) {
      text(sec.empty || 'ありません', M, y + 16 * S, 10, { color: muted });
      y += 28 * S;
      continue;
    }
    const total = sec.widths.reduce((a, b) => a + b, 0);
    const cols = sec.widths.map((w) => (w / total) * (W - 2 * M));
    const rowH = 20 * S;
    const drawRow = (cells, { head = false, over = false } = {}) => {
      need(rowH);
      let x = M;
      cells.forEach((c, i) => {
        const right = sec.align[i] === 'r';
        const pad = 4 * S;
        text(c, right ? x + cols[i] - pad : x + pad, y + 14 * S, head ? 8.5 : 9.5, {
          weight: head ? 700 : 500,
          color: head ? muted : (over && right && i === cells.length - 1 ? '#c62828' : ink),
          align: right ? 'right' : 'left',
          maxW: cols[i] - 2 * pad,
        });
        x += cols[i];
      });
      y += rowH;
      ctx.fillStyle = line;
      ctx.fillRect(M, y - 1 * S, W - 2 * M, 0.75 * S);
    };
    drawRow(sec.head, { head: true });
    sec.rows.forEach((r, i) => {
      if (y + rowH > H - M) { newPage(); drawRow(sec.head, { head: true }); }
      drawRow(r, { over: (sec.over || []).includes(i) });
    });
    y += 16 * S;
  }
  need(20 * S);
  text(doc.foot, M, y + 10 * S, 8, { color: muted });
  pages.push(canvas);

  return pages.map((c) => ({ width: c.width, height: c.height, jpeg: dataUrlToBytes(c.toDataURL('image/jpeg', 0.88)) }));
}
