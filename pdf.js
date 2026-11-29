// Minimal client-side PDF writer for guides: A4, Helvetica text, JPEG screenshots. No dependencies.
const PW = 595.28, PH = 841.89, M = 48, CW = PW - M * 2;
const BLUE = [0.165, 0.357, 0.843], INK = [0.114, 0.141, 0.2], GREY = [0.42, 0.45, 0.53];

const WIN = { '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97, '…': 0x85, '•': 0x95, '€': 0x80, '™': 0x99, '→': 0x2D, '←': 0x2D, '✓': 0x2A, '×': 0xD7 };
function enc(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    let b;
    if (WIN[ch] !== undefined) b = WIN[ch];
    else if (c === 0xA0) b = 0x20;
    else if ((c >= 0x20 && c < 0x7F) || (c >= 0xA1 && c <= 0xFF)) b = c;
    else b = 0x3F;
    if (b === 0x28 || b === 0x29 || b === 0x5C) out.push(0x5C);
    out.push(b);
  }
  return out;
}
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
const num = (n) => (Math.round(n * 100) / 100).toString();

let mctx;
function measure(text, font, size) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  const fam = font === 'F3' ? 'Courier New, Courier, monospace' : 'Helvetica, Arial, sans-serif';
  mctx.font = `${font === 'F2' ? 'bold ' : ''}${size}px ${fam}`;
  return mctx.measureText(text).width;
}

function wrap(text, font, size, width) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const trial = cur ? cur + ' ' + word : word;
      if (measure(trial, font, size) <= width) { cur = trial; continue; }
      if (cur) { lines.push(cur); cur = ''; }
      if (measure(word, font, size) <= width) { cur = word; continue; }
      let piece = '';
      for (const ch of word) {
        if (measure(piece + ch, font, size) > width) { lines.push(piece); piece = ch; } else piece += ch;
      }
      cur = piece;
    }
    lines.push(cur);
  }
  return lines;
}

// Turn a little Markdown into flat styled lines.
function mdLines(md) {
  const items = [];
  let code = false;
  const inline = (t) => t.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/~~([^~]+)~~/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|\W)\*([^*\s][^*]*)\*(?=\W|$)/g, '$1$2').replace(/`([^`]+)`/g, '$1');
  for (const raw of String(md || '').replace(/\r/g, '').split('\n')) {
    if (/^```/.test(raw.trim())) { code = !code; continue; }
    if (code) { items.push({ font: 'F3', size: 9, text: raw, indent: 8 }); continue; }
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) items.push({ gap: 5 });
    else if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) items.push({ font: 'F2', size: 11.5, text: inline(m[1]) });
    else if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/))) items.push({ font: 'F1', size: 10.5, text: inline(m[2]), indent: 14 + Math.min(3, Math.floor(m[1].length / 2)) * 12, bullet: '•' });
    else if ((m = line.match(/^\s*(\d+[.)])\s+(.*)$/))) items.push({ font: 'F1', size: 10.5, text: inline(m[2]), indent: 18, bullet: m[1] });
    else if ((m = line.match(/^\s*>\s?(.*)$/))) items.push({ font: 'F1', size: 10.5, text: inline(m[1]), indent: 10, color: GREY });
    else items.push({ font: 'F1', size: 10.5, text: inline(line.trim()) });
  }
  return items;
}

class Writer {
  constructor() { this.parts = []; this.len = 0; }
  add(bytes) { const u = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes); this.parts.push(u); this.len += u.length; }
  str(s) { this.add(ascii(s)); }
}

/**
 * guide: { title, details: [[label, value]...], prerequisites, notes, tags, date,
 *          steps: [{ title, text, url, image: { bytes: Uint8Array(jpeg), w, h } | null }] }
 */
export function buildPdf(guide) {
  const pages = []; // { ops: string[], imgs: Set<number> }
  const images = []; // { bytes, w, h }
  let page, y;
  const newPage = () => { page = { ops: [], imgs: new Set() }; pages.push(page); y = M; };
  const room = () => PH - M - 22 - y; // leave space for the footer

  const text = (s, x, font, size, color, atY) => {
    page.ops.push(`BT /${font} ${num(size)} Tf ${color.map(num).join(' ')} rg ${num(x)} ${num(PH - atY)} Td (${String.fromCharCode(...enc(s))}) Tj ET`);
  };
  // Draw wrapped text; returns nothing, advances y and breaks pages as needed.
  const block = (s, { font = 'F1', size = 10.5, color = INK, indent = 0, lead = 1.38, bullet = '' } = {}) => {
    const w = CW - indent;
    const ln = size * lead;
    wrap(s, font, size, w).forEach((l, i) => {
      if (room() < ln) newPage();
      if (i === 0 && bullet) text(bullet, M + indent - (bullet.length > 1 ? 15 : 10), font, size, color, y + size);
      if (l) text(l, M + indent, font, size, color, y + size);
      y += ln;
    });
  };
  const rule = () => { page.ops.push(`0.85 0.87 0.92 RG 0.6 w ${num(M)} ${num(PH - y)} m ${num(PW - M)} ${num(PH - y)} l S`); y += 8; };
  const gap = (g) => { y += g; };
  const md = (src, opts = {}) => {
    for (const it of mdLines(src)) {
      if (it.gap) { gap(it.gap); continue; }
      block(it.text, { font: it.font, size: it.size, color: it.color || INK, indent: it.indent || 0, bullet: it.bullet || '', ...opts });
    }
  };

  newPage();
  block(guide.title || 'Guide', { font: 'F2', size: 21, lead: 1.25 });
  gap(4);
  rule();
  const info = (guide.details || []).filter(([, v]) => v);
  if (info.length) {
    gap(4);
    block('Document information', { font: 'F2', size: 13, color: BLUE });
    gap(2);
    for (const [k, v] of info) block(`${k}: ${v}`, { size: 10.5, color: GREY });
    gap(6);
  }
  if (guide.description && guide.description.trim()) {
    gap(4);
    block('Description', { font: 'F2', size: 13, color: BLUE });
    gap(2);
    md(guide.description);
    gap(6);
  }
  if (guide.prerequisites && guide.prerequisites.trim()) {
    gap(4);
    block('Prerequisites', { font: 'F2', size: 13, color: BLUE });
    gap(2);
    md(guide.prerequisites);
    gap(6);
  }

  guide.steps.forEach((s, i) => {
    const t = (s.title || '').replace(/\s+/g, ' ').trim();
    const img = s.image;
    // keep a step together: heading, text and screenshot start on the same page when they can fit on one
    let est = 0;
    if (s.text && s.text.trim()) est = mdLines(s.text).reduce((n, it) => n + (it.gap ? it.gap : wrap(it.text, it.font, it.size, CW - (it.indent || 0)).length * it.size * 1.38), 0) + 4;
    const full = PH - M - 22 - M; // usable height of a fresh page
    let ih = 0, iw = 0;
    if (img) {
      iw = CW; ih = img.h * (iw / img.w);
      const maxH = Math.max(120, full - 34 - Math.min(est, full * 0.4) - 12);
      if (ih > maxH) { ih = maxH; iw = img.w * (ih / img.h); }
    }
    const co = s.callout;
    const coW = CW - 26;
    const coLines = co ? wrap(co.text.replace(/~~([^~]+)~~/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2').replace(/`([^`\n]+)`/g, '$1'), 'F1', 10, coW) : [];
    const coH = co ? 8 + 13 + coLines.length * 13.8 + 4 : 0;
    const need = 34 + est + coH + ih;
    if (room() < Math.min(need, full) && (need <= full || room() < 90)) newPage();
    if (s.section) { if (room() < 70) newPage(); gap(10); block(s.section, { font: 'F2', size: 16, color: BLUE }); gap(2); }
    gap(8);
    block(`Step ${i + 1}${t ? ': ' + t : ''}`, { font: 'F2', size: s.section ? 12.5 : 14, color: BLUE });
    gap(3);
    if (s.text && s.text.trim()) { md(s.text); gap(4); }
    if (co) {
      if (room() < coH + 4) newPage();
      const top = y, bot = PH - y - coH;
      page.ops.push(`${co.bgRgb.map(num).join(' ')} rg ${num(M)} ${num(bot)} ${num(CW)} ${num(coH)} re f`);
      page.ops.push(`${co.rgb.map(num).join(' ')} rg ${num(M)} ${num(bot)} 3 ${num(coH)} re f`);
      text(co.label, M + 13, 'F2', 10, co.rgb, top + 8 + 10);
      coLines.forEach((l, k) => { if (l) text(l, M + 13, 'F1', 10, INK, top + 8 + 13 + 10 + k * 13.8 - 2); });
      y += coH + 8;
    }
    if (img) {
      if (room() < ih + 2) newPage();
      let idx = images.indexOf(img);
      if (idx < 0) { images.push(img); idx = images.length - 1; }
      page.imgs.add(idx);
      const x = M + (CW - iw) / 2;
      page.ops.push(`q ${num(iw)} 0 0 ${num(ih)} ${num(x)} ${num(PH - y - ih)} cm /Im${idx} Do Q`);
      page.ops.push(`0.78 0.8 0.86 RG 0.5 w ${num(x)} ${num(PH - y - ih)} ${num(iw)} ${num(ih)} re S`);
      y += ih + 6;
    }
    if (s.url) block(`URL: ${s.url}`, { font: 'F3', size: 8, color: GREY });
    gap(6);
  });

  if (guide.notes && guide.notes.trim()) {
    if (room() < 60) newPage();
    gap(6);
    block('Notes', { font: 'F2', size: 13, color: BLUE });
    gap(2);
    md(guide.notes);
  }

  // footers
  const total = pages.length;
  pages.forEach((p, i) => {
    page = p;
    const label = `${guide.title || 'Guide'}  -  page ${i + 1} of ${total}`;
    const w = measure(label, 'F1', 8);
    text(label, (PW - w) / 2, 'F1', 8, GREY, PH - 28);
  });

  // ---- serialise ----
  const w = new Writer();
  const offsets = [];
  const obj = (id, body) => { offsets[id] = w.len; w.str(`${id} 0 obj\n`); body(); w.str('\nendobj\n'); };
  // ids: 1 catalog, 2 pages, 3-5 fonts, 6 info, then per image, then per page (page, content)
  const imgBase = 7;
  const pageBase = imgBase + images.length;
  const pageId = (i) => pageBase + i * 2;
  w.str('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, () => w.str('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => w.str(`<< /Type /Pages /Count ${total} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`));
  obj(3, () => w.str('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  obj(4, () => w.str('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
  obj(5, () => w.str('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'));
  const d = new Date();
  const stamp = `D:${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;
  const utf16 = (t) => 'FEFF' + Array.from(String(t), (ch) => { const c = ch.codePointAt(0); return c > 0xFFFF ? ((0xD800 + ((c - 0x10000) >> 10)).toString(16).padStart(4, '0') + (0xDC00 + ((c - 0x10000) & 0x3FF)).toString(16).padStart(4, '0')) : c.toString(16).padStart(4, '0'); }).join('');
  obj(6, () => { w.str(`<< /Title <${utf16(guide.title || 'Guide')}> /Creator (Runbook Recorder) /Producer (Runbook Recorder) /CreationDate (${stamp}) >>`); });
  images.forEach((im, i) => obj(imgBase + i, () => {
    w.str(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`);
    w.add(im.bytes);
    w.str('\nendstream');
  }));
  pages.forEach((p, i) => {
    const pid = pageId(i), cid = pid + 1;
    const xo = [...p.imgs].map((k) => `/Im${k} ${imgBase + k} 0 R`).join(' ');
    obj(pid, () => w.str(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PW)} ${num(PH)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> /XObject << ${xo} >> >> /Contents ${cid} 0 R >>`));
    const content = Uint8Array.from(ascii(p.ops.join('\n').replace(/[^\x00-\xFF]/g, '?')));
    obj(cid, () => { w.str(`<< /Length ${content.length} >>\nstream\n`); w.add(content); w.str('\nendstream'); });
  });
  const count = pageBase + total * 2;
  const xref = w.len;
  w.str(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) w.str(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  w.str(`trailer\n<< /Size ${count} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(w.parts, { type: 'application/pdf' });
}
