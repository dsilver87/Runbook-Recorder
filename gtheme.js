// Guide themes: a saved bundle of fonts, colours, heading size, header/footer, logo and cover page.
// Applied only when a guide is exported (web page, PDF, Word, ServiceNow, video title card). Guide text is never touched.
// The built-in Default theme reproduces the output from before themes existed.

export const FONTS = {
  sans: { label: 'Sans-serif', css: 'system-ui,-apple-system,"Segoe UI",sans-serif', docx: 'Calibri', pdfReg: 'Helvetica', pdfBold: 'Helvetica-Bold', measure: 'Helvetica, Arial, sans-serif' },
  serif: { label: 'Serif', css: 'Georgia,"Times New Roman",serif', docx: 'Georgia', pdfReg: 'Times-Roman', pdfBold: 'Times-Bold', measure: '"Times New Roman", Times, serif' },
  mono: { label: 'Monospace', css: 'ui-monospace,Menlo,Consolas,monospace', docx: 'Consolas', pdfReg: 'Courier', pdfBold: 'Courier-Bold', measure: '"Courier New", Courier, monospace' },
};
export const SIZES = { compact: 0.9, normal: 1, large: 1.15 };
export const SECTIONS = [['purpose', 'Purpose'], ['scope', 'Scope'], ['roles', 'Roles and responsibilities'], ['prerequisites', 'Prerequisites'], ['notes', 'Notes'], ['references', 'References']];
export const LOGO_POS = ['none', 'left', 'center', 'right'];
export const LOGO_SIZES = { small: { pdf: [90, 18, 8, 38], docx: [80, 20], web: 30 }, medium: { pdf: [110, 22, 12, 42], docx: [110, 26], web: 44 }, large: { pdf: [140, 30, 8, 47], docx: [150, 40], web: 64 } };
export const TOKENS = ['{title}', '{date}', '{system}', '{owner}', '{page}', '{pages}'];
export const INFO_KEYS = ['Document ID', 'System', 'Version', 'Owner', 'Author', 'Approved by', 'Date issued', 'Effective date', 'Tags', 'Estimated time', 'Last reviewed', 'Next review'];
export const THEME_KEYS = ['Version', 'Author', 'Date issued']; // typed on the Cover page tab (or today's date), placed like the guide details
export const INFO_REV = 'Revision history';
export const MAX_LOGO_CHARS = 280000; // data URL length, about 200 KB of image

export const DEFAULT_THEME = Object.freeze({
  id: 'default', name: 'Standard', builtin: true,
  font: 'sans', headingColor: '', accent: '', accent2: '', headingSize: 'normal',
  header: { l: '', c: '', r: '' },
  footer: { l: '', c: '', r: '' }, footerDefault: true, // PDF keeps its original "title - page n of N" footer, Word has none
  logo: '', logoPos: 'none', logoSize: 'medium',
  coverOn: false, coverLogo: true, coverSubtitle: '', coverAuthor: '', coverDate: true,
  pageSize: 'a4', details: 'lines', toc: false, tocScope: 'all', flow: false, watermark: '', wmColor: '',
  coverAlign: 'left', coverPos: 'middle', coverBar: true, coverInfo: [], infoHide: ['Date issued'], infoEnd: [], secHide: [], infoV: 2, coverVersion: '', coverNote: '',
});

const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001F]/g, ' ').slice(0, n);
const slot = (o) => ({ l: clip(o && o.l, 80), c: clip(o && o.c, 80), r: clip(o && o.r, 80) });

// Always returns a complete, safe theme, whatever was stored or imported.
export function cleanTheme(t) {
  t = t && typeof t === 'object' ? t : {};
  const ren = (a) => a.map((k) => (k === 'Date' ? 'Date issued' : k)); // styles saved before 1.2.0 call it Date
  const keys = (a) => (Array.isArray(a) ? INFO_KEYS.filter((k) => ren(a).includes(k)) : []);
  let coverInfo = Array.isArray(t.coverInfo) ? keys(t.coverInfo) : t.coverDetails ? ['System', 'Owner'] : [];
  let infoHide = Array.isArray(t.infoHide) ? [...keys(t.infoHide), ...(t.infoHide.includes(INFO_REV) ? [INFO_REV] : [])] : [];
  if (t.infoV !== 2) { // before Author, Version and Date had a placement: they were on the cover, or nowhere
    if (t.coverOn) { coverInfo = INFO_KEYS.filter((k) => coverInfo.includes(k) || k === 'Author' || k === 'Version' || (k === 'Date issued' && t.coverDate !== false)); if (t.coverDate === false) infoHide.push('Date issued'); }
    else infoHide.push(...THEME_KEYS);
  }
  if (t.details === 'hidden') infoHide = [...INFO_KEYS, INFO_REV]; // older themes: the whole block hidden
  infoHide = infoHide.filter((k) => !coverInfo.includes(k));
  const infoEnd = (Array.isArray(t.infoEnd) ? [...keys(t.infoEnd), ...(t.infoEnd.includes(INFO_REV) ? [INFO_REV] : [])] : []).filter((k) => !coverInfo.includes(k) && !infoHide.includes(k));
  const logo = typeof t.logo === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(t.logo) && t.logo.length <= MAX_LOGO_CHARS ? t.logo : '';
  return {
    id: clip(t.id, 40) || newThemeId(), name: clip(t.name, 40).trim() || 'Untitled style', builtin: t.id === 'default' && t.builtin === true,
    font: FONTS[t.font] ? t.font : 'sans',
    headingColor: isHex(t.headingColor) ? t.headingColor.toLowerCase() : '',
    accent: isHex(t.accent) ? t.accent.toLowerCase() : '',
    accent2: isHex(t.accent2) ? t.accent2.toLowerCase() : '',
    headingSize: SIZES[t.headingSize] ? t.headingSize : 'normal',
    header: slot(t.header), footer: slot(t.footer), footerDefault: !!t.footerDefault,
    logo, logoPos: logo && LOGO_POS.includes(t.logoPos) ? t.logoPos : 'none', logoSize: LOGO_SIZES[t.logoSize] ? t.logoSize : 'medium',
    coverOn: !!t.coverOn, coverLogo: t.coverLogo !== false, coverSubtitle: clip(t.coverSubtitle, 120), coverAuthor: clip(t.coverAuthor, 80), coverDate: t.coverDate !== false,
    coverAlign: ['center', 'right'].includes(t.coverAlign) ? t.coverAlign : 'left', coverPos: ['top', 'bottom'].includes(t.coverPos) ? t.coverPos : 'middle', coverBar: t.coverBar !== false, coverInfo, infoHide, infoEnd, secHide: Array.isArray(t.secHide) ? SECTIONS.map((x) => x[0]).filter((k) => t.secHide.includes(k)) : [], infoV: 2,
    pageSize: t.pageSize === 'letter' ? 'letter' : 'a4', details: t.details === 'table' ? 'table' : 'lines', toc: !!t.toc, tocScope: t.tocScope === 'steps' ? 'steps' : 'all', flow: !!t.flow, watermark: clip(t.watermark, 30).trim(),
    wmColor: t.wmColor === 'red' || t.wmColor === 'accent' ? t.wmColor : isHex(t.wmColor) ? t.wmColor.toLowerCase() : '',
    coverVersion: clip(t.coverVersion, 60), coverNote: clip(t.coverNote, 120),
  };
}

// Watermark colour as a hex string, or '' for the original grey
export function wmHex(t) {
  if (!t || !t.wmColor) return '';
  if (t.wmColor === 'red') return '#c0392b';
  if (t.wmColor === 'accent') return t.accent || '';
  return t.wmColor;
}

export const newThemeId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// True when a theme changes nothing about the output, so builders can skip all theme code.
export function isPlain(t) {
  const d = DEFAULT_THEME;
  return !t || (t.font === d.font && !t.headingColor && !t.accent && !t.accent2 && t.pageSize === 'a4' && t.details === 'lines' && (t.infoHide || []).every((k) => THEME_KEYS.includes(k)) && (t.infoHide || []).includes('Date issued') && !(t.infoEnd || []).length && (t.infoHide.includes('Author') || !t.coverAuthor) && (t.infoHide.includes('Version') || !t.coverVersion) && !(t.secHide || []).length && !t.toc && !t.flow && !t.watermark && t.headingSize === 'normal' && !t.coverOn
    && t.logoPos === 'none' && !t.header.l && !t.header.c && !t.header.r && t.footerDefault && !t.footer.l && !t.footer.c && !t.footer.r);
}

export function hexRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// {title} {date} {system} {owner} are filled in here. {page} and {pages} are left for the builder (PDF/Word know the page).
export function expandTokens(str, ctx = {}) {
  return String(str || '').replace(/\{(title|date|system|owner|description)\}/g, (_, k) => String(ctx[k] == null ? '' : ctx[k]));
}
export const hasPageTokens = (str) => /\{pages?\}/.test(str);

// The text lines of a cover page, shared by every format.
// Author, Version and Date come from the theme (typed on the Cover page tab, or today's date); the rest from Guide details.
export function themeInfoValues(t, ctx) {
  const ver = expandTokens(t.coverVersion, ctx).trim().replace(/^version\s*[:\-]?\s*/i, '');
  return { Author: expandTokens(t.coverAuthor, ctx).trim(), Version: ver, 'Date issued': ctx.date || '' };
}
export function coverLines(t, ctx) {
  const tv = themeInfoValues(t, ctx), rows = [];
  for (const k of INFO_KEYS) {
    if (!(t.coverInfo || []).includes(k)) continue;
    const v = THEME_KEYS.includes(k) ? tv[k] : ctx.details ? (ctx.details.find((d) => d[0] === k) || [])[1] : k === 'System' ? ctx.system : k === 'Owner' ? ctx.owner : '';
    if (v && String(v).trim()) rows.push([k, String(v).trim()]);
  }
  const table = t.details === 'table' && rows.length > 0;
  return { sub: expandTokens(t.coverSubtitle, ctx).trim(), rows, table, by: table ? [] : rows.map(([k, v]) => `${k}: ${v}`), note: expandTokens(t.coverNote, ctx).trim() };
}

// CSS for the web page export, appended after the base styles. Empty for a plain theme.
export function themeCss(t) {
  if (isPlain(t)) return '';
  const f = FONTS[t.font], k = SIZES[t.headingSize];
  const px = (n) => `${Math.round(n * k * 10) / 10}px`;
  const out = [];
  if (t.font !== 'sans') out.push(`body{font-family:${f.css}}`);
  if (t.headingColor) out.push(`h1,h2,h3,h4{color:${t.headingColor}}`);
  if (t.accent) out.push(`a{color:${t.accent}}main>h1{padding-bottom:8px;border-bottom:3px solid ${t.accent}}h2.rule{border-top-color:${t.accent}}h3{border-bottom-color:${t.accent}}`);
  if (k !== 1) out.push(`h1{font-size:${px(28)}}h2{font-size:${px(21)}}h3{font-size:${px(18)}}h4{font-size:${px(15)}}`);
  if (t.accent2) out.push(`.cover .sub,.cover .by,.cover .note{color:${t.accent2}}`);
  if (t.details === 'table') out.push('table.info{border-collapse:collapse;width:100%;font-size:14px;border:1px solid #dde1ec}table.info td{border-bottom:1px solid #dde1ec;padding:7px 10px;vertical-align:top}table.info td:first-child{width:28%;font-weight:600;color:#5c6577;background:#f6f7fb}');
  if (t.toc) out.push('nav.toc ul{list-style:none;margin:0 0 24px;padding:0}nav.toc li{margin:3px 0}nav.toc li.l1{padding-left:18px}nav.toc a{text-decoration:none' + (t.headingColor ? ';color:' + t.headingColor : '') + '}nav.toc a:hover{text-decoration:underline' + (t.accent ? ';color:' + t.accent : '') + '}nav.toc li.b a{font-weight:600}');
  if (t.pageSize === 'letter') out.push('@page{size:letter}');
  out.push(`.pghead{margin:0 0 18px}.pghead img{height:${(LOGO_SIZES[t.logoSize] || LOGO_SIZES.medium).web}px;width:auto;border:0;border-radius:0;display:block}`);
  out.push('.cover{padding:' + (t.coverPos === 'top' ? 20 : t.coverPos === 'bottom' ? 220 : 90) + 'px 0 48px;margin-bottom:36px;border-bottom:1px solid #dde1ec}.cover.c{text-align:center}.cover.c img{margin-left:auto;margin-right:auto}.cover.r{text-align:right}.cover.r img,.cover.r .bar{margin-left:auto}.cover .bar{width:40%;height:3px;background:' + (t.accent || t.headingColor || '#8a93a6') + ';margin:6px 0 18px}.cover.c .bar{margin-left:auto;margin-right:auto}.cover .note{margin-top:60px;font-size:13px;color:#8a93a6}.cover img{max-height:90px;max-width:260px;width:auto;border:0;border-radius:0;display:block;margin-bottom:28px}'
    + '.cover h1{font-size:' + px(38) + ';margin:0 0 8px;border:0;padding:0}.cover .sub{font-size:20px;color:#5c6577;margin:0 0 18px}.cover .by{margin:2px 0;color:#5c6577}'
    + '@media print{.cover{break-after:page}}');
  return out.join('');
}

// Cover block and header logo for the web page. Returns { head, cover } HTML (either may be empty).
export function themeHtml(t, ctx, esc) {
  if (isPlain(t)) return { head: '', cover: '' };
  let head = '';
  if (t.logo && t.logoPos !== 'none' && !t.coverOn) head = `<div class="pghead" style="text-align:${t.logoPos}"><img src="${t.logo}" alt=""></div>`;
  let cover = '';
  if (t.coverOn) {
    const L = coverLines(t, ctx);
    cover = `<section class="cover${t.coverAlign === 'center' ? ' c' : t.coverAlign === 'right' ? ' r' : ''}">${t.logo && t.coverLogo ? `<img src="${t.logo}" alt="">` : ''}<h1>${esc(ctx.title)}</h1>`
      + (t.coverBar ? '<div class="bar"></div>' : '') + (L.sub ? `<p class="sub">${esc(L.sub)}</p>` : '') + L.by.map((x) => `<p class="by">${esc(x)}</p>`).join('') + (L.table ? `<table class="info cover-info">${L.rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>` : '')
      + (L.note ? `<p class="note">${esc(L.note)}</p>` : '') + '</section>';
  }
  return { head, cover };
}

// A theme as a small file someone else can import (logo included).
export function themeToFile(t) {
  const { builtin, ...rest } = cleanTheme(t);
  return JSON.stringify({ app: 'runbook-recorder', kind: 'guide-theme', version: 1, theme: rest }, null, 1);
}
export function themeFromFile(text) {
  let d;
  try { d = JSON.parse(text); } catch (e) { throw new Error('This is not a style file.'); }
  if (!d || d.app !== 'runbook-recorder' || d.kind !== 'guide-theme' || !d.theme) throw new Error('This is not a Runbook Recorder style file.');
  return { ...cleanTheme({ ...d.theme, builtin: false }), id: newThemeId(), builtin: false };
}

// A name that is not already taken: "Name", then "Name (2)", "Name (3)" ... (case-insensitive, within max characters)
export function uniqueName(name, taken, max = 40) {
  const used = new Set(taken.map((n) => String(n).trim().toLowerCase()));
  const base = String(name || '').trim().slice(0, max) || 'Untitled';
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const suf = ` (${i})`;
    const n = base.slice(0, max - suf.length).trimEnd() + suf;
    if (!used.has(n.toLowerCase())) return n;
  }
  return base;
}
