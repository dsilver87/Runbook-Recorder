// Minimal client-side PDF writer for guides: A4, Helvetica text, JPEG screenshots. No dependencies.
let PW = 595.28, PH = 841.89, CW = PW - 96;
const M = 48;
import { LOGO_SIZES, coverLines, FONTS, SIZES, DEFAULT_THEME, cleanTheme, hexRgb, expandTokens, wmHex } from './gtheme.js';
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
let bodyFam = FONTS.sans.measure;
function measure(text, font, size) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  const fam = font === 'F3' ? 'Courier New, Courier, monospace' : bodyFam;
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
  const th = guide.theme ? cleanTheme(guide.theme) : DEFAULT_THEME;
  const FONT = FONTS[th.font], K = SIZES[th.headingSize];
  bodyFam = FONT.measure;
  if (th.pageSize === 'letter') { PW = 612; PH = 792; } else { PW = 595.28; PH = 841.89; }
  CW = PW - M * 2;
  const HEAD = th.headingColor ? hexRgb(th.headingColor) : INK;
  const ACC = th.accent ? hexRgb(th.accent) : null;
  const SEC = th.accent2 ? hexRgb(th.accent2) : GREY;
  const ctx = guide.themeCtx || { title: guide.title };
  const pages = []; // { ops: string[], imgs: Set<number> }
  const images = []; // { bytes, w, h }
  let page, y;
  const newPage = () => { page = { ops: [], imgs: new Set() }; pages.push(page); y = M; };
  const room = () => PH - M - 22 - y; // leave space for the footer

  const text = (s, x, font, size, color, atY) => {
    page.ops.push(`BT /${font} ${num(size)} Tf ${color.map(num).join(' ')} rg ${num(x)} ${num(PH - atY)} Td (${String.fromCharCode(...enc(s))}) Tj ET`);
  };
  // Draw wrapped text; returns nothing, advances y and breaks pages as needed.
  const block = (s, { font = 'F1', size = 10.5, color = INK, indent = 0, lead = 1.38, bullet = '', align = 'l' } = {}) => {
    const w = CW - indent;
    const ln = size * lead;
    wrap(s, font, size, w).forEach((l, i) => {
      if (room() < ln) newPage();
      if (i === 0 && bullet) text(bullet, M + indent - (bullet.length > 1 ? 15 : 10), font, size, color, y + size);
      if (l) text(l, align === 'c' ? M + (w - measure(l, font, size)) / 2 : align === 'r' ? M + w - measure(l, font, size) : M + indent, font, size, color, y + size);
      y += ln;
    });
  };
  const rule = () => { page.ops.push(`${ACC ? ACC.map(num).join(' ') : '0.85 0.87 0.92'} RG ${ACC ? 1.6 : 0.6} w ${num(M)} ${num(PH - y)} m ${num(PW - M)} ${num(PH - y)} l S`); y += 8; };
  const gap = (g) => { y += g; };
  const md = (src, opts = {}) => {
    for (const it of mdLines(src)) {
      if (it.gap) { gap(it.gap); continue; }
      block(it.text, { font: it.font, size: it.size, color: it.color || INK, indent: it.indent || 0, bullet: it.bullet || '', ...opts });
    }
  };

  const addImage = (img) => { let idx = images.indexOf(img); if (idx < 0) { images.push(img); idx = images.length - 1; } page.imgs.add(idx); return idx; };
  const drawImg = (img, x, top, w, h) => { const idx = addImage(img); page.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(PH - top - h)} cm /Im${idx} Do Q`); };
  newPage();
  if (th.coverOn) {
    const L = coverLines(th, ctx), al = th.coverAlign === 'center' ? 'c' : th.coverAlign === 'right' ? 'r' : 'l';
    y = Math.round(PH * (th.coverPos === 'top' ? 0.12 : th.coverPos === 'bottom' ? 0.5 : 0.28));
    if (guide.logo && th.logo && th.coverLogo) {
      const k = Math.min(200 / guide.logo.w, 90 / guide.logo.h);
      const lw = guide.logo.w * k, lh = guide.logo.h * k;
      drawImg(guide.logo, al === 'c' ? (PW - lw) / 2 : al === 'r' ? PW - M - lw : M, y, lw, lh); y += lh + 34;
    }
    block(guide.title || 'Guide', { font: 'F2', size: 34 * K, lead: 1.2, color: HEAD, align: al });
    gap(6);
    if (th.coverBar) {
      const bw = Math.round((PW - 2 * M) * 0.4), bx = al === 'c' ? (PW - bw) / 2 : al === 'r' ? PW - M - bw : M;
      page.ops.push(`${(ACC || HEAD).map(num).join(' ')} RG 2 w ${num(bx)} ${num(PH - y)} m ${num(bx + bw)} ${num(PH - y)} l S`); y += 18;
    }
    if (L.sub) { block(L.sub, { size: 16, color: SEC, align: al }); gap(8); }
    for (const line of L.by) block(line, { size: 11.5, color: SEC, align: al });
    if (L.table) { gap(4); infoTable(L.rows); }
    if (L.note) { const sv = y; y = PH - 90; block(L.note, { size: 10, color: SEC, align: al }); y = sv; }
    newPage();
  } else {
    block(guide.title || 'Guide', { font: 'F2', size: 21 * K, lead: 1.25, color: HEAD });
    gap(4);
    rule();
  }
  // contents list: space is reserved now, filled in once every heading has a page number
  const marks = [], tocSegs = [];
  const hasTxt = (v) => !!(v && String(v).trim());
  const nInfo = (l) => ((l || []).some(([, v]) => v) ? 1 : 0);
  const only = th.tocScope === 'steps', hasSecs = guide.steps.some((s) => s.section);
  const nEntries = guide.steps.length + guide.steps.filter((s) => s.section).length + (!only && guide.steps.length ? 1 : 0)
    + (only ? 0 : nInfo(guide.details) + nInfo(guide.detailsEnd) + ((guide.revisions || []).length ? 1 : 0) + ((guide.revisionsEnd || []).length ? 1 : 0) + (guide.flow ? 1 : 0)
    + ['description', 'scope', 'roles', 'prerequisites', 'notes', 'references'].filter((k) => hasTxt(guide[k])).length);
  // a contents entry for a heading about to be drawn: starts a new page first if the heading would be stranded
  const tocMark = (label) => { if (!th.toc || only) return; if (room() < 80) newPage(); marks.push({ label, level: 0, bold: true, page }); };
  if (th.toc && nEntries) {
    gap(4); block('Contents', { font: 'F2', size: 16 * K, color: HEAD }); gap(4);
    let left = nEntries;
    while (left > 0) {
      if (room() < 40) newPage();
      const fit = Math.min(left, Math.floor(room() / 17));
      tocSegs.push({ page, y, n: fit }); y += fit * 17; left -= fit;
    }
    gap(8);
    if (th.coverOn) newPage();
  }
  const revs = guide.revisions || [];
  const revTable = (revs) => {
    tocMark('Revision history'); gap(4); block('Revision history', { font: 'F2', size: 16 * K, color: HEAD }); gap(2);
    const cw = [60, 70, 100, CW - 230 - 8];
    const hdr = ['Version', 'Date', 'Author', 'Change'];
    const drawRow = (cells, head) => {
      const ls = cells.map((c, k) => wrap(String(c || ''), head ? 'F2' : 'F1', 9.5, cw[k] - 8));
      const rh = Math.max(1, ...ls.map((l) => l.length)) * 13 + 8;
      if (room() < rh) { newPage(); if (!head) drawRow(hdr, true); }
      if (head) page.ops.push(`0.965 0.969 0.984 rg ${num(M)} ${num(PH - y - rh)} ${num(CW)} ${num(rh)} re f`);
      page.ops.push(`0.87 0.88 0.925 RG 0.6 w ${num(M)} ${num(PH - y - rh)} m ${num(M + CW)} ${num(PH - y - rh)} l S`);
      let x = M;
      ls.forEach((l, k) => { l.forEach((t, n) => { if (t) text(t, x + 4, head ? 'F2' : 'F1', 9.5, head ? SEC : INK, y + 4 + 9.5 + n * 13); }); x += cw[k]; });
      y += rh;
    };
    drawRow(hdr, true);
    for (const r of revs) drawRow(r, false);
    gap(8);
  };
  function infoTable(info) {
      const LW = 130, VW = CW - LW - 16;
      // Row lines are drawn after the next row's shaded label cell, so the fill never covers half of a line
      let pend = null;
      const flush = () => { if (pend) { page.ops.push(pend); pend = null; } };
      const hline = (yy) => `0.87 0.88 0.925 RG 0.6 w ${num(M)} ${num(PH - yy)} m ${num(M + CW)} ${num(PH - yy)} l S`;
      let first = true, segTop = 0;
      // light outer frame: a vertical line down each side of the rows on the current page
      const sides = () => { if (!first) page.ops.push(`0.87 0.88 0.925 RG 0.6 w ${num(M)} ${num(PH - segTop)} m ${num(M)} ${num(PH - y)} l S ${num(M + CW)} ${num(PH - segTop)} m ${num(M + CW)} ${num(PH - y)} l S`); };
      for (const [k, v] of info) {
        const vl = wrap(String(v), 'F1', 10.5, VW), rh = Math.max(1, vl.length) * 14.5 + 9;
        if (room() < rh) { flush(); sides(); newPage(); first = true; }
        page.ops.push(`0.965 0.969 0.984 rg ${num(M)} ${num(PH - y - rh)} ${num(LW)} ${num(rh)} re f`);
        flush();
        if (first) { page.ops.push(hline(y)); first = false; segTop = y; }
        pend = hline(y + rh);
        text(k, M + 8, 'F2', 10.5, SEC, y + 5 + 10.5);
        vl.forEach((l, n) => { if (l) text(l, M + LW + 8, 'F1', 10.5, INK, y + 5 + 10.5 + n * 14.5); });
        y += rh;
      }
      flush();
      sides();
  }
  const infoBlock = (list) => {
    const info = (list || []).filter(([, v]) => v);
    if (!info.length) return;
    {
    tocMark(guide.detailsHeading || 'Document control');
    gap(4);
    block(guide.detailsHeading || 'Document control', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    if (th.details === 'table') {
      infoTable(info);
      gap(2);
    } else for (const [k, v] of info) block(`${k}: ${v}`, { size: 10.5, color: GREY });
    gap(6);
  }
  };
  infoBlock(guide.details);
  if (revs.length) revTable(revs);
  if (guide.flow) {
    const fl = guide.flow, full = PH - M - 22 - M;
    const k = Math.min(0.85, CW / fl.cw, (full - 40) / fl.ch);
    const iw = fl.cw * k, ih = fl.ch * k;
    gap(4); if (room() < ih + 40) newPage();
    tocMark('Flow diagram');
    block('Flow diagram', { font: 'F2', size: 16 * K, color: HEAD }); gap(4);
    let idx = images.indexOf(fl);
    if (idx < 0) { images.push(fl); idx = images.length - 1; }
    page.imgs.add(idx);
    const x = M + (CW - iw) / 2;
    page.ops.push(`q ${num(iw)} 0 0 ${num(ih)} ${num(x)} ${num(PH - y - ih)} cm /Im${idx} Do Q`);
    y += ih + 10;
  }
  if (guide.description && guide.description.trim()) {
    tocMark('Purpose');
    gap(4);
    block('Purpose', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    md(guide.description);
    gap(6);
  }
  if (guide.scope && guide.scope.trim()) {
    tocMark('Scope');
    gap(4);
    block('Scope', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    md(guide.scope);
    gap(6);
  }
  if (guide.roles && guide.roles.trim()) {
    tocMark('Roles and responsibilities');
    gap(4);
    block('Roles and responsibilities', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    md(guide.roles);
    gap(6);
  }
  if (guide.prerequisites && guide.prerequisites.trim()) {
    tocMark('Prerequisites');
    gap(4);
    block('Prerequisites', { font: 'F2', size: 16 * K, color: HEAD });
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
    const need = 34 + est + coH + ih + (i === 0 ? 40 : 0); // the first step carries the Steps heading
    if (room() < Math.min(need, full) && (need <= full || room() < 90)) newPage();
    if (i === 0) { tocMark('Steps'); gap(4); block('Steps', { font: 'F2', size: 16 * K, color: HEAD }); gap(2); }
    if (s.section) { if (room() < 70) newPage(); marks.push({ label: s.section, level: only ? 0 : 1, bold: true, page }); gap(10); block(s.section, { font: 'F2', size: 16 * K, color: HEAD }); gap(2); }
    if (th.toc && room() < 40) newPage();
    marks.push({ label: `Step ${i + 1}${t ? ': ' + t : ''}`, level: only && !hasSecs ? 0 : 1, bold: false, page });
    gap(8);
    block(`Step ${i + 1}${t ? ': ' + t : ''}${s.mins ? `  (${s.mins} min)` : ''}`, { font: 'F2', size: (s.section ? 12.5 : 14) * K, color: HEAD });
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
    if (s.decision) { gap(2); block(`Decision: ${s.decision.text}${s.decision.text && s.decision.to ? ', ' : ''}${s.decision.to ? `${s.decision.text ? 'go' : 'Go'} to Step ${s.decision.to}` : ''}.`, { font: 'F2', size: 10.5, color: HEAD }); gap(4); }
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
    tocMark('Notes');
    if (room() < 60) newPage();
    gap(6);
    block('Notes', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    md(guide.notes);
  }
  if (guide.references && guide.references.trim()) {
    tocMark('References');
    if (room() < 60) newPage();
    gap(6);
    block('References', { font: 'F2', size: 16 * K, color: HEAD });
    gap(2);
    md(guide.references);
  }
  infoBlock(guide.detailsEnd);
  if ((guide.revisionsEnd || []).length) revTable(guide.revisionsEnd);

  // fill the contents list now that every heading has a page
  {
    let mi = 0;
    for (const seg of tocSegs) {
      for (let k = 0; k < seg.n && mi < marks.length; k++, mi++) {
        const mk = marks[mi], ind = mk.level * 14, num_ = String(pages.indexOf(mk.page) + 1);
        const font = mk.bold ? 'F2' : 'F1';
        let lab = mk.label;
        while (lab.length > 4 && measure(lab, font, 10.5) > CW - ind - 40) lab = lab.slice(0, -2);
        if (lab !== mk.label) lab = lab.trimEnd() + '...';
        page = seg.page;
        text(lab, M + ind, font, 10.5, INK, seg.y + k * 17 + 11);
        text(num_, PW - M - measure(num_, 'F1', 10.5), 'F1', 10.5, GREY, seg.y + k * 17 + 11);
      }
    }
  }
  // watermark, drawn faintly over every page after the cover
  if (th.watermark) {
    const wmW = measure(th.watermark, 'F2', 100);
    const size = Math.min(100, (Math.min(PW, PH) * 0.95) / (wmW / 100));
    const tw = measure(th.watermark, 'F2', size), c45 = Math.SQRT1_2;
    pages.forEach((p, i) => {
      if (i < (th.coverOn ? 1 : 0)) return;
      p.ops.push(`q /GS1 gs ${wmHex(th) ? hexRgb(wmHex(th)).map(num).join(' ') : '0.45 0.48 0.55'} rg BT /F2 ${num(size)} Tf ${num(c45)} ${num(c45)} ${num(-c45)} ${num(c45)} ${num(PW / 2 - tw * c45 / 2 + size * 0.3 * c45)} ${num(PH / 2 - tw * c45 / 2 - size * 0.3 * c45)} Tm (${String.fromCharCode(...enc(th.watermark))}) Tj ET Q`);
    });
  }
  // headers and footers (never on the cover page)
  const total = pages.length;
  const slotText = (str, i) => expandTokens(str, ctx).replace(/\{pages\}/g, String(total)).replace(/\{page\}/g, String(i + 1));
  const slots = (spec, i, baseline, color) => {
    const draw = (str, where) => {
      const t = slotText(str, i).trim();
      if (!t) return;
      const w = measure(t, 'F1', 8);
      const x = where === 'l' ? M : where === 'r' ? PW - M - w : (PW - w) / 2;
      text(t, x, 'F1', 8, color, baseline);
    };
    draw(spec.l, 'l'); draw(spec.c, 'c'); draw(spec.r, 'r');
  };
  const firstBody = th.coverOn ? 1 : 0;
  pages.forEach((p, i) => {
    if (i < firstBody) return;
    page = p;
    if (th.footerDefault && !th.footer.l && !th.footer.c && !th.footer.r) slots({ l: '', c: `${guide.title || 'Guide'}  -  page ${i + 1} of ${total}`, r: '' }, i, PH - 28, GREY);
    else slots(th.footer, i, PH - 28, SEC);
    const hasLogo = !!(guide.logo && th.logo && th.logoPos !== 'none');
    const [lgW, lgH, lgY, lgBase] = (LOGO_SIZES[th.logoSize] || LOGO_SIZES.medium).pdf;
    if (th.header.l || th.header.c || th.header.r) slots(th.header, i, hasLogo ? lgBase : 30, SEC);
    if (hasLogo) {
      const k = Math.min(lgW / guide.logo.w, lgH / guide.logo.h);
      const lw = guide.logo.w * k, lh = guide.logo.h * k;
      const x = th.logoPos === 'left' ? M : th.logoPos === 'right' ? PW - M - lw : (PW - lw) / 2;
      drawImg(guide.logo, x, lgY, lw, lh);
    }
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
  obj(3, () => w.str(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONT.pdfReg} /Encoding /WinAnsiEncoding >>`));
  obj(4, () => w.str(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONT.pdfBold} /Encoding /WinAnsiEncoding >>`));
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
    obj(pid, () => w.str(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PW)} ${num(PH)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> /XObject << ${xo} >>${th.watermark ? ' /ExtGState << /GS1 << /ca 0.13 >> >>' : ''} >> /Contents ${cid} 0 R >>`));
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
