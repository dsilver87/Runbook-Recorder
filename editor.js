import { BUILD_DATE } from './buildinfo.js';
import * as db from './db.js';
import { loadBitmap, renderStep, annBounds, placeZoom, zoomInset, finishImage, flattenStep } from './render.js';
import { makeZip, readZip } from './zip.js';
import { clickCrop } from './zoom.js';
import { snapBox, defaultBox } from './snap.js';
import { buildPdf } from './pdf.js';
import { buildSnowHtml, buildPageHtml, buildWalkthroughHtml, snowFile } from './snow.js';
import { calloutOf, calloutKey, CALLOUTS } from './callouts.js';
import { buildDocx } from './docx.js';
import { flowSvg, FLOW_MAX_STEPS } from './flow.js';
import * as libsync from './libsync.js';
import * as setsync from './setsync.js';
import * as team from './teamsync.js';
import { LOGO_SIZES, DEFAULT_THEME, cleanTheme, newThemeId, uniqueName, themeToFile, themeFromFile, MAX_LOGO_CHARS, SECTIONS, INFO_KEYS, INFO_REV, expandTokens, THEME_KEYS, themeInfoValues, isPlain } from './gtheme.js';
import { exportVideo, exportGif, pickVideoMime, introFrame, stepFrame, noteFrame, noteLineCount, needsNoteSlide, noteDur, STRIP_LINES, OWN_SLIDE_LINES } from './video.js';
import { openPicker } from './colorpicker.js';
import * as V2 from './v2.js';
import { initPalette } from './palette.js';
import { micButton, setDictation, getDictation, dictationSupported } from './dictate.js';

const $ = (s) => document.querySelector(s);
const isMac = /Mac/i.test(navigator.platform || navigator.userAgent || '');
// Shortcut text for tooltips: Ctrl and Alt on Windows and Linux, Cmd and Option on a Mac
const keyHint = (s) => (isMac ? s.replace(/Ctrl/g, '⌘').replace(/Alt/g, '⌥').replace(/\+(?=[⌘⌥])/g, '').replace(/([⌘⌥])\+/g, '$1') : s);
const pad = (n) => String(n).padStart(2, '0');
const clamp = (v) => Math.min(1, Math.max(0, v));
const slug = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

let sessions = [];
let session = null;
let steps = [];
const previews = new Map();    // step id -> ImageBitmap (downscaled)
const saveTimers = new Map();  // step id -> timeout
const dirty = new Map();       // step id -> step

// ---------- persistence ----------
function save(step) {
  clearTimeout(saveTimers.get(step.id));
  dirty.delete(step.id);
  queueCommit();
  return db.putStep(step);
}
function saveSoon(step) {
  dirty.set(step.id, step);
  queueCommit();
  clearTimeout(saveTimers.get(step.id));
  saveTimers.set(step.id, setTimeout(() => save(step), 300));
}
function flushDirty() { for (const s of [...dirty.values()]) save(s); }
window.addEventListener('pagehide', flushDirty);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDirty(); });

// ---------- text formatting buttons (bold / italic / code / clear) ----------
const stripMd = (t) => String(t || '').replace(/~~([^~\n]+)~~/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2').replace(/`([^`\n]+)`/g, '$1');
function wrapSel(ta, open, close = open) {
  const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value, sel = v.slice(s, e);
  const single = open === '*'; // a lone * must not be mistaken for half of a bold **
  const isIn = sel.length > open.length + close.length && sel.startsWith(open) && sel.endsWith(close) && !(single && (sel.startsWith('**') || sel.endsWith('**')));
  const isAround = v.slice(s - open.length, s) === open && v.slice(e, e + close.length) === close && !(single && (v[s - 2] === '*' || v[e + 1] === '*'));
  if (isIn) {
    ta.setRangeText(sel.slice(open.length, sel.length - close.length), s, e, 'preserve');
    ta.setSelectionRange(s, e - open.length - close.length);
  } else if (isAround) {
    ta.setRangeText(sel, s - open.length, e + close.length, 'preserve');
    ta.setSelectionRange(s - open.length, s - open.length + sel.length);
  } else if (s === e) {
    ta.setRangeText(open + close, s, e, 'preserve');
    ta.setSelectionRange(s + open.length, s + open.length);
  } else {
    ta.setRangeText(open + sel + close, s, e, 'preserve');
    ta.setSelectionRange(s + open.length, s + open.length + sel.length);
  }
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}
function clearSel(ta) {
  let s = ta.selectionStart, e = ta.selectionEnd;
  while (s > 0 && '*`~'.includes(ta.value[s - 1])) s--; // include markers just outside the selection
  while (e < ta.value.length && '*`~'.includes(ta.value[e])) e++;
  if (ta.selectionStart === ta.selectionEnd) ta.value = stripMd(ta.value); else ta.setRangeText(stripMd(ta.value.slice(s, e)), s, e, 'select');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}
// Link: a small dialog in the editor's own style. If the cursor is inside an existing [text](address) link, it is edited.
let linkCtx = null;
function addLink(ta) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  let lo = s, hi = e, text = ta.value.slice(s, e), url = '';
  const re = /\[([^\]]*)\]\(([^)\s]*)\)/g;
  let m;
  while ((m = re.exec(ta.value))) {
    if (m.index <= s && m.index + m[0].length >= e) { lo = m.index; hi = m.index + m[0].length; text = m[1]; url = m[2]; break; }
  }
  linkCtx = { ta, lo, hi, text, editing: !!url, selStart: s };
  $('#linkUrl').value = url || 'https://';
  $('#linkTitle').textContent = url ? 'Edit link' : 'Add link';
  $('#linkRemove').hidden = !url;
  $('#linkDlg').showModal();
  $('#linkUrl').focus();
  $('#linkUrl').select();
}
{
  const done = () => { const c = linkCtx; linkCtx = null; $('#linkDlg').close(); if (c) c.ta.focus(); };
  $('#linkForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const c = linkCtx;
    if (!c) return done();
    let url = $('#linkUrl').value.trim();
    if (!url || url === 'https://') return done();
    if (!/^(https?:|mailto:)/i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
    const text = c.text || 'link text';
    c.ta.setRangeText(`[${text}](${url})`, c.lo, c.hi, 'preserve');
    c.ta.setSelectionRange(c.lo + 1, c.lo + 1 + text.length);
    c.ta.dispatchEvent(new Event('input', { bubbles: true }));
    done();
  });
  $('#linkRemove').addEventListener('click', () => {
    const c = linkCtx;
    if (c) { c.ta.setRangeText(c.text, c.lo, c.hi, 'preserve'); c.ta.setSelectionRange(c.lo, c.lo + c.text.length); c.ta.dispatchEvent(new Event('input', { bubbles: true })); }
    done();
  });
  $('#linkCancel').addEventListener('click', done);
}
// Inline Markdown (**bold**, *italic*, ***both***, ~~strike~~, `code`, [link](url)), nested. Returns DOM nodes for the
// preview and fills `spans` with the text range each mark covers, so the toolbar can show which marks are active.
const MD_INLINE = /\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|~~(.+?)~~|`(.+?)`|\[(.+?)\]\((.+?)\)|\*([^*\s][^*]*?)\*/gs;
const mdEsc = (raw) => String(raw).replace(/\\\*/g, '\u0001\u0002'); // \* keeps its length so offsets stay true
function parseMd(str, base, spans) {
  const re = new RegExp(MD_INLINE.source, 'gs'), nodes = [];
  const txt = (t, pos) => { const n = document.createTextNode(t.replace(/\u0001\u0002/g, '*')); n.__raw = pos; return n; };
  let last = 0, m;
  while ((m = re.exec(str))) {
    if (m.index > last) nodes.push(txt(str.slice(last, m.index), base + last));
    const at = base + m.index;
    const sp = (t, off, len) => spans.push({ t, a: at + off, z: at + off + len });
    if (m[1] != null) { sp('b', 3, m[1].length); sp('i', 3, m[1].length); nodes.push(h('b', {}, h('i', {}, ...parseMd(m[1], at + 3, spans)))); }
    else if (m[2] != null) { sp('b', 2, m[2].length); nodes.push(h('b', {}, ...parseMd(m[2], at + 2, spans))); }
    else if (m[3] != null) { sp('s', 2, m[3].length); nodes.push(h('s', {}, ...parseMd(m[3], at + 2, spans))); }
    else if (m[4] != null) { sp('c', 1, m[4].length); nodes.push(h('code', {}, txt(m[4], at + 1))); }
    else if (m[5] != null) { sp('l', 1, m[5].length); nodes.push(h('u', { 'data-href': m[6] }, ...parseMd(m[5], at + 1, spans))); }
    else { sp('i', 1, m[7].length); nodes.push(h('i', {}, ...parseMd(m[7], at + 1, spans))); }
    last = re.lastIndex;
  }
  if (last < str.length) nodes.push(txt(str.slice(last), base + last));
  return nodes;
}
// One box for step text: formatted when you are not editing it, plain Markdown while you are.
// The textarea keeps its size (hidden, not removed) and a formatted view is laid over it.
const MD_MARKS = /\*\*|\*[^*\s]|~~|`|\]\(/;
function mdView(ta) {
  const view = h('div', { class: 'mdview', hidden: true, tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-label': 'Formatted text. Press Enter or click to edit.' });
  const refresh = () => {
    const raw = ta.value;
    if (!ta.isConnected) return;
    if (!MD_MARKS.test(raw) || document.activeElement === ta) { view.hidden = true; ta.classList.remove('mdhide'); return; }
    const cs = getComputedStyle(ta);
    Object.assign(view.style, { font: cs.font, lineHeight: cs.lineHeight, padding: cs.padding, border: `${cs.borderTopWidth} solid transparent`, borderRadius: cs.borderRadius, letterSpacing: cs.letterSpacing });
    view.replaceChildren(...parseMd(mdEsc(raw), 0, []));
    view.hidden = false; ta.classList.add('mdhide');
  };
  const edit = (pos) => {
    view.hidden = true; ta.classList.remove('mdhide'); ta.focus();
    const p = pos == null ? ta.value.length : Math.min(pos, ta.value.length);
    ta.setSelectionRange(p, p);
  };
  view.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const a = e.target.closest && e.target.closest('u[data-href]');
    if (a && (e.ctrlKey || e.metaKey)) { if (/^(https?:|mailto:)/i.test(a.dataset.href)) window.open(a.dataset.href, '_blank', 'noopener'); return; }
    let node = null, off = 0;
    if (document.caretPositionFromPoint) { const c = document.caretPositionFromPoint(e.clientX, e.clientY); if (c) { node = c.offsetNode; off = c.offset; } }
    else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r) { node = r.startContainer; off = r.startOffset; } }
    edit(node && node.nodeType === 3 && node.__raw != null ? node.__raw + off : null);
  });
  view.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); edit(); } });
  view.addEventListener('focus', () => edit()); // Tab lands in the editable text
  ta.addEventListener('blur', () => setTimeout(refresh, 0));
  ta.addEventListener('focus', refresh); // focused from anywhere (Tab, a toolbar action, code): switch to Markdown
  ta.addEventListener('input', () => { if (document.activeElement !== ta) refresh(); });
  ta.__mdRefresh = refresh;
  setTimeout(refresh, 0);
  return view;
}
// One formatting toolbar in the top bar acts on the step text / callout box you last clicked in.
let fmtTarget = null;
function updateFmtBtns() {
  const on = !!(session && fmtTarget && fmtTarget.isConnected);
  document.querySelectorAll('#fmtGroup .fmt').forEach((b) => { b.disabled = !on; });
  document.querySelectorAll('#fmtGroup .fmt').forEach((b) => { b.dataset.t ||= b.title; b.title = on ? b.dataset.t : `${b.dataset.t}. Click in a step text or callout box first.`; });
}
function fmtEnable(ta) {
  ta.addEventListener('focus', () => { fmtTarget = ta; updateFmtBtns(); updateFmtActive(); });
  for (const ev of ['keyup', 'mouseup', 'input']) ta.addEventListener(ev, updateFmtActive);
  ta.addEventListener('blur', () => setTimeout(updateFmtActive, 0));
  ta.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); wrapSel(ta, '**'); } else if (k === 'i') { e.preventDefault(); wrapSel(ta, '*'); }
  });
  return ta;
}
// Highlight the toolbar buttons for the marks the cursor (or selection) is inside
function updateFmtActive() {
  const ta = fmtTarget, on = {};
  if (ta && ta.isConnected && document.activeElement === ta) {
    const spans = []; parseMd(mdEsc(ta.value), 0, spans);
    const s0 = ta.selectionStart, e0 = ta.selectionEnd;
    for (const p of spans) if (p.a <= s0 && e0 <= p.z) on[p.t] = true;
  }
  for (const [id, k] of [['fmtB', 'b'], ['fmtI', 'i'], ['fmtS', 's'], ['fmtC', 'c'], ['fmtL', 'l']]) {
    const b = document.getElementById(id); b.classList.toggle('on', !!on[k]); b.setAttribute('aria-pressed', String(!!on[k]));
  }
}
document.addEventListener('selectionchange', updateFmtActive);
const fmtDo = (fn) => { if (fmtTarget && fmtTarget.isConnected) { fn(fmtTarget); updateFmtActive(); } };
for (const [id, fn] of [['fmtB', (t) => wrapSel(t, '**')], ['fmtI', (t) => wrapSel(t, '*')], ['fmtS', (t) => wrapSel(t, '~~')],
  ['fmtC', (t) => wrapSel(t, '`')], ['fmtL', addLink], ['fmtX', clearSel]]) {
  const el = document.getElementById(id);
  el.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
  el.addEventListener('click', () => fmtDo(fn));
}

function normalise(s) {
  s.redactions = s.redactions || [];
  s.crop = s.crop || null;
  s.annotations = s.annotations || [];
  s.includeUrl = !!s.includeUrl;
  s.section = typeof s.section === 'string' ? s.section : null; // heading shown above this step in exports
  s.hidden = !!s.hidden;                                         // kept in the editor, left out of exports
  s.text = s.text || '';
  s.title = s.title || '';
  s.calloutType = CALLOUTS[calloutKey(s.calloutType)] ? calloutKey(s.calloutType) : '';
  s.calloutText = s.calloutText || '';
  s.minutes = Number(s.minutes) > 0 ? Math.round(Number(s.minutes)) : 0;
  s.decision = s.decision && typeof s.decision === 'object' ? { text: String(s.decision.text || ''), to: s.decision.to || '' } : null;
  return s;
}

// ---------- export list: hidden steps are left out and the rest are renumbered ----------
// Hidden steps are left out. If a hidden step started a section, the heading moves to the next visible step
// (unless that step starts its own section), so hiding a step never loses a heading.
// Options picked in the Preview & export dialog; null everywhere else
let expOver = null;
function exportSteps() {
  const out = [];
  let carry = null;
  for (const s of steps) {
    const own = typeof s.section === 'string' && s.section.trim();
    if (s.hidden) { if (own) carry = s.section; continue; }
    if (own) carry = null;
    if (carry !== null && !own) { out.push({ ...s, section: carry }); carry = null; }
    else out.push(s);
  }
  if (anyVars(session)) { const f = (t) => fillVars(t); const m = (a) => a.map((s) => ({ ...s, title: f(s.title), text: f(s.text), calloutText: f(s.calloutText), section: typeof s.section === 'string' ? f(s.section) : s.section, decision: s.decision ? { ...s.decision, text: f(s.decision.text) } : s.decision })); out.splice(0, out.length, ...m(out)); }
  const noUrl = !!exp.noUrls; // "leave page addresses out of every export" beats the per-step setting
  if (!expOver) return noUrl ? out.map((s) => ({ ...s, includeUrl: false })) : out;
  return out.map((s) => ({ ...s, ...(expOver.shots ? {} : { image: null }), ...(expOver.links && !noUrl ? {} : { includeUrl: false }) }));
}
const visNo = (step) => (step.hidden ? 0 : steps.filter((s) => !s.hidden).indexOf(step) + 1);
// Previews run in a sandboxed srcdoc frame, where a plain "#step3" link resolves against the extension page and is blocked.
// Pointing in-page links at the frame's own document keeps them working; saved and exported files keep the normal links.
const inFrameLinks = (html) => String(html).replace(/(<a\b[^>]*?\shref=")#/g, '$1about:srcdoc#');
const stepLabel = (s) => (s.hidden ? 'Step (hidden)' : `Step ${visNo(s)}`);
// placeholders: {{name}} in any text is replaced at export time with the value set for this guide
const VAR_RE = /\{\{\s*([A-Za-z0-9 _.-]{1,40}?)\s*\}\}/g;
const varsOf = (sess) => (sess && sess.vars) || {};
const anyVars = (sess) => Object.values(varsOf(sess)).some((v) => String(v || '').trim());
const fillVars = (t, sess = session) => (typeof t === 'string' && t.includes('{{') ? t.replace(VAR_RE, (m, k) => { const v = String(varsOf(sess)[k.trim()] || '').trim(); return v || m; }) : t);
function exDoc(sess = session) {
  const d = (sess && sess.doc) || {};
  if (!anyVars(sess)) return d;
  const o = { ...d };
  for (const k of ['description', 'scope', 'roles', 'system', 'prerequisites', 'tags', 'owner', 'notes', 'references']) o[k] = fillVars(d[k], sess);
  if (Array.isArray(d.revisions)) o.revisions = d.revisions.map((r) => ({ ...r, v: fillVars(r.v, sess), author: fillVars(r.author, sess), change: fillVars(r.change, sess) }));
  return o;
}
const exName = (sess = session) => fillVars(sess ? sess.name : '', sess);
function scanVars(sess = session) {
  const found = new Set();
  const add = (t) => { if (typeof t === 'string' && t.includes('{{')) for (const m of t.matchAll(VAR_RE)) found.add(m[1].trim()); };
  if (!sess) return [];
  add(sess.name);
  const d = sess.doc || {};
  for (const k of ['description', 'scope', 'roles', 'system', 'prerequisites', 'tags', 'owner', 'notes', 'references']) add(d[k]);
  (d.revisions || []).forEach((r) => { add(r.v); add(r.author); add(r.change); });
  for (const st of steps) { add(st.title); add(st.text); add(st.calloutText); if (st.decision) add(st.decision.text); }
  return [...found];
}
const sectionOf = (s) => (typeof s.section === 'string' && s.section.trim() ? oneLineSimple(s.section) : '');
// time estimates, decision branches and the revision table travel to every export
// review reminders: "Last reviewed" plus "Review every N months" gives the next review date
function reviewStatus(doc, now = new Date()) {
  const n = Number(doc && doc.reviewEvery) || 0;
  if (!n) return { state: 'off' };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((doc && doc.reviewed) || ''));
  if (!m) return { state: 'never' };
  const due = new Date(+m[1], +m[2] - 1 + n, +m[3]);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((due - today) / 86400000);
  const iso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  return { state: days < 0 ? 'due' : 'ok', due: iso, days };
}
const reviewLine = (doc) => { const r = reviewStatus(doc); return r.due ? `${fmtDate(r.due)}${r.state === 'due' ? ' (overdue)' : ''}` : ''; };
const minsOf = (s) => (Number(s.minutes) > 0 ? Math.round(Number(s.minutes)) : 0);
const fmtMins = (n) => (n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`);
function decisionOf(s) {
  const d = s.decision;
  if (!d || (!String(d.text || '').trim() && !d.to)) return null;
  const idx = exportSteps().findIndex((x) => x.id === d.to);
  return { text: oneLineSimple(d.text || ''), to: idx >= 0 ? idx + 1 : 0 };
}
const decisionText = (dc) => `${dc.text}${dc.text && dc.to ? ', ' : ''}${dc.to ? `${dc.text ? 'go' : 'Go'} to Step ${dc.to}` : ''}.`;
const stepExtras = (s) => ({ mins: minsOf(s), decision: decisionOf(s), id: s.id, alt: oneLineSimple(s.alt || '') });
function detailsOf(d, withTags = true) {
  const tot = exportSteps().reduce((n, s) => n + minsOf(s), 0);
  return [['Document ID', oneLine(d.docId)], ['System', oneLine(d.system)], ['Owner', oneLine(d.owner)], ['Approved by', oneLine(d.approver)], ['Effective date', fmtDate(oneLine(d.effective))], ...(withTags ? [['Tags', tagList(d.tags).join(', ')]] : []), ['Estimated time', tot ? fmtMins(tot) : ''], ['Last reviewed', fmtDate(d.reviewed || '')], ['Next review', reviewLine(d)]];
}
const revisionsOf = (d) => (Array.isArray(d.revisions) ? d.revisions : []).map((r) => [oneLine(r.v), fmtDate(oneLine(r.date)), oneLine(r.author), oneLine(r.change)]).filter((r) => r.some(Boolean));
// Mermaid flowchart of the guide: sections as groups, steps in order, decision steps branch
function buildMermaid() {
  const list = exportSteps();
  const q = (t) => String(t || '').replace(/"/g, '#quot;').replace(/\s+/g, ' ').trim();
  const lines = ['flowchart TD', '  Start([Start])'];
  let open = null, secN = 0;
  const close = () => { if (open) { lines.push('  end'); open = null; } };
  list.forEach((s, i) => {
    const sec = sectionOf(s);
    if (sec) { close(); open = `sec${++secN}`; lines.push(`  subgraph ${open}["${q(sec)}"]`); }
    const t = q(oneLine(s.title)).slice(0, 60) || 'Step';
    const dc = decisionOf(s);
    lines.push(dc ? `    S${i + 1}{"${i + 1}. ${t}"}` : `    S${i + 1}["${i + 1}. ${t}"]`);
  });
  close();
  lines.push(list.length ? '  Start --> S1' : '  Start --> End([End])');
  list.forEach((s, i) => {
    const dc = decisionOf(s), next = i + 1 < list.length ? `S${i + 2}` : 'End([End])';
    if (dc && dc.to) { lines.push(`  S${i + 1} -->|"${q(dc.text) || 'yes'}"| S${dc.to}`); lines.push(`  S${i + 1} -->|otherwise| ${next}`); }
    else lines.push(`  S${i + 1} --> ${next}`);
  });
  return lines.join('\n') + '\n';
}
const oneLineSimple = (t) => String(t || '').replace(/\s+/g, ' ').trim();

// ---------- markdown ----------
// Export options (global): image link style, image folder, file-name prefix, YAML front matter.
V2.initV2({
  h, $, db, getSession: () => session, getSteps: () => steps, getExp: () => exp, setStatus: (m, a) => setStatus(m, a),
  addImageSteps: (...a) => addImageSteps(...a), putImages: (...a) => putImages(...a),
  refreshCaptureUi: () => refreshCaptureUi(),
  normalise: (s) => normalise(s), saveSoon: (s) => saveSoon(s), renderAll: () => renderAll(), commit: (l) => commit(l),
  orderAfter: (c) => orderAfter(c), orderBefore: (c) => orderBefore(c), newStep: (o) => newStep(o), insertLocal: (s) => insertLocal(s),
  snapSteps: () => snapSteps(), exportSteps: () => exportSteps(), scanVars: () => scanVars(), exName: (s) => exName(s),
  finalCanvas: (l, i) => finalCanvas(l, i), stepCanvas: (s, n) => stepCanvas(s, n),
  restoreSnapshot: (snaps, label) => restoreSnapshot(snaps, label),
  afterGuideChange: () => { fillSessionSelect(); fillGuideSettings(); gdBadges(); updateMd(); },
});
async function stepCanvas(s, n) {
  const bmp = await loadBitmap(s.image);
  const c = renderStep(s, bmp, { marker: s.showMarker !== false, applyCrop: true, badge: session.numBadges ? n : 0 });
  bmp.close();
  return finishImage(c, { maxWidth: 900, border: false, shadow: false });
}
// Puts a saved list of steps in place of the current ones as one undoable history entry
async function restoreSnapshot(snaps, label) {
  commit('edit');
  gh.list.splice(gh.i + 1);
  gh.list.push({ steps: snaps.map((s) => ({ ...cloneStep(s), sessionId: session.id })), sig: '', label: label || 'Restore' });
  if (gh.list.length > MAX_HIST) gh.list.shift();
  await gotoHist(gh.list.length - 1);
}
function refreshCaptureUi() {
  const ok = V2.capture.available();
  document.querySelectorAll('.capbtn').forEach((b) => { b.disabled = !ok; b.title = ok ? (b.dataset.tip || '') : V2.capture.why(); });
}
let exp = { linkStyle: 'md', imageDir: 'images', prefix: false, frontmatter: false, flow: false, maxWidth: 0, border: false, shadow: false, pdf: false, callouts: 'plain', noUrls: false, remind: true, trashDays: 0, shot: 'png', dateFmt: 'iso', author: '', capDelay: 3 };
const safeDir = (v) => String(v || '').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
const imgFile = (i) => `${exp.prefix ? (slug(session.name) || 'guide') + '-' : ''}step-${pad(i + 1)}.png`;
const imgPath = (i) => { const d = safeDir(exp.imageDir); return (d ? d + '/' : '') + imgFile(i); };
const tagList = (t) => String(t || '').split(/[,\n]/).map((x) => x.trim().replace(/^#/, '')).filter(Boolean);
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();
// Dates are stored as 2026-12-30. Exports show them the way Settings > Save & export says; anything that is not a plain date is left as typed.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return s;
  const f = exp.dateFmt || 'iso';
  if (f === 'iso') return `${m[1]}-${m[2]}-${m[3]}`;
  if (f === 'dmy') return `${m[3]}/${m[2]}/${m[1]}`;
  if (f === 'mdy') return `${m[2]}/${m[3]}/${m[1]}`;
  if (f === 'usl') return `${MON[Number(m[2]) - 1] || m[2]} ${Number(m[3])}, ${m[1]}`;
  return `${Number(m[3])} ${MON[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}
const todayIso = () => new Date().toLocaleDateString('en-CA');
const todayShown = () => fmtDate(todayIso());

function buildMarkdown(sess, list) {
  const d0 = exDoc(sess);
  const d = sess === session ? { ...d0, ...secs(d0) } : d0; // the open guide follows its theme's hidden sections
  const date = new Date().toLocaleDateString('en-CA');
  const out = [];
  if (exp.frontmatter) {
    out.push('---', `title: ${JSON.stringify(exName(sess))}`);
    // properties follow the style's hidden document details, like the Document control section does
    const fmHide = (k) => sess === session && (curTheme().infoHide || []).includes(k);
    if (oneLine(d.system) && !fmHide('System')) out.push(`system: ${JSON.stringify(oneLine(d.system))}`);
    if (oneLine(d.owner) && !fmHide('Owner')) out.push(`owner: ${JSON.stringify(oneLine(d.owner))}`);
    if (oneLine(d.docId) && !fmHide('Document ID')) out.push(`document_id: ${JSON.stringify(oneLine(d.docId))}`);
    if (oneLine(d.approver) && !fmHide('Approved by')) out.push(`approved_by: ${JSON.stringify(oneLine(d.approver))}`);
    if (oneLine(d.effective) && !fmHide('Effective date')) out.push(`effective: ${oneLine(d.effective)}`);
    if (sess === session) { const tv = themeInfoValues(curTheme(), themeCtx()); if (tv.Version && !fmHide('Version')) out.push(`version: ${JSON.stringify(tv.Version)}`); }
    if (d.reviewed && !fmHide('Last reviewed')) out.push(`reviewed: ${d.reviewed}`);
    const tags = tagList(d.tags);
    if (tags.length && !fmHide('Tags')) out.push(`tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]`);
    out.push(`date: ${date}`, '---', '');
  }
  out.push(`# ${exName(sess)}`, '');
  // Same rows as the other formats; a guide in the library that isn't open uses its own details only (the theme belongs to the open guide)
  const rowsFor = (where) => {
    const tot = list.reduce((n, s) => n + minsOf(s), 0);
    const rows = sess === session ? detailsFor(d, true, where, true) : (where === 'start' ? detailsOf(d) : []);
    return rows.map(([k, v]) => [k, k === 'Estimated time' ? (tot ? fmtMins(tot) : '') : v]).filter(([, v]) => v);
  };
  const lines = (rows) => rows.map(([k, v]) => `**${k}:** ${v}  `);
  if (rowsFor('start').length) out.push('## Document control', '', ...lines(rowsFor('start')), '');
  { const rv = revisionsOf(d); if (rv.length) out.push('## Revision history', '', '| Version | Date | Author | Change |', '| --- | --- | --- | --- |', ...rv.map((x) => `| ${x.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`), ''); }
  if (exp.flow && list.length) out.push('## Flow', '', '```mermaid', buildMermaid().trimEnd(), '```', '');
  if (d.description && d.description.trim()) out.push('## Purpose', '', d.description.trim(), '');
  if (d.scope && d.scope.trim()) out.push('## Scope', '', d.scope.trim(), '');
  if (d.roles && d.roles.trim()) out.push('## Roles and responsibilities', '', d.roles.trim(), '');
  if (d.prerequisites && d.prerequisites.trim()) out.push('## Prerequisites', '', d.prerequisites.trim(), '');
  if (list.length) out.push('## Steps', '');
  let inSec = false; // steps before the first section heading sit directly under Steps
  list.forEach((s, i) => {
    const t = oneLine(s.title);
    if (sectionOf(s)) { out.push(`### ${sectionOf(s)}`, ''); inSec = true; }
    out.push(`${inSec ? '####' : '###'} Step ${i + 1}${t ? `: ${t}` : ''}${minsOf(s) ? ` (${minsOf(s)} min)` : ''}`, '');
    if (s.text.trim()) out.push(s.text.trim(), '');
    const co = calloutOf(s);
    if (co) {
      if (exp.callouts === 'plain') out.push(`> **${co.label}:** ${co.text.replace(/\n+/g, ' ')}`, '');
      else out.push(`> [!${s.calloutType}]`, ...co.text.split('\n').map((l) => `> ${l}`), '');
    }
    { const dc = decisionOf(s); if (dc) out.push(`> **Decision:** ${decisionText(dc)}`, ''); }
    if (s.image) out.push(exp.linkStyle === 'wiki' ? `![[${imgFile(i)}]]` : `![${(oneLineSimple(s.alt || '') || `Step ${i + 1}`).replace(/[\[\]]/g, '')}](${imgPath(i)})`, '');
    if (s.includeUrl && s.url) out.push(`> URL: ${s.url}`, '');
  });
  if (d.notes && d.notes.trim()) out.push('## Notes', '', d.notes.trim(), '');
  if (d.references && d.references.trim()) out.push('## References', '', d.references.trim(), '');
  if (rowsFor('end').length) out.push('## Document control', '', ...lines(rowsFor('end')), '');
  return out.join('\n');
}

function updateMd() {
  const nh = steps.filter((s) => s.hidden).length;
  $('#count').textContent = session ? `${steps.length} step${steps.length === 1 ? '' : 's'}${nh ? ` (${nh} hidden)` : ''}` : '';
  const dd = (session && session.doc) || {};
  $('#subRest').textContent = session ? [dd.system && dd.system.trim(), dd.reviewed && `Last reviewed ${dd.reviewed}`].filter(Boolean).map((x) => ` · ${x}`).join('') : '';
  syncOutline();
  if (!$('#mdPane').hidden && session) $('#md').textContent = buildMarkdown(session, exportSteps());
}

// ---------- images ----------
async function getPreview(step) {
  let p = previews.get(step.id);
  if (!p) { p = await loadBitmap(step.image, 1400); previews.set(step.id, p); }
  return p;
}

async function setImage(step, blob) {
  const bmp = await createImageBitmap(blob);
  step.image = blob;
  step.vw = bmp.width;
  step.vh = bmp.height;
  bmp.close();
  step.point = null;
  step.rect = null;
  step.redactions = [];
  step.crop = null;
  step.annotations = [];
  histories.delete(step);
  const old = previews.get(step.id);
  if (old) old.close();
  previews.delete(step.id);
  await save(step);
}

// ---------- step list ----------
// Many cards are built at once, so their text boxes are sized in one batch (all reads, then all writes) instead of one layout pass each.
const sizeQueue = new Set();
function autosizeSoon(ta) {
  if (!sizeQueue.size) queueMicrotask(() => {
    const list = [...sizeQueue]; sizeQueue.clear();
    list.forEach((t) => { t.style.height = 'auto'; });
    const hs = list.map((t) => t.scrollHeight);
    list.forEach((t, i) => { t.style.height = hs[i] + 2 + 'px'; });
  });
  sizeQueue.add(ta);
}
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }

const pos = (r) => `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
const norm = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

let dragId = null;
let activeUi = null;
let customColors = [];
let lastUsed = { color: '#ff3d00', size: 2, fill: true, label: 'text', opacity: 1 };
let annClip = null;               // copied annotation (shared between steps)
// Copy / Paste live in the top bar and act on the step you last worked on.
function updateAnnBtns() {
  const ok = !!(activeUi && activeUi.alive && activeUi.alive());
  $('#annCopy').disabled = !(ok && activeUi.hasSel());
  $('#annPaste').disabled = !(ok && annClip);
  $('#annCopy').hidden = $('#annCopy').disabled; // only shown when there is something to copy or paste
  $('#annPaste').hidden = $('#annPaste').disabled;
}
$('#annCopy').addEventListener('click', () => { if (activeUi && activeUi.copySelected()) updateAnnBtns(); });
$('#annPaste').addEventListener('click', () => { if (activeUi && activeUi.alive() && annClip) activeUi.pasteClip(); updateAnnBtns(); });
const histories = new WeakMap();  // step object -> undo/redo history
const COLORS = ['#ff3d00', '#ffb300', '#19a35b', '#2a5bd7', '#8e24aa', '#000000', '#ffffff'];
const RECTLIKE = ['rect', 'frect', 'ellipse', 'highlight', 'spotlight', 'zoom'];
const LINELIKE = ['arrow', 'line'];
const ANN_TOOLS = [['select', 'Select'], ['rect', 'Rectangle'], ['frect', 'Filled rectangle'], ['ellipse', 'Ellipse'], ['highlight', 'Highlight'], ['spotlight', 'Spotlight'], ['zoom', 'Zoom'], ['marker', 'Marker'], ['mark', 'Mark click'],
  ['arrow', 'Arrow'], ['line', 'Line'], ['text', 'Square label'], ['badge', 'Round label']];

// Annotation tool icons (24 x 24 line drawings, drawn in the button's text colour)
let annIcons = true;
let sharedZoom = 1; // the zoom level follows you from step to step
let blurPref = 'std'; // strength for new blurs: light | std | strong (shared across steps)
const ICON = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
// Put one of our fixed SVG icon strings into an element (parsed, not assigned as innerHTML)
function setSvg(el, markup) {
  const svg = markup && new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild;
  el.replaceChildren(...(svg ? [document.importNode(svg, true)] : []));
}

const ICONS = {
  link: ICON('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  clearfmt: ICON('<path d="M4 6V4h11v2M9.5 4v13M7 17h5"/><path d="M15 13l5 5M20 13l-5 5"/>'),
  lock: ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  unlock: ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>'),
  eye: ICON('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  select: ICON('<path d="M5 3l14 7-6 2-2 7z"/>'),
  rect: ICON('<rect x="4" y="6" width="16" height="12" rx="2"/>'),
  frect: ICON('<rect x="4" y="6" width="16" height="12" rx="2" fill="currentColor"/>'),
  ellipse: ICON('<ellipse cx="12" cy="12" rx="8.5" ry="6"/>'),
  arrow: ICON('<path d="M5 19L19 5M9 5h10v10"/>'),
  line: ICON('<path d="M5 19L19 5"/>'),
  marker: ICON('<path d="M3 15c2.5-7 4.5-7 6.5-2s4 5 6-1 3-5 5.5-4"/>'),
  text: ICON('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 10h6M12 10v5.5"/>'),
  badge: ICON('<circle cx="12" cy="12" r="9"/><path d="M10.3 9.8l1.9-1.3v7"/>'),
  highlight: ICON('<path d="M9 15l7-7 3 3-7 7H9z"/><path d="M16 8l2-2 3 3-2 2M4 21h9"/>'),
  spotlight: ICON('<rect x="2.5" y="4.5" width="19" height="15" rx="1.5" fill="currentColor" fill-opacity=".25"/><rect x="8" y="8.5" width="8" height="7" rx="1" fill="#fff"/>'),
  zoom: ICON('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 7.8v5.4M7.8 10.5h5.4"/>'),
  black: ICON('<rect x="3" y="6" width="18" height="12" rx="1.5" fill="currentColor"/><path d="M7 12h10" stroke="#fff"/>'),
  blur: ICON('<g fill="currentColor" stroke="none"><rect x="4" y="4" width="5" height="5" opacity=".9"/><rect x="9.5" y="4" width="5" height="5" opacity=".35"/><rect x="15" y="4" width="5" height="5" opacity=".7"/><rect x="4" y="9.5" width="5" height="5" opacity=".4"/><rect x="9.5" y="9.5" width="5" height="5" opacity=".85"/><rect x="15" y="9.5" width="5" height="5" opacity=".3"/><rect x="4" y="15" width="5" height="5" opacity=".75"/><rect x="9.5" y="15" width="5" height="5" opacity=".3"/><rect x="15" y="15" width="5" height="5" opacity=".9"/></g>'),
  crop: ICON('<path d="M6 2v14a2 2 0 002 2h14M2 6h14a2 2 0 012 2v14"/>'),
  mark: ICON('<rect x="3" y="4" width="14" height="11" rx="2"/><path d="M12 11l8 3-3.2 1.3L15.5 19z"/>'),
  cropclick: ICON('<path d="M6 2v11a2 2 0 002 2h4M2 6h11a2 2 0 012 2v4"/><path d="M12 11l8 3-3.2 1.3L15.5 19z"/>'),
};
// Single-key tool shortcuts (no modifier, not while typing): shown in the tooltips
const SHORT = { select: 'V', rect: 'R', frect: 'F', ellipse: 'E', arrow: 'A', line: 'L', marker: 'P', highlight: 'H', spotlight: 'S', zoom: 'Z', mark: 'M', black: 'B', blur: 'U', crop: 'C' };
const KEY_TOOL = Object.fromEntries(Object.entries(SHORT).map(([t, k]) => [k.toLowerCase(), t]));
const withKey = (t, txt) => (SHORT[t] ? `${txt} (${SHORT[t]})` : txt);

// Short hover names for the icon bar; tools not listed use their label
const TOOL_TIPS = { select: 'Select', black: 'Black box', blur: 'Blur', crop: 'Crop', mark: 'Mark click: click a button, field or link to box it like a recorded click (it finds the edges), or drag to draw the box yourself' };

const SIZES_MARKER = [0.010, 0.016, 0.026]; // keep in step with render.js
const clearDropMarks = () => document.querySelectorAll('.drop-above,.drop-below,.drop-replace').forEach((c) => c.classList.remove('drop-above', 'drop-below', 'drop-replace'));

function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

// A labelled On/Off switch for the step panel. Returns { row, sync } where sync() re-reads the value.
function onOffRow(label, title, get, set) {
  const bOn = h('button', { type: 'button', 'data-v': '1' }, 'On'), bOff = h('button', { type: 'button', 'data-v': '0' }, 'Off');
  const seg = h('div', { class: 'segmented onoff', role: 'group', 'aria-label': label }, bOn, bOff);
  const sync = () => { const v = !!get(); bOn.classList.toggle('on', v); bOff.classList.toggle('on', !v); bOn.setAttribute('aria-pressed', String(v)); bOff.setAttribute('aria-pressed', String(!v)); };
  seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v === '1'); sync(); });
  sync();
  return { row: h('div', { class: 'swrow', title }, h('span', {}, label), seg), sync };
}
function buildCard(step) {
  try { return buildCardInner(step); } catch (err) {
    console.error('Could not draw step', step && step.id, err);
    const del = h('button', { type: 'button', class: 'danger', onclick: () => removeStep(step) }, 'Delete this step');
    return h('div', { class: 'card broken', 'data-id': String(step.id) }, h('p', {}, `${stepLabel(step)} could not be shown because its details are damaged.`), del);
  }
}
function buildCardInner(step) {
  const i = steps.indexOf(step);
  const card = h('section', { class: `card compact${selected.has(step.id) ? ' picked' : ''}`, 'data-id': step.id });

  const titleIn = h('input', {
    class: 'steptitle', type: 'text', placeholder: 'Step title (optional)', value: step.title,
    oninput: () => { step.title = titleIn.value; saveSoon(step); updateMd(); },
  });
  const ta = h('textarea', {
    class: 'text', rows: 1, placeholder: 'Describe this step (Markdown supported)', value: step.text,
    oninput: () => { step.text = ta.value; autosize(ta); saveSoon(step); updateMd(); },
  });

  const grip = h('span', { class: 'grip', draggable: 'true', title: 'Drag to reorder' }, '⠿');
  const pick = h('label', { class: 'pick', title: 'Tick adjacent steps to merge them into one' },
    h('input', { type: 'checkbox', checked: selected.has(step.id), oninput: (e) => {
      if (e.target.checked) selected.add(step.id); else selected.delete(step.id);
      card.classList.toggle('picked', e.target.checked);
      updateMergeBar();
    } }));
  // Two menus keep the header short: + adds something, the three dots are about this step.
  function ddMenu(btnEl, menu) {
    const close = () => { menu.hidden = true; document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!menu.contains(e.target) && !btnEl.contains(e.target)) close(); };
    const open = () => { document.querySelectorAll('.card-head .ddmenu').forEach((m) => { if (m !== menu) m.hidden = true; }); menu.hidden = false; document.addEventListener('pointerdown', out, true); };
    btnEl.addEventListener('click', () => { if (menu.hidden) { open(); if (btnEl.onOpen) btnEl.onOpen(); } else close(); });
    return close;
  }
  const moreMenu = h('div', { class: 'ddmenu', hidden: true });
  const addMenu = h('div', { class: 'ddmenu addmenu', hidden: true });
  let closeMore = () => {}, closeAdd = () => {};
  const mItem = (t, fn, title) => h('button', { type: 'button', title: title || '', onclick: () => { closeMore(); closeAdd(); fn(); } }, t);
  const capItem = (t, mode, st) => {
    const b = mItem(t, () => V2.captureInto(typeof mode === 'function' ? mode() : mode, st), 'Share a window or screen with the browser and add a picture of it. Nothing is saved except the captured picture.');
    b.classList.add('capbtn'); b.dataset.tip = b.title;
    b.disabled = !V2.capture.available(); if (b.disabled) b.title = V2.capture.why();
    return b;
  };
  // ----- + menu: add a step above or below this one -----
  let pos = 'below';
  const posBtns = ['above', 'below'].map((p) => h('button', { type: 'button', 'data-pos': p, class: p === 'below' ? 'posbtn on' : 'posbtn', 'aria-pressed': p === 'below' ? 'true' : 'false', onclick: () => { pos = p; paintPos(); } }, p === 'above' ? 'Above' : 'Below'));
  const paintPos = () => posBtns.forEach((b) => { const on = b.dataset.pos === pos; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); });
  const up = () => pos === 'above';
  addMenu.append(
    h('div', { class: 'ddh' }, 'Add a step'),
    h('div', { class: 'posrow' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Where to add it' }, ...posBtns)),
    mItem('Empty step', () => (up() ? addAbove(step) : addBelow(step))),
    mItem('From clipboard\u2026', () => armClipboard('insert', step, up()), RRKeys.t('Add a screenshot you have copied as a new step: then press Ctrl/Cmd+V')),
    mItem('From files\u2026', () => pickImages(step, up()), 'One new step per image file, in file-name order'),
    capItem('From a window\u2026', () => (up() ? 'above' : 'below'), step),
    mItem('From a shared step\u2026', () => V2.insertShared(step, up()), 'Insert a linked copy of a step you saved as a shared step'),
    mItem('Record steps\u2026', () => { if (up()) { const k = steps.indexOf(step); k > 0 ? recordAfter(steps[k - 1]) : recordAfter(step, true); } else recordAfter(step); }, 'Record new steps into this guide at this position'),
  );
  // ----- the three dots: things about this step -----
  moreMenu.append(
    h('div', { class: 'ddh' }, 'Screenshot'),
    mItem('Re-capture from the page', () => recapture(step), 'Take a fresh screenshot for this step (keeps its title and text)'),
    step.image ? mItem('Replace from file\u2026', () => pickImage(step), 'Swap this step\'s screenshot for an image file. You can also drop an image onto the screenshot.') : null,
    step.image ? mItem('Replace from clipboard\u2026', () => armClipboard('replace', step), RRKeys.t('Swap this step\'s screenshot for one you have copied: then press Ctrl/Cmd+V')) : null,
    step.image ? capItem('Replace with a window\u2026', 'replace', step) : null,
    h('div', { class: 'ddh' }, 'This step'),
    mItem('Section heading here', () => { step.section = step.section == null ? '' : step.section; secRow.hidden = false; secIn.focus(); saveSoon(step); }, 'Start a new section here: adds a heading above this step in the exports'),
    mItem(step.shared ? 'Update the shared step from this one' : 'Save as shared step\u2026', () => V2.shareStep(step), 'Keep this step so you can insert it into this or other guides. Changes can be pushed to every copy.'),
  );
  const addBtn = h('button', { class: 'ico addb', type: 'button', title: 'Add a step here: empty, from the clipboard, files, a window or a shared step', 'aria-label': 'Add a step here', 'aria-haspopup': 'true' });
  setSvg(addBtn, ICON('<path d="M12 5v14M5 12h14"/>'));
  addBtn.onOpen = () => { pos = 'below'; paintPos(); };
  const moreBtn = h('button', { class: 'ico more', type: 'button', title: 'More: re-capture or replace the screenshot, add a section heading, share the step', 'aria-label': 'More actions for this step', 'aria-haspopup': 'true' });
  setSvg(moreBtn, ICON('<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></g>'));
  closeAdd = ddMenu(addBtn, addMenu); closeMore = ddMenu(moreBtn, moreMenu);
  const delBtn = h('button', { class: 'ico danger', type: 'button', title: 'Delete this step (Undo brings it back)', 'aria-label': 'Delete step', onclick: () => removeStep(step) });
  setSvg(delBtn, TRASH);
  const head = h('div', { class: 'card-head' },
    grip,
    pick,
    h('span', { class: 'num' }, stepLabel(step)),
    h('button', { class: 'up ico', type: 'button', title: `Move up (${keyHint('Alt+↑')})`, 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(step, -1) }, '↑'),
    h('button', { class: 'down ico', type: 'button', title: `Move down (${keyHint('Alt+↓')})`, 'aria-label': 'Move down', disabled: i === steps.length - 1, onclick: () => move(step, 1) }, '↓'),
    h('span', { class: 'dd' }, addBtn, addMenu),
    h('span', { class: 'dd' }, moreBtn, moreMenu),
    delBtn,
  );

  head.setAttribute('draggable', 'true'); head.title = ''; head.classList.add('dragrow');
  grip.removeAttribute('draggable');
  head.addEventListener('dragstart', (e) => {
    dragId = step.id;
    e.dataTransfer.setData('text/plain', String(step.id));
    e.dataTransfer.effectAllowed = 'move';
    { const hr = head.getBoundingClientRect(); e.dataTransfer.setDragImage(head, Math.max(0, e.clientX - hr.left), Math.max(0, e.clientY - hr.top)); }
    card.classList.add('dragging');
  });
  head.addEventListener('dragend', () => { dragId = null; card.classList.remove('dragging'); clearDropMarks(); });
  const isAfter = (e) => { const r = card.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  card.addEventListener('dragover', (e) => {
    if (dragId == null || dragId === step.id) return;
    e.preventDefault();
    clearDropMarks();
    card.classList.add(isAfter(e) ? 'drop-below' : 'drop-above');
  });
  card.addEventListener('drop', (e) => {
    if (dragId == null) return;
    e.preventDefault();
    const src = steps.find((x) => x.id === dragId);
    const after = isAfter(e);
    clearDropMarks();
    if (src && src !== step) moveStepSmart(src, step, after, false);
  });

  const titleRow = h('div', { class: 'withmic' }, titleIn, micButton(titleIn, (m) => setStatus(m)));
  const taRow = h('div', { class: 'withmic' }, fmtEnable(ta), mdView(ta), micButton(ta, (m) => setStatus(m)));
  const narrBox = h('div', { class: 'narr' });
  let audioUrl = null;
  const renderNarr = () => {
    if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
    narrBox.replaceChildren();
    narrBox.hidden = !(step.audio || step.narration);
    if (narrBox.hidden) return;
    const secs = step.audioMs ? ` (${Math.floor(step.audioMs / 60000)}:${pad(Math.floor((step.audioMs % 60000) / 1000))})` : '';
    const nt = h('textarea', { class: 'narrtext', rows: 1, placeholder: 'Transcript of your narration (edit freely)', value: step.narration || '',
      oninput: () => { step.narration = nt.value; autosize(nt); saveSoon(step); } });
    const row = h('div', { class: 'narr-head' }, h('b', {}, `🎤 Narration${secs}`));
    if (step.audio) {
      audioUrl = URL.createObjectURL(step.audio);
      row.append(h('audio', { controls: true, preload: 'none', src: audioUrl }));
    }
    const useText = h('button', { title: 'Copy the narration into this step\'s text', onclick: () => {
      const t = (step.narration || '').trim();
      if (!t) return;
      step.text = step.text.trim() ? `${step.text.trim()}\n\n${t}` : t;
      ta.value = step.text; autosize(ta); saveSoon(step); updateMd(); ta.__mdRefresh && ta.__mdRefresh();
    } }, 'Use as step text');
    const rm = h('button', { class: 'danger', onclick: () => { step.audio = null; step.audioMs = 0; save(step); renderNarr(); } }, 'Remove audio');
    narrBox.append(row, nt);
    narrBox.append(h('div', { class: 'narr-btns' }, useText, step.audio ? rm : null));
    autosizeSoon(nt);
  };
  card.__renderNarr = renderNarr;
  renderNarr();
  const coSel = h('select', { title: 'Add an Info, Note, Success, Warning or Error box that stands out in the exported guide (same types as Confluence)',
    onchange: () => { step.calloutType = coSel.value; coRow.className = `callout-row ${step.calloutType}`; coWrap.hidden = !step.calloutType; autosize(coTa); saveSoon(step); updateMd(); if (step.calloutType) coTa.focus(); } },
    h('option', { value: '' }, 'No note box'), ...Object.entries(CALLOUTS).map(([k, v]) => h('option', { value: k }, v.label)));
  coSel.value = step.calloutType;
  const coTa = h('textarea', { rows: 1, placeholder: 'Callout text, e.g. Do not run this in production', value: step.calloutText,
    oninput: () => { step.calloutText = coTa.value; autosize(coTa); saveSoon(step); updateMd(); } });
  const coWrap = h('div', { class: 'withmic' }, fmtEnable(coTa), mdView(coTa), micButton(coTa, (m) => setStatus(m)));
  coWrap.hidden = !step.calloutType;
  const coRow = h('div', { class: `callout-row ${step.calloutType}` }, coSel, coWrap);
  autosizeSoon(coTa);
  const minIn = h('input', { type: 'number', min: 0, max: 600, step: 1, value: step.minutes || '', placeholder: '–', title: 'Estimated minutes for this step (added up in the document information)',
    oninput: () => { step.minutes = Math.max(0, Math.round(Number(minIn.value) || 0)); saveSoon(step); updateMd(); } });
  const decTxt = h('input', { type: 'text', class: 'dec-text', placeholder: 'e.g. If the user already exists, then…', value: step.decision ? step.decision.text : '',
    oninput: () => { step.decision = { text: decTxt.value, to: step.decision ? step.decision.to : '' }; if (!decTxt.value && !step.decision.to) step.decision = null; saveSoon(step); updateMd(); } });
  const decSel = h('select', { title: 'Which step to go to when the condition is true',
    onchange: () => { const to = decSel.value ? Number(decSel.value) : ''; step.decision = { text: decTxt.value, to }; if (!decTxt.value && !to) step.decision = null; saveSoon(step); updateMd(); } },
    h('option', { value: '' }, 'Carry on to the next step'));
  const fillDecSel = () => {
    const keep = step.decision && step.decision.to;
    decSel.replaceChildren(h('option', { value: '' }, 'Carry on to the next step'), ...steps.filter((x) => !x.hidden && x.id !== step.id).map((x) => h('option', { value: x.id }, `go to ${stepLabel(x)}${x.title ? ': ' + String(x.title).slice(0, 28) : ''}`)));
    decSel.value = keep ? String(keep) : '';
  };
  fillDecSel();
  decSel.addEventListener('focus', fillDecSel);
  const extraRow = h('div', { class: 'extra-row' }, h('span', { class: 'dec-lab' }, 'Estimated time'), minIn, h('span', {}, 'minutes'), h('span', { class: 'dec-lab' }, 'Decision (optional): if this is true…'), decTxt, h('span', { class: 'dec-lab' }, '…then'), decSel);
  const secIn = h('input', { type: 'text', class: 'secin', placeholder: 'Section heading, e.g. Create the account', value: step.section || '',
    oninput: () => { step.section = secIn.value; saveSoon(step); updateMd(); } });
  const secRow = h('div', { class: 'secrow' }, h('span', { class: 'seclabel' }, 'Section'), secIn,
    h('button', { title: 'Remove this section heading (the steps stay)', onclick: () => { step.section = null; secIn.value = ''; secRow.hidden = true; saveSoon(step); updateMd(); commit('Remove section'); } }, 'Remove'));
  secRow.hidden = step.section == null;
  card.classList.toggle('is-hidden', !!step.hidden);
  const chips = h('div', { class: 'chips' });
  // Starters for screenshots added by hand (pasted, dropped or imported). They use the same wording as a recorded step,
  // select the word "label" so you can type over it, and ask you to click the control on the screenshot to box it.
  const STARTS = [['Button', 'Click the **label** button'], ['Link', 'Click the **label** link'], ['Tab', 'Open the **label** tab'], ['Field', 'Enter text in **label**'],
    ['Toggle', 'Toggle **label**'], ['Select', 'Select **label**'], ['Other', 'Click **label**']];
  const selectLabel = () => {
    const i = ta.value.indexOf('label');
    ta.focus();
    if (i >= 0) ta.setSelectionRange(i, i + 5); else ta.setSelectionRange(ta.value.length, ta.value.length);
  };
  const starters = h('div', { class: 'starters' }, h('span', { class: 'hint' }, 'Start with'),
    ...STARTS.map(([name, text]) => h('button', { type: 'button', title: `Fill in "${text.replace(/\*\*/g, '')}", then click the control on the screenshot`, onclick: () => {
      ta.value = text; ta.dispatchEvent(new Event('input')); selectLabel();
      if (!step.point && !step.rect && card.__ann) { activateCard(card); card.__ann.refresh(); card.__ann.setTool('mark'); setStatus('Now click the control on the screenshot to box it (or drag to draw the box).'); }
    } }, name)));
  card.addEventListener('marked', () => { setStatus('Marked. Type the name of the control.'); if (ta.value.includes('**label**')) selectLabel(); });
  const showStarters = () => { starters.hidden = !(step.image && step.kind === 'manual' && !ta.value.trim()); };
  ta.addEventListener('input', showStarters); showStarters();
  card.append(head, secRow, ...[V2.sharedChip(step), step.source === 'app' ? h('div', { class: 'srcrow' }, h('span', { class: 'srcchip' + (stepHasText(step) ? '' : ' need'), title: stepHasText(step) ? 'Captured from an app outside the browser while recording' : 'Captured from an app outside the browser. It has no instruction yet: say what to do in this screenshot.' }, stepHasText(step) ? 'Other app' : 'Other app \u00b7 add an instruction'), h('button', { type: 'button', class: 'srccrop', title: 'Crop this screenshot to the part that matters', onclick: () => { card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); setTimeout(() => { const b = document.querySelector('#annDyn button[aria-label="Crop"]'); if (b) b.click(); }, 60); } }, 'Crop\u2026'), (() => {
    const mb = h('button', { type: 'button', class: 'srccrop srcmark', hidden: !!(step.point || step.rect), title: 'Then click the control you used on the screenshot to mark it', onclick: () => { activateCard(card); if (card.__ann) { card.__ann.refresh(); card.__ann.setTool('mark'); } setStatus('Now click the control on the screenshot to mark it (or drag to draw a box).'); } }, 'Mark click');
    card.addEventListener('marked', () => { mb.hidden = true; });
    return mb;
  })()) : null].filter(Boolean), titleRow, taRow, starters, chips, narrBox);
  autosizeSoon(ta);

  if (step.image) buildImageUi(card, step);
  else {
    card.append(h('div', { class: 'noimg' }, 'No screenshot for this step.',
      h('button', { onclick: () => pickImage(step) }, 'Add image'),
      h('span', { class: 'hint' }, RRKeys.t('or paste one with Ctrl/Cmd+V'))));
  }

  const urlInput = h('input', { type: 'text', value: step.url || '', placeholder: 'URL', oninput: () => { step.url = urlInput.value; saveSoon(step); updateMd(); } });
  const urlSw = onOffRow('Show the page address under the screenshot', '', () => step.includeUrl, (v) => { step.includeUrl = v; saveSoon(step); updateMd(); refreshChips(); });
  const urlRow = h('div', { class: 'urlrow' }, urlSw.row, urlInput);
  const hideSw = onOffRow('Skip this step in exports', 'Keep this step in the editor but leave it out of every export. The other steps are renumbered.', () => !!step.hidden, (v) => { step.hidden = v; card.classList.toggle('is-hidden', v); saveSoon(step); renumber(); commit(v ? 'Hide step' : 'Show step'); updateMd(); refreshChips(); });
  const hideRow = h('div', { class: 'urlrow' }, hideSw.row);
  const altIn = h('input', { type: 'text', value: step.alt || '', maxlength: '250', placeholder: 'Describe the screenshot for screen readers', 'aria-label': 'Screenshot description (alt text)', oninput: () => { step.alt = altIn.value; saveSoon(step); } });
  // callout, time, decision, page address and visibility live in the step inspector (right panel); on narrow windows they stay here
  const nodes = [h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h' }, 'Note box (callout)'), coRow),
    h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h' }, 'Time and decisions'), extraRow),
    h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h' }, 'Page address'), urlRow),
    ...(step.image ? [h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h', title: 'Read out by screen readers in Word, web page and Markdown exports. Leave empty to use the step number.' }, 'Screenshot description'), h('div', { class: 'urlrow' }, altIn))] : []),
    h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h' }, 'Visibility'), hideRow)];
  if (card.__markGrp) nodes.unshift(card.__markGrp);
  const home = h('div', { class: 'insp-home' }, ...nodes);
  const refreshChips = () => {
    const bits = [];
    const c = CALLOUTS[step.calloutType];
    if (c && step.calloutText) bits.push(h('span', { class: `chip co-${step.calloutType}` }, c.label));
    if (minsOf(step)) bits.push(h('span', { class: 'chip' }, `${minsOf(step)} min`));
    if (step.decision) bits.push(h('span', { class: 'chip dec' }, `Decision${step.decision.to ? ' → ' + (steps.filter((x) => !x.hidden).findIndex((x) => x.id === step.decision.to) + 1 || '?') : ''}`));
    if (step.includeUrl && step.url) bits.push(h('span', { class: 'chip' }, 'URL'));
    if (step.hidden) bits.push(h('span', { class: 'chip warn' }, 'Hidden from exports'));
    chips.replaceChildren(...bits);
    chips.hidden = !bits.length;
  };
  for (const n of nodes) { n.addEventListener('input', refreshChips); n.addEventListener('change', refreshChips); }
  refreshChips();
  card.__insp = { home, nodes, refreshChips };
  card.append(home);
  const pick2 = () => inspectCard(card);
  card.addEventListener('pointerdown', pick2, true);
  card.addEventListener('focusin', pick2);
  chips.addEventListener('click', () => { pick2(); const f = $('#insp').querySelector('textarea, input, select'); if (f && inspMq.matches) f.focus(); });
  return card;
}

// ---------- step inspector (right panel) ----------
const inspMq = window.matchMedia('(min-width: 1181px)');
let inspCard = null;
function inspectCard(card) {
  if (!card || !card.__insp || !card.isConnected) return;
  const body = $('#inspBody');
  if (!inspMq.matches) { inspCard = card; return; }
  if (card === inspCard && body.firstChild && card.__insp.nodes[0].parentNode === body) return;
  if (inspCard && inspCard !== card && inspCard.__insp) { inspCard.__insp.home.append(...inspCard.__insp.nodes); inspCard.classList.remove('insp-active'); }
  inspCard = card;
  if (viewId !== card.dataset.id) { viewId = card.dataset.id; markOutline(); }
  card.classList.add('insp-active');
  const st = whoStep(card);
  $('#inspWho').textContent = st ? stepLabel(st) : 'Step settings';
  $('#inspTitle').textContent = st && st.title ? String(st.title).slice(0, 60) : '';
  imageInfo(st);
  $('#inspEmpty').hidden = true;
  body.replaceChildren(...card.__insp.nodes);
  body.querySelectorAll('textarea').forEach(autosize); // the panel is narrower than the card, so wrapped text needs more rows
}
function inspClear() {
  const body = $('#inspBody');
  body.replaceChildren();
  $('#inspEmpty').hidden = false;
  $('#inspWho').textContent = 'Step settings';
  $('#inspTitle').textContent = '';
  inspCard = null;
}
inspMq.addEventListener('change', () => {
  if (inspMq.matches) { const c = inspCard || document.querySelector('#steps .card'); inspCard = null; if (c) inspectCard(c); }
  else { const c = inspCard; if (c && c.__insp) c.__insp.home.append(...c.__insp.nodes); $('#inspBody').replaceChildren(); }
});

const snapOf = (step) => JSON.stringify({ a: step.annotations, r: step.redactions, c: step.crop, p: step.point || null, rc: step.rect || null, m: step.showMarker !== false });
function histOf(step) {
  let hh = histories.get(step);
  if (!hh) { hh = { list: [snapOf(step)], i: 0 }; histories.set(step, hh); }
  return hh;
}
const newId = () => Math.random().toString(36).slice(2, 9);

// ---------- one draw bar for the whole page ----------
// Every step builds its own tool buttons, but they live in #annHost (a sticky bar) while that step is active, so
// the buttons act on it. The chosen tool stays selected as you move between steps.
let activeCard = null;
let viewId = null; // the step currently in view, highlighted in the sidebar outline
let sharedTool = 'select';
const whoStep = (card) => steps.find((x) => String(x.id) === card.dataset.id);
$('#annWho').addEventListener('click', () => { if (activeCard) activeCard.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
function updateWho() {
  const w = $('#annWho');
  if (!w) return;
  const st = activeCard && whoStep(activeCard);
  w.textContent = st ? `Editing ${stepLabel(st)}` : 'No step selected';
  w.disabled = !st;
  if (activeCard) { viewId = activeCard.dataset.id; markOutline(); }
}
function activateCard(card) {
  if (!card || !card.__ann || card === activeCard) return;
  const prev = activeCard;
  activeCard = card;
  if (prev && prev.__ann && prev.isConnected) {
    prev.__ann.home.append(...prev.__ann.bars);
    prev.__ann.setTool('select');
    prev.classList.remove('ann-active');
  }
  $('#annDyn').replaceChildren(...card.__ann.bars);
  card.classList.add('ann-active');
  card.__ann.setTool(sharedTool);
  if (card.__ann.layers) card.__ann.layers();
  if (card.__ann.zoomSync) card.__ann.zoomSync();
  updateWho();
}
function ensureActiveCard(wantId) {
  if (activeCard && activeCard.isConnected) return;
  activeCard = null;
  $('#annDyn').replaceChildren();
  const cards = [...document.querySelectorAll('#steps .card')].filter((c) => c.__ann);
  const pick = cards.find((c) => c.dataset.id === String(wantId)) || cards[0];
  if (pick) { activateCard(pick); activeUi = pick.__ann.api; updateAnnBtns(); }
}

const farObserver = new IntersectionObserver((entries) => {
  for (const e of entries) { const lz = e.target.__lazy; if (!lz) continue; if (e.isIntersecting) lz.near(); else lz.far(); }
}, { rootMargin: '2500px 0px' });
function buildImageUi(card, step) {
  const holder = h('div', { class: 'canvasholder' });
  const dataLayer = h('div', { class: 'layer' });
  const selLayer = h('div', { class: 'layer' });
  const overlay = h('div', { class: 'overlay' }, dataLayer, selLayer);
  const hidNoteTxt = h('span', {});
  const hidNote = h('div', { class: 'hidnote', hidden: true, role: 'status' }, hidNoteTxt, h('button', { type: 'button', onclick: () => { ui.hidden.clear(); layersSig = ''; schedule(); } }, 'Show all'));
  const stage = h('div', { class: 'stage' }, holder, overlay);
  const wrap = h('div', { class: 'imgwrap' }, stage, hidNote);
  const ui = { tool: null, color: lastUsed.color, size: lastUsed.size, fill: lastUsed.fill, opacity: lastUsed.opacity || 1, zoom: 1, hidden: new Set(), multi: new Set(), sel: null, dims: { W: 1, H: 1 }, token: 0 };
  const hist = histOf(step);
  const toolBtns = [];
  const colorBtns = [];
  const swWrap = h('span', { class: 'swatches' });
  let selBox = null;
  let handles = [];
  let raf = 0;
  let sizeSel, textIn, fillCb, delBtn, colorBtn, undoBtn, redoBtn, labelBtn, resetCropBtn, repCropBtn, textWrap, fillLab, cropWrap, cropW, opIn, opWrap, opVal, layersBtn, zoomLab;

  let repBtn = null, blurWrap = null, blurSel = null, selR = null, opLab = null;
  const getRed = () => (!ui.sel && selR && step.redactions.includes(selR) ? selR : null);
  const isRed = (o) => !!o && !('type' in o);
  const curObj = () => getSel() || getRed();
  const getSel = () => step.annotations.find((a) => a.id === ui.sel) || null;
  const newAnn = (type, props) => ({ id: newId(), type, color: ui.color, size: ui.size, ...(ui.opacity < 1 && type !== 'zoom' && type !== 'spotlight' ? { opacity: ui.opacity } : {}), ...props });
  const pointer = (e) => {
    const box = overlay.getBoundingClientRect();
    return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) };
  };
  const remember = () => { lastUsed = { ...lastUsed, color: ui.color, size: ui.size, fill: ui.fill, opacity: ui.opacity }; db.setMeta('ann', lastUsed); };

  let syncMark = () => {};
  // ----- canvas -----
  const redraw = async () => {
    if (ui.unloaded) return; // far off screen: it is drawn again when it comes near
    const t = ++ui.token;
    const bmp = await getPreview(step);
    if (t !== ui.token || ui.unloaded) return;
    ui.dims = { W: bmp.width, H: bmp.height };
    const badge = session && session.numBadges ? visNo(step) : 0;
    const c = renderStep(step, bmp, { marker: step.showMarker !== false, badge, hide: ui.hidden });
    c.className = 'shot';
    holder.replaceChildren(c);
    holder.style.aspectRatio = '';
    positionSel();
    cropRefresh();
    hidNote.hidden = !ui.hidden.size;
    hidNoteTxt.textContent = `${ui.hidden.size} layer${ui.hidden.size === 1 ? '' : 's'} hidden in this view. Exports still include ${ui.hidden.size === 1 ? 'it' : 'them'}.`;
    drawLayers();
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; redraw(); }); };
  const persist = () => { saveSoon(step); schedule(); };
  card.__redraw = schedule;

  // ----- undo / redo (annotations, redactions, crop) -----
  const updateHistBtns = () => {
    if (undoBtn) undoBtn.disabled = hist.i <= 0;
    if (redoBtn) redoBtn.disabled = hist.i >= hist.list.length - 1;
  };
  const commit = () => {
    const sn = snapOf(step);
    if (sn === hist.list[hist.i]) return;
    hist.list.length = hist.i + 1;
    hist.list.push(sn);
    if (hist.list.length > 100) hist.list.shift();
    hist.i = hist.list.length - 1;
    updateHistBtns();
  };
  const restore = (sn) => {
    const o = JSON.parse(sn);
    step.annotations = o.a;
    step.redactions = o.r;
    step.crop = o.c;
    if ('rc' in o) { step.point = o.p; step.rect = o.rc; step.showMarker = o.m; syncMark(); }
    if (ui.sel && !getSel()) ui.sel = null;
    buildSel();
    syncProps();
    persistData();
    updateHistBtns();
  };
  const undo = () => { if (hist.i > 0) { hist.i--; restore(hist.list[hist.i]); } };
  const redo = () => { if (hist.i < hist.list.length - 1) { hist.i++; restore(hist.list[hist.i]); } };

  // ----- redaction / crop outlines -----
  const drawData = () => {
    dataLayer.replaceChildren();
    step.redactions.forEach((r, ri) => {
      dataLayer.append(h('div', { class: 'rbox ' + r.mode, style: pos(r) },
        h('button', { class: 'x', title: 'Remove', onclick: () => { step.redactions.splice(ri, 1); persistData(); commit(); } }, '×')));
    });
    if (resetCropBtn) resetCropBtn.hidden = !step.crop;
    if (repCropBtn) repCropBtn.hidden = !step.crop;
    if (step.crop) dataLayer.append(h('div', { class: 'cropbox', style: pos(step.crop) }, h('span', { class: 'croplabel' }, `Crop ${cropPx(step.crop).join(' × ')}`)));
    if (cropWrap) {
      cropWrap.hidden = !step.crop;
      if (step.crop && document.activeElement !== cropW) cropW.value = String(cropPx(step.crop)[0]);
    }
  };
  const cropPx = (c) => [Math.round(c.w * ui.dims.W), Math.round(c.h * ui.dims.H)];
  const cropRefresh = () => {
    const l = dataLayer.querySelector('.cropbox .croplabel');
    if (l && step.crop) l.textContent = `Crop ${cropPx(step.crop).join(' × ')}`;
    if (cropWrap && step.crop && document.activeElement !== cropW) cropW.value = String(cropPx(step.crop)[0]);
  };
  const persistData = () => { drawData(); persist(); };

  // ----- selection box + handles (only while the Select tool is active) -----
  const positionSel = () => {
    const a = curObj();
    if (!a || !selBox) return;
    const { W, H } = ui.dims;
    const b = (a.type === 'zoom' || isRed(a)) ? { x: a.x * W, y: a.y * H, w: a.w * W, h: a.h * H } : annBounds(a, W, H);
    selBox.setAttribute('style', `left:${(b.x / W) * 100}%;top:${(b.y / H) * 100}%;width:${(b.w / W) * 100}%;height:${(b.h / H) * 100}%`);
    handles.forEach((hd) => {
      const k = hd.dataset.h;
      const pts = { nw: [a.x, a.y], ne: [a.x + a.w, a.y], se: [a.x + a.w, a.y + a.h], sw: [a.x, a.y + a.h], p1: [a.x, a.y], p2: [a.x2, a.y2] };
      hd.style.left = pts[k][0] * 100 + '%';
      hd.style.top = pts[k][1] * 100 + '%';
    });
  };
  const buildSel = () => {
    selLayer.replaceChildren();
    selBox = null;
    handles = [];
    const a = curObj();
    if (!a || ui.tool !== 'select') return;
    selBox = h('div', { class: 'selbox' + (a.locked ? ' locked' : '') });
    if (a.locked) { const lb = h('span', { class: 'selock', title: 'Locked. Unlock it in the Layers list.' }); setSvg(lb, ICONS.lock); selBox.append(lb); }
    selLayer.append(selBox);
    const keys = a.locked ? [] : (isRed(a) || RECTLIKE.includes(a.type)) ? ['nw', 'ne', 'se', 'sw'] : LINELIKE.includes(a.type) ? ['p1', 'p2'] : [];
    keys.forEach((k) => { const hd = h('div', { class: 'handle', 'data-h': k }); handles.push(hd); selLayer.append(hd); });
    positionSel();
  };

  const syncProps = () => {
    const a = getSel();
    const col = a ? a.color : ui.color;
    colorBtns.forEach((b) => b.classList.toggle('on', b.dataset.c === col));
    sizeSel.value = String(a ? a.size : ui.size);
    const hasText = !!a && (a.type === 'text' || a.type === 'badge');
    textIn.disabled = !hasText;
    if (textWrap) textWrap.hidden = !hasText;
    textIn.value = hasText ? a.text : '';
    fillCb.checked = a && a.type === 'text' ? a.fill !== false : ui.fill;
    if (fillLab) fillLab.hidden = !(a ? a.type === 'text' : ui.tool === 'text');
    const co = curObj();
    delBtn.disabled = !co || !!co.locked;
    delBtn.hidden = !co;
    delBtn.title = co && co.locked ? 'Locked. Unlock it in the Layers list to delete it.' : 'Delete the selected mark (Delete key)';
    const rsel = getRed();
    if (blurWrap) { blurWrap.hidden = !(ui.tool === 'blur' || (rsel && rsel.mode === 'blur')); blurSel.value = rsel && rsel.mode === 'blur' ? (rsel.strength || 'std') : blurPref; }
    if (repBtn) repBtn.hidden = !rsel;
    if (opLab) opLab.textContent = a ? 'Opacity' : 'Opacity (next mark)';
    const op = a ? (a.opacity || 1) : ui.opacity;
    opIn.value = String(Math.round(op * 100)); if (document.activeElement !== opVal) opVal.value = String(Math.round(op * 100));
    opWrap.hidden = !!a && (a.type === 'zoom' || a.type === 'spotlight');
    drawLayers();
    updateAnnBtns();
  };

  const setTool = (t) => {
    ui.tool = t;
    wrap.classList.toggle('tool-on', !!t);
    wrap.dataset.tool = t || '';
    toolBtns.forEach((x) => x.btn.classList.toggle('on', x.tool === t));
    if (labelBtn) labelBtn.classList.toggle('on', t === 'text' || t === 'badge');
    if (activeCard === card) sharedTool = t || 'select';
    buildSel();
    syncProps();
  };

  const shiftAnn = (a, dx, dy) => {
    a.x += dx; a.y += dy;
    if (a.type === 'zoom') { a.x = Math.min(Math.max(0, a.x), 1 - a.w); a.y = Math.min(Math.max(0, a.y), 1 - a.h); return; }
    if (a.x2 !== undefined) { a.x2 += dx; a.y2 += dy; }
    if (a.ix !== undefined) { a.ix += dx; a.iy += dy; }
    if (a.pts) a.pts = a.pts.map((q) => [q[0] + dx, q[1] + dy]);
  };
  let nudgeT = null;
  const nudge = (dxPx, dyPx) => {
    if (ui.tool !== 'select') return false;
    const cur = curObj();
    const targets = new Set(step.annotations.filter((x) => ui.multi.has(x.id) && !x.locked));
    if (cur && !cur.locked) targets.add(cur);
    if (!targets.size) return false;
    const { W, H } = ui.dims;
    targets.forEach((o) => shiftAnn(o, dxPx / W, dyPx / H));
    if (targets.has(selR)) drawData();
    positionSel(); persist();
    clearTimeout(nudgeT); nudgeT = setTimeout(commit, 400);
    return true;
  };
  const duplicate = () => {
    const rd = getRed();
    if (rd) {
      const c = JSON.parse(JSON.stringify(rd)); delete c.locked;
      shiftAnn(c, 0.02, 0.02);
      step.redactions.push(c); selR = c; ui.multi.clear();
      if (ui.tool !== 'select') setTool('select'); else buildSel();
      syncProps(); persistData(); commit();
      return true;
    }
    const a = getSel();
    if (!a) return false;
    const c = JSON.parse(JSON.stringify(a));
    c.id = newId(); delete c.locked;
    shiftAnn(c, 0.02, 0.02);
    step.annotations.push(c);
    ui.sel = c.id; ui.multi.clear();
    if (ui.tool !== 'select') setTool('select'); else buildSel();
    syncProps(); persist(); commit();
    return true;
  };
  const boundsOf = (a) => { const { W, H } = ui.dims; return a.type === 'zoom' ? { x: a.x * W, y: a.y * H, w: a.w * W, h: a.h * H } : annBounds(a, W, H); };
  // Align / distribute the layers picked in the Layers list (locked marks stay put and are left out)
  const arrange = (how) => {
    const { W, H } = ui.dims;
    const items = step.annotations.filter((a) => ui.multi.has(a.id) && !a.locked).map((a) => ({ a, b: boundsOf(a) }));
    if (items.length < 2) return;
    const L = Math.min(...items.map((i) => i.b.x)), R = Math.max(...items.map((i) => i.b.x + i.b.w));
    const T = Math.min(...items.map((i) => i.b.y)), B = Math.max(...items.map((i) => i.b.y + i.b.h));
    const mv = (i, dx, dy) => shiftAnn(i.a, dx / W, dy / H);
    if (how === 'left') items.forEach((i) => mv(i, L - i.b.x, 0));
    else if (how === 'right') items.forEach((i) => mv(i, R - (i.b.x + i.b.w), 0));
    else if (how === 'centre') items.forEach((i) => mv(i, (L + R) / 2 - (i.b.x + i.b.w / 2), 0));
    else if (how === 'top') items.forEach((i) => mv(i, 0, T - i.b.y));
    else if (how === 'bottom') items.forEach((i) => mv(i, 0, B - (i.b.y + i.b.h)));
    else if (how === 'middle') items.forEach((i) => mv(i, 0, (T + B) / 2 - (i.b.y + i.b.h / 2)));
    else if ((how === 'across' || how === 'down') && items.length >= 3) {
      const horiz = how === 'across';
      const key = horiz ? 'x' : 'y', len = horiz ? 'w' : 'h';
      items.sort((p, q) => p.b[key] - q.b[key]);
      const start = items[0].b[key], end = Math.max(...items.map((i) => i.b[key] + i.b[len]));
      const gap = (end - start - items.reduce((s, i) => s + i.b[len], 0)) / (items.length - 1);
      let pos = start;
      items.forEach((i) => { const d = pos - i.b[key]; mv(i, horiz ? d : 0, horiz ? 0 : d); pos += i.b[len] + gap; });
    } else return;
    persist(); commit(); positionSel(); layersSig = ''; schedule(); drawLayers();
  };

  const deleteSelected = () => {
    const rd = getRed();
    if (rd) {
      if (rd.locked) return false;
      step.redactions = step.redactions.filter((x) => x !== rd);
      selR = null; buildSel(); syncProps(); persistData(); commit();
      return true;
    }
    const a = getSel();
    if (!a || a.locked) return false;
    step.annotations = step.annotations.filter((x) => x !== a);
    ui.sel = null;
    buildSel();
    syncProps();
    persist();
    commit();
    return true;
  };

  const copySelected = () => {
    const a = getSel();
    if (!a) return false;
    annClip = JSON.parse(JSON.stringify(a));
    document.querySelectorAll('.card').forEach((c) => { if (c.__syncProps) c.__syncProps(); });
    return true;
  };
  const pasteClip = () => {
    if (!annClip) return false;
    const a = JSON.parse(JSON.stringify(annClip));
    a.id = newId();
    // nudge it if an identical annotation already sits at that spot
    if (step.annotations.some((x) => x.type === a.type && Math.abs(x.x - a.x) < 0.005 && Math.abs(x.y - a.y) < 0.005)) {
      a.x += 0.02;
      a.y += 0.02;
      if (a.x2 !== undefined) { a.x2 += 0.02; a.y2 += 0.02; }
      if (a.ix !== undefined) { a.ix += 0.02; a.iy += 0.02; }
      if (a.pts) a.pts = a.pts.map((q) => [q[0] + 0.02, q[1] + 0.02]);
    }
    step.annotations.push(a);
    ui.sel = a.id;
    if (ui.tool !== 'select') setTool('select'); else buildSel();
    syncProps();
    persist();
    commit();
    return true;
  };
  card.__syncProps = () => updateAnnBtns();

  const api = { pick: (t) => setTool(ui.tool === t && t !== 'select' ? 'select' : t), deleteSelected, deselect: () => { if (cancelDrag) { cancelDrag(); return; } if (dragging) return; if (ui.multi.size) { ui.multi.clear(); layersSig = ''; drawLayers(); return; } if (ui.tool !== 'select') { setTool('select'); return; } if (ui.sel) { ui.sel = null; buildSel(); syncProps(); } }, undo, redo, copySelected, pasteClip, nudge, duplicate, hasSel: () => !!getSel(), alive: () => card.isConnected };
  card.addEventListener('pointerdown', () => {
    activeUi = api;
    updateAnnBtns();
    // colour / size / fill for NEW annotations are shared across steps: pick up the latest choice
    if (ui.color !== lastUsed.color || ui.size !== lastUsed.size || ui.fill !== lastUsed.fill) {
      Object.assign(ui, { color: lastUsed.color, size: lastUsed.size, fill: lastUsed.fill });
      syncProps();
    }
  });

  // ----- pointer interactions -----
  let dragging = false; // any drag in progress
  let cancelDrag = null; // set while a cancellable drag (crop, hide) is in progress; Escape calls it
  const drag = (e, onMove, onEnd, onCancel) => {
    overlay.setPointerCapture(e.pointerId);
    const mv = (ev) => onMove(pointer(ev), ev);
    const stop = () => {
      overlay.removeEventListener('pointermove', mv);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
      cancelDrag = null; dragging = false;
    };
    dragging = true;
    const up = (ev) => { stop(); if (onEnd) onEnd(pointer(ev)); };
    if (onCancel) cancelDrag = () => { stop(); try { overlay.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ } onCancel(); };
    overlay.addEventListener('pointermove', mv);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    return pointer(e);
  };

  const hitTest = (p) => {
    const { W, H } = ui.dims;
    const px = p.x * W, py = p.y * H;
    const tol = Math.max(6, W * 0.006);
    for (let k = step.annotations.length - 1; k >= 0; k--) {
      const a = step.annotations[k];
      if (a.locked) continue;
      if (LINELIKE.includes(a.type)) {
        if (distSeg(px, py, a.x * W, a.y * H, a.x2 * W, a.y2 * H) <= tol + 4) return a;
      } else if (a.type === 'marker') {
        const half = (SIZES_MARKER[Math.min(2, Math.max(0, (a.size || 2) - 1))] * W) / 2 + tol;
        for (let i = 1; i < a.pts.length; i++) {
          if (distSeg(px, py, a.pts[i - 1][0] * W, a.pts[i - 1][1] * H, a.pts[i][0] * W, a.pts[i][1] * H) <= half) return a;
        }
      } else if (a.type === 'zoom') {
        const inR = (r) => px >= r.x * W - tol && px <= (r.x + r.w) * W + tol && py >= r.y * H - tol && py <= (r.y + r.h) * H + tol;
        if (inR(a) || (a.ix !== undefined && inR(zoomInset(a)))) return a;
      } else if (a.type === 'ellipse') {
        const cx = (a.x + a.w / 2) * W, cy = (a.y + a.h / 2) * H;
        const rx = (a.w * W) / 2 + tol, ry = (a.h * H) / 2 + tol;
        if (((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1) return a;
      } else {
        const b = annBounds(a, W, H);
        if (px >= b.x - tol && px <= b.x + b.w + tol && py >= b.y - tol && py <= b.y + b.h + tol) return a;
      }
    }
    return null;
  };

  const hitRed = (p) => {
    const tol = 0.004;
    for (let k = step.redactions.length - 1; k >= 0; k--) {
      const r = step.redactions[k];
      if (r.locked) continue;
      if (p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol) return r;
    }
    return null;
  };
  const endEdit = () => { saveSoon(step); commit(); };

  const startMove = (e, a) => {
    const orig = JSON.parse(JSON.stringify(a));
    const start = drag(e, (p) => {
      const dx = p.x - start.x, dy = p.y - start.y;
      a.x = orig.x + dx;
      a.y = orig.y + dy;
      if (a.type === 'zoom' || isRed(a)) { a.x = Math.min(Math.max(0, a.x), 1 - a.w); a.y = Math.min(Math.max(0, a.y), 1 - a.h); }
      if (isRed(a)) drawData();
      if (orig.x2 !== undefined) { a.x2 = orig.x2 + dx; a.y2 = orig.y2 + dy; }
      if (orig.pts) a.pts = orig.pts.map((q) => [q[0] + dx, q[1] + dy]);
      positionSel();
      schedule();
    }, endEdit);
  };

  const startMoveInset = (e, a) => {
    const o = { ix: a.ix, iy: a.iy };
    const start = drag(e, (p) => { a.ix = o.ix + p.x - start.x; a.iy = o.iy + p.y - start.y; placeZoom(a); positionSel(); schedule(); }, endEdit);
  };

  const startResize = (e, a, k) => {
    if (k === 'p1' || k === 'p2') {
      drag(e, (p) => {
        if (k === 'p1') { a.x = p.x; a.y = p.y; } else { a.x2 = p.x; a.y2 = p.y; }
        positionSel();
        schedule();
      }, endEdit);
      return;
    }
    const anchors = { nw: [a.x + a.w, a.y + a.h], ne: [a.x, a.y + a.h], se: [a.x, a.y], sw: [a.x + a.w, a.y] }[k];
    const anchor = { x: anchors[0], y: anchors[1] };
    drag(e, (p) => { Object.assign(a, norm(anchor, p)); if (a.type === 'zoom' && a.w > 0.005 && a.h > 0.005) placeZoom(a); if (isRed(a)) drawData(); positionSel(); schedule(); }, endEdit);
  };

  const selectDown = (e) => {
    const hd = e.target.closest('[data-h]');
    const cur = curObj();
    if (hd && cur && !cur.locked) { startResize(e, cur, hd.dataset.h); return; }
    const rh = hitRed(pointer(e));
    if (rh) { ui.sel = null; selR = rh; ui.multi.clear(); buildSel(); syncProps(); startMove(e, rh); return; }
    const hit = hitTest(pointer(e));
    if (hit) {
      ui.sel = hit.id; selR = null; ui.multi.clear(); buildSel(); syncProps();
      const p = pointer(e);
      if (hit.type === 'zoom' && hit.ix !== undefined) {
        const r = zoomInset(hit);
        if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) { startMoveInset(e, hit); return; }
      }
      startMove(e, hit);
    }
    else if (ui.sel || selR) { ui.sel = null; selR = null; buildSel(); syncProps(); }
  };

  const shapeDown = (e, tool) => {
    let ann = null;
    const start = drag(e, (p) => {
      if (!ann) { ann = newAnn(tool, {}); step.annotations.push(ann); }
      if (LINELIKE.includes(tool)) Object.assign(ann, { x: start.x, y: start.y, x2: p.x, y2: p.y });
      else Object.assign(ann, norm(start, p));
      schedule();
    }, () => {
      if (!ann) return;
      const tiny = LINELIKE.includes(tool) ? Math.hypot(ann.x2 - ann.x, ann.y2 - ann.y) < 0.015 : ann.w < 0.01 || ann.h < 0.01;
      if (tiny) step.annotations = step.annotations.filter((x) => x !== ann);
      else { if (tool === 'zoom') placeZoom(ann, true); ui.sel = ann.id; saveSoon(step); commit(); setTool('select'); syncProps(); }
      schedule();
    });
  };

  const markerDown = (e) => {
    let ann = null;
    const start = drag(e, (p, ev) => {
      if (!ann) { ann = newAnn('marker', { pts: [[start.x, start.y]], x: start.x, y: start.y }); step.annotations.push(ann); }
      if (ev.shiftKey) ann.pts = [ann.pts[0], [p.x, start.y]]; // Shift = straight horizontal line
      else {
        const l = ann.pts[ann.pts.length - 1];
        if (Math.hypot(p.x - l[0], p.y - l[1]) > 0.0015) ann.pts.push([p.x, p.y]);
      }
      schedule();
    }, () => {
      if (!ann) return;
      if (ann.pts.length < 2) step.annotations = step.annotations.filter((x) => x !== ann);
      else { saveSoon(step); commit(); } // the Marker tool stays on, so several lines can be marked in a row
      schedule();
    });
  };

  const clickCreate = (e, tool) => {
    const p = pointer(e);
    let ann;
    if (tool === 'text') {
      ann = newAnn('text', { x: p.x, y: p.y, text: 'Text', fill: ui.fill });
    } else {
      const n = step.annotations.filter((a) => a.type === 'badge').length + 1;
      ann = newAnn('badge', { x: p.x, y: p.y, text: String(n) });
    }
    step.annotations.push(ann);
    ui.sel = ann.id;
    setTool('select'); // back to Select after placing a label
    syncProps();
    persist();
    commit();
    if (tool === 'text') { textIn.focus(); textIn.select(); }
  };

  const rectDown = (e, tool) => {
    const ghost = h('div', { class: 'ghost' });
    dataLayer.append(ghost);
    let rect = null;
    const start = drag(e, (p) => {
      rect = norm(start, p); ghost.setAttribute('style', pos(rect));
      if (tool === 'crop') ghost.replaceChildren(h('span', { class: 'croplabel' }, cropPx(rect).join(' × ')));
    }, () => {
      ghost.remove();
      if (rect && rect.w > 0.01 && rect.h > 0.01) {
        if (tool === 'crop') step.crop = rect;
        else step.redactions.push({ ...rect, mode: tool, ...(lockNewBoxes ? { locked: true } : {}), ...(tool === 'blur' && blurPref !== 'std' ? { strength: blurPref } : {}) });
        persistData();
        commit();
      }
    }, () => ghost.remove()); // Escape mid-drag: nothing is applied
  };

  // Mark click: click a control to highlight it the way a recorded click is, or drag to draw the box yourself.
  const setMark = (box) => { // box in screenshot pixels
    step.rect = { x: box.x, y: box.y, w: box.w, h: box.h };
    step.point = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    step.showMarker = true;
    persistData();
    commit();
    syncMark();
    setTool('select');
    card.dispatchEvent(new CustomEvent('marked'));
  };
  const markAt = async (p) => {
    const bmp = await getPreview(step);
    const k = step.vw / bmp.width;
    const cx = p.x * bmp.width, cy = p.y * bmp.height;
    let box = null;
    try {
      const cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      const f = snapBox(g.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, cx, cy);
      if (f) box = { x: f.x * k, y: f.y * k, w: f.w * k, h: f.h * k };
    } catch (err) { box = null; }
    setMark(box || defaultBox(step.vw, step.vh, p.x * step.vw, p.y * step.vh));
  };
  const markDown = (e) => {
    const ghost = h('div', { class: 'ghost' });
    dataLayer.append(ghost);
    let rect = null;
    const start = drag(e, (p) => { rect = norm(start, p); ghost.setAttribute('style', pos(rect)); }, () => {
      ghost.remove();
      if (rect && rect.w > 0.008 && rect.h > 0.008) setMark({ x: rect.x * step.vw, y: rect.y * step.vh, w: rect.w * step.vw, h: rect.h * step.vh });
      else markAt(start);
    }, () => ghost.remove());
  };

  overlay.addEventListener('pointerdown', (e) => {
    activeUi = api;
    if (!ui.tool || e.target.closest('.x')) return;
    e.preventDefault();
    const t = ui.tool;
    if (t === 'select') selectDown(e);
    else if (t === 'text' || t === 'badge') clickCreate(e, t);
    else if (t === 'marker') markerDown(e);
    else if (t === 'mark') markDown(e);
    else if (t === 'black' || t === 'blur' || t === 'crop') rectDown(e, t);
    else shapeDown(e, t);
  });

  // ----- colours / properties -----
  const setColor = (c, final = true) => {
    ui.color = c;
    const a = getSel();
    if (a) { a.color = c; persist(); if (final) commit(); }
    if (final) remember();
    syncProps();
  };
  const drawSwatches = () => {
    swWrap.replaceChildren();
    colorBtns.length = 0;
    const styleCols = styleColors();
    const all = [...COLORS.map((c) => ({ c })), ...styleCols.map(({ c, label }) => ({ c, label })), ...customColors.map((c) => ({ c, custom: true }))];
    all.forEach(({ c, label, custom }, k) => {
      if (label && !all[k - 1].label) swWrap.append(h('span', { class: 'swsep', 'aria-hidden': 'true' }));
      if (custom && k && all[k - 1].label) swWrap.append(h('span', { class: 'swsep', 'aria-hidden': 'true' }));
      const b = h('button', {
        class: `sw${label ? ' style' : ''}`, title: custom ? `${c} (right-click to remove)` : label ? `${c} (${label})` : c, 'data-c': c, style: `background:${c}`,
        onclick: () => setColor(c),
        oncontextmenu: (e) => { if (custom) { e.preventDefault(); removeCustomColor(c); } },
      });
      colorBtns.push(b);
      swWrap.append(b);
    });
    swWrap.append(colorBtn);
    syncProps();
  };
  const onPalette = () => {
    if (!card.isConnected) { document.removeEventListener('palettechange', onPalette); return; }
    drawSwatches();
  };
  document.addEventListener('palettechange', onPalette);

  // ----- toolbars -----
  const toolBtn = (label, tool, title, withLabel) => {
    const iconOnly = annIcons && ICONS[tool] && !withLabel;
    const b = h('button', { title: withKey(tool, iconOnly ? (TOOL_TIPS[tool] || label) : title), 'aria-label': label,
      onclick: () => setTool(ui.tool === tool && tool !== 'select' ? 'select' : tool) }, iconOnly ? '' : label);
    if (iconOnly) { b.classList.add('icon'); setSvg(b, ICONS[tool]); }
    else if (withLabel && ICONS[tool]) { b.classList.add('withicon'); const sv = h('span', { class: 'bi' }); setSvg(sv, ICONS[tool]); b.prepend(sv); }
    toolBtns.push({ btn: b, tool });
    return b;
  };

  sizeSel = h('select', {
    title: 'Size: Small, Medium or Large. Sets the line thickness, text size or number size (Zoom: 2x / 3x / 4x). Applies to the selected annotation, or to the next one you draw.',
    onchange: () => {
      ui.size = Number(sizeSel.value);
      const a = getSel();
      if (a) { a.size = ui.size; if (a.type === 'zoom') placeZoom(a); persist(); positionSel(); commit(); }
      remember();
    },
  }, h('option', { value: '1' }, 'Small'), h('option', { value: '2' }, 'Medium'), h('option', { value: '3' }, 'Large'));
  sizeSel.value = String(ui.size);
  textIn = h('input', {
    type: 'text', placeholder: 'Type the label', title: 'The words on the selected square or round label. Both accept letters and numbers; a round label grows into a pill to fit longer words. Select a label first (Select tool).', disabled: true,
    oninput: () => {
      const a = getSel();
      if (a && (a.type === 'text' || a.type === 'badge')) { a.text = textIn.value; persist(); positionSel(); }
    },
    onchange: () => commit(),
  });
  fillCb = h('input', {
    type: 'checkbox', checked: ui.fill,
    oninput: () => {
      ui.fill = fillCb.checked;
      const a = getSel();
      if (a && a.type === 'text') { a.fill = fillCb.checked; persist(); commit(); }
      remember();
    },
  });
  delBtn = h('button', { class: 'danger ico', type: 'button', disabled: true, title: 'Delete the selected mark (Delete key)', 'aria-label': 'Delete mark', onclick: () => deleteSelected() });
  setSvg(delBtn, TRASH);
  colorBtn = h('button', {
    class: 'colorbtn', title: 'More colours…', 'aria-label': 'More colours',
    onclick: () => openPicker(colorBtn, (getSel() || ui).color, {
      change: (hex, final) => setColor(hex, final),
      add: (hex) => { addCustomColor(hex); setColor(hex, true); },
    }),
  });

  const LABELS = { text: ['Square label', 'A rectangle with your words in it'], badge: ['Round label', 'A circle that numbers itself 1, 2, 3 (grows into a pill for longer words)'] };
  const lblMenu = h('div', { class: 'ddmenu lblmenu', hidden: true });
  const lblTitle = () => `Draw a ${LABELS[lastUsed.label][0].toLowerCase()}. ${LABELS[lastUsed.label][1]}. Use the arrow to pick the other shape.`;
  labelBtn = h('button', { class: 'lblmain', title: lblTitle(), onclick: () => setTool(ui.tool === lastUsed.label ? 'select' : lastUsed.label) }, 'Label');
  const paintLbl = () => { if (annIcons) { labelBtn.classList.add('icon'); setSvg(labelBtn, ICONS[lastUsed.label]); } labelBtn.title = annIcons ? LABELS[lastUsed.label][0] : lblTitle(); };
  paintLbl();
  const lblOutside = (e) => { if (!lblWrap.contains(e.target)) closeLbl(); };
  const closeLbl = () => { lblMenu.hidden = true; document.removeEventListener('pointerdown', lblOutside, true); };
  const lblCaret = h('button', { class: 'lblcaret', title: 'Choose square or round label', 'aria-haspopup': 'true',
    onclick: () => { if (lblMenu.hidden) { lblMenu.hidden = false; document.addEventListener('pointerdown', lblOutside, true); } else closeLbl(); } }, '▾');
  for (const [t, [name, note]] of Object.entries(LABELS)) {
    lblMenu.append(h('button', { type: 'button', onclick: () => {
      lastUsed = { ...lastUsed, label: t }; db.setMeta('ann', lastUsed);
      paintLbl();
      closeLbl();
      setTool(t);
    } }, h('b', {}, name), h('br'), h('span', { class: 'hint' }, note)));
  }
  const lblWrap = h('span', { class: 'dd lblwrap' }, labelBtn, lblCaret, lblMenu);
  const T = Object.fromEntries(ANN_TOOLS);
  const draw = (t) => toolBtn(T[t], t, t === 'select' ? 'Select, move and resize annotations' : `Draw: ${T[t]}`);
  const sep = () => h('span', { class: 'tsep', 'aria-hidden': 'true' });
  resetCropBtn = h('button', { hidden: !step.crop, title: 'Remove the crop and show the whole screenshot', onclick: () => { step.crop = null; persistData(); commit(); } }, 'Reset crop');
  repCropBtn = h('button', { hidden: !step.crop, title: 'Apply this crop, in the same place, to other steps', onclick: () => V2.repeatCrop(step) }, 'Crop other steps\u2026');
  const cropClickBtn = h('button', { class: 'icon', 'aria-label': 'Crop around click', hidden: !(step.point && step.vw && step.vh), title: 'Crop around click: crop the screenshot to the area around the click', onclick: () => { const c = clickCrop(step); if (!c) return; step.crop = c; persistData(); commit(); } });
  setSvg(cropClickBtn, ICONS.cropclick);
  // ----- crop width (pixels), opacity, zoom and the layers list -----
  cropW = h('input', { type: 'number', min: '20', step: '10', class: 'cropw', 'aria-label': 'Crop width in pixels', title: 'Width of the crop in pixels. The height follows, keeping the shape. Drag the crop on the screenshot to change the shape.',
    onchange: () => {
      if (!step.crop) return;
      const W = ui.dims.W, H = ui.dims.H;
      const pw = Math.min(W, Math.max(20, Math.round(Number(cropW.value) || 0)));
      const ph = Math.min(H, Math.max(20, Math.round(pw * (step.crop.h * H) / (step.crop.w * W))));
      const c = { x: step.crop.x, y: step.crop.y, w: pw / W, h: ph / H };
      c.x = Math.min(c.x, 1 - c.w); c.y = Math.min(c.y, 1 - c.h);
      step.crop = c; persistData(); commit(); cropW.value = String(pw);
    } });
  cropWrap = h('label', { class: 'fld-inline cropfld', hidden: !step.crop }, 'Crop width', cropW, h('span', { class: 'hint' }, 'px'));
  const applyOpacity = (pct, final) => {
    pct = Math.min(100, Math.max(10, Math.round(Number(pct)) || 100));
    ui.opacity = pct / 100; opIn.value = String(pct); opVal.value = String(pct);
    const a = getSel();
    if (a && a.type !== 'zoom' && a.type !== 'spotlight') { if (ui.opacity < 1) a.opacity = ui.opacity; else delete a.opacity; persist(); }
    remember();
    if (final && a) commit();
  };
  opIn = h('input', { type: 'range', min: '10', max: '100', step: '5', class: 'opin', 'aria-label': 'Opacity', title: 'How see-through the selected mark is, or the next one you draw. 100% is solid. You can also type a percentage.',
    oninput: () => applyOpacity(opIn.value, false), onchange: () => applyOpacity(opIn.value, true) });
  opVal = h('input', { type: 'number', min: '10', max: '100', step: '5', class: 'opval', 'aria-label': 'Opacity percentage', title: 'Type an opacity from 10 to 100',
    onchange: () => applyOpacity(opVal.value, true) });
  opLab = document.createTextNode('Opacity');
  opWrap = h('label', { class: 'fld-inline' }, opLab, opIn, opVal, h('span', { class: 'hint' }, '%'));
  let zoomHint = null;
  const ZSTEPS = [1, 1.5, 2, 3, 4];
  const setZoom = (z, cx, cy) => {
    z = Math.min(4, Math.max(1, z));
    const r0 = stage.getBoundingClientRect();
    const fx = cx === undefined ? 0.5 : (cx - r0.left) / r0.width, fy = cy === undefined ? 0.5 : (cy - r0.top) / r0.height;
    ui.zoom = z;
    stage.style.width = z === 1 ? '' : (z * 100) + '%';
    wrap.classList.toggle('zoomed', z > 1);
    const r1 = stage.getBoundingClientRect();
    const tx = cx === undefined ? wrap.getBoundingClientRect().left + wrap.clientWidth / 2 : cx;
    const ty = cy === undefined ? wrap.getBoundingClientRect().top + wrap.clientHeight / 2 : cy;
    wrap.scrollLeft += (r1.left + fx * r1.width) - tx;
    wrap.scrollTop += (r1.top + fy * r1.height) - ty;
    sharedZoom = ui.zoom;
    if (zoomHint) zoomHint.hidden = ui.zoom <= 1;
    zoomLab.textContent = z === 1 ? 'Fit' : Math.round(z * 100) + '%';
    zoomLab.title = 'Zoom for drawing and redacting precisely. Fit shows the whole screenshot. Hold Ctrl (or Cmd) and scroll to zoom, hold Space and drag, or use the middle mouse button, to move around. Exports are not affected.';
  };
  const zoomStep = (dir) => { const i = ZSTEPS.findIndex((v) => v >= ui.zoom - 1e-6); const k = Math.min(ZSTEPS.length - 1, Math.max(0, (dir > 0 ? (ZSTEPS[i] > ui.zoom + 1e-6 ? i : i + 1) : i - 1))); setZoom(ZSTEPS[k]); };
  zoomLab = h('button', { type: 'button', class: 'zoomlab', 'aria-label': 'Zoom level (click to fit the screenshot)', onclick: () => setZoom(1) }, 'Fit');
  zoomHint = h('span', { class: 'hint zoomhint', hidden: true }, 'Space + drag to pan');
  const zoomGrp = h('span', { class: 'zoomgrp' },
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => zoomStep(-1) }, '−'), zoomLab,
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => zoomStep(1) }, '+'));
  wrap.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    setZoom(ui.zoom * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX, e.clientY);
  }, { passive: false });
  // Move around a zoomed screenshot: Space + drag, or the middle mouse button
  let spaceDown = false, hover = false;
  wrap.addEventListener('pointerenter', () => { hover = true; });
  wrap.addEventListener('pointerleave', () => { hover = false; });
  const typing = (t) => !!(t && t.closest && t.closest('input, textarea, select, [contenteditable]'));
  document.addEventListener('keydown', (e) => {
    if (!card.isConnected) return;
    if (e.code === 'Space' && hover && ui.zoom > 1 && !typing(e.target)) { spaceDown = true; wrap.classList.add('panready'); e.preventDefault(); }
    else if (hover && !typing(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('dialog[open]')) {
      if (e.key === '+' || e.key === '=') { zoomStep(1); e.preventDefault(); }
      else if (e.key === '-' || e.key === '_') { zoomStep(-1); e.preventDefault(); }
      else if (e.key === '0') { setZoom(1); e.preventDefault(); }
    }
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; wrap.classList.remove('panready'); } });
  overlay.addEventListener('pointerdown', (e) => {
    if (ui.zoom <= 1 || !(e.button === 1 || spaceDown)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const sx = e.clientX, sy = e.clientY, l0 = wrap.scrollLeft, t0 = wrap.scrollTop;
    overlay.setPointerCapture(e.pointerId);
    const mv = (ev) => { wrap.scrollLeft = l0 - (ev.clientX - sx); wrap.scrollTop = t0 - (ev.clientY - sy); };
    const up = () => { overlay.removeEventListener('pointermove', mv); overlay.removeEventListener('pointerup', up); overlay.removeEventListener('pointercancel', up); };
    overlay.addEventListener('pointermove', mv); overlay.addEventListener('pointerup', up); overlay.addEventListener('pointercancel', up);
  }, true);

  // Layers: every mark and every black box or blur on this step. The eye hides one in this view only; exports always include everything.
  const layersPanel = h('div', { class: 'layerspanel', hidden: false });
  let layersSig = ''; let lyDrag = null;
  const layerName = (a) => (a.type === 'text' ? `Square label${a.text ? ': ' + a.text : ''}` : a.type === 'badge' ? `Round label${a.text ? ': ' + a.text : ''}` : (T[a.type] || a.type));
  // Hovering a row outlines that mark on the screenshot
  const showHover = (o) => {
    hideHover();
    if (!o || !ui.dims) return;
    const { W, H } = ui.dims;
    const b = (o.type === 'zoom' || isRed(o)) ? { x: o.x * W, y: o.y * H, w: o.w * W, h: o.h * H } : annBounds(o, W, H);
    selLayer.append(h('div', { class: 'hovbox', style: `left:${(b.x / W) * 100}%;top:${(b.y / H) * 100}%;width:${(b.w / W) * 100}%;height:${(b.h / H) * 100}%` }));
  };
  const hideHover = () => selLayer.querySelectorAll('.hovbox').forEach((x) => x.remove());
  const placeLayers = () => {
    const host = document.getElementById('inspLayers');
    if (inspMq.matches && host) { if (layersPanel.parentNode !== host) host.replaceChildren(layersPanel); }
    else if (layersPanel.parentNode !== card) card.append(layersPanel);
  };
  function drawLayers() {
    const active = card.classList.contains('ann-active');
    layersPanel.classList.toggle('act', active);
    if (!active || !document.body.classList.contains('layers-on')) { layersSig = ''; return; }
    placeLayers();
    const anns = step.annotations, reds = step.redactions;
    if (layersBtn) layersBtn.firstChild.textContent = `Layers (${anns.length + reds.length})`;
    const sig = JSON.stringify([anns.map((a) => [a.id, a.type, a.color, a.text || '', ui.hidden.has(a), !!a.locked, ui.multi.has(a.id)]), reds.map((r) => [r.mode, r.strength || '', ui.hidden.has(r), !!r.locked, r === selR]), ui.sel]);
    if (sig === layersSig) return;
    layersSig = sig;
    const rows = [];
    const eye = (obj) => {
      const b = h('button', { type: 'button', class: 'eye' + (ui.hidden.has(obj) ? ' off' : ''), 'aria-pressed': String(!ui.hidden.has(obj)), 'aria-label': ui.hidden.has(obj) ? 'Show this layer' : 'Hide this layer in this view',
        title: ui.hidden.has(obj) ? 'Hidden in this view only. It is still in every export. Click to show it.' : 'Hide in this view only, to check what is under it. Exports always include it.',
        onclick: (ev) => { ev.stopPropagation(); if (ui.hidden.has(obj)) ui.hidden.delete(obj); else ui.hidden.add(obj); layersSig = ''; schedule(); drawLayers(); } });
      setSvg(b, ICONS.eye);
      return b;
    };
    const lockBtn = (o, isR) => {
      const b = h('button', { type: 'button', class: 'lock' + (o.locked ? ' isl' : ''), 'aria-pressed': String(!!o.locked), 'aria-label': o.locked ? 'Unlock this layer' : 'Lock this layer',
        title: o.locked ? 'Locked: it can\u2019t be moved, resized or deleted, and clicks pass through it. Click to unlock.' : 'Lock it so it can\u2019t be moved by accident',
        onclick: (ev) => { ev.stopPropagation(); if (o.locked) delete o.locked; else { o.locked = true; if (!isR) ui.multi.delete(o.id); } if (isR) persistData(); else persist(); commit(); buildSel(); syncProps(); layersSig = ''; drawLayers(); } });
      setSvg(b, o.locked ? ICONS.lock : ICONS.unlock);
      return b;
    };
    const icon = (t) => { const s = h('span', { class: 'lyi' }); if (ICONS[t]) setSvg(s, ICONS[t]); return s; };
    const hov = { onmouseenter: null, onmouseleave: () => hideHover() };
    for (let i = anns.length - 1; i >= 0; i--) {
      const a = anns[i];
      const up = h('button', { type: 'button', class: 'mv ico', 'aria-label': 'Bring forward', title: 'Bring forward (move up the list)', disabled: i === anns.length - 1, onclick: (ev) => { ev.stopPropagation(); [anns[i], anns[i + 1]] = [anns[i + 1], anns[i]]; persist(); commit(); drawLayers(); } }, '↑');
      const dn = h('button', { type: 'button', class: 'mv ico', 'aria-label': 'Send back', title: 'Send back (move down the list)', disabled: i === 0, onclick: (ev) => { ev.stopPropagation(); [anns[i], anns[i - 1]] = [anns[i - 1], anns[i]]; persist(); commit(); drawLayers(); } }, '↓');
      const dot = h('span', { class: 'lydot', style: `background:${a.color}`, 'aria-hidden': 'true' });
      rows.push(h('div', { class: 'lyrow' + (ui.sel === a.id ? ' sel' : '') + (ui.multi.has(a.id) ? ' multi' : '') + (a.locked ? ' locked' : ''), role: 'button', tabindex: '0', title: 'Select this mark. Drag to reorder. Shift or Ctrl/Cmd+click picks several for aligning.', draggable: 'true', 'data-lid': a.id,
        onmouseenter: () => showHover(a), onmouseleave: hov.onmouseleave,
        ondragstart: (ev) => { lyDrag = a.id; hideHover(); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', layerName(a)); ev.currentTarget.classList.add('dragging'); },
        ondragend: () => { lyDrag = null; layersPanel.querySelectorAll('.dragging,.dropb,.dropa').forEach((x) => x.classList.remove('dragging', 'dropb', 'dropa')); },
        ondragover: (ev) => { if (!lyDrag || lyDrag === a.id) return; ev.preventDefault(); const r = ev.currentTarget.getBoundingClientRect(); const above = ev.clientY < r.top + r.height / 2; layersPanel.querySelectorAll('.dropb,.dropa').forEach((x) => x.classList.remove('dropb', 'dropa')); ev.currentTarget.classList.add(above ? 'dropb' : 'dropa'); },
        ondrop: (ev) => { if (!lyDrag || lyDrag === a.id) return; ev.preventDefault(); const r = ev.currentTarget.getBoundingClientRect(); const above = ev.clientY < r.top + r.height / 2; const from = anns.findIndex((x) => x.id === lyDrag); if (from < 0) return; const [m] = anns.splice(from, 1); let to = anns.findIndex((x) => x.id === a.id); to = above ? to + 1 : to; anns.splice(to, 0, m); lyDrag = null; persist(); commit(); layersSig = ''; schedule(); drawLayers(); },
        onclick: (ev) => {
          selR = null;
          if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && !a.locked) {
            if (ui.sel && ui.sel !== a.id) { const cur = getSel(); if (cur && !cur.locked) ui.multi.add(cur.id); }
            if (ui.multi.has(a.id)) ui.multi.delete(a.id); else ui.multi.add(a.id);
            ui.sel = a.id; setTool('select'); buildSel(); syncProps(); layersSig = ''; drawLayers(); return;
          }
          ui.multi.clear(); ui.sel = a.id; setTool('select'); buildSel(); syncProps(); layersSig = ''; drawLayers();
        },
        onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.currentTarget.click(); } } },
        h('span', { class: 'grip', 'aria-hidden': 'true' }, '⠿'), eye(a), dot, icon(a.type), h('span', { class: 'lyn' }, layerName(a)), lockBtn(a, false), up, dn));
    }
    for (let i = reds.length - 1; i >= 0; i--) {
      const r = reds[i];
      rows.push(h('div', { class: 'lyrow red' + (r === selR && !ui.sel ? ' sel' : '') + (r.locked ? ' locked' : ''), role: 'button', tabindex: '0', title: 'Select this ' + (r.mode === 'blur' ? 'blur' : 'black box') + '. Black boxes and blurs are always drawn on top of marks.',
        onmouseenter: () => showHover(r), onmouseleave: hov.onmouseleave,
        onclick: () => { ui.sel = null; ui.multi.clear(); selR = r; setTool('select'); buildSel(); syncProps(); layersSig = ''; drawLayers(); },
        onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.currentTarget.click(); } } },
        h('span', { class: 'grip off', 'aria-hidden': 'true' }, '⠿'), eye(r), h('span', { class: 'lydot off', 'aria-hidden': 'true' }), icon(r.mode === 'blur' ? 'blur' : 'black'), h('span', { class: 'lyn' }, r.mode === 'blur' ? 'Blur' : 'Black box'),
        r.mode === 'blur' ? h('select', { class: 'lystr', 'aria-label': 'Blur strength', title: 'Blur strength', onclick: (ev) => ev.stopPropagation(), onchange: (ev) => { const v = ev.target.value; if (v === 'std') delete r.strength; else r.strength = v; persistData(); commit(); syncProps(); } },
          ...[['light', 'Light'], ['std', 'Standard'], ['strong', 'Strong']].map(([v, t]) => h('option', { value: v, ...((r.strength || 'std') === v ? { selected: 'selected' } : {}) }, t))) : null,
        lockBtn(r, true), h('span', { class: 'mvgap', 'aria-hidden': 'true' })));
    }
    // The align strip is always there (greyed until two marks are picked) so the list does not jump about
    const nMulti = anns.filter((a) => ui.multi.has(a.id) && !a.locked).length;
    const aBtn = (k, t, tt, need) => h('button', { type: 'button', title: tt, disabled: nMulti < need, onclick: () => arrange(k) }, t);
    const alignBar = rows.length ? h('div', { class: 'lyalign', role: 'group', 'aria-label': 'Align the picked layers' },
      h('span', { class: 'hint' }, nMulti >= 2 ? `${nMulti} picked:` : 'Pick 2+ rows (Shift/Ctrl-click) to align:'),
      aBtn('left', 'Left', 'Align left edges', 2), aBtn('centre', 'Centre', 'Align centres left to right', 2), aBtn('right', 'Right', 'Align right edges', 2),
      aBtn('top', 'Top', 'Align top edges', 2), aBtn('middle', 'Middle', 'Align centres top to bottom', 2), aBtn('bottom', 'Bottom', 'Align bottom edges', 2),
      aBtn('across', 'Space across', 'Equal gaps from left to right (three or more)', 3), aBtn('down', 'Space down', 'Equal gaps from top to bottom (three or more)', 3),
      h('button', { type: 'button', class: 'lydone', disabled: !ui.multi.size, onclick: () => { ui.multi.clear(); layersSig = ''; drawLayers(); } }, 'Clear')) : null;
    const lockAll = (v) => { anns.forEach((a) => { if (v) { a.locked = true; ui.multi.delete(a.id); } else delete a.locked; }); reds.forEach((r) => { if (v) r.locked = true; else delete r.locked; }); persistData(); commit(); buildSel(); syncProps(); layersSig = ''; drawLayers(); };
    const allLocked = rows.length && anns.every((a) => a.locked) && reds.every((r) => r.locked);
    layersPanel.replaceChildren(
      h('div', { class: 'lyhead' }, h('b', {}, 'Layers'),
        rows.length ? h('button', { type: 'button', class: 'lylockall', title: allLocked ? 'Unlock every mark, black box and blur' : 'Lock every mark, black box and blur', onclick: () => lockAll(!allLocked) }, allLocked ? 'Unlock all' : 'Lock all') : null,
        h('span', { class: 'hint', title: 'The eye hides a layer in this view only. The padlock is saved with the guide. Every export includes all layers. Arrow keys nudge the selected mark (Shift = 10 px); Ctrl/Cmd+D duplicates it.' }, 'Top is drawn on top. Eye = this view only; padlock is saved.')),
      alignBar,
      h('div', { class: 'lyrows' }, ...(rows.length ? rows : [h('div', { class: 'hint lyempty' }, 'No marks on this step yet.')])),
    );
  }
  layersBtn = h('button', { type: 'button', class: 'layersbtn', 'aria-pressed': String(document.body.classList.contains('layers-on')), title: 'Show or hide the Layers list under the screenshot',
    onclick: () => { document.body.classList.toggle('layers-on'); const on = document.body.classList.contains('layers-on'); try { localStorage.setItem('rrLayers', on ? '1' : '0'); } catch (e) { /* storage unavailable */ } document.querySelectorAll('.layersbtn').forEach((b) => b.setAttribute('aria-pressed', String(on))); layersSig = ''; drawLayers(); } }, h('span', {}, 'Layers'));
  const bar1 = h('div', { class: 'toolbar annbar' },
    draw('select'), sep(),
    h('span', { class: 'tgl' }, 'Draw'), draw('rect'), draw('frect'), draw('ellipse'), draw('arrow'), draw('line'), draw('marker'), lblWrap, sep(),
    h('span', { class: 'tgl' }, 'Emphasise'), draw('highlight'), draw('spotlight'), draw('zoom'), toolBtn('Mark click', 'mark', 'Click a button, field or link to box it like a recorded click (it finds the edges). Or drag to draw the box yourself.'), sep(),
    h('span', { class: 'tgl' }, 'Hide / crop'), toolBtn('Black box', 'black', 'Drag over the screenshot to cover an area (safest)'),
    toolBtn('Blur', 'blur', 'Drag over the screenshot to pixelate an area. Pick Strong (or use a Black box) for passwords, keys and tokens.'),
    toolBtn('Crop', 'crop', 'Drag to choose the area to keep'),
    cropClickBtn,
    resetCropBtn,
    repCropBtn,
    cropWrap,
  );
  textWrap = h('label', { class: 'fld-inline' }, 'Label text', textIn);
  textWrap.hidden = true;
  repBtn = h('button', { type: 'button', class: 'repbtn', hidden: true, title: 'Add a copy of this black box or blur, in the same place, to other steps', onclick: () => { const rd = getRed(); if (rd) V2.repeatRedaction(rd, step); } }, 'Repeat on other steps\u2026');
  blurWrap = h('label', { class: 'fld-inline', hidden: true, title: 'How coarse the blur is. Light can leave small text readable. For passwords, keys and tokens use Strong or a black box.' }, 'Blur',
    (() => { const s = h('select', { 'aria-label': 'Blur strength for new blurs', onchange: () => { const rd = getRed(); if (rd && rd.mode === 'blur') { if (s.value === 'std') delete rd.strength; else rd.strength = s.value; persistData(); commit(); } else blurPref = s.value; } },
      ...[['light', 'Light'], ['std', 'Standard'], ['strong', 'Strong']].map(([v, t]) => h('option', { value: v }, t))); s.value = blurPref; blurSel = s; return s; })());
  const bar2 = h('div', { class: 'toolbar annbar' },
    h('span', { class: 'tsep', 'aria-hidden': 'true' }),
    swWrap,
    h('label', { class: 'fld-inline' }, 'Size', sizeSel),
    opWrap,
    blurWrap,
    repBtn,
    (fillLab = h('label', { class: 'fld-inline', title: 'Solid background behind square labels' }, fillCb, ' Fill')),
    textWrap,
    h('span', { class: 'tsep', 'aria-hidden': 'true' }),
    delBtn,
    h('span', { class: 'tsep', 'aria-hidden': 'true' }),
    h('span', { class: 'viewgrp' }, zoomGrp, zoomHint, layersBtn),
  );
  // The draw controls live in one bar at the top of the page: they move to whichever step is active (see activateCard).
  const home = h('div', { class: 'annhome', hidden: true }, bar1, bar2);
  const markSw = onOffRow('Mark where I clicked', 'Draw a box around the control that was clicked. Use the Mark click tool to move or redraw it.', () => step.showMarker !== false, (v) => { step.showMarker = v; persist(); });
  const foot = h('div', { class: 'imgfoot', hidden: true });  // tracks whether the step has a click mark; the switch itself lives in the step panel
  card.__markGrp = h('div', { class: 'insp-grp' }, h('span', { class: 'insp-h' }, 'Click marker'), markSw.row);
  syncMark = () => {
    foot.hidden = !(step.point || step.rect);
    card.__markGrp.hidden = foot.hidden;
    markSw.sync();
    cropClickBtn.hidden = !(step.point && step.vw && step.vh);
    schedule();
  };
  syncMark();
  card.__ann = {
    bars: [bar1, bar2], home,
    setTool: (t) => setTool(t),
    refresh: () => {
      if (ui.color !== lastUsed.color || ui.size !== lastUsed.size || ui.fill !== lastUsed.fill || ui.opacity !== (lastUsed.opacity || 1)) { Object.assign(ui, { color: lastUsed.color, size: lastUsed.size, fill: lastUsed.fill, opacity: lastUsed.opacity || 1 }); }
      syncProps();
    },
    api, layers: () => { placeLayers(); drawLayers(); },
    zoomSync: () => { if (!ui.unloaded && ui.dims && ui.dims.W > 1 && ui.zoom !== sharedZoom) setZoom(sharedZoom); },
  };
  card.addEventListener('pointerdown', () => { activateCard(card); card.__ann.refresh(); activeUi = api; updateAnnBtns(); }, true);
  card.append(home, wrap, layersPanel);
  inspMq.addEventListener('change', () => { if (card.isConnected && card.classList.contains('ann-active')) { placeLayers(); drawLayers(); } });
  card.append(foot);
  drawSwatches();
  drawData();
  syncProps();
  updateHistBtns();
  // Long guides: a screenshot is drawn only when it is near the screen, and let go again when it is far away,
  // so memory stays flat however many steps there are. The empty space keeps the card the same height meanwhile.
  ui.unloaded = true;
  if (step.vw > 0 && step.vh > 0) holder.style.aspectRatio = `${step.vw} / ${step.vh}`;
  card.__lazy = {
    near() { if (!ui.unloaded) return; ui.unloaded = false; schedule(); },
    far() {
      if (ui.unloaded) return;
      ui.unloaded = true; ui.token++;
      if (ui.dims && ui.dims.W > 1) holder.style.aspectRatio = `${ui.dims.W} / ${ui.dims.H}`;
      holder.replaceChildren();
      const p = previews.get(step.id);
      if (p) { try { p.close(); } catch (e) { /* already closed */ } previews.delete(step.id); }
    },
  };
  farObserver.observe(card);
  setTool('select'); // annotations are always clickable; pick another tool to draw
}

function renderAll() {
  const root = $('#steps');
  root.querySelectorAll('.card').forEach((c) => farObserver.unobserve(c));
  const keepId = activeCard && activeCard.dataset.id;
  const keepInsp = inspCard && inspCard.dataset.id;
  activeCard = null;
  root.replaceChildren();
  if (!session) {
    inspClear();
    ensureActiveCard();
    document.body.classList.add('no-guide');
    const imp = h('button', { type: 'button', onclick: () => $('#recImport').click() }, 'Import a recording');
    const demo = h('button', { type: 'button', id: 'demoBtn', class: 'primary', title: 'Opens a small sample guide so you can try the editor and exports', onclick: async () => {
      try { const r = await fetch(chrome.runtime.getURL('demo/northwind-mfa.runbook')); const b = await r.blob(); openImportPreview(new File([b], 'northwind-mfa.runbook')); } catch (e) { setStatus('Could not open the sample guide.'); }
    } }, 'Try a sample guide');
    root.append(h('div', { class: 'empty hero' },
      h('img', { class: 'herologo', src: 'icons/icon128.png', alt: '' }),
      h('h2', {}, 'Record your first guide'),
      h('p', { class: 'hint pin' }, 'Tip: Pin the extension so it is always one click away. Click the puzzle-piece icon in your browser toolbar, then the pin next to Runbook Recorder.'),
      h('ol', {},
        h('li', {}, 'Open the page where the process starts, click the Runbook Recorder icon and press Start recording.'),
        h('li', {}, 'Click through the process. Each click becomes a step with a screenshot.'),
        h('li', {}, 'Press Stop & edit to tidy it up, then export or share it.')),
      h('p', { class: 'hint' }, 'New here? Try the sample guide first to see the editor and exports.'),
      h('div', { class: 'row2' }, demo, h('button', { type: 'button', id: 'startBtn', onclick: () => openStarters() }, 'Start from a template'), imp)));
    if (window.RRTheme) import('./lib/logo.js').then((m) => m.paintImages(window.RRTheme.stored())).catch(() => {});
    updateMd();
    return;
  }
  document.body.classList.remove('no-guide');
  inspCard = null;
  $('#inspBody').replaceChildren();
  steps.forEach((s) => root.append(buildCard(s)));
  { const want = [...root.querySelectorAll('.card')].find((c) => c.dataset.id === String(keepInsp)) || root.querySelector('.card'); if (want) inspectCard(want); else inspClear(); }
  ensureActiveCard(keepId);
  updateMergeBar();
  updateFmtBtns();
  updateAnnBtns();
  root.append(h('div', { class: 'addrow' }, h('button', { onclick: () => addBelow(steps[steps.length - 1]) }, 'Add step'),
    h('button', { title: 'Record more steps onto the end of this guide', onclick: () => recordAfter(steps[steps.length - 1] || null) }, 'Record more steps'),
    h('button', { title: 'Add screenshots from files: one new step per image, in file-name order. You can also drop image files onto the page.', onclick: () => pickImages() }, 'Add images\u2026'),
    h('button', { title: 'Insert a step you saved as a shared step', onclick: () => V2.insertShared(null, false) }, 'Insert shared step\u2026'),
    (() => { const b = h('button', { class: 'capbtn', 'data-tip': 'Share a window or screen with the browser and add a picture of it as a new step at the end.', onclick: () => V2.captureInto('end', null) }, 'Capture a window\u2026'); b.title = b.dataset.tip; b.disabled = !V2.capture.available(); if (b.disabled) b.title = V2.capture.why(); return b; })(),
    h('button', { title: RRKeys.t('Add a screenshot you have copied (Ctrl/Cmd+V) as a new step at the end'), onclick: () => armClipboard('insert', steps[steps.length - 1] || null, false, true) }, 'Add from clipboard\u2026'),
    h('p', { class: 'hint' }, RRKeys.t('Tip: Paste (Ctrl/Cmd+V) or drop screenshots to add them as steps. Drop one onto a screenshot to replace it.'))));
  updateMd();
}

// ---------- step operations ----------
const stepsRoot = () => $('#steps');
const deletedIds = new Set();

function renumber() {
  const cards = [...stepsRoot().querySelectorAll('.card')];
  cards.forEach((c, i) => {
    const st = steps.find((x) => String(x.id) === c.dataset.id);
    c.querySelector('.num').textContent = st ? stepLabel(st) : `Step ${i + 1}`;
    c.querySelector('.up').disabled = i === 0;
    c.querySelector('.down').disabled = i === cards.length - 1;
    if (session && session.numBadges && c.__redraw) c.__redraw();
  });
  updateWho();
  updateMd();
}

function insertLocal(s) {
  if (steps.some((x) => x.id === s.id)) return false;
  steps.push(normalise(s));
  steps.sort((a, b) => a.order - b.order);
  return true;
}

function orderBefore(cur) {
  const prev = steps[steps.indexOf(cur) - 1];
  return prev ? (prev.order + cur.order) / 2 : cur.order - 0.5;
}
async function addAbove(cur) {
  if (!session) return;
  const s = newStep(orderBefore(cur));
  s.id = await db.addStep(s);
  if (insertLocal(s)) renderAll();
  commit('Add step');
}

function orderAfter(cur) {
  if (!cur) return Date.now();
  const next = steps[steps.indexOf(cur) + 1];
  return next ? (cur.order + next.order) / 2 : cur.order + 0.5;
}

async function reorderTo(src, target, after) {
  const rest = steps.filter((x) => x !== src);
  let ti = rest.indexOf(target);
  if (after) ti++;
  const prev = rest[ti - 1];
  const next = rest[ti];
  if (prev && next && Math.abs(next.order - prev.order) < 0.01) {
    // gap exhausted: renumber everything
    rest.splice(ti, 0, src);
    rest.forEach((x, k) => { x.order = k + 1; });
    steps.splice(0, steps.length, ...rest);
    await db.putSteps(steps);
  } else {
    src.order = prev && next ? (prev.order + next.order) / 2 : prev ? prev.order + 0.5 : next.order - 1;
    await db.putStep(src);
    steps.sort((x, y) => x.order - y.order);
  }
  // move the existing card instead of rebuilding everything
  const cards = [...stepsRoot().querySelectorAll('.card')];
  const card = cards.find((c) => c.dataset.id === String(src.id));
  if (card) {
    const others = cards.filter((c) => c !== card);
    stepsRoot().insertBefore(card, others[steps.indexOf(src)] || stepsRoot().querySelector('.addrow'));
    renumber();
  } else renderAll();
  commit('Move step');
}

async function move(step, dir) {
  const other = steps[steps.indexOf(step) + dir];
  if (other) await moveStepSmart(step, other, dir > 0, false);
}

// Alt+Up / Alt+Down moves the step whose header controls have focus (same as the arrow buttons)
$('#steps').addEventListener('keydown', async (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  const head = e.target.closest && e.target.closest('.card-head');
  if (!head) return;
  const card = head.closest('.card');
  const step = steps.find((s) => String(s.id) === card.dataset.id);
  if (!step) return;
  e.preventDefault();
  const cls = e.target.className, tag = e.target.tagName;
  await move(step, e.key === 'ArrowUp' ? -1 : 1);
  const again = document.querySelector(`#steps .card[data-id="${step.id}"] .card-head`);
  const back = again && ([...again.querySelectorAll(tag.toLowerCase())].find((n) => n.className === cls && !n.disabled) || again.querySelector('input[type=checkbox]'));
  if (back) back.focus();
});

function newStep(order) {
  return normalise({
    sessionId: session.id, order, text: '', kind: 'manual', image: null, vw: 0, vh: 0,
    point: null, rect: null, showMarker: true, url: '', title: '', created: Date.now(),
  });
}

async function addBelow(cur) {
  if (!session) return;
  const s = newStep(orderAfter(cur));
  s.id = await db.addStep(s);
  if (insertLocal(s)) renderAll();
  commit('Add step');
}

async function removeStep(step) {
  const hadSection = sectionOf(step);
  const card = stepsRoot().querySelector(`.card[data-id="${step.id}"]`);
  await dropStep(step);
  selected.delete(step.id);
  if (card && !hadSection && steps.length) {
    // Quick path: take just this card out and renumber, instead of rebuilding every card.
    const wasActive = card === activeCard;
    farObserver.unobserve(card); card.remove();
    if (wasActive) activeCard = null;
    renumber();
    ensureActiveCard();
    updateMergeBar();
  } else renderAll();
  commit('Delete step');
}

// Removes one step from the guide and the database. The caller re-renders and records the undo point.
async function dropStep(step) {
  const nextStep = steps[steps.indexOf(step) + 1];
  if (sectionOf(step) && nextStep && !sectionOf(nextStep)) { nextStep.section = step.section; await db.putStep(nextStep); } // the heading moves to the next step
  deletedIds.add(step.id);
  dirty.delete(step.id);
  clearTimeout(saveTimers.get(step.id));
  await db.deleteStep(step.id);
  const i = steps.indexOf(step);
  if (i >= 0) steps.splice(i, 1);
  const bmp = previews.get(step.id);
  if (bmp) bmp.close();
  previews.delete(step.id);
}

$('#mbDel').addEventListener('click', async () => {
  const list = pickedSteps();
  if (!list.length) return;
  for (const s of list) await dropStep(s);
  selected.clear();
  renderAll();
  commit(`Delete ${list.length} step${list.length === 1 ? '' : 's'}`);
  setStatus(`Deleted ${list.length} step${list.length === 1 ? '' : 's'}. Use Undo to bring ${list.length === 1 ? 'it' : 'them'} back.`);
});

// ---------- merge steps ----------
const selected = new Set();
function pickedSteps() { return steps.filter((x) => selected.has(x.id)); }
const contiguous = (list) => list.every((x, k) => k === 0 || steps.indexOf(x) === steps.indexOf(list[k - 1]) + 1);

// Keeps the card ticks and the sidebar rows in step with the selection
function syncPicked() {
  for (const c of document.querySelectorAll('.card[data-id]')) {
    const on = selected.has(Number(c.dataset.id));
    c.classList.toggle('picked', on);
    const box = c.querySelector('.pick input');
    if (box && box.checked !== on) box.checked = on;
  }
  for (const r of document.querySelectorAll('#outline .srow[data-id], #outline .srow[data-sec]')) {
    r.classList.toggle('picked', selected.has(Number(r.dataset.id || r.dataset.sec)));
  }
}

function updateMergeBar() {
  for (const id of [...selected]) if (!steps.some((x) => x.id === id)) selected.delete(id);
  syncPicked();
  const list = pickedSteps();
  const bar = $('#mergeBar');
  bar.hidden = list.length === 0;
  if (!list.length) return;
  $('#mbCount').textContent = `${list.length} step${list.length === 1 ? '' : 's'} selected`;
  const ok = list.length >= 2 && contiguous(list);
  $('#mbGo').disabled = !ok;
  $('#mbMsg').textContent = list.length < 2 ? 'Tick another step next to it to merge.' : ok ? '' : 'Pick steps that sit next to each other.';
}

// The recorder logs targets in bold ("Click the **Home** button"). Build "Click **Home** > **Users**" from them.
function pathText(list) {
  const targets = [];
  const verbs = new Set();
  for (const s of list) {
    const t = s.text.trim();
    const m = /\*\*([^*]+)\*\*/.exec(t);
    if (!t || !m) return null;
    targets.push(`**${m[1].trim()}**`);
    verbs.add((t.split(/\s+/)[0] || '').toLowerCase());
  }
  const verb = verbs.size === 1 && verbs.has('click') ? 'Click' : 'Go to';
  return `${verb} ${targets.join(' > ')}`;
}
const listText = (list) => list.map((s) => s.text.trim().replace(/\s*\n+\s*/g, ' ')).filter(Boolean).map((l) => `- ${l}`).join('\n');

// Joins 16-bit mono PCM WAV clips made by the narration window (same sample rate). Returns null if they don't match.
async function joinWav(blobs) {
  const bufs = await Promise.all(blobs.map((b) => b.arrayBuffer()));
  let rate = 0;
  const pcm = [];
  for (const b of bufs) {
    const v = new DataView(b);
    if (b.byteLength < 44 || v.getUint32(0, false) !== 0x52494646) return null;
    const r = v.getUint32(24, true);
    if (rate && r !== rate) return null;
    rate = r;
    pcm.push(new Uint8Array(b, 44));
  }
  const n = pcm.reduce((a, x) => a + x.length, 0);
  const out = new ArrayBuffer(44 + n);
  const v = new DataView(out);
  const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n, true);
  let o = 44;
  for (const x of pcm) { new Uint8Array(out, o, x.length).set(x); o += x.length; }
  return new Blob([out], { type: 'audio/wav' });
}

// A step's click highlight (recorded in page pixels) as a normalised annotation box on its screenshot.
function clickBox(s) {
  if (s.showMarker === false || !s.vw || !s.vh) return null;
  const r = s.rect;
  const cl = (v) => Math.min(1, Math.max(0, v));
  const mk = (type, px, py, pw, ph) => {
    const x = cl(px / s.vw), y = cl(py / s.vh);
    return { type, x, y, w: Math.min(pw / s.vw, 1 - x), h: Math.min(ph / s.vh, 1 - y) };
  };
  if (r && r.w > 2 && r.h > 2 && r.w * r.h < 0.35 * s.vw * s.vh) return mk('rect', r.x - 4, r.y - 4, r.w + 8, r.h + 8);
  if (s.point) return mk('ellipse', s.point.x - 22, s.point.y - 22, 44, 44);
  return null;
}

async function mergeSelected() {
  const list = pickedSteps();
  if (list.length < 2 || !contiguous(list)) return;
  const first = list[0], last = list[list.length - 1];
  const keepShot = $('#mbShot').value === 'first' ? first : last;
  const a = steps.indexOf(first) + 1, b = steps.indexOf(last) + 1;
  flushDirty();
  const btn = $('#mbGo');
  btn.disabled = true;
  try {
    let text;
    if ($('#mbFormat').value === 'path') {
      text = pathText(list);
      if (!text) { text = listText(list); setStatus('Some steps have no bold name, so they were merged as a list instead.'); }
    } else text = listText(list);

    const keeper = keepShot;
    const title = (list.find((s) => s.title.trim()) || first).title;
    const cos = list.filter((s) => s.calloutType && s.calloutText.trim());
    const withAudio = list.filter((s) => s.audio);
    let audio = null, audioMs = 0;
    if (withAudio.length) {
      audio = withAudio.length === 1 ? withAudio[0].audio : await joinWav(withAudio.map((s) => s.audio));
      if (audio) audioMs = withAudio.reduce((n, s) => n + (s.audioMs || 0), 0);
      else setStatus('The narration clips could not be joined, so only the first one was kept.');
      if (!audio) { audio = withAudio[0].audio; audioMs = withAudio[0].audioMs || 0; }
    }
    let boxes = 0;
    if ($('#mbBoxes').checked) {
      const nums = $('#mbNums').checked;
      keeper.annotations = keeper.annotations || [];
      for (const s of list) {
        const b = clickBox(s);
        if (!b) continue;
        boxes++;
        if (s !== keeper) keeper.annotations.push({ id: newId(), color: '#ff3d00', size: 2, ...b });
        if (nums) keeper.annotations.push({ id: newId(), type: 'badge', color: '#ff3d00', size: 2, x: b.x, y: b.y, text: String(boxes) });
      }
    }
    const sec = list.find((s) => sectionOf(s));
    keeper.section = sec ? sec.section : null;
    keeper.hidden = false;
    keeper.title = title;
    keeper.text = text;
    keeper.order = first.order;
    keeper.calloutType = cos.length ? cos[0].calloutType : '';
    keeper.calloutText = cos.map((s) => s.calloutText.trim()).join('\n');
    keeper.narration = list.map((s) => (s.narration || '').trim()).filter(Boolean).join(' ');
    keeper.audio = audio;
    keeper.audioMs = audioMs;
    await db.putStep(keeper);
    for (const s of list) {
      if (s === keeper) continue;
      deletedIds.add(s.id);
      dirty.delete(s.id);
      clearTimeout(saveTimers.get(s.id));
      await db.deleteStep(s.id);
      steps.splice(steps.indexOf(s), 1);
      const bmp = previews.get(s.id);
      if (bmp) bmp.close();
      previews.delete(s.id);
      selected.delete(s.id);
    }
    steps.sort((x, y) => x.order - y.order);
    selected.clear();
    renderAll();
    updateMergeBar();
    commit('Merge steps');
    setStatus(`Merged ${list.length} steps into step ${steps.indexOf(keeper) + 1}${boxes ? `, with ${boxes} click box${boxes === 1 ? '' : 'es'}` : ''}. Use Undo to reverse it.`);
  } catch (e) {
    setStatus(`Merge failed: ${e.message}`);
  } finally { btn.disabled = false; }
}
$('#mbBoxes').addEventListener('change', () => { $('#mbNums').disabled = !$('#mbBoxes').checked; if (!$('#mbBoxes').checked) $('#mbNums').checked = false; });
$('#mbGo').addEventListener('click', mergeSelected);
$('#mbClear').addEventListener('click', () => { selAnchor = null; selected.clear(); document.querySelectorAll('.card.picked').forEach((c) => { c.classList.remove('picked'); const i = c.querySelector('.pick input'); if (i) i.checked = false; }); updateMergeBar(); });

// ---------- guide-level undo / redo ----------
// Whole-guide snapshots (blobs are shared, not copied). Taken after each change; edits are grouped.
const MAX_HIST = 40;
let gh = { list: [], i: 0 };
let commitTimer = null;
let applying = false;
const blobIds = new WeakMap();
let blobSeq = 0;
const bid = (b) => { if (!b) return 0; if (!blobIds.has(b)) blobIds.set(b, ++blobSeq); return blobIds.get(b); };
const stepSig = (s) => JSON.stringify([s.id, s.order, s.section, s.hidden, s.title, s.text, s.calloutType || '', s.calloutText || '', s.minutes || 0, JSON.stringify(s.decision || null), s.narration || '', s.audioMs || 0,
  bid(s.image), bid(s.audio), JSON.stringify(s.shared || null), s.includeUrl, s.url, s.showMarker, s.rev || 0, s.redactions, s.crop, s.annotations, s.point, s.rect]);
const sigOf = (list) => list.map(stepSig).join('|');
// Snapshots share the image and audio blobs with the live steps (blobs are immutable), so they cost almost nothing to take.
const cloneStep = (s) => {
  const { image, audio, ...rest } = s;
  const c = structuredClone({ ...rest, audioMs: s.audioMs || 0, narration: s.narration || '' });
  c.image = image; c.audio = audio || null;
  return c;
};
const snapSteps = () => steps.map(cloneStep);

function histInit() {
  clearTimeout(commitTimer);
  gh = { list: session ? [{ steps: snapSteps(), sig: sigOf(steps), label: 'start' }] : [], i: 0 };
  updateUndoBtns();
  if (session) V2.sessionOpened();
}
function queueCommit() {
  if (applying) return;
  clearTimeout(commitTimer);
  commitTimer = setTimeout(() => commit('edit'), 800);
}
function commit(label) {
  if (applying || !session || !gh.list.length) return;
  clearTimeout(commitTimer);
  const sig = sigOf(steps);
  if (sig === gh.list[gh.i].sig) return;
  gh.list.splice(gh.i + 1);
  gh.list.push({ steps: snapSteps(), sig, label: label || 'edit' });
  libsync.touch(session.id);
  if (gh.list.length > MAX_HIST) gh.list.shift();
  gh.i = gh.list.length - 1;
  updateUndoBtns();
}
function updateUndoBtns() {
  $('#undoBtn').disabled = !session || gh.i <= 0;
  $('#redoBtn').disabled = !session || gh.i >= gh.list.length - 1;
}
// Handles undo/redo of a single added or deleted step by patching one card. Returns false if the lists differ in any other way.
function fastAddRemove(old) {
  const ids = steps.map((x) => String(x.id)), oids = old.map((c) => c.dataset.id);
  const longer = ids.length > oids.length ? ids : oids, shorter = ids.length > oids.length ? oids : ids;
  const at = longer.findIndex((v, k) => v !== shorter[k]);
  const k = at < 0 ? longer.length - 1 : at;
  if (longer.filter((_, j) => j !== k).join() !== shorter.join()) return false;
  if (steps.some((x) => sectionOf(x))) return false; // headings may move between cards; rebuild to be safe
  const keepId = activeCard && activeCard.dataset.id;
  if (ids.length > oids.length) {
    const fresh = buildCard(steps[k]);
    if (old[k]) old[k].before(fresh); else {
      const add = stepsRoot().querySelector('.addrow');
      if (add) add.before(fresh); else stepsRoot().append(fresh);
    }
  } else {
    if (old[k] === activeCard) activeCard = null;
    old[k].remove();
  }
  ensureActiveCard(keepId);
  renumber();
  updateMergeBar();
  return true;
}
async function gotoHist(i) {
  const entry = gh.list[i];
  applying = true;
  try {
    for (const t of saveTimers.values()) clearTimeout(t);
    dirty.clear();
    const live = new Map(steps.map((s) => [s.id, s]));
    const keep = new Set(entry.steps.map((s) => s.id));
    for (const s of steps) if (!keep.has(s.id)) {
      deletedIds.add(s.id);
      const bmp = previews.get(s.id);
      if (bmp) bmp.close();
      previews.delete(s.id);
    }
    const gone = steps.filter((s) => !keep.has(s.id));
    if (gone.length) await Promise.all(gone.map((s) => db.deleteStep(s.id)));
    // Only steps that differ from what is on screen are rewritten and have their cached preview dropped.
    const changed = [];
    const next = entry.steps.map((snap) => {
      const cur = live.get(snap.id);
      if (cur && stepSig(cur) === stepSig(snap)) return cur;
      const c = cloneStep(snap);
      changed.push(c);
      const bmp = previews.get(snap.id);
      if (bmp) { bmp.close(); previews.delete(snap.id); }
      return c;
    });
    changed.forEach((s) => deletedIds.delete(s.id));
    if (changed.length) await db.putSteps(changed);
    steps = next.map((s) => (changed.includes(s) ? normalise(s) : s)).sort((a, b) => a.order - b.order);
    selected.clear();
    gh.i = i;
    entry.sig = sigOf(steps);
    const root = stepsRoot();
    const old = [...root.querySelectorAll('.card')];
    const sameList = session && old.length === steps.length && old.every((c, k) => c.dataset.id === String(steps[k].id));
    if (sameList && changed.length <= 8) {
      // The same steps in the same order: rebuild only the cards that changed.
      const keepId = activeCard && activeCard.dataset.id;
      steps.forEach((st, k) => {
        if (!changed.includes(st)) return;
        const fresh = buildCard(st);
        if (old[k] === activeCard) activeCard = null;
        old[k].replaceWith(fresh);
      });
      ensureActiveCard(keepId);
      renumber();
      updateMergeBar();
      updateFmtBtns();
      updateAnnBtns();
    } else if (session && Math.abs(old.length - steps.length) === 1 && changed.length <= 1 && fastAddRemove(old)) {
      // One step added or removed: patch just that card.
    } else renderAll();
  } finally { applying = false; updateUndoBtns(); }
}
async function undo() {
  if (!session) return;
  commit('edit');
  if (gh.i <= 0) return;
  const what = gh.list[gh.i].label;
  await gotoHist(gh.i - 1);
  setStatus(`Undid: ${what.toLowerCase()}.`);
}
async function redo() {
  if (!session || gh.i >= gh.list.length - 1) return;
  await gotoHist(gh.i + 1);
  setStatus(`Redid: ${gh.list[gh.i].label.toLowerCase()}.`);
}
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);

$('#clearAllFmt').addEventListener('click', async () => {
  if (!session) return;
  commit('edit');
  let n = 0;
  for (const s of steps) {
    const t = stripMd(s.text), c = stripMd(s.calloutText);
    if (t !== s.text || c !== s.calloutText) { s.text = t; s.calloutText = c; n++; await save(s); }
  }
  renderAll();
  commit('Clear formatting');
  setStatus(n ? `Removed formatting from ${n} step${n === 1 ? '' : 's'}. Use Undo to reverse it.` : 'No formatting found in the steps.');
});

// ---------- record into this guide / re-capture a screenshot ----------
async function recordAfter(step, atStart = false) {
  if (!session) return;
  const st = await chrome.runtime.sendMessage({ type: 'status' });
  if (st && st.active) { setStatus('A recording is already running. Stop it first.'); return; }
  flushDirty();
  steps.forEach((x, k) => { x.order = (k + 1) * 1000; }); // clean gaps to slot new steps into
  await db.setOrders(steps.map((x) => [x.id, x.order]));
  const r = await chrome.runtime.sendMessage({ type: 'start-insert', sessionId: session.id, afterId: step ? step.id : null, atStart });
  if (r && r.error) setStatus(r.error);
}

async function recapture(step) {
  if (!session) return;
  const i = steps.indexOf(step);
  flushDirty();
  await chrome.storage.local.set({ recap: { stepId: step.id, sessionId: session.id, num: i + 1, until: Date.now() + 5 * 60000 } });
  if (step.image) setStatus(`Switch to the page and press Alt+Shift+S to replace step ${visNo(step) || i + 1}'s screenshot. Its crop, annotations and redactions will be cleared, so redact the new one again. Undo restores the old one.`);
}

let barTimer;
async function updateBar() {
  clearTimeout(barTimer);
  const { rec, recap } = await chrome.storage.local.get(['rec', 'recap']);
  const bar = $('#bar'), txt = $('#barText'), btn = $('#barBtn');
  if (rec && rec.active && rec.insert && session && rec.sessionId === session.id) {
    const n = steps.filter((x) => x.order <= rec.insert.cursor).length;
    txt.textContent = `Recording new steps after step ${n}. Switch to the page and work through the process. Click the toolbar icon, then Stop & edit, when you are done.`;
    btn.hidden = true;
    bar.hidden = false;
  } else if (recap && recap.until > Date.now() && session && recap.sessionId === session.id) {
    txt.textContent = `Re-capturing the screenshot for step ${recap.num}: switch to the page, then press Alt+Shift+S (or use the toolbar icon). Capture waits for you for 5 minutes.`;
    btn.textContent = 'Cancel';
    btn.hidden = false;
    btn.onclick = () => chrome.storage.local.remove('recap');
    bar.hidden = false;
    barTimer = setTimeout(updateBar, Math.max(500, recap.until - Date.now() + 200));
  } else bar.hidden = true;
}
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.rec || c.recap)) updateBar(); });

// Screenshots taken outside the browser: add them from files or by dropping them. One new step per image, in file-name order.
const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const isImageFile = (f) => (f.type && f.type.startsWith('image/')) || IMG_EXT.test(f.name || '');
const byFileName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const imageFiles = (list) => [...list].filter(isImageFile).sort(byFileName);

// Several dropped files go in the order they were taken (modified time, oldest first); equal times keep file-name order
function chrono(files) {
  if (files.length < 2) return { list: files, byTime: false };
  const times = new Set(files.map((f) => f.lastModified || 0));
  if (times.size < 2) return { list: files, byTime: false };
  return { list: [...files].sort((a, b) => (a.lastModified || 0) - (b.lastModified || 0) || byFileName(a, b)), byTime: true };
}
async function addImageSteps(files, anchor, before, label) {
  if (!session || !files.length) return;
  const sorted = chrono(files); files = sorted.list;
  const made = [];
  let skipped = 0, prev = null;
  for (const f of files) {
    try { (await createImageBitmap(f)).close(); } catch (err) { skipped++; continue; }
    const last = anchor || steps[steps.length - 1] || null;
    const order = prev ? orderAfter(prev) : (before && anchor ? orderBefore(anchor) : orderAfter(last));
    const s = newStep(order);
    s.id = await db.addStep(s);
    insertLocal(s);
    await setImage(s, f);
    made.push(s);
    prev = s;
  }
  let mark = null;
  if (made.length) {
    renderAll();
    commit(label || (made.length === 1 ? 'Add screenshot' : `Add ${made.length} screenshots`));
    mark = gh.i;
    const card = document.querySelector(`.card[data-id="${made[0].id}"]`);
    if (card) { card.scrollIntoView({ block: 'nearest' }); const t = card.querySelector('textarea.text'); if (t) t.focus({ preventScroll: true }); }
  }
  setStatus(made.length
    ? `Added ${made.length} screenshot${made.length === 1 ? '' : 's'} as step${made.length === 1 ? '' : 's'}${sorted.byTime ? ', oldest first' : ''}${skipped ? `; ${skipped} could not be read` : ''}.`
    : 'None of those files could be read as images.',
  made.length ? { label: 'Undo', fn: () => { if (gh.i === mark) undo(); else setStatus('Other changes were made since, so use Undo in the toolbar.'); } } : null);
}

// ----- replacing a step's screenshot -----
const hasMarkup = (s) => !!(s.point || s.rect || (s.annotations || []).length || (s.redactions || []).length || s.crop);
// Sets (or replaces) a step's screenshot. A step that already has markup asks first, because the markup was placed on the old picture.
// The caller redraws and commits, so a replace plus extra new steps is a single Undo.
async function putImage(step, file) {
  try { (await createImageBitmap(file)).close(); } catch (err) { setStatus('That file could not be read as an image.'); return false; }
  if (step.image && hasMarkup(step)) {
    const red = (step.redactions || []).length;
    const msg = `Replace this screenshot?\n\nIts click box, crop and annotations${red ? ', and its black boxes and blurs,' : ''} will be cleared.` +
      (red ? '\n\nThe new screenshot will NOT be redacted. Check it for private details.' : '') + '\n\nUndo brings the old one back.';
    if (!window.confirm(msg)) return false;
  }
  commit('edit');
  await setImage(step, file);
  return true;
}
async function putImages(step, files) {
  if (!files.length) return;
  files = chrono(files).list;
  const had = !!step.image;
  if (!(await putImage(step, files[0]))) return;
  const label = had ? 'Replace screenshot' : 'Add screenshot';
  if (files.length > 1) await addImageSteps(files.slice(1), step, false, had ? `Replace screenshot and add ${files.length - 1}` : undefined);
  else { renderAll(); commit(label); setStatus(had ? 'Replaced the screenshot. Use Undo to bring the old one back.' : 'Added the screenshot to this step.'); }
}

function pickImage(step) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true });
  input.addEventListener('change', () => putImages(step, imageFiles(input.files)));
  input.click();
}

// ----- insert / replace from the clipboard: the next paste (Ctrl/Cmd+V) does it, so no extra permission is needed -----
let clipArm = null; // { mode: 'insert' | 'replace', step }
function armClipboard(mode, step, before, atEnd) {
  if (!session) return;
  clipArm = { mode, step: step || null, before: !!before };
  const d = $('#clipHint');
  d.querySelector('span').textContent = RRKeys.t(mode === 'replace' ? 'Press Ctrl/Cmd+V to replace this screenshot with the one on your clipboard' : `Press Ctrl/Cmd+V to add the screenshot on your clipboard as a new step${atEnd ? ' at the end' : before ? ' above this one' : ' below this one'}`);
  d.hidden = false;
}
function disarmClipboard() { clipArm = null; const d = $('#clipHint'); if (d) d.hidden = true; }
$('#clipCancel').addEventListener('click', disarmClipboard);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && clipArm) disarmClipboard(); });

function pickImages(anchor, before) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true });
  input.addEventListener('change', () => addImageSteps(imageFiles(input.files), anchor || steps[steps.length - 1] || null, !!before));
  input.click();
}

document.addEventListener('paste', async (e) => {
  if (!session) return;
  const txt = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
  if (txt === 'step-recorder:annotation' && annClip && activeUi && !inField()) {
    e.preventDefault();
    activeUi.pasteClip();
    return;
  }
  // Pasted screenshots (CleanShot X, the macOS/Windows screenshot tools, a copied image file) behave exactly like dropped ones:
  // one new step per image, after the step you are in (or at the end), added as one Undo step.
  const cd = e.clipboardData;
  let files = [...(cd ? cd.items : [])].filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
  if (!files.length && cd) files = imageFiles(cd.files);
  if (!files.length) { if (clipArm) setStatus('There is no image on the clipboard. Copy a screenshot, then press Ctrl/Cmd+V.'); return; }
  e.preventDefault();
  if (clipArm) {
    const arm = clipArm;
    disarmClipboard();
    const st = arm.step && steps.includes(arm.step) ? arm.step : null;
    if (arm.mode === 'replace' && st) { await putImages(st, files); return; }
    await addImageSteps(files, st || steps[steps.length - 1] || null, arm.before);
    return;
  }
  const card = (document.activeElement && document.activeElement.closest ? document.activeElement.closest('.card[data-id]') : null) || activeCard;
  const cur = (card && steps.find((s) => String(s.id) === card.dataset.id)) || steps[steps.length - 1] || null;
  // A blank step with no screenshot yet takes the first image instead of being left empty
  if (cur && !cur.image && !(cur.text || '').trim()) {
    try { await setImage(cur, files[0]); } catch (err) { setStatus('That image could not be read.'); return; }
    if (files.length > 1) await addImageSteps(files.slice(1), cur); else { renderAll(); setStatus('Added the screenshot to this step.'); }
    return;
  }
  await addImageSteps(files, cur);
});

const inField = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement ? document.activeElement.tagName : '');

document.addEventListener('keydown', (e) => {
  if (!activeUi || inField()) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) activeUi.redo(); else activeUi.undo(); }
  else if (mod && k === 'y') { e.preventDefault(); activeUi.redo(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { if (activeUi.deleteSelected()) e.preventDefault(); }
  else if (e.key === 'Escape') activeUi.deselect();
  else if (!mod && !e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && activeUi.nudge && !document.querySelector('dialog[open]')) {
    const s = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key];
    if (activeUi.nudge(d[0], d[1])) e.preventDefault();
  }
  else if (mod && !e.shiftKey && !e.altKey && k === 'd' && activeUi.duplicate) { if (activeUi.duplicate()) e.preventDefault(); }
  else if (!mod && !e.altKey && !e.shiftKey && KEY_TOOL[k] && activeUi.alive && activeUi.alive() && !document.querySelector('dialog[open]')) { e.preventDefault(); activeUi.pick(KEY_TOOL[k]); }
});

document.addEventListener('copy', (e) => {
  if (!activeUi || inField()) return;
  if (activeUi.copySelected()) {
    e.preventDefault();
    e.clipboardData.setData('text/plain', 'step-recorder:annotation');
  }
});

// Live refresh: the recorder bumps `tick` whenever a step is added or undone.
let syncing = false;
let syncAgain = false;
async function syncFromDb() {
  if (!session) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    const fresh = (await db.listSteps(session.id)).filter((s) => !deletedIds.has(s.id));
    const ids = new Set(fresh.map((s) => s.id));
    let changed = false;
    for (const s of [...steps]) {
      if (ids.has(s.id)) continue;
      steps.splice(steps.indexOf(s), 1);
      const c = stepsRoot().querySelector(`.card[data-id="${s.id}"]`);
      if (c) { farObserver.unobserve(c); c.remove(); }
      const bmp = previews.get(s.id);
      if (bmp) bmp.close();
      previews.delete(s.id);
      dirty.delete(s.id);
      changed = true;
    }
    const known = new Set(steps.map((s) => s.id));
    const added = fresh.filter((s) => !known.has(s.id));
    const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 250;
    let lastCard = null;
    for (const s of added) {
      insertLocal(s);
      const card = buildCard(steps.find((x) => x.id === s.id));
      const cards = stepsRoot().querySelectorAll('.card');
      const ref = cards[steps.findIndex((x) => x.id === s.id)];
      stepsRoot().insertBefore(card, ref || stepsRoot().querySelector('.addrow'));
      lastCard = card;
      changed = true;
    }
    for (const f of fresh) {
      const cur = steps.find((x) => x.id === f.id);
      if (!cur || dirty.has(cur.id)) continue;
      if ((f.rev || 0) !== (cur.rev || 0)) { // screenshot was re-captured
        Object.assign(cur, { image: f.image, vw: f.vw, vh: f.vh, url: f.url, point: f.point, rect: f.rect, redactions: [], crop: null, annotations: [], showMarker: f.showMarker, rev: f.rev });
        const old = previews.get(cur.id);
        if (old) old.close();
        previews.delete(cur.id);
        histories.delete(cur);
        const c = stepsRoot().querySelector(`.card[data-id="${cur.id}"]`);
        if (c) { c.replaceWith(buildCard(cur)); }
        setStatus(`Step ${steps.indexOf(cur) + 1} has a new screenshot. Redact and annotate it again if needed.`);
      }
      if ((f.audioMs || 0) !== (cur.audioMs || 0) || (f.narration || '') !== (cur.narration || '')) {
        cur.audio = f.audio; cur.audioMs = f.audioMs; cur.narration = f.narration;
        const c = stepsRoot().querySelector(`.card[data-id="${cur.id}"]`);
        if (c && c.__renderNarr) c.__renderNarr();
      }
    }
    if (changed) renumber();
    queueCommit();
    if (lastCard && nearBottom) lastCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; syncFromDb(); }
  }
}
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.tick) setTimeout(syncFromDb, 120); });

// ---------- Export / Save menu ----------
{
  const btn = $('#exportBtn'), menu = $('#exportMenu');
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
  // choosing an action closes the menu; the auto-save checkbox keeps it open
  menu.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setTimeout(() => setOpen(false), 0); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#exportDd')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
}

for (const [bid, mid, wid] of [['#styleBtn', '#styleMenu', '#hdrStyleWrap'], ['#expStyleBtn', '#expStyleMenu', '#expStyleDd']]) {
  const btn = $(bid), menu = $(mid);
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
  menu.addEventListener('click', (e) => { if (e.target.closest('button')) setTimeout(() => setOpen(false), 0); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest(wid)) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.focus(); } }, true);
}

// A menu that would run off the bottom (or top) of a short window is capped to the space it has and scrolls instead
const fitMenu = (m) => {
  m.style.maxHeight = ''; m.style.overflowY = '';
  const r = m.getBoundingClientRect();
  const room = m.classList.contains('up') ? r.bottom - 8 : innerHeight - r.top - 8;
  if (r.height > room) { m.style.maxHeight = Math.max(140, room) + 'px'; m.style.overflowY = 'auto'; }
};
new MutationObserver((muts) => { for (const mu of muts) { const m = mu.target; if (m.classList && m.classList.contains('ddmenu') && !m.hidden) fitMenu(m); } })
  .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

// Opening one dropdown closes any other that is open. Capture phase, because the menu buttons stop the click from bubbling.
document.addEventListener('click', (e) => {
  for (const dd of document.querySelectorAll('.dd')) {
    const menu = dd.querySelector(':scope > .ddmenu');
    if (!menu || menu.hidden || dd.contains(e.target)) continue;
    menu.hidden = true;
    const b = dd.querySelector('[aria-expanded]'); if (b) b.setAttribute('aria-expanded', 'false');
  }
}, true);

// Copy and Download menus in the export preview footers
for (const [bid, did] of [['#expCopyBtn', '#expCopyDd'], ['#expDlBtn', '#expDlDd'], ['#copDlBtn', '#copDlDd']]) {
  const btn = $(bid), dd = $(did), menu = dd.querySelector('.ddmenu');
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); const was = menu.hidden; for (const m of document.querySelectorAll('.exp-foot .ddmenu')) m.hidden = true; setOpen(was); });
  menu.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setTimeout(() => setOpen(false), 0); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest(did)) setOpen(false); });
  window.addEventListener('blur', () => { if (!menu.hidden) setOpen(false); }); // a click inside the preview frame moves focus away
  dd.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.focus(); } });
}
$('#expRunbook').addEventListener('click', () => $('#recFileBtn').click());

{
  const btn = $('#moreBtn'), menu = $('#moreMenu');
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
  menu.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setTimeout(() => setOpen(false), 0); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#moreDd')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
}

// ---------- Before you export: automatic checks ----------
function exportIssues() {
  const held = expOver; // check the guide itself, not the options chosen in the export dialog
  expOver = null;
  const list = exportSteps();
  expOver = held;
  const out = [];
  if (!list.length) return [{ step: null, msg: 'There are no steps to export (every step is hidden or deleted).' }];
  list.forEach((s, i) => {
    const n = i + 1;
    if (!oneLineSimple(s.title) && !String(s.text || '').trim()) out.push({ step: s, msg: `Step ${n} has no title or text.` });
    if (!s.image) out.push({ step: s, msg: `Step ${n} has no screenshot.` });
    if (/\*\*label\*\*/.test(String(s.text || ''))) out.push({ step: s, msg: `Step ${n} still has the placeholder "label" in its text.` });
    if (s.section !== null && s.section !== undefined && !oneLineSimple(s.section)) out.push({ step: s, msg: `The section heading above step ${n} is empty.` });
    if (s.calloutType && !String(s.calloutText || '').trim()) out.push({ step: s, msg: `Step ${n} has an empty ${CALLOUTS[calloutKey(s.calloutType)] ? CALLOUTS[calloutKey(s.calloutType)].label.toLowerCase() : 'callout'} box.` });
    if ((s.annotations || []).some((a) => a.type === 'text' && String(a.text || '').trim() === 'Text')) out.push({ step: s, msg: `Step ${n} has a label that still says "Text".` });
  });
  return out;
}
{
  const ids = ['#saveBtn', '#expSave', '#expCopyMd', '#expCopyFlow', '#expFlow', '#expCopyRich', '#expHtml', '#expWalk', '#expRun', '#expPdf', '#expDocx', '#expZip', '#vidGo', '#snowCopy', '#snowFile', '#copCopy', '#copFile', '#copImgs'];
  let bypass = false, pending = null;
  const goTo = (step) => {
    $('#checkDlg').close();
    const card = step && stepsRoot().querySelector(`[data-id="${step.id}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('flash');
    setTimeout(() => card.classList.remove('flash'), 1800);
  };
  for (const id of ids) {
    $(id).addEventListener('click', (e) => {
      if (bypass || !session || vidAbort) return;
      flushDirty();
      const issues = exportIssues();
      const remind = exp.remind !== false && !(session && session.remindOff);
      if (!issues.length && !remind) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      $('#exportMenu').hidden = true;
      $('#exportBtn').setAttribute('aria-expanded', 'false');
      pending = id;
      const ul = $('#checkList');
      ul.replaceChildren(...issues.map((it) => h('li', {}, it.msg, it.step ? h('button', { type: 'button', class: 'linkbtn', onclick: () => goTo(it.step) }, 'Go to step') : null)),
        ...(remind ? [h('li', { class: 'remind' }, 'Redaction is manual. Check the screenshots for names, email addresses, tokens and other personal details before this leaves the extension.')] : []));
      $('#checkHint').textContent = issues.length ? 'These might need a look. You can still export.' : 'A quick check before you export.';
      $('#checkGo').textContent = issues.length ? 'Export anyway' : 'Export';
      $('#checkQuietRow').hidden = !remind; $('#checkQuiet').checked = false;
      $('#checkGo').disabled = !exportSteps().length;
      $('#checkDlg').showModal();
    }, true);
  }
  $('#checkGo').addEventListener('click', async () => {
    if ($('#checkQuiet').checked && session && !$('#checkQuietRow').hidden) { session.remindOff = true; await db.putSession(session); }
    $('#checkDlg').close();
    const id = pending; pending = null;
    if (!id) return;
    bypass = true;
    try { $(id).click(); } finally { bypass = false; }
  });
  $('#checkCancel').addEventListener('click', () => { pending = null; $('#checkDlg').close(); });
}

// ---------- Keyboard shortcuts card ----------
// Show each keycap the way this computer writes it: Alt + Shift + R, or ⌥ ⇧ R on a Mac
for (const k of document.querySelectorAll('#keysDlg kbd')) {
  const raw = k.textContent.split('+');
  // Hovering a keycap spells it out, for anyone who doesn't know the symbols
  const word = { Ctrl: isMac ? 'Command' : 'Ctrl', Alt: isMac ? 'Option' : 'Alt', '↑': 'Up arrow', '↓': 'Down arrow', Esc: 'Escape', '?': 'Question mark (Shift + /)' };
  k.title = raw.map((p) => word[p] || p).join(' + ');
  const parts = raw.map((p) => (isMac ? { Ctrl: '⌘', Alt: '⌥', Shift: '⇧' }[p] || p : p));
  k.textContent = '';
  parts.forEach((p, i) => {
    if (i && !isMac) k.append(' + ');
    else if (i) k.append(' ');
    if (/^[⌘⌥⇧↑↓]$/.test(p)) k.append(Object.assign(document.createElement('span'), { className: 'glyph', textContent: p }));
    else k.append(p);
  });
}
function openKeys() { const d = $('#keysDlg'); if (!d.open) d.showModal(); }
$('#keysClose').addEventListener('click', () => $('#keysDlg').close());
$('#keysGuide').addEventListener('click', () => $('#keysDlg').close());
document.addEventListener('keydown', (e) => {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  const t = e.target;
  // Typing in a text box stays typing. Tick boxes, switches, buttons and dropdowns keep focus after a click, so they don't count.
  const typing = t && (t.isContentEditable || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(t.type)));
  if (typing) return;
  if (document.querySelector('dialog:modal')) return; // the docked Guide details panel is not modal, so it doesn't count
  e.preventDefault(); openKeys();
});

// ---------- Settings (cog) menu ----------
{
  const btn = $('#prefBtn'), menu = $('#prefMenu');
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
  $('#prefSettings').addEventListener('click', () => { setOpen(false); openAppSettings(); });
  $('#helpLink').addEventListener('click', () => setOpen(false));
  // A cyan dot on the cog means this version hasn't been looked at yet. Opening What's new clears it.
  const curVer = chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version;
  chrome.storage.local.get('seenVersion').then(({ seenVersion }) => { btn.classList.toggle('update-dot', seenVersion !== curVer); $('#changelogLink').classList.toggle('update-dot', seenVersion !== curVer); });
  chrome.storage.onChanged.addListener((ch) => { if (ch.seenVersion) { btn.classList.toggle('update-dot', ch.seenVersion.newValue !== curVer); $('#changelogLink').classList.toggle('update-dot', ch.seenVersion.newValue !== curVer); } });
  $('#changelogLink').addEventListener('click', () => { setOpen(false); chrome.storage.local.set({ seenVersion: curVer }); });
  $('#aboutBtn').addEventListener('click', () => {
    setOpen(false);
    $('#aboutVer').textContent = `Version ${(chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version)} · Updated ${BUILD_DATE}`;
    $('#aboutDlg').showModal();
  });
  $('#aboutClose').addEventListener('click', () => $('#aboutDlg').close());
  $('#keysLink').addEventListener('click', () => { setOpen(false); openKeys(); });
  $('#tourLink').addEventListener('click', () => { setOpen(false); openTour(); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#prefDd')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
}

// ---------- export ----------
let dirHandle = null;
let statusTimer;
function setStatus(msg, action) {
  const box = $('#status');
  box.textContent = msg;
  if (msg && action) box.append(' ', h('button', { type: 'button', class: 'toastbtn', onclick: () => { box.textContent = ''; action.fn(); } }, action.label));
  clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => { $('#status').textContent = ''; }, 12000);
}

async function finalCanvas(list, i) {
  const s = list[i];
  const bmp = await loadBitmap(s.image);
  const canvas = renderStep(s, bmp, { marker: s.showMarker !== false, applyCrop: true, badge: session.numBadges ? i + 1 : 0 });
  bmp.close();
  return finishImage(canvas, { maxWidth: Number(exp.maxWidth) || 0, border: !!exp.border, shadow: !!exp.shadow });
}


// ---------- Guide themes: fonts, colours, header/footer, logo and cover for exported guides ----------
let gthemes = { list: [], def: 'default' };
const allThemes = () => [DEFAULT_THEME, ...gthemes.list, ...team.styles];
const themeById = (id) => allThemes().find((t) => t.id === id) || null;
// The colours of the style on the open guide (heading, accent, secondary), offered as swatches in the annotation colour bar
const styleColors = () => {
  const t = (typeof curTheme === 'function' && curTheme()) || {};
  const seen = new Set(COLORS.map((c) => c.toLowerCase()));
  const out = [];
  for (const [k, label] of [['headingColor', 'style heading colour'], ['accent', 'style accent'], ['accent2', 'style secondary colour']]) {
    const c = String(t[k] || '').toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(c) && !seen.has(c)) { seen.add(c); out.push({ c, label }); }
  }
  return out;
};
let themeOverride = null; // the theme being edited, while the live preview builds
const curTheme = () => {
  if (themeOverride) return themeOverride;
  const t = themeById(session && session.themeId) || themeById(gthemes.def) || DEFAULT_THEME;
  // a guide can override the style's watermark (DRAFT on one guide without a duplicate style)
  const m = session && session.wmMode;
  if (m) { const wm = m === 'none' ? '' : m === 'custom' ? String(session.wmText || '').trim().slice(0, 24) : m; return { ...t, watermark: wm }; }
  return t;
};
async function loadThemes() {
  const g = (await db.getMeta('gthemes')) || {};
  gthemes = { list: (Array.isArray(g.list) ? g.list : []).map((t) => ({ ...cleanTheme(t), id: String(t.id || newThemeId()), builtin: false })), def: g.def || 'default' };
  if (!themeById(gthemes.def) && !team.isTeamId(gthemes.def)) gthemes.def = 'default';
}
const saveThemes = async () => { await db.setMeta('gthemes', { list: gthemes.list, def: gthemes.def }); document.dispatchEvent(new Event('palettechange')); };
// First sentence of the guide description, plain text, for the cover subtitle
function shortDesc(s) {
  const t = oneLine(String(s || '').replace(/[*_`~]|\[([^\]]*)\]\([^)]*\)/g, '$1'));
  const m = /^.{20,}?[.!?](?=\s|$)/.exec(t);
  const out = m ? m[0] : t;
  return out.length > 120 ? out.slice(0, 117).trimEnd() + '…' : out;
}
function themeCtx() {
  const d = exDoc();
  return { title: session ? exName() : '', date: todayShown(), system: oneLine(d.system), owner: oneLine(d.owner), description: shortDesc(d.description), details: detailsOf(d) };
}
// Details and revisions as the current theme places them: the ones on the cover or hidden are left out of the document-information block
function detailsFor(d, withTags = true, where = 'start', noCover = false) {
  const th = curTheme() || DEFAULT_THEME;
  // Formats with no cover page (ServiceNow/Loop, walkthrough) show cover details at the start instead
  const skip = new Set([...(th.coverOn && !noCover ? th.coverInfo || [] : []), ...(th.infoHide || [])]);
  const end = new Set(th.infoEnd || []);
  const rows = detailsOf(d, withTags).filter(([l]) => !skip.has(l) && end.has(l) === (where === 'end'));
  if (!isPlain(th)) { // Author, Version and Date come from the theme itself
    const tv = themeInfoValues(th, themeCtx());
    for (const k of THEME_KEYS) if (!skip.has(k) && end.has(k) === (where === 'end') && tv[k]) rows.push([k, tv[k]]);
  }
  return rows.sort((a, b) => INFO_KEYS.indexOf(a[0]) - INFO_KEYS.indexOf(b[0]));
}
// The text sections the current theme shows (a theme can hide any of them)
function secs(d) {
  const hide = new Set((curTheme() || {}).secHide || []);
  const pick = (k, v) => (hide.has(k) ? '' : v);
  return { description: pick('purpose', d.description), scope: pick('scope', d.scope), roles: pick('roles', d.roles), prerequisites: pick('prerequisites', d.prerequisites), notes: pick('notes', d.notes), references: pick('references', d.references) };
}
function revisionsFor(d, where = 'start') {
  const th = curTheme() || DEFAULT_THEME;
  if ((th.infoHide || []).includes(INFO_REV) || (th.infoEnd || []).includes(INFO_REV) !== (where === 'end')) return [];
  return revisionsOf(d);
}
const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That image could not be read.')); i.src = src; });
// Logo bytes for the formats that embed them: PNG (Word) and JPEG on white (PDF), at most 600 px wide
async function themeLogo(t, kind) {
  if (!t.logo) return null;
  const im = await loadImg(t.logo);
  const k = Math.min(1, 600 / im.naturalWidth);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
  const g = c.getContext('2d');
  if (kind === 'jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
  g.drawImage(im, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => (kind === 'jpeg' ? c.toBlob(r, 'image/jpeg', 0.92) : c.toBlob(r, 'image/png')));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height };
}
async function themeOpts(kind) {
  const theme = curTheme();
  const out = { theme, themeCtx: themeCtx() };
  if (kind && theme.logo) out.logo = await themeLogo(theme, kind);
  return out;
}
function fillThemeSelects() {
  const sel = $('#gtSel'), def = $('#gtDef');
  const opts = (cur) => allThemes().map((t) => h('option', { value: t.id, selected: t.id === cur, ...(t.team ? { 'data-team': '1' } : {}) }, t.name + (t.id === gthemes.def && t.id !== 'default' ? ' (default)' : '')));
  sel.replaceChildren(...opts(curTheme().id), h('option', { value: '__edit' }, 'Edit styles…'));
  const hs = $('#hdrStyle');
  if (hs) {
    hs.replaceChildren(...opts(curTheme().id), h('option', { value: '__edit' }, 'Edit styles…'));
    const cur = curTheme().id;
    const anyShared = [...hs.options].some((o) => o.dataset.team);
    // The header and the export preview share one style menu design; each drives its own (hidden) select
    for (const [nameId, menuId, sel2] of [['#styleName', '#styleMenu', hs], ['#expStyleName', '#expStyleMenu', sel]]) {
      $(nameId).textContent = curTheme().name;
      $(menuId).replaceChildren(...[...hs.options].flatMap((o, oi, all) => [anyShared && oi === 0 ? h('div', { class: 'menulab', role: 'presentation' }, 'My styles') : null, o.dataset.team && !(all[oi - 1] && all[oi - 1].dataset.team) ? h('div', { class: 'menulab', role: 'presentation' }, 'Shared styles') : null, h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(o.value === cur), class: o.value === '__edit' ? 'sep-top' : '', onclick: () => { sel2.value = o.value; sel2.dispatchEvent(new Event('change')); } }, (o.value === cur ? '\u2713 ' : '\u2003') + o.textContent)].filter(Boolean)));
    }
  }
  def.replaceChildren(...allThemes().map((t) => h('option', { value: t.id, selected: t.id === gthemes.def }, t.name)));
}
$('#hdrStyle').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === '__edit') { fillThemeSelects(); openThemeMgr(undefined, true); return; }
  $('#gtSel').value = v;
  $('#gtSel').dispatchEvent(new Event('change'));
});
document.addEventListener('palettechange', () => fillThemeSelects());
$('#gtSel').addEventListener('change', async (e) => {
  if (e.target.value === '__edit') { fillThemeSelects(); openThemeMgr(undefined, true); return; }
  if (!session) return;
  session.themeId = e.target.value; document.dispatchEvent(new Event('palettechange'));
  await db.putSession(session);
  expCache.clear(); sizeReset();
  if (expTab === 'doc') docPreviewSoon(); else if (expTab === 'snow') snowPreviewSoon(); else if (expTab === 'vid') buildVidPreview();
});
function wmFill() {
  const m = (session && session.wmMode) || '';
  $('#expWm').value = ['', 'none', 'DRAFT', 'CONFIDENTIAL', 'custom'].includes(m) ? m : ''; $('#expWmText').value = (session && session.wmText) || ''; $('#expWmText').hidden = m !== 'custom';
}
async function wmSet() {
  if (!session) return;
  session.wmMode = $('#expWm').value; session.wmText = $('#expWmText').value.trim(); $('#expWmText').hidden = session.wmMode !== 'custom';
  await db.putSession(session); expCache.clear(); sizeReset();
  if (expTab === 'doc') docPreviewSoon();
}
$('#expWm').addEventListener('change', () => { wmSet(); if ($('#expWm').value === 'custom') $('#expWmText').focus(); });
$('#expWmText').addEventListener('input', () => { clearTimeout(wmSet.t); wmSet.t = setTimeout(wmSet, 400); });
$('#gtDef').addEventListener('change', async (e) => { gthemes.def = e.target.value; await saveThemes(); fillThemeSelects(); });
$('#gtOpen').addEventListener('click', () => openThemeMgr());

// manager dialog
const GT_SEGS = [['#gtFont', 'font'], ['#gtSize', 'headingSize'], ['#gtLogoPos', 'logoPos'], ['#gtLogoSize', 'logoSize'], ['#gtAlign', 'coverAlign'], ['#gtPos', 'coverPos'], ['#gtPageSize', 'pageSize'], ['#gtInfo', 'details'], ['#gtTocScope', 'tocScope']];
let gtEdit = null; // working copy of the theme being edited
const INFO_ROWS = [...INFO_KEYS, INFO_REV];
function gtSecBuild() {
  if ($('#gtSecRows').children.length) return;
  $('#gtSecRows').replaceChildren(...SECTIONS.map(([k, label]) => h('label', { class: 'gt-inforow' }, h('span', {}, label),
    h('select', { 'data-k': k, 'aria-label': label + ' section' }, h('option', { value: 'show' }, 'Show if filled in'), h('option', { value: 'hide' }, 'Hidden')))));
}
function gtInfoBuild() {
  if ($('#gtInfoRows').children.length) return;
  $('#gtInfoRows').replaceChildren(...INFO_ROWS.map((k) => h('label', { class: 'gt-inforow' }, h('span', {}, k),
    h('select', { 'data-k': k, 'aria-label': k + ' placement', onchange: (e) => { delete e.target.dataset.stash; } },
      ...(k === INFO_REV ? [] : [h('option', { value: 'cover' }, 'On the cover page')]), h('option', { value: 'start' }, 'At the start of the guide'), h('option', { value: 'end' }, 'At the end of the guide'), h('option', { value: 'hide' }, 'Hidden')))));
}
$('#gtInfoPre').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-p]'); if (!b || gtEdit.builtin) return;
  for (const s of $('#gtInfoRows').querySelectorAll('select')) {
    delete s.dataset.stash;
    const can = (v) => { const o = s.querySelector(`option[value=${v}]`); return o && !o.disabled; };
    s.value = b.dataset.p === 'cover' && can('cover') ? 'cover' : b.dataset.p === 'hide' ? 'hide' : 'start';
  }
});
// With the cover page off, "On the cover page" cannot be chosen; a choice made earlier is kept and comes back when the cover is turned on.
function gtInfoWarn() {
  const on = $('#gtCover').checked;
  for (const s of $('#gtInfoRows').querySelectorAll('select')) {
    const opt = s.querySelector('option[value=cover]'); if (!opt) continue;
    opt.disabled = !on;
    if (!on && s.value === 'cover') { s.dataset.stash = 'cover'; s.value = 'start'; }
    if (on && s.dataset.stash === 'cover' && s.value === 'start') { s.value = 'cover'; }
    if (on) delete s.dataset.stash;
  }
  $('#gtInfoWarn').hidden = on;
}
const gtSet = (id, v) => { $(id).value = v; };
function gtFill() {
  const t = gtEdit, lock = t.builtin;
  const known = allThemes();
  $('#gtList').replaceChildren(...(known.some((x) => x.id === t.id) ? known : [...known, t]).map((x) => h('option', { value: x.id, selected: x.id === t.id }, (x.id === t.id ? t.name : x.name) + (x.team ? ' (shared)' : ''))));
  $('#gtLock').classList.toggle('off', !lock); $('#gtForm').classList.toggle('locked', lock);
  $('#gtLock').textContent = t.team ? 'This is a shared style, so it is read only. Choose Duplicate to make your own copy to edit.' : 'The Standard style can\'t be changed. Duplicate it to edit.';
  $('#gtDel').disabled = lock; $('#gtSave').disabled = lock; $('#gtExport').disabled = false;
  gtSet('#gtName', t.name); $('#gtName').disabled = lock;
  for (const [id, key] of GT_SEGS) for (const b of $(id).querySelectorAll('button')) { const on = b.dataset.k === t[key]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  gtSet('#gtHead', t.headingColor || '#1d2433'); gtSet('#gtAcc', t.accent || '#2b5ad7'); gtSet('#gtAcc2', t.accent2 || '#6b7387');
  $('#gtHeadX').hidden = !t.headingColor; $('#gtAccX').hidden = !t.accent; $('#gtAcc2X').hidden = !t.accent2;
  for (const [k, v] of [['Hl', t.header.l], ['Hc', t.header.c], ['Hr', t.header.r], ['Fl', t.footer.l], ['Fc', t.footer.c], ['Fr', t.footer.r]]) gtSet('#gt' + k, v);
  $('#gtLogoImg').hidden = !t.logo; if (t.logo) $('#gtLogoImg').src = t.logo;
  $('#gtLogoX').hidden = !t.logo; $('#gtLogoPosRow').hidden = !t.logo;
  $('#gtCover').checked = t.coverOn; $('#gtCoverLogo').checked = t.coverLogo; $('#gtBar').checked = t.coverBar;
  gtInfoBuild(); gtSecBuild();
  for (const s of $('#gtSecRows').querySelectorAll('select')) { s.value = (t.secHide || []).includes(s.dataset.k) ? 'hide' : 'show'; s.disabled = lock; }
  for (const s of $('#gtInfoRows').querySelectorAll('select')) { delete s.dataset.stash; s.value = (t.coverInfo || []).includes(s.dataset.k) ? 'cover' : (t.infoHide || []).includes(s.dataset.k) ? 'hide' : (t.infoEnd || []).includes(s.dataset.k) ? 'end' : 'start'; s.disabled = lock; }
  for (const b of $('#gtInfoPre').querySelectorAll('button')) b.disabled = lock;
  gtInfoWarn();
  $('#gtToc').checked = t.toc; $('#gtTocScopeRow').hidden = !t.toc; $('#gtFlow').checked = !!t.flow; gtSet('#gtWm', t.watermark);
  $('#gtWmCol').value = !t.wmColor ? '' : t.wmColor === 'red' || t.wmColor === 'accent' ? t.wmColor : 'custom'; if (/^#/.test(t.wmColor || '')) $('#gtWmHex').value = t.wmColor; $('#gtWmHex').hidden = $('#gtWmCol').value !== 'custom'; $('#gtWmColRow').hidden = !t.watermark;
  gtSet('#gtVer', t.coverVersion); gtSet('#gtNote', t.coverNote);
  gtSet('#gtSub', t.coverSubtitle); gtSet('#gtAuthor', t.coverAuthor);
  $('#gtCoverOpts').hidden = !t.coverOn;
  syncSegs(); gtPreview();
  gtLiveSoon();
}
function openThemeMgr(id, asCopy) {
  const t = themeById(id || (session && session.themeId) || gthemes.def) || DEFAULT_THEME;
  gtEdit = JSON.parse(JSON.stringify(t));
  // The Default theme can't be changed, so start from a copy of it
  if (asCopy && t.builtin) gtEdit = { ...gtEdit, id: newThemeId(), builtin: false, name: 'My style' }; $('#gtMsg').textContent = ''; gtTab('style'); gtLastSlot = null;
  gtFill();
  if (!$('#gtDlg').open) $('#gtDlg').showModal();
}
function gtRead() {
  const t = gtEdit;
  t.name = $('#gtName').value.trim().slice(0, 40) || 'Untitled style';
  t.headingColor = $('#gtHeadX').hidden ? '' : $('#gtHead').value;
  t.accent = $('#gtAccX').hidden ? '' : $('#gtAcc').value;
  t.accent2 = $('#gtAcc2X').hidden ? '' : $('#gtAcc2').value;
  t.header = { l: $('#gtHl').value, c: $('#gtHc').value, r: $('#gtHr').value };
  t.footer = { l: $('#gtFl').value, c: $('#gtFc').value, r: $('#gtFr').value };
  t.footerDefault = !(t.footer.l || t.footer.c || t.footer.r);
  t.coverOn = $('#gtCover').checked; t.coverLogo = $('#gtCoverLogo').checked; t.coverBar = $('#gtBar').checked;
  { const sel = [...$('#gtInfoRows').querySelectorAll('select')]; if (sel.length) { const at = (v) => sel.filter((s) => s.value === v || (v === 'cover' && s.dataset.stash === 'cover' && s.value === 'start')).map((s) => s.dataset.k); t.coverInfo = at('cover'); t.infoHide = at('hide'); t.infoEnd = at('end').filter((k) => !t.coverInfo.includes(k)); } }
  { const sel = [...$('#gtSecRows').querySelectorAll('select')]; if (sel.length) t.secHide = sel.filter((s) => s.value === 'hide').map((s) => s.dataset.k); }
  t.toc = $('#gtToc').checked; t.flow = $('#gtFlow').checked; t.watermark = $('#gtWm').value.trim();
  { const c = $('#gtWmCol').value; t.wmColor = c === 'custom' ? $('#gtWmHex').value : c; $('#gtWmHex').hidden = c !== 'custom'; $('#gtWmColRow').hidden = !t.watermark; }
  t.coverVersion = $('#gtVer').value; t.coverNote = $('#gtNote').value;
  t.coverSubtitle = $('#gtSub').value; t.coverAuthor = $('#gtAuthor').value;
}
// Live preview of the header and footer with sample values (page 2 of 5)
function gtPreview() {
  const ctx = { ...themeCtx(), page: '2', pages: '5' };
  const sub = (str) => String(str || '').replace(/\{(title|date|system|owner|page|pages)\}/g, (m, k) => ctx[k] || '');
  const fill = (el, spec, logo, pos) => {
    const cells = ['l', 'c', 'r'].map((k) => { const sp = h('span', {}, sub(spec[k])); if (logo && pos === ({ l: 'left', c: 'center', r: 'right' })[k]) sp.prepend(h('img', { src: logo, alt: '' })); return sp; });
    el.replaceChildren(...cells);
  };
  const g = (id) => $(id).value;
  const col = $('#gtAcc2X').hidden ? '' : g('#gtAcc2');
  $('#gtPrev').style.setProperty('--sec', col);
  const lg = gtEdit && gtEdit.logo, pos = gtEdit && gtEdit.logoPos;
  fill($('#gtPrevH'), { l: g('#gtHl'), c: g('#gtHc'), r: g('#gtHr') }, lg, pos);
  const fl = { l: g('#gtFl'), c: g('#gtFc'), r: g('#gtFr') };
  const dflt = !(fl.l || fl.c || fl.r);
  fill($('#gtPrevF'), dflt ? { l: '', c: `${ctx.title}  -  page 2 of 5`, r: '' } : fl, null, '');
  for (const el of [$('#gtPrevH'), $('#gtPrevF')]) el.style.color = col || '';
}
for (const el of document.querySelectorAll('#gtDlg [data-slot]')) el.addEventListener('input', gtPreview);
// tabs, and the buttons that insert a variable into the header or footer box you last clicked
function gtTab(t) {
  for (const b of $('#gtTabs').querySelectorAll('button')) { const on = b.dataset.t === t; b.classList.toggle('a', on); b.setAttribute('aria-selected', String(on)); }
  for (const p of $('#gtForm').querySelectorAll('.gt-pane')) p.hidden = p.dataset.p !== t;
  $('#gtForm').scrollTop = 0;
}
$('#gtTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) gtTab(b.dataset.t); });
let gtLastSlot = null;
for (const el of document.querySelectorAll('#gtDlg [data-slot]')) el.addEventListener('focus', () => { gtLastSlot = el; });
$('#gtChips').addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // keep the caret in the box
$('#gtChips').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tok]'); if (!b || gtEdit.builtin) return;
  const el = gtLastSlot || $('#gtHc');
  const a = el.selectionStart == null ? el.value.length : el.selectionStart, z = el.selectionEnd == null ? a : el.selectionEnd;
  const tok = b.dataset.tok;
  el.value = (el.value.slice(0, a) + tok + el.value.slice(z)).slice(0, 80);
  const pos = Math.min(a + tok.length, el.value.length);
  el.focus(); el.setSelectionRange(pos, pos);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
$('#gtList').addEventListener('change', (e) => { openThemeMgr(e.target.value); });
$('#gtToc').addEventListener('change', () => { $('#gtTocScopeRow').hidden = !$('#gtToc').checked; });
for (const [id, key] of GT_SEGS) $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || gtEdit.builtin) return; gtRead(); gtEdit[key] = b.dataset.k; gtFill(); });
$('#gtHead').addEventListener('input', () => { $('#gtHeadX').hidden = false; });
$('#gtAcc').addEventListener('input', () => { $('#gtAccX').hidden = false; });
$('#gtHeadX').addEventListener('click', () => { $('#gtHeadX').hidden = true; });
$('#gtAccX').addEventListener('click', () => { $('#gtAccX').hidden = true; });
$('#gtAcc2').addEventListener('input', () => { $('#gtAcc2X').hidden = false; gtPreview(); });
$('#gtAcc2X').addEventListener('click', () => { $('#gtAcc2X').hidden = true; gtPreview(); });
$('#gtCover').addEventListener('change', () => { $('#gtCoverOpts').hidden = !$('#gtCover').checked; gtInfoWarn(); });
$('#gtLogoPick').addEventListener('click', () => $('#gtLogoFile').click());
$('#gtLogoX').addEventListener('click', () => { gtRead(); gtEdit.logo = ''; gtEdit.logoPos = 'none'; gtFill(); });
$('#gtLogoFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || gtEdit.builtin) return;
  try {
    const src = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error('That file could not be read.')); fr.readAsDataURL(f); });
    const im = await loadImg(src);
    let out = '';
    for (const maxW of [600, 420, 300, 200]) {
      const k = Math.min(1, maxW / (im.naturalWidth || maxW), 240 / (im.naturalHeight || 240));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round((im.naturalWidth || maxW) * k)); c.height = Math.max(1, Math.round((im.naturalHeight || 240) * k));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      out = c.toDataURL('image/png');
      if (out.length <= MAX_LOGO_CHARS) break;
      out = '';
    }
    if (!out) throw new Error('That logo is too detailed to store. Try a simpler or smaller image.');
    gtRead(); gtEdit.logo = out; if (gtEdit.logoPos === 'none') gtEdit.logoPos = 'left';
    gtFill(); $('#gtMsg').textContent = '';
  } catch (err) { $('#gtMsg').textContent = err.message; }
});
{
  const btn = $('#gtMore'), menu = $('#gtMoreMenu');
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
  menu.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setTimeout(() => setOpen(false), 0); });
  $('#gtDlg').addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#gtMoreDd')) setOpen(false); });
  $('#gtDlg').addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.focus(); } });
  $('#gtDlg').addEventListener('close', () => setOpen(false));
}
$('#gtNew').addEventListener('click', () => { gtEdit = { ...JSON.parse(JSON.stringify(DEFAULT_THEME)), id: newThemeId(), name: uniqueName('New style', allThemes().map((x) => x.name)), builtin: false }; gtFill();  $('#gtName').focus(); });
const gtWmSync = () => { $('#gtWmColRow').hidden = !$('#gtWm').value.trim(); $('#gtWmHex').hidden = $('#gtWmCol').value !== 'custom'; };
$('#gtWm').addEventListener('input', gtWmSync); $('#gtWmCol').addEventListener('change', gtWmSync);
$('#gtDup').addEventListener('click', () => { gtRead(); gtEdit = { ...JSON.parse(JSON.stringify(gtEdit)), id: newThemeId(), builtin: false, name: uniqueName(gtEdit.name + ' copy', allThemes().map((x) => x.name)) }; gtFill();  });
$('#gtDel').addEventListener('click', async () => {
  if (gtEdit.builtin) return;
  if (!window.confirm(`Delete the style "${gtEdit.name || 'Untitled'}"? Guides that use it go back to the Standard style. This can't be undone.`)) return;
  gthemes.list = gthemes.list.filter((x) => x.id !== gtEdit.id);
  if (gthemes.def === gtEdit.id) gthemes.def = 'default';
  await saveThemes();
  const all = await db.listSessions();
  for (const x of all) if (x.themeId === gtEdit.id) { x.themeId = ''; await db.putSession(x); if (session && session.id === x.id) session.themeId = ''; }
  fillThemeSelects(); openThemeMgr('default'); themeChanged();
});
$('#gtSave').addEventListener('click', async () => {
  if (gtEdit.builtin) return;
  gtRead();
  const clean = { ...cleanTheme(gtEdit), id: gtEdit.id, builtin: false };
  const i = gthemes.list.findIndex((x) => x.id === clean.id);
  if (i < 0) gthemes.list.push(clean); else gthemes.list[i] = clean;
  await saveThemes();
  if (session && $('#expDlg').open) { session.themeId = clean.id; await db.putSession(session); document.dispatchEvent(new Event('palettechange')); }
  fillThemeSelects(); $('#gtDlg').close(); themeChanged();
});
// ---- live preview in the theme editor ----
let gtLiveTimer = 0, gtLiveSeq = 0;
function gtLiveSoon() { clearTimeout(gtLiveTimer); gtLiveTimer = setTimeout(gtLiveDraw, 300); }
async function gtLiveDraw() {
  const frame = $('#gtLive');
  if (!$('#gtDlg').open || !gtEdit || !frame.offsetParent) return; // hidden on narrow screens
  const seq = ++gtLiveSeq;
  gtRead();
  const th = cleanTheme(gtEdit);
  themeOverride = th;
  try {
    let html;
    const sample = [{ section: '', title: 'Open the admin console', text: 'Sign in and choose **Users** from the menu.', url: '', image: null, callout: null }, { section: '', title: 'Find the person', text: 'Search by name or email, then open their record.', url: '', image: null, callout: null }];
    if (session) {
      const d = exDoc();
      const list = exportSteps().slice(0, 2).map((s) => ({ ...stepExtras(s), section: sectionOf(s), title: s.title, text: s.text, url: '', image: null, callout: calloutOf(s) }));
      html = buildPageHtml({ theme: th, themeCtx: themeCtx(), title: exName(), details: detailsFor(d), detailsEnd: detailsFor(d, true, 'end'), revisions: revisionsFor(d), revisionsEnd: revisionsFor(d, 'end'), flow: null, ...secs(d), steps: list.length ? list : sample });
    } else {
      const ctx = { title: 'Sample guide', date: todayShown(), system: 'Northwind Admin', owner: 'Your name', description: 'A short description of the guide.', details: [] };
      html = buildPageHtml({ theme: th, themeCtx: ctx, title: ctx.title, details: [['System', ctx.system], ['Owner', ctx.owner]], detailsEnd: [], revisions: [], revisionsEnd: [], flow: null, description: ctx.description, prerequisites: '', notes: '', steps: sample });
    }
    if (seq === gtLiveSeq) frame.srcdoc = inFrameLinks(html);
  } catch (e) { /* the preview is a convenience: leave the last one in place */ } finally { themeOverride = null; }
}
$('#gtForm').addEventListener('input', gtLiveSoon);
$('#gtForm').addEventListener('change', gtLiveSoon);
$('#gtCancel').addEventListener('click', () => { $('#gtDlg').close(); fillThemeSelects(); });
$('#gtExport').addEventListener('click', () => {
  gtRead();
  const url = URL.createObjectURL(new Blob([themeToFile(gtEdit)], { type: 'application/json' }));
  const a = h('a', { href: url, download: `${slug(gtEdit.name) || 'style'}.style.json` }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});
$('#gtImport').addEventListener('click', () => $('#gtFile').click());
$('#gtFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const t = themeFromFile(await f.text());
    t.name = uniqueName(t.name, allThemes().map((x) => x.name));
    gthemes.list.push(t); await saveThemes();
    fillThemeSelects(); openThemeMgr(t.id); $('#gtMsg').textContent = `Imported "${t.name}".`;
  } catch (err) { $('#gtMsg').textContent = err.message; }
});
// Title card look: the theme's accent colour and logo
// The theme's cover subtitle when it has one, otherwise the system and the start of the description
function videoSubtitle(d) {
  const sub = expandTokens(curTheme().coverSubtitle, themeCtx()).trim();
  return sub || [oneLine(d.system), oneLine(d.description).replace(/[*_`~]/g, '').slice(0, 140)].filter(Boolean).join('  -  ');
}
async function videoLook() {
  const t = curTheme();
  let logoImg = null;
  if (t.logo) { try { logoImg = await loadImg(t.logo); } catch (e) { /* no logo */ } }
  return { accent: t.accent || '', logoImg };
}
function themeChanged() {
  expCache.clear();
  if ($('#expDlg').open) { sizeReset(); if (expTab === 'doc') docPreviewSoon(); else if (expTab === 'snow') snowPreviewSoon(); else if (expTab === 'vid') buildVidPreview(); }
}

async function makePdfBlob() {
  const d = exDoc();
  const date = todayShown();
  const pdfSteps = [];
  const list = exportSteps();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    let image = null;
    if (s.image) {
      const src = await finalCanvas(list, i);
      const k = Math.min(1, 1600 / src.width);
      const flat = document.createElement('canvas');
      flat.width = Math.max(1, Math.round(src.width * k));
      flat.height = Math.max(1, Math.round(src.height * k));
      const g = flat.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, flat.width, flat.height);
      g.drawImage(src, 0, 0, flat.width, flat.height);
      const blob = await new Promise((r) => flat.toBlob(r, 'image/jpeg', 0.9));
      image = { bytes: new Uint8Array(await blob.arrayBuffer()), w: flat.width, h: flat.height };
    }
    const co = calloutOf(s);
    pdfSteps.push({ ...stepExtras(s), section: sectionOf(s), title: s.title, text: s.text, url: s.includeUrl ? s.url : '', image, callout: co ? { label: co.label, text: co.text, rgb: co.rgb, bgRgb: co.bgRgb } : null });
  }
  const to = await themeOpts('jpeg');
  return buildPdf({
    ...to,
    title: exName(),
    details: detailsFor(d), detailsEnd: detailsFor(d, true, 'end'), revisions: revisionsFor(d), revisionsEnd: revisionsFor(d, 'end'), flow: await flowFor('jpeg'),
    ...secs(d), steps: pdfSteps,
  });
}

const DOCX_Q = {
  full: { label: 'Full quality (PNG)', maxW: 1600, jpeg: 0 },
  medium: { label: 'Smaller (JPEG, good quality)', maxW: 1400, jpeg: 0.85 },
  small: { label: 'Smallest (JPEG, reduced size)', maxW: 1100, jpeg: 0.7 },
};
const fmtMB = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
let docxBusy = false;
async function docxEstimate() {
  const q = DOCX_Q[$('#docxQ').value] || DOCX_Q.full;
  $('#docxInfo').textContent = 'Working out the size…';
  $('#docxGo').disabled = true;
  try {
    const blob = await buildDocxBlob(q, true);
    const n = blob.size;
    $('#docxInfo').textContent = `Estimated file size: ${fmtMB(n)}.`;
    $('#docxWarn').hidden = n <= 5 * 1048576;
  } catch (e) { $('#docxInfo').textContent = `Could not estimate: ${e.message}`; }
  $('#docxGo').disabled = false;
}
function exportDocx() {
  if (!session) return;
  flushDirty();
  $('#docxDlg').showModal();
  docxEstimate();
}
$('#docxQ').addEventListener('change', docxEstimate);
$('#docxClose').addEventListener('click', () => $('#docxDlg').close());
$('#docxGo').addEventListener('click', async () => {
  if (docxBusy) return;
  docxBusy = true;
  $('#docxGo').disabled = true;
  setStatus('Building Word document…');
  try {
    const blob = await buildDocxBlob(DOCX_Q[$('#docxQ').value] || DOCX_Q.full);
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}.docx` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus('Word document ready.');
    $('#docxDlg').close();
  } catch (e) { setStatus(`Word export failed: ${e.message}`); }
  docxBusy = false;
  $('#docxGo').disabled = false;
});

async function buildDocxBlob(q) {
  {
    const btn = null;
    const d = exDoc();
    const date = todayShown();
    const list = [];
    const srcSteps = exportSteps();
    for (let i = 0; i < srcSteps.length; i++) {
      const s = srcSteps[i];
      let image = null;
      if (s.image) {
        const src = await finalCanvas(srcSteps, i);
        const k = Math.min(1, q.maxW / src.width);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(src.width * k));
        c.height = Math.max(1, Math.round(src.height * k));
        const g = c.getContext('2d');
        if (q.jpeg) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(src, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => (q.jpeg ? c.toBlob(r, 'image/jpeg', q.jpeg) : c.toBlob(r, 'image/png')));
        // Word sizes pictures at 96 dpi, so report the on-page size, not the pixel size
        image = { ext: q.jpeg ? 'jpg' : 'png', bytes: new Uint8Array(await blob.arrayBuffer()), w: Math.min(c.width, 640), h: Math.round(c.height * Math.min(1, 640 / c.width)) };
      }
      list.push({ ...stepExtras(s), section: sectionOf(s), title: s.title, text: s.text, url: s.includeUrl ? s.url : '', image, callout: calloutOf(s) });
    }
    const to = await themeOpts('png');
    const blob = buildDocx({
      ...to,
      title: exName(),
      details: detailsFor(d), detailsEnd: detailsFor(d, true, 'end'), revisions: revisionsFor(d), revisionsEnd: revisionsFor(d, 'end'), flow: await flowFor('png'),
      ...secs(d), steps: list,
    });
    return blob;
  }
}

// One self-contained page. maxW and jpeg let the preview use smaller images; cache reuses them between rebuilds.
async function makeHtml({ maxW = 1400, jpeg = false, cache = null, kind = 'page' } = {}) {
  const d = exDoc();
  const list = [];
  const srcSteps = exportSteps();
  for (let i = 0; i < srcSteps.length; i++) {
    const s = srcSteps[i];
    let image = null;
    if (s.image) {
      const key = cache && `${s.id}|${i}|${session.numBadges ? 1 : 0}`;
      if (key && cache.has(key)) image = cache.get(key);
      else {
        const src = await finalCanvas(srcSteps, i);
        const k = Math.min(1, maxW / src.width);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(src.width * k));
        c.height = Math.max(1, Math.round(src.height * k));
        c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => c.toBlob(r, jpeg ? 'image/jpeg' : 'image/png', 0.72));
        const src64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
        image = { src: src64, w: c.width, h: c.height };
        if (key) cache.set(key, image);
      }
    }
    list.push({ ...stepExtras(s), section: sectionOf(s), title: s.title, text: s.text, url: s.includeUrl ? s.url : '', image, callout: calloutOf(s) });
  }
  if (kind === 'walk') {
    return buildWalkthroughHtml({ theme: curTheme(), title: exName(), details: detailsFor(d, true, 'start', true), detailsEnd: detailsFor(d, true, 'end', true), ...secs(d), steps: list });
  }
  return buildPageHtml({
    runMode: kind === 'run',
    theme: curTheme(), themeCtx: themeCtx(),
    title: exName(),
    details: detailsFor(d), detailsEnd: detailsFor(d, true, 'end'), revisions: revisionsFor(d), revisionsEnd: revisionsFor(d, 'end'), flow: await flowFor('svg'),
    ...secs(d), steps: list,
  });
}

async function exportHtml(kind = 'page', btnId = '#expHtml') {
  if (!session) return;
  flushDirty();
  const btn = $(btnId);
  btn.disabled = true;
  setStatus('Building HTML…');
  try {
    const html = await makeHtml({ kind });
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}${kind === 'walk' ? '-walkthrough' : kind === 'run' ? '-checklist' : ''}.html` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus('HTML ready. It is one file with the screenshots inside.');
  } catch (e) {
    setStatus(`HTML failed: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function exportPdf() {
  if (!session) return;
  flushDirty();
  const btn = $('#expPdf');
  btn.disabled = true;
  setStatus('Building PDF…');
  try {
    const blob = await makePdfBlob();
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}.pdf` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus('PDF ready.');
  } catch (e) {
    setStatus(`PDF failed: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function buildFiles() {
  const base = slug(session.name) || 'guide';
  const images = [];
  const list = exportSteps();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.image) continue;
    const out = await finalCanvas(list, i);
    const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
    images.push({ name: imgFile(i), data: new Uint8Array(await blob.arrayBuffer()) });
  }
  return { base, md: buildMarkdown(session, exportSteps()), images };
}

async function writeFile(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}

async function ensurePermission(handle) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

async function chooseFolder() {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'step-recorder' });
    dirHandle = handle;
    await db.setMeta('dir', handle);
    $('#folderName').textContent = `Folder: ${handle.name}`;
    return handle;
  } catch (e) {
    if (e.name !== 'AbortError') setStatus(`Could not choose folder: ${e.message}`);
    return null;
  }
}

async function saveToFolder(target) {
  if (!session) return;
  flushDirty();
  let dir = target || dirHandle;
  if (!dir) dir = await chooseFolder();
  if (!dir) return;
  if (!(await ensurePermission(dir))) { setStatus('Permission to write to the folder was denied.'); return; }
  const btn = $('#saveBtn');
  btn.disabled = true;
  setStatus('Saving…');
  try {
    const { base, md, images } = await buildFiles();
    const guide = await dir.getDirectoryHandle(base, { create: true });
    const sub = safeDir(exp.imageDir);
    const imgDir = sub ? await guide.getDirectoryHandle(sub, { create: true }) : guide;
    // remove step images left over from an earlier, longer export of the same guide
    const keep = new Set(images.map((i) => i.name));
    const stale = new RegExp(`^(${base}-)?step-\\d+\\.png$`);
    for await (const name of imgDir.keys()) {
      if (stale.test(name) && !keep.has(name)) await imgDir.removeEntry(name);
    }
    for (const img of images) await writeFile(imgDir, img.name, img.data);
    await writeFile(guide, `${base}.md`, new TextEncoder().encode(md));
    if (exp.pdf) await writeFile(guide, `${base}.pdf`, new Uint8Array(await (await makePdfBlob()).arrayBuffer()));
    setStatus(`Saved to ${dir.name}/${base}/ (${images.length} image${images.length === 1 ? '' : 's'}${exp.pdf ? ' + PDF' : ''})`);
  } catch (e) {
    setStatus(`Save failed: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function exportZip() {
  if (!session) return;
  flushDirty();
  const btn = $('#expZip');
  btn.disabled = true;
  try {
    const { base, md, images } = await buildFiles();
    const files = [{ name: `${base}/${base}.md`, data: new TextEncoder().encode(md) },
      ...images.map((i) => ({ name: `${base}/${safeDir(exp.imageDir) ? safeDir(exp.imageDir) + '/' : ''}${i.name}`, data: i.data }))];
    const url = URL.createObjectURL(makeZip(files));
    const a = h('a', { href: url, download: `${base}.zip` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } finally {
    btn.disabled = false;
  }
}

// ---------- Copilot (knowledge article) ----------
const COP_DEFAULT = `You are helping an IT team write an internal knowledge article from a recorded process.

Recording: "{title}". System: {system}. Tags: {tags}.
Below is a step-by-step recording. "Text" is what the recorder logged for each step (what was clicked or selected; typed values are never recorded). "Narration" is what the person said while doing it. You cannot see the screenshots unless I attach them (named step-01.png and so on, matching the step numbers), so where a screenshot helps, write [Screenshot: Step N] and I will add it.

Write a knowledge article with these sections:
1. Title (clear and searchable)
2. Summary (1-2 sentences)
3. Audience and when to use this
4. Prerequisites
5. Steps (numbered, one action per step, imperative voice, keep my step numbering, put [Screenshot: Step N] where a screenshot belongs)
6. Expected result
7. Troubleshooting and common issues
8. Keywords

Rules:
- Use only what is in the recording. Do not invent menu names, field values, URLs or system behaviour.
- If something is unclear or looks missing, list it under "Questions to confirm" at the end instead of guessing.
- Plain, concise language. No marketing tone.`;
let cop = { prompt: '', narr: true };

function copilotText() {
  const d = exDoc();
  const fill = (t) => t.replace(/\{title\}/g, session.name).replace(/\{system\}/g, oneLine(d.system) || 'not stated')
    .replace(/\{(?:description|purpose)\}/g, oneLine(d.description) || 'not stated').replace(/\{tags\}/g, tagList(d.tags).join(', ') || 'none');
  const out = [fill($('#copPrompt').value.trim() || COP_DEFAULT), '', '=== RECORDING ===', '', `Title: ${session.name}`];
  if (d.description && d.description.trim()) out.push(`Description: ${d.description.trim()}`);
  if (oneLine(d.system)) out.push(`System: ${oneLine(d.system)}`);
  if (d.scope && d.scope.trim()) out.push('', 'Scope of the guide:', d.scope.trim());
  if (d.roles && d.roles.trim()) out.push('', 'Roles and responsibilities:', d.roles.trim());
  if (d.prerequisites && d.prerequisites.trim()) out.push('', 'Prerequisites noted by the author:', d.prerequisites.trim());
  exportSteps().forEach((s, i) => {
    const t = oneLine(s.title);
    if (sectionOf(s)) out.push('', `=== Section: ${sectionOf(s)} ===`);
    out.push('', `--- Step ${i + 1}${t ? `: ${t}` : ''} ---`);
    if (s.text.trim()) out.push(`Text: ${s.text.trim()}`);
    const co = calloutOf(s);
    if (co) out.push(`${co.label}: ${co.text.replace(/\s+/g, ' ')}`);
    if ($('#copNarr').checked && (s.narration || '').trim()) out.push(`Narration: ${s.narration.trim()}`);
    if (s.includeUrl && s.url) out.push(`Page: ${s.url}`);
    out.push(s.image ? `(Screenshot available as Step ${i + 1})` : '(no screenshot)');
  });
  if (d.notes && d.notes.trim()) out.push('', 'Author notes:', d.notes.trim());
  if (d.references && d.references.trim()) out.push('', 'References:', d.references.trim());
  return out.join('\n');
}
function copInfo() {
  const n = copilotText().length;
  $('#copInfo').textContent = `${n.toLocaleString()} characters. If it is too long to paste into the chat box, download the text file and attach it instead.`;
}
const copSave = async () => { cop = { prompt: $('#copPrompt').value, narr: $('#copNarr').checked }; await db.setMeta('cop', cop); copInfo(); };
$('#copPrompt').addEventListener('change', copSave);
$('#copPrompt').addEventListener('input', () => { if (expTab === 'cop') copRefresh(); });
$('#copNarr').addEventListener('change', async () => { await copSave(); if (expTab === 'cop') copRefresh(); });
$('#copReset').addEventListener('click', async () => { $('#copPrompt').value = COP_DEFAULT; await copSave(); copRefresh(); $('#copMsg').textContent = 'Instructions reset.'; });
$('#copCopy').addEventListener('click', async () => {
  await copSave();
  try { await navigator.clipboard.writeText(copilotText()); $('#copMsg').textContent = 'Copied. Paste it into Copilot Chat (signed in with your work account).'; }
  catch (e) { $('#copMsg').textContent = `Could not copy: ${e.message}. Use Download text file instead.`; }
});
$('#copFile').addEventListener('click', async () => {
  await copSave();
  const url = URL.createObjectURL(new Blob([copilotText()], { type: 'text/plain' }));
  const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}-for-copilot.txt` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('#copMsg').textContent = 'Downloaded. Attach it in Copilot Chat and ask it to follow the instructions in the file.';
});
$('#copImgs').addEventListener('click', async () => {
  const btn = $('#copImgs');
  btn.disabled = true;
  try {
    const list = exportSteps();
    const pad = String(list.length).length < 2 ? 2 : String(list.length).length;
    const files = [];
    for (let i = 0; i < list.length; i++) {
      if (!list[i].image) continue;
      const out = await finalCanvas(list, i);
      const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
      files.push({ name: `step-${String(i + 1).padStart(pad, '0')}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    if (!files.length) { $('#copMsg').textContent = 'No screenshots to download.'; return; }
    const url = URL.createObjectURL(makeZip(files));
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}-screenshots.zip` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('#copMsg').textContent = `Downloaded ${files.length} screenshot${files.length === 1 ? '' : 's'} (with your redactions and annotations). Unzip, then attach them in Copilot Chat; the file names match the Step numbers.`;
  } catch (e) { $('#copMsg').textContent = `Download failed: ${e.message}`; }
  finally { btn.disabled = false; }
});
$('#copClose').addEventListener('click', () => $('#expDlg').close());

// ---------- ServiceNow export ----------
let snow = { shots: true, title: false, url: false, width: 1200 };
async function snowHtml() {
  const d = exDoc();
  const date = todayShown();
  const wSel = Number(snow.width);
  const maxW = wSel === 0 ? Infinity : (wSel || 1200); // 0 = original size
  const list = [];
  const srcSteps = exportSteps();
  for (let i = 0; i < srcSteps.length; i++) {
    const s = srcSteps[i];
    let image = null;
    if (snow.shots && s.image) {
      const src = await finalCanvas(srcSteps, i);
      const k = Math.min(1, maxW / src.width);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(src.width * k));
      c.height = Math.max(1, Math.round(src.height * k));
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const src64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      image = { src: src64, w: c.width, h: c.height };
    }
    list.push({ ...stepExtras(s), section: sectionOf(s), title: s.title, text: s.text, url: snow.url && s.includeUrl ? s.url : '', image, callout: calloutOf(s) });
  }
  return buildSnowHtml({
    theme: curTheme(), themeCtx: themeCtx(),
    title: exName(), includeTitle: snow.title,
    details: detailsFor(d, false, 'start', true), detailsEnd: detailsFor(d, false, 'end', true),
    ...secs(d), steps: list,
  });
}
const snowSave = async () => {
  snow = { shots: $('#snowShots').checked, title: $('#snowTitle').checked, url: $('#snowUrl').checked, width: $('#snowWidth').value };
  await db.setMeta('snow', snow);
};
for (const id of ['#snowShots', '#snowTitle', '#snowUrl', '#snowWidth']) $(id).addEventListener('change', async () => { await snowSave(); if (expTab === 'snow') snowPreviewSoon(); });
$('#snowCopy').addEventListener('click', async () => {
  await snowSave();
  const btn = $('#snowCopy');
  btn.disabled = true;
  $('#snowMsg').textContent = 'Building…';
  try {
    const frag = await snowHtml();
    const plain = new DOMParser().parseFromString(frag, 'text/html').body.innerText || '';
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([frag], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    })]);
    $('#snowMsg').textContent = `Copied (${Math.round(frag.length / 1024).toLocaleString()} KB). Paste into the knowledge article body.`;
  } catch (e) {
    $('#snowMsg').textContent = `Could not copy: ${e.message}. Use the .html download instead.`;
  } finally { btn.disabled = false; }
});
$('#snowFile').addEventListener('click', async () => {
  await snowSave();
  $('#snowMsg').textContent = 'Building…';
  try {
    const url = URL.createObjectURL(new Blob([snowFile(session.name, await snowHtml(), SNOW_FILE_CSS)], { type: 'text/html' }));
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}-servicenow.html` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('#snowMsg').textContent = 'Downloaded. Open it in a browser and copy from there, or paste its HTML source into the article\'s source view.';
  } catch (e) { $('#snowMsg').textContent = `Failed: ${e.message}`; }
});
$('#snowClose').addEventListener('click', () => $('#expDlg').close());

// ---------- video export ----------
let vid = { res: '720', captions: 'title', secs: 4, intro: true, notes: true, noteSpd: 'normal', audio: true, kind: 'video', gifW: '800' };
const isGif = () => $('#vidKind').value === 'gif';
function vidKindUi() {
  const gif = isGif();
  $('#vidKindSeg').querySelectorAll('button').forEach((b) => { const on = (b.dataset.k === 'gif') === gif; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $('#gifWRow').hidden = !gif; $('#vidResRow').hidden = gif; $('#vidAudioRow').hidden = gif;
  $('#vidIntroTxt').firstChild.textContent = gif ? 'A silent GIF: a title card, then each step\'s screenshot with a caption. Good for pasting where video won\'t play. ' : 'A slideshow video: a title card, then each step\'s screenshot with a caption, and your narration where you recorded it. ';
  $('#vidFmt').hidden = gif;
  if (!($('#vidGo').dataset.busy)) $('#vidGo').textContent = gif ? 'Create GIF' : 'Create video';
}
let vidAbort = null;

async function videoCanvas(list, i) {
  const s = list[i];
  if (!s.image) return null;
  const bmp = await loadBitmap(s.image);
  const c = renderStep(s, bmp, { marker: s.showMarker !== false, applyCrop: true, badge: session.numBadges ? i + 1 : 0 });
  bmp.close();
  return c;
}

function vidDuration() {
  const per = Math.max(1, Number($('#vidSecs').value) || 4);
  const useAudio = $('#vidAudio').checked && !isGif();
  let t = $('#vidIntro').checked ? 2.5 : 0;
  const own = $('#vidNotes').checked;
  for (const sl of vidSlides()) {
    if (own && needsNoteSlide(sl)) t += noteDur(sl.callout, $('#vidNoteSpd').value);
    t += useAudio && sl.audio ? Math.max(2, (sl.audioMs || 0) / 1000 + 0.6) : per;
  }
  return t;
}
function vidWarn() {
  $('#vidNoteSpdRow').hidden = !$('#vidNotes').checked;
  const own = $('#vidNotes').checked, limit = own ? OWN_SLIDE_LINES : STRIP_LINES, bad = [];
  for (const sl of vidSlides()) if (sl.callout && noteLineCount(sl.callout) > (own ? OWN_SLIDE_LINES : STRIP_LINES)) bad.push(sl.n);
  const w = $('#vidWarn');
  w.hidden = !bad.length;
  if (bad.length) w.textContent = `${bad.length === 1 ? '1 callout is' : `${bad.length} callouts are`} longer than the ${own ? 'slide can show' : 'video strip can show'} (${bad.length === 1 ? 'step' : 'steps'} ${bad.join(', ')}) and will be cut off with …${own ? ' Shorten it, or use the Document tab for the full text.' : ' Turn on "Callouts on their own slide" to show them in full.'}`;
}
function vidInfo() {
  vidWarn();
  const t = Math.round(vidDuration());
  if (isGif()) { const n = exportSteps().length + ($('#vidIntro').checked ? 1 : 0); $('#vidInfo').textContent = `${n} frame${n === 1 ? '' : 's'}, about ${Math.floor(t / 60)}:${pad(t % 60)} when played. No sound. It is built in a few seconds. File size depends on your screenshots, and a narrower width makes it smaller.`; return; }
  const n = exportSteps().filter((s) => s.audio).length;
  $('#vidInfo').textContent = `About ${Math.floor(t / 60)}:${pad(t % 60)} long. It is recorded in real time, so exporting takes about that long; keep this tab in front. ${n ? `${n} of ${steps.length} steps have narration.` : 'No narration recorded for this guide, so each step shows for the set time.'}`;
}

for (const id of ['vidSecs', 'vidIntro', 'vidNotes', 'vidNoteSpd', 'vidAudio']) $('#' + id).addEventListener('input', vidInfo);
$('#vidKindSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $('#vidKind').value = b.dataset.k; $('#vidKind').dispatchEvent(new Event('change', { bubbles: true }));
});
$('#vidKind').addEventListener('change', () => { vidKindUi(); if (expTab === 'vid') buildVidPreview(); });

$('#vidClose').addEventListener('click', () => { if (vidAbort) vidAbort.abort(); $('#expDlg').close(); });
// The video and GIF options are remembered as soon as they change, not only when a file is made
async function saveVid() {
  vid = { res: $('#vidRes').value, captions: $('#vidCap').value, secs: Math.max(1, Number($('#vidSecs').value) || 4), intro: $('#vidIntro').checked, notes: $('#vidNotes').checked, noteSpd: $('#vidNoteSpd').value, audio: $('#vidAudio').checked, kind: $('#vidKind').value, gifW: $('#gifW').value };
  await db.setMeta('vid', vid);
}
for (const id of ['vidRes', 'vidCap', 'vidSecs', 'vidIntro', 'vidNotes', 'vidNoteSpd', 'vidAudio', 'vidKind', 'gifW']) $('#' + id).addEventListener('change', () => { saveVid().catch(() => {}); });
$('#vidGo').addEventListener('click', async () => {
  if (vidAbort) { vidAbort.abort(); return; }
  await saveVid();
  const d = exDoc();
  const h720 = vid.res === '1080' ? 1080 : 720;
  vidAbort = new AbortController();
  $('#vidGo').textContent = 'Cancel'; $('#vidGo').dataset.busy = '1';
  $('#vidClose').disabled = true;
  $('#vidProg').hidden = false; $('#vidProg').value = 0;
  $('#vidMsg').textContent = 'Preparing…';
  try {
    const gif = vid.kind === 'gif';
    const res = await (gif ? exportGif : exportVideo)({
      width: gif ? Number(vid.gifW) || 800 : undefined,
      look: await videoLook(),
      title: session.name, subtitle: videoSubtitle(d),
      ...(gif ? {} : { width: Math.round(h720 * 16 / 9), height: h720 }), secondsPerStep: vid.secs, captions: vid.captions, intro: vid.intro, noteSlides: vid.notes !== false, noteSpeed: vid.noteSpd, withAudio: vid.audio,
      slides: exportSteps().map((s, i, all) => ({ n: i + 1, title: s.title, text: s.text, callout: calloutOf(s), audio: s.audio || null, getCanvas: () => videoCanvas(all, i) })),
      onProgress: (f, label) => { $('#vidProg').value = f; $('#vidMsg').textContent = `${gif ? 'Building' : 'Recording'} ${label}… ${Math.round(f * 100)}%${!gif && document.hidden ? ' (bring this tab to the front!)' : ''}`; },
      signal: vidAbort.signal,
    });
    const url = URL.createObjectURL(res.blob);
    const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}.${res.ext}` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
    $('#vidMsg').textContent = `Done: ${(res.blob.size / 1048576).toFixed(1)} MB ${res.ext.toUpperCase()} downloaded.`;
  } catch (e) {
    $('#vidMsg').textContent = e.message === 'cancelled' ? 'Cancelled.' : `${vid.kind === 'gif' ? 'GIF' : 'Video'} export failed: ${e.message}`;
  } finally {
    vidAbort = null;
    delete $('#vidGo').dataset.busy; vidKindUi();
    $('#vidClose').disabled = false;
    $('#vidProg').hidden = true;
  }
});

// ---------- Preview & export ----------
const expCache = new Map();
let expTab = 'doc', expToken = 0, expTimer = 0;
const expFrames = new Map();
let expPlan = [], expIdx = 0, expPlaying = false, expT = 0, expAudio = null, expTick = 0;
const fmtT = (sec) => `${Math.floor(sec / 60)}:${pad(Math.round(sec) % 60)}`;
function readExpOpts() {
  const doc = expTab === 'doc';
  return { shots: doc ? $('#eoShots').checked : true, links: doc ? $('#eoLinks').checked : true };
}
function vidSlides() {
  const all = exportSteps();
  return all.map((s, i) => ({ n: i + 1, title: s.title, text: s.text, callout: calloutOf(s), audio: s.audio || null, audioMs: s.audioMs || 0, getCanvas: () => videoCanvas(all, i) }));
}
// A fresh frame each time: re-assigning the same srcdoc to a frame that was hidden leaves it white
function setPreviewFrame(id, html) {
  const old = $('#' + id);
  const f = old.cloneNode(false);
  f.removeAttribute('srcdoc');
  f.srcdoc = inFrameLinks(html);
  old.replaceWith(f);
}
async function buildDocPreview() {
  showDocView();
  if (isPdfView()) return buildPdfPreview();
  clearPdfFrame();
  const my = ++expToken;
  $('#expDocBusy').hidden = false;
  try {
    expOver = readExpOpts();
    const html = await makeHtml({ maxW: 900, jpeg: true, cache: expCache });
    if (my !== expToken) return;
    setPreviewFrame('expDoc', html);
    const n = exportSteps().length; $('#expInfo').textContent = `${n} step${n === 1 ? '' : 's'}, about ${Math.max(1, Math.round(html.length / 1024)).toLocaleString()} KB as a web page.`;
  } catch (e) {
    if (my === expToken) setPreviewFrame('expDoc', `<p style="font:14px system-ui;padding:16px">Could not build the preview: ${String(e.message).replace(/[<&]/g, '')}</p>`);
  } finally {
    if (my === expToken) $('#expDocBusy').hidden = true;
  }
}
const docPreviewSoon = () => { clearTimeout(expTimer); expTimer = setTimeout(buildDocPreview, 250); };

// Video preview: the same frames the export draws, shown as a slideshow
function planVideo() {
  const per = Math.max(1, Number($('#vidSecs').value) || 4);
  const useAudio = $('#vidAudio').checked && !isGif();
  const plan = [];
  let t = 0;
  if ($('#vidIntro').checked) { plan.push({ kind: 'intro', title: 'Title card', start: t, dur: 2.5 }); t += 2.5; }
  const slides = vidSlides();
  slides.forEach((sl, i) => {
    const dur = useAudio && sl.audio ? Math.max(2, (sl.audioMs || 0) / 1000 + 0.6) : per;
    const own = $('#vidNotes').checked && needsNoteSlide(sl);
    if (own) { const nd = noteDur(sl.callout, $('#vidNoteSpd').value); plan.push({ kind: 'note', slide: sl, title: `${sl.callout.label} for step ${sl.n}`, n: sl.n, start: t, dur: nd }); t += nd; }
    plan.push({ kind: 'step', slide: own ? { ...sl, noteOwn: true } : sl, title: sl.title || `Step ${sl.n}`, n: sl.n, start: t, dur });
    t += dur;
  });
  plan.total = t;
  return plan;
}
async function frameFor(i) {
  const it = expPlan[i];
  const mode = $('#vidCap').value;
  const key = `${i}|${mode}|${curTheme().id}|${session.numBadges ? 1 : 0}|${it.kind}|${it.slide && it.slide.noteOwn ? 1 : 0}`;
  if (expFrames.has(key)) return expFrames.get(key);
  const d = exDoc();
  const c = it.kind === 'intro'
    ? introFrame(640, 360, session.name, videoSubtitle(d), await videoLook())
    : it.kind === 'note' ? noteFrame(640, 360, it.slide)
    : await stepFrame(640, 360, it.slide, mode);
  expFrames.set(key, c);
  return c;
}
async function showFrame(i) {
  if (!expPlan.length) {
    const g = $('#expCanvas').getContext('2d'); g.fillStyle = '#14171c'; g.fillRect(0, 0, 640, 360);
    return;
  }
  expIdx = Math.max(0, Math.min(expPlan.length - 1, i));
  const c = await frameFor(expIdx);
  $('#expCanvas').getContext('2d').drawImage(c, 0, 0, 640, 360);
  for (const li of $('#expSteps').children) li.classList.toggle('a', Number(li.dataset.i) === expIdx);
  const it = expPlan[expIdx];
  expT = it.start;
  updateClock(0);
}
function updateClock(into) {
  const now = (expPlan[expIdx] ? expPlan[expIdx].start : 0) + into;
  $('#expBar i').style.width = `${expPlan.total ? Math.min(100, (now / expPlan.total) * 100) : 0}%`;
  $('#expTime').textContent = `${fmtT(now)} / ${fmtT(expPlan.total || 0)}`;
}
function stopPlay() {
  expPlaying = false;
  clearInterval(expTick);
  if (expAudio) { expAudio.pause(); expAudio = null; }
  $('#expPlay').textContent = '▶';
  $('#expPlay').setAttribute('aria-label', 'Play the preview');
}
async function playFrom(i) {
  stopPlay();
  if (i >= expPlan.length) i = 0;
  expPlaying = true;
  $('#expPlay').textContent = '❚❚';
  $('#expPlay').setAttribute('aria-label', 'Pause the preview');
  await showFrame(i);
  if (!expPlaying) return;
  const it = expPlan[expIdx];
  if ($('#vidAudio').checked && !isGif() && it.kind === 'step' && it.slide.audio) {
    try { const url = URL.createObjectURL(it.slide.audio); expAudio = new Audio(url); expAudio.onended = () => URL.revokeObjectURL(url); expAudio.play().catch(() => {}); } catch (e) { /* no audio */ }
  }
  const t0 = performance.now();
  clearInterval(expTick);
  expTick = setInterval(() => {
    const el = (performance.now() - t0) / 1000;
    if (el >= it.dur) {
      clearInterval(expTick);
      if (expIdx + 1 < expPlan.length) playFrom(expIdx + 1); else stopPlay();
    } else updateClock(el);
  }, 100);
}
async function buildVidPreview() {
  stopPlay();
  expFrames.clear();
  expPlan = planVideo();
  const ol = $('#expSteps');
  ol.replaceChildren(...expPlan.map((it, i) => h('li', { 'data-i': i, onclick: () => { stopPlay(); showFrame(i); } },
    h('span', {}, it.kind === 'intro' ? 'Title card' : it.kind === 'note' ? `${it.n}. ${it.title}` : `${it.n}. ${it.title}`), h('span', { class: 't' }, fmtT(it.start)))));
  vidInfo();
  await showFrame(0);
}

async function openExport(tab) {
  if (!session) return;
  flushDirty();
  expCache.clear();
  $('#eoBadges').checked = !!session.numBadges;
  $('#expViewRow').hidden = !pdfViewOk;
  { const pref = await db.getMeta('pdfview'); $('#expPdfView').checked = pdfViewOk && pref !== false; $('#expViewHint').hidden = !$('#expPdfView').checked; } // Print layout is the default; the last choice is remembered
  syncSegs();
  fillMaxSel();
  sizeReset();
  $('#expMsg').textContent = '';
  const fmt = pickVideoMime();
  $('#vidFmt').textContent = !fmt ? 'This browser cannot record video.' : fmt.startsWith('video/mp4') ? '' : 'This browser saves WebM (MP4 isn\'t available).';
  $('#vidRes').value = vid.res; $('#vidCap').value = vid.captions; $('#vidSecs').value = vid.secs;
  $('#vidIntro').checked = vid.intro; $('#vidNotes').checked = vid.notes !== false; $('#vidNoteSpd').value = vid.noteSpd || 'normal';
  $('#vidKind').value = vid.kind === 'gif' ? 'gif' : 'video'; $('#gifW').value = String(vid.gifW || '800'); vidKindUi();
  const anyAudio = exportSteps().some((s) => s.audio);
  $('#vidAudio').checked = vid.audio && anyAudio; $('#vidAudio').disabled = !anyAudio; $('#vidAudioHint').textContent = anyAudio ? 'Play what you said while recording.' : 'No narration was recorded for this guide.';
  $('#vidGo').disabled = (!fmt && !isGif()) || !exportSteps().length;
  $('#vidProg').hidden = true; $('#vidMsg').textContent = '';
  snow = { ...snow, ...((await db.getMeta('snow')) || {}) };
  $('#snowShots').checked = snow.shots !== false;
  $('#snowTitle').checked = !!snow.title;
  $('#snowUrl').checked = !!snow.url;
  $('#snowWidth').value = String(snow.width === 0 || snow.width === '0' ? 0 : (snow.width || 1200));
  $('#snowMsg').textContent = '';
  cop = { ...cop, ...((await db.getMeta('cop')) || {}) };
  $('#copPrompt').value = cop.prompt || COP_DEFAULT;
  $('#copNarr').checked = cop.narr !== false;
  $('#copMsg').textContent = '';
  syncSegs();
  fillThemeSelects();
  if (!$('#expDlg').open) $('#expDlg').showModal();
  setExpTab(tab || 'doc');
}
const EXP_TABS = { doc: ['expDocOpts', 'expDocPane', 'expDocFoot'], vid: ['expVidOpts', 'expVidPane', 'expVidFoot'], snow: ['expSnowOpts', 'expSnowPane', 'expSnowFoot'], cop: ['expCopOpts', 'expCopPane', 'expCopFoot'] };
// Preview only: readable type for the pasted HTML. The copied or downloaded HTML carries none of this, so it takes on ServiceNow's or Loop's own styling.
const SNOW_FILE_CSS = 'body{max-width:900px;margin:0 auto;padding:32px 28px 64px;color:#1d2433;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}h1{margin:0 0 10px;font-size:28px}h2{margin:28px 0 8px;font-size:21px}h3{margin:26px 0 8px;font-size:18px}h4{margin:18px 0 6px;font-size:15px}p{margin:8px 0}img{max-width:100%;height:auto}';
const SNOW_PREVIEW_CSS = 'body{margin:0;padding:28px;color:#1d2433;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}h2{margin:28px 0 8px;font-size:21px}h3{margin:26px 0 8px;font-size:18px}h4{margin:18px 0 6px;font-size:15px}p{margin:8px 0}img{max-width:100%;height:auto}';
async function buildSnowPreview() {
  const my = ++expToken;
  $('#expSnowBusy').hidden = false;
  try {
    expOver = readExpOpts();
    const frag = await snowHtml();
    if (my !== expToken) return;
    setPreviewFrame('expSnow', snowFile(session.name, frag, SNOW_PREVIEW_CSS));
    const n = exportSteps().length;
    $('#snowInfo').textContent = `${n} step${n === 1 ? '' : 's'}, about ${Math.max(1, Math.round(frag.length / 1024)).toLocaleString()} KB to paste.`;
  } catch (e) {
    if (my === expToken) $('#snowInfo').textContent = `Could not build the preview: ${e.message}`;
  } finally {
    if (my === expToken) $('#expSnowBusy').hidden = true;
  }
}
const snowPreviewSoon = () => { clearTimeout(expTimer); expTimer = setTimeout(buildSnowPreview, 400); };
function copRefresh() { $('#expCop').textContent = copilotText(); copInfo(); }
let lastText = 'snow';
function setExpTab(t) {
  expTab = t;
  if (t === 'snow' || t === 'cop') lastText = t;
  $('#expTextSel').hidden = !(t === 'snow' || t === 'cop');
  for (const b of $('#expTextFmt').querySelectorAll('button')) { const on = b.dataset.k === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  for (const b of $('#expTabs').querySelectorAll('button')) { const on = b.dataset.t === t || (b.dataset.t === 'text' && (t === 'snow' || t === 'cop')); b.classList.toggle('a', on); b.setAttribute('aria-selected', String(on)); }
  for (const [k, ids] of Object.entries(EXP_TABS)) for (const id of ids) $('#' + id).hidden = k !== t;
  wmFill(); $('#expWmRow').hidden = t !== 'doc';
  $('#gtSel').disabled = t === 'cop'; $('#expStyleBtn').disabled = t === 'cop'; $('#expTheme').classList.toggle('na', t === 'cop');
  $('#expStyleBtn').title = $('#gtSel').title = { doc: 'Applies to the web page, PDF and Word', vid: 'Title card colour and logo only', snow: 'Heading colour only', cop: 'Not used for Copilot text' }[t];
  $('#expThemeNote').textContent = { doc: 'Applies to the web page, PDF and Word', vid: 'Title card colour and logo only', snow: 'Heading colour only', cop: 'Not used for Copilot text' }[t];
  stopPlay();
  expToken++;
  expOver = readExpOpts();
  if (t === 'doc') buildDocPreview(); else if (t === 'vid') buildVidPreview(); else if (t === 'snow') buildSnowPreview(); else copRefresh();
}
$('#expBtn').addEventListener('click', () => { $('#exportMenu').hidden = true; openExport('doc'); });
$('#expTabs').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button[data-t]');
  if (!b || vidAbort) return;
  const to = b.dataset.t === 'text' ? lastText : b.dataset.t;
  if (to !== expTab) setExpTab(to);
});
$('#expTextFmt').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button[data-k]');
  if (b && !vidAbort && b.dataset.k !== expTab) setExpTab(b.dataset.k);
});
for (const id of ['eoShots', 'eoLinks']) $('#' + id).addEventListener('change', () => { expOver = readExpOpts(); sizeReset(); docPreviewSoon(); });
$('#eoBadges').addEventListener('change', (e) => { $('#numBadges').checked = e.target.checked; $('#numBadges').dispatchEvent(new Event('change')); expCache.clear(); sizeReset(); docPreviewSoon(); });
for (const id of ['vidCap', 'vidSecs', 'vidIntro', 'vidNotes', 'vidNoteSpd', 'vidAudio']) $('#' + id).addEventListener('change', () => { if (expTab === 'vid') buildVidPreview(); });
// ---------- Document tab: copy, save to folder, PDF pages, image size, file sizes ----------
const pdfViewOk = !!navigator.pdfViewerEnabled && !/Firefox\//.test(navigator.userAgent); // the built-in PDF viewer, tested in Chrome and Edge
let pdfUrl = null;
const isPdfView = () => pdfViewOk && $('#expPdfView').checked;
function clearPdfFrame() {
  const f = $('#expPdfFrame');
  f.removeAttribute('src');
  if (pdfUrl) { URL.revokeObjectURL(pdfUrl); pdfUrl = null; }
}
function showDocView() {
  const pdf = isPdfView();
  $('#expDoc').hidden = pdf;
  $('#expPdfFrame').hidden = !pdf;
  $('#expDocBusy').textContent = pdf ? 'Building the PDF…' : 'Building the preview…';
}
async function buildPdfPreview() {
  const my = ++expToken;
  $('#expDocBusy').hidden = false;
  try {
    expOver = readExpOpts();
    const blob = await makePdfBlob();
    if (my !== expToken) return;
    clearPdfFrame();
    pdfUrl = URL.createObjectURL(blob);
    $('#expPdfFrame').src = `${pdfUrl}#toolbar=0&navpanes=0&view=FitH`;
  } catch (e) {
    if (my === expToken) $('#expDocBusy').textContent = `Could not build the PDF: ${e.message}`;
    return;
  } finally {
    if (my === expToken && $('#expDocBusy').textContent.startsWith('Building')) $('#expDocBusy').hidden = true;
  }
}
$('#expPdfView').addEventListener('change', () => { $('#expViewHint').hidden = !$('#expPdfView').checked; db.setMeta('pdfview', $('#expPdfView').checked); showDocView(); docPreviewSoon(); });

function fillMaxSel() {
  const sel = $('#eoMax');
  sel.querySelectorAll('[data-extra]').forEach((o) => o.remove());
  const v = Number(exp.maxWidth) || 0;
  if (![...sel.options].some((o) => Number(o.value) === v)) sel.append(h('option', { value: String(v), 'data-extra': '1' }, `Up to ${v} px wide`));
  sel.value = String(v);
}
$('#eoMax').addEventListener('change', async (e) => {
  exp.maxWidth = Number(e.target.value) || 0;
  $('#expMax').value = exp.maxWidth || '';
  await db.setMeta('exp', exp);
  expCache.clear();
  sizeReset();
  docPreviewSoon();
});

const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
let sizeToken = 0;
function sizeReset() {
  sizeToken++;
  $('#sizeList').hidden = true;
  $('#sizeList').textContent = '';
  $('#sizeBtn').disabled = false;
  $('#sizeBtn').textContent = 'Check';
}
$('#sizeBtn').addEventListener('click', async () => {
  if (!session) return;
  flushDirty();
  const my = ++sizeToken;
  const ul = $('#sizeList');
  ul.hidden = false;
  ul.textContent = '';
  $('#sizeBtn').disabled = true;
  $('#sizeBtn').textContent = 'Working it out…';
  expOver = readExpOpts();
  const add = (name, n, note) => { if (my === sizeToken) ul.append(h('li', {}, h('span', {}, name), h('b', {}, fmtSize(n)), note ? h('small', {}, note) : null)); };
  try {
    add('Web page', new Blob([await makeHtml()]).size);
    add('PDF', (await makePdfBlob()).size);
    const word = (await buildDocxBlob(DOCX_Q.full)).size;
    add('Word', word, word > 5 * 1048576 ? "Over Confluence's 5 MB import limit. The Word download has smaller options." : '');
    const f = await buildFiles();
    add('Markdown + images', f.images.reduce((a, i) => a + i.data.length, 0) + new TextEncoder().encode(f.md).length);
  } catch (e) {
    if (my === sizeToken) ul.append(h('li', {}, `Could not work it out: ${e.message}`));
  }
  if (my === sizeToken) { $('#sizeBtn').disabled = false; $('#sizeBtn').textContent = 'Check again'; }
});

$('#expSave').addEventListener('click', () => saveToFolder());
$('#expCopyMd').addEventListener('click', async () => {
  if (!session) return;
  flushDirty();
  expOver = readExpOpts();
  try {
    await navigator.clipboard.writeText(buildMarkdown(session, exportSteps()));
    setStatus('Markdown copied (text only). To keep the screenshots, use Save to folder, Markdown + images (.zip), or Copy > Formatted, with screenshots.');
  } catch (e) { setStatus(`Could not copy: ${e.message}`); }
});
$('#expCopyFlow').addEventListener('click', async () => {
  if (!session) return;
  flushDirty();
  expOver = readExpOpts();
  try {
    await navigator.clipboard.writeText('```mermaid\n' + buildMermaid() + '```\n');
    setStatus('Flow diagram copied as a Mermaid code block. Paste it into Obsidian, GitHub, Confluence (Mermaid macro) or Loop.');
  } catch (e) { setStatus(`Could not copy: ${e.message}`); }
});
$('#expFlow').addEventListener('click', () => {
  if (!session) return;
  flushDirty();
  expOver = readExpOpts();
  const url = URL.createObjectURL(new Blob([buildMermaid()], { type: 'text/plain' }));
  const a = h('a', { href: url, download: `${slug(session.name) || 'guide'}.mmd` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  setStatus('Flow diagram saved (.mmd). Mermaid Live Editor, Obsidian and GitHub can open it.');
});
$('#expCopyRich').addEventListener('click', async () => {
  if (!session) return;
  flushDirty();
  expOver = readExpOpts();
  setStatus('Copying with screenshots… long guides take a little while.');
  try {
    const html = makeHtml({ maxW: 1200, jpeg: true }).then((s) => new Blob([s], { type: 'text/html' })); // a promise, so the click still counts while it builds
    const text = new Blob([buildMarkdown(session, exportSteps())], { type: 'text/plain' });
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': text })]);
    setStatus('Copied with screenshots. Paste it into Word, Confluence or Loop.');
  } catch (e) { setStatus(`Could not copy: ${e.message}`); }
});
$('#expPlay').addEventListener('click', () => { if (expPlaying) stopPlay(); else playFrom(expIdx >= expPlan.length - 1 ? 0 : expIdx); });
$('#expBar').addEventListener('click', (e) => {
  if (!expPlan.length) return;
  const r = e.currentTarget.getBoundingClientRect();
  const t = ((e.clientX - r.left) / r.width) * expPlan.total;
  const i = Math.max(0, expPlan.findIndex((it) => t < it.start + it.dur));
  stopPlay();
  showFrame(i < 0 ? expPlan.length - 1 : i);
});
$('#expHtml').addEventListener('click', () => exportHtml());
$('#expWalk').addEventListener('click', () => exportHtml('walk', '#expWalk'));
$('#expRun').addEventListener('click', () => exportHtml('run', '#expRun'));
$('#expPdf').addEventListener('click', exportPdf);
$('#expDocx').addEventListener('click', exportDocx);
$('#expZip').addEventListener('click', exportZip);
$('#expClose').addEventListener('click', () => $('#expDlg').close());
$('#expX').addEventListener('click', () => { if (!vidAbort) $('#expDlg').close(); });
$('#expDlg').addEventListener('cancel', (e) => { if (vidAbort) e.preventDefault(); });
$('#expDlg').addEventListener('close', () => { stopPlay(); $('#expSnow').srcdoc = ''; $('#expCop').textContent = ''; expOver = null; expToken++; sizeToken++; expCache.clear(); expFrames.clear(); $('#expDoc').srcdoc = ''; clearPdfFrame(); });
// Messages that normally appear in the header are hidden behind the dialog, so show them here too
new MutationObserver(() => { if ($('#expDlg').open) $('#expMsg').textContent = $('#status').textContent; }).observe($('#status'), { childList: true, characterData: true, subtree: true });


// ---------- Library ----------
const lib = { folder: null, folders: [], rows: [], view: 'table', sort: { k: 'name', dir: 1 }, sel: new Set(), loading: false, thumbs: [] };
try { const v = JSON.parse(localStorage.getItem('rrLib') || '{}'); if (v.view) lib.view = v.view; if (v.sort) lib.sort = v.sort; } catch (e) { /* storage unavailable */ }
const libSave = () => { try { localStorage.setItem('rrLib', JSON.stringify({ view: lib.view, sort: lib.sort })); } catch (e) { /* storage unavailable */ } };
async function libLoad() {
  lib.loading = true;
  for (const u of lib.thumbs) URL.revokeObjectURL(u);
  lib.thumbs = [];
  const rows = [];
  for (const x of recLive()) {
    const st = (await db.listSteps(x.id)).map(normalise);
    const vis = st.filter((s) => !s.hidden);
    const d = x.doc || {};
    const img = vis.find((s) => s.image);
    let thumb = '';
    if (img) { thumb = URL.createObjectURL(img.image); lib.thumbs.push(thumb); }
    rows.push({ id: x.id, rec: x, name: x.name, system: oneLine(d.system), owner: oneLine(d.owner), tags: tagList(d.tags), steps: vis.length,
      folder: x.folder || '', mins: vis.reduce((n, s) => n + minsOf(s), 0), reviewed: d.reviewed || '', rs: reviewStatus(d), created: x.created || 0, starred: !!x.starred, thumb,
      text: [x.name, x.folder, d.system, d.owner, d.tags, d.description, ...vis.map((s) => `${s.title} ${s.text}`)].join(' ').toLowerCase() });
  }
  lib.rows = rows;
  lib.folders = (await db.getMeta('folders')) || [];
  lib.loading = false;
}
const libVal = (r, k) => (k === 'name' ? r.name.toLowerCase() : k === 'folder' ? r.folder.toLowerCase() : k === 'system' ? r.system.toLowerCase() : k === 'owner' ? r.owner.toLowerCase() : k === 'steps' ? r.steps : k === 'mins' ? r.mins
  : k === 'review' ? (r.rs.state === 'off' ? '~' : r.rs.due || '') : k === 'created' ? r.created : '');
function libFiltered() {
  const q = $('#libQ').value.trim().toLowerCase(), sys = $('#libSys').value, ow = $('#libOwner').value, tg = $('#libTag').value, stt = $('#libStatus').value;
  const out = lib.rows.filter((r) => (lib.folder === null || (lib.folder === '' ? !r.folder : r.folder === lib.folder || r.folder.startsWith(`${lib.folder}/`))) && (!q || q.split(/\s+/).every((w) => r.text.includes(w))) && (!sys || r.system === sys) && (!ow || r.owner === ow) && (!tg || r.tags.includes(tg))
    && (!stt || (stt === 'starred' ? r.starred : stt === 'due' ? r.rs.state === 'due' : stt === 'never' ? r.rs.state === 'never' : r.rs.state === 'ok')));
  const { k, dir } = lib.sort;
  out.sort((a, b) => { const x = libVal(a, k), y = libVal(b, k); return (x < y ? -1 : x > y ? 1 : 0) * dir || a.name.localeCompare(b.name); });
  return out;
}
const libAllFolders = () => [...new Set([...lib.folders, ...lib.rows.map((r) => r.folder).filter(Boolean)].flatMap((f) => f.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))].sort((a, b) => a.localeCompare(b));
const cleanFolder = (v) => String(v || '').split('/').map((p) => p.trim()).filter(Boolean).join('/');
async function libSaveFolders(list) { lib.folders = [...new Set(list)]; folderMeta = lib.folders; await db.setMeta('folders', lib.folders); }
function libRail() {
  const all = libAllFolders(), count = (f) => lib.rows.filter((r) => r.folder === f || r.folder.startsWith(`${f}/`)).length;
  const item = (label, f, n, depth, extra) => {
    const el = h('div', { class: `lib-fo${lib.folder === f ? ' on' : ''}`, style: `padding-left:${10 + depth * 14}px`, tabindex: '0', role: 'button', draggable: f ? 'true' : 'false', ondragstart: (e) => { if (f) { lib.dragFolder = f; e.dataTransfer.setData('text/plain', f); } }, ondragend: () => { lib.dragFolder = null; },
      onclick: () => { lib.folder = f; libRender(); }, onkeydown: (e) => { if (e.key === 'Enter') { lib.folder = f; libRender(); } },
      ondragover: (e) => { if (f !== null || lib.dragFolder) { e.preventDefault(); el.classList.add('drop'); } }, ondragleave: () => el.classList.remove('drop'),
      ondrop: async (e) => { e.preventDefault(); el.classList.remove('drop');
        if (lib.dragFolder) { const df = lib.dragFolder; lib.dragFolder = null; await libMoveFolder(df, f || ''); return; }
        if (f === null) return; await libMove(lib.drag && !lib.sel.has(lib.drag) ? lib.rows.filter((r) => r.id === lib.drag) : libSel(), f); } },
      h('span', { class: 'lf-n' }, label), h('span', { class: 'hint' }, String(n)));
    return el;
  };
  $('#libRail').replaceChildren(item('All guides', null, lib.rows.length, 0), item('No folder', '', lib.rows.filter((r) => !r.folder).length, 0),
    ...all.map((f) => item(f.split('/').pop(), f, count(f), f.split('/').length - 1)));
  const on = lib.folder;
  $('#libFoRen').hidden = $('#libFoDel').hidden = $('#libFoSub').hidden = !on;
}
async function libMoveFolder(old, parent) {
  const name = old.split('/').pop(), n = parent ? `${parent}/${name}` : name;
  if (n === old) return;
  if (parent === old || parent.startsWith(`${old}/`)) { setStatus('A folder cannot go inside itself.'); return; }
  if (libAllFolders().includes(n)) { setStatus(`There is already a folder called ${n}.`); return; }
  const re = (p) => (p === old ? n : p.startsWith(`${old}/`) ? n + p.slice(old.length) : p);
  for (const r of lib.rows) if (r.folder === old || r.folder.startsWith(`${old}/`)) { r.rec.folder = re(r.folder); await db.putSession(r.rec); }
  await libSaveFolders(libAllFolders().map(re)); if (lib.folder === old || (lib.folder || '').startsWith(`${old}/`)) lib.folder = re(lib.folder);
  await libReload();
}
async function libMove(list, f) {
  if (!list.length) return;
  for (const r of list) { r.rec.folder = f; await db.putSession(r.rec); }
  setStatus(`Moved ${list.length} guide${list.length === 1 ? '' : 's'} to ${f || 'No folder'}.`);
  await libReload();
}
function libFillFilters() {
  const fill = (id, label, vals) => { const el = $(id), keep = el.value; el.replaceChildren(h('option', { value: '' }, label), ...[...new Set(vals.filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((v) => h('option', { value: v }, v))); el.value = [...el.options].some((o) => o.value === keep) ? keep : ''; };
  fill('#libSys', 'Any system', lib.rows.map((r) => r.system));
  fill('#libOwner', 'Any owner', lib.rows.map((r) => r.owner));
  fill('#libTag', 'Any tag', lib.rows.flatMap((r) => r.tags));
}
const revPill = (r) => (r.rs.state === 'off' ? h('span', { class: 'hint' }, r.reviewed || '–') : h('span', { class: `chip ${r.rs.state === 'ok' ? '' : 'dec'}` }, r.rs.state === 'ok' ? `OK until ${r.rs.due}` : r.rs.state === 'due' ? `Due ${r.rs.due}` : 'Not reviewed'));
function libRender() {
  const rows = libFiltered();
  const body = $('#libBody');
  libRail();
  $('#libCount').textContent = `${rows.length} of ${lib.rows.length} guides`;
  for (const id of [...lib.sel]) if (!lib.rows.some((r) => r.id === id)) lib.sel.delete(id);
  const open = (r) => { $('#libDlg').close(); if (!session || session.id !== r.id) loadSession(r.id); };
  const tick = (r) => h('input', { type: 'checkbox', checked: lib.sel.has(r.id), 'aria-label': `Select ${r.name}`, onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? lib.sel.add(r.id) : lib.sel.delete(r.id); libBulkUi(); } });
  const star = (r) => { const b = h('button', { type: 'button', class: `rstar${r.starred ? ' on' : ''}`, title: 'Star', 'aria-label': 'Star', onclick: async (e) => { e.stopPropagation(); await toggleStar(r.rec); r.starred = !!r.rec.starred; libRender(); } }); setSvg(b, STAR); return b; };
  if (!rows.length) { body.replaceChildren(h('p', { class: 'hint lib-empty' }, lib.loading ? 'Loading…' : lib.rows.length ? 'No guides match these filters.' : 'No guides yet. Click the Runbook Recorder icon in your browser toolbar and press Start recording, or import a .runbook file.')); libBulkUi(); return; }
  if (lib.view === 'cards') {
    body.replaceChildren(h('div', { class: 'lib-cards' }, ...rows.map((r) => h('div', { class: 'lib-card', tabindex: '0', draggable: 'true', ondragstart: (e) => { lib.drag = r.id; e.dataTransfer.setData('text/plain', r.name); }, ondragend: () => { lib.drag = null; }, onclick: () => open(r), onkeydown: (e) => { if (e.key === 'Enter') open(r); } },
      h('div', { class: 'lc-img' }, r.thumb ? h('img', { src: r.thumb, alt: '' }) : h('span', { class: 'hint' }, 'No screenshot'), h('span', { class: 'lc-tick' }, tick(r))),
      h('div', { class: 'lc-body' }, h('div', { class: 'lc-title' }, r.name, star(r)),
        h('div', { class: 'lc-meta' }, [r.system, r.owner].filter(Boolean).join(' · ') || 'No system or owner'),
        h('div', { class: 'lc-chips' }, h('span', { class: 'chip' }, `${r.steps} steps`), r.mins ? h('span', { class: 'chip' }, fmtMins(r.mins)) : null, ...r.tags.slice(0, 3).map((t) => h('span', { class: 'chip' }, t)), r.rs.state === 'due' || r.rs.state === 'never' ? revPill(r) : null))))));
  } else {
    const th = (k, label) => h('th', { class: `sortable${lib.sort.k === k ? ' on' : ''}`, 'aria-sort': lib.sort.k === k ? (lib.sort.dir > 0 ? 'ascending' : 'descending') : 'none', onclick: () => { lib.sort = { k, dir: lib.sort.k === k ? -lib.sort.dir : 1 }; libSave(); libRender(); } }, label + (lib.sort.k === k ? (lib.sort.dir > 0 ? ' ▲' : ' ▼') : ''));
    const showTime = rows.some((r) => r.mins);
    const hasF = rows.some((r) => r.folder), hasS = rows.some((r) => r.system), hasO = rows.some((r) => r.owner), hasT = rows.some((r) => r.tags.length);
    const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: rows.length && rows.every((r) => lib.sel.has(r.id)), onchange: (e) => { for (const r of rows) e.target.checked ? lib.sel.add(r.id) : lib.sel.delete(r.id); libRender(); } });
    body.replaceChildren(h('table', { class: 'lib-table' },
      h('thead', {}, h('tr', {}, h('th', {}, all), h('th', {}, h('span', { class: 'sr-only' }, 'Preview')), th('name', 'Title'), hasF ? th('folder', 'Folder') : null, hasS ? th('system', 'System') : null, hasO ? th('owner', 'Owner') : null, hasT ? h('th', {}, 'Tags') : null, th('steps', 'Steps'), showTime ? th('mins', 'Time') : null, th('review', 'Review'), th('created', 'Created'))),
      h('tbody', {}, ...rows.map((r) => h('tr', { tabindex: '0', draggable: 'true', ondragstart: (e) => { lib.drag = r.id; e.dataTransfer.setData('text/plain', r.name); }, ondragend: () => { lib.drag = null; }, onclick: () => open(r), onkeydown: (e) => { if (e.key === 'Enter') open(r); } },
        h('td', {}, tick(r)), h('td', {}, star(r)), h('td', { class: 'lt-name' }, h('div', { class: 'lt-cell' }, r.thumb ? h('img', { class: 'lt-thumb', src: r.thumb, alt: '' }) : null, h('span', {}, r.name))), hasF ? h('td', { class: 'hint' }, r.folder) : null, hasS ? h('td', {}, r.system) : null, hasO ? h('td', {}, r.owner) : null,
        hasT ? h('td', {}, ...r.tags.slice(0, 4).map((t) => h('span', { class: 'chip' }, t))) : null, h('td', {}, String(r.steps)), showTime ? h('td', {}, r.mins ? fmtMins(r.mins) : '') : null, h('td', {}, revPill(r)),
        h('td', { class: 'hint' }, r.created ? new Date(r.created).toLocaleDateString('en-CA') : ''))))));
  }
  libBulkUi();
}
function libBulkUi() {
  const n = lib.sel.size;
  $('#libBulk').hidden = !n;
  $('#libSelN').textContent = `${n} selected`;
  if (!n) $('#libExp').hidden = true;
  const fv = $('#libField').value;
  $('#libVal').hidden = fv === 'theme' || fv === 'folder';
  $('#libThemeVal').hidden = fv !== 'theme';
  $('#libFolderVal').hidden = fv !== 'folder';
  if (fv === 'folder') $('#libFolderVal').replaceChildren(h('option', { value: '' }, 'No folder'), ...libAllFolders().map((f) => h('option', { value: f }, f)), h('option', { value: '\u0000new' }, 'New folder…'));
}
async function libNewFolder(base) {
  const n = cleanFolder(window.prompt(base ? `New folder inside "${base}"` : 'New folder name', '').replace(/\//g, ' ')); if (!n) return;
  if (libAllFolders().includes(base ? `${base}/${n}` : n)) { setStatus('That folder already exists.'); return; }
  await libSaveFolders([...lib.folders, base ? `${base}/${n}` : n]); lib.folder = base ? `${base}/${n}` : n; libRail(); libRender();
}
$('#libFoNew').addEventListener('click', () => libNewFolder(''));
$('#libFoSub').addEventListener('click', () => libNewFolder(lib.folder));
$('#libFoRen').addEventListener('click', async () => {
  const old = lib.folder; if (!old) return;
  const leaf = cleanFolder((window.prompt('Rename folder', old.split('/').pop()) || '').replace(/\//g, ' ')); if (!leaf) return;
  const n = old.includes('/') ? `${old.slice(0, old.lastIndexOf('/'))}/${leaf}` : leaf; if (n === old) return;
  const re = (p) => (p === old ? n : p.startsWith(`${old}/`) ? n + p.slice(old.length) : p);
  for (const r of lib.rows) if (r.folder === old || r.folder.startsWith(`${old}/`)) { r.rec.folder = re(r.folder); await db.putSession(r.rec); }
  await libSaveFolders(libAllFolders().map(re)); lib.folder = n; await libReload();
});
$('#libFoDel').addEventListener('click', async () => {
  const f = lib.folder; if (!f) return;
  if (!window.confirm(`Delete the folder "${f}"? Guides inside it (and its sub-folders) are moved out of folders; nothing is deleted.`)) return;
  for (const r of lib.rows) if (r.folder === f || r.folder.startsWith(`${f}/`)) { r.rec.folder = ''; await db.putSession(r.rec); }
  await libSaveFolders(libAllFolders().filter((p) => p !== f && !p.startsWith(`${f}/`))); lib.folder = null; await libReload();
});
async function libOpen() {
  if (!session && !recLive().length) { setStatus('No guides yet.'); }
  flushDirty();
  $('#libView').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.k === lib.view));
  $('#libThemeVal').replaceChildren(...allThemes().map((t) => h('option', { value: t.id }, t.name)));
  $('#libDlg').showModal();
  lib.rows = []; libRender();
  await libLoad();
  libViews = (await db.getMeta('libViews')) || [];
  libFillViews();
  libFillFilters();
  libRender();
}
$('#libBtn').addEventListener('click', libOpen);
$('#libX').addEventListener('click', () => $('#libDlg').close());
$('#libDlg').addEventListener('close', () => { for (const u of lib.thumbs) URL.revokeObjectURL(u); lib.thumbs = []; lib.rows = []; });
for (const id of ['#libQ', '#libSys', '#libOwner', '#libTag', '#libStatus']) $(id).addEventListener('input', libRender);
$('#libClear').addEventListener('click', () => { $('#libQ').value = ''; for (const id of ['#libSys', '#libOwner', '#libTag', '#libStatus']) $(id).value = ''; libRender(); });
$('#libView').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; lib.view = b.dataset.k; libSave(); $('#libView').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); libRender(); });
$('#libField').addEventListener('change', () => { libBulkUi(); const f = $('#libField').value; $('#libVal').placeholder = f === 'reviewEvery' ? '3, 6, 12 or 24' : f === 'reviewed' ? 'yyyy-mm-dd' : f === 'addtag' ? 'Tag to add' : 'Value'; });
const libSel = () => lib.rows.filter((r) => lib.sel.has(r.id));
async function libReload() { await libLoad(); libFillFilters(); libRender(); renderRecs(); }
async function libStarAll(on) { for (const r of libSel()) { r.rec.starred = on; await db.putSession(r.rec); } await libReload(); }
$('#libStar').addEventListener('click', () => libStarAll(true));
$('#libUnstar').addEventListener('click', () => libStarAll(false));
$('#libApply').addEventListener('click', async () => {
  const f = $('#libField').value;
  if (f === 'folder') {
    let t = $('#libFolderVal').value;
    if (t === '\u0000new') { t = cleanFolder((window.prompt('New top-level folder name') || '').replace(/\//g, ' ')); if (!t) return; await libSaveFolders([...lib.folders, t]); }
    await libMove(libSel(), t); return;
  }
  const v = f === 'theme' ? $('#libThemeVal').value : $('#libVal').value.trim();
  if (f !== 'theme' && f !== 'system' && f !== 'owner' && !v) { $('#libVal').focus(); return; }
  if (f === 'reviewed' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) { setStatus('Use the date format yyyy-mm-dd.'); return; }
  if (f === 'reviewEvery' && ![3, 6, 12, 24].includes(Number(v)) && v !== '0') { setStatus('Use 3, 6, 12 or 24 months (or 0 to turn it off).'); return; }
  for (const r of libSel()) {
    const x = r.rec; x.doc = { description: '', system: '', prerequisites: '', tags: '', owner: '', reviewed: '', notes: '', ...(x.doc || {}) };
    if (f === 'system') x.doc.system = v; else if (f === 'owner') x.doc.owner = v;
    else if (f === 'addtag') { const t = tagList(x.doc.tags); if (!t.some((q) => q.toLowerCase() === v.toLowerCase())) x.doc.tags = [...t, v].join(', '); }
    else if (f === 'reviewEvery') x.doc.reviewEvery = v === '0' ? '' : v;
    else if (f === 'reviewed') x.doc.reviewed = v;
    else if (f === 'theme') x.themeId = v;
    if (session && session.id === x.id && session !== x) { session.doc = x.doc; session.themeId = x.themeId; }
    await db.putSession(x);
  }
  if (session) fillGuideSettings();
  setStatus(`Updated ${lib.sel.size} guide${lib.sel.size === 1 ? '' : 's'}.`);
  $('#libVal').value = '';
  await libReload();
});
$('#libTrash').addEventListener('click', async () => {
  const { rec } = await chrome.storage.local.get('rec');
  const list = libSel().filter((r) => !(rec && rec.active && rec.sessionId === r.id));
  if (!list.length) return;
  if (!window.confirm(`Move ${list.length} guide${list.length === 1 ? '' : 's'} to the Trash? You can restore them from Trash in the sidebar.`)) return;
  for (const r of list) { r.rec.trashed = Date.now(); await db.putSession(r.rec); lib.sel.delete(r.id); }
  if (session && list.some((r) => r.id === session.id)) { const next = recLive()[0]; await loadSession(next ? next.id : null); } else renderRecs();
  await libReload();
});
$('#libExpAll').addEventListener('click', () => { for (const r of libFiltered()) lib.sel.add(r.id); libRender(); $('#libExp').hidden = false; $('#lxMsg').textContent = ''; });
let libViews = [];
function libFillViews() {
  libViews = (Array.isArray(libViews) ? libViews : []);
  $('#libViews').replaceChildren(h('option', { value: '' }, libViews.length ? 'Saved views' : 'No saved views'), ...libViews.map((v, i) => h('option', { value: String(i) }, v.name)));
  $('#libViewDel').hidden = true;
}
$('#libViews').addEventListener('change', () => {
  const v = libViews[Number($('#libViews').value)];
  $('#libViewDel').hidden = !v;
  if (!v) return;
  $('#libQ').value = v.q || '';
  for (const [id, k] of [['#libSys', 'sys'], ['#libOwner', 'owner'], ['#libTag', 'tag'], ['#libStatus', 'status']]) { const el = $(id); el.value = v[k] || ''; if (el.value !== (v[k] || '')) el.value = ''; }
  lib.folder = v.folder === undefined ? null : v.folder;
  libRender();
});
$('#libViewSave').addEventListener('click', async () => {
  const name = (window.prompt('Name this view', '') || '').trim(); if (!name) return;
  const v = { name, q: $('#libQ').value.trim(), sys: $('#libSys').value, owner: $('#libOwner').value, tag: $('#libTag').value, status: $('#libStatus').value, folder: lib.folder };
  libViews = [...libViews.filter((x) => x.name !== name), v];
  await db.setMeta('libViews', libViews); libFillViews();
  $('#libViews').value = String(libViews.findIndex((x) => x.name === name)); $('#libViewDel').hidden = false;
});
$('#libViewDel').addEventListener('click', async () => {
  const i = Number($('#libViews').value); if (!libViews[i]) return;
  libViews.splice(i, 1); await db.setMeta('libViews', libViews); libFillViews();
});
$('#libExport').addEventListener('click', () => { $('#libExp').hidden = !$('#libExp').hidden; $('#lxMsg').textContent = ''; });
$('#lxCancel').addEventListener('click', () => { $('#libExp').hidden = true; });
$('#lxGo').addEventListener('click', async () => {
  const fm = { pdf: $('#lxPdf').checked, html: $('#lxHtml').checked, docx: $('#lxDocx').checked, md: $('#lxMd').checked };
  const list = libSel();
  { const { rec } = await chrome.storage.local.get('rec'); if (rec && rec.active) { $('#lxMsg').textContent = 'Stop recording before exporting from the Library.'; return; } }
  if (!list.length || !(fm.pdf || fm.html || fm.docx || fm.md)) { $('#lxMsg').textContent = 'Choose at least one guide and one format.'; return; }
  const btn = $('#lxGo'); btn.disabled = true;
  const prev = session && session.id;
  const files = [], index = [], used = new Set();
  const bytes = async (b) => new Uint8Array(await b.arrayBuffer());
  try {
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      $('#lxMsg').textContent = `Building ${i + 1} of ${list.length}: ${r.name}`;
      await loadSession(r.id);
      let base = slug(exName()) || 'guide', n = 2; const b0 = base;
      while (used.has(`${r.folder}|${base}`)) base = `${b0}-${n++}`;
      used.add(`${r.folder}|${base}`);
      const fdir = r.folder ? `${r.folder.split('/').map((p) => slug(p) || 'folder').join('/')}/` : '';
      const entry = { r, base: fdir + base, link: '', d: exDoc() };
      base = fdir + base;
      if (fm.html) { files.push({ name: `${base}.html`, data: new TextEncoder().encode(await makeHtml({ maxW: (DOCX_Q[$('#lxSize').value] || DOCX_Q.medium).maxW, jpeg: (DOCX_Q[$('#lxSize').value] || DOCX_Q.medium).jpeg })) }); entry.link = entry.link || `${base}.html`; }
      if (fm.pdf) { files.push({ name: `${base}.pdf`, data: await bytes(await makePdfBlob()) }); entry.link = entry.link || `${base}.pdf`; }
      if (fm.docx) { files.push({ name: `${base}.docx`, data: await bytes(await buildDocxBlob(DOCX_Q[$('#lxSize').value] || DOCX_Q.medium)) }); entry.link = entry.link || `${base}.docx`; }
      if (fm.md) {
        const { md, images } = await buildFiles();
        files.push({ name: `${base}-markdown/${base}.md`, data: new TextEncoder().encode(md) });
        for (const im of images) files.push({ name: `${base}-markdown/${safeDir(exp.imageDir) ? safeDir(exp.imageDir) + '/' : ''}${im.name}`, data: im.data });
        entry.link = entry.link || `${base}-markdown/${base}.md`;
      }
      index.push(entry);
    }
    if ($('#lxIndex').checked) files.push({ name: 'index.html', data: new TextEncoder().encode(libIndexHtml(index)) });
    const url = URL.createObjectURL(makeZip(files));
    const a = h('a', { href: url, download: 'runbook-library.zip' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('#lxMsg').textContent = `Done: ${list.length} guide${list.length === 1 ? '' : 's'} in runbook-library.zip.`;
  } catch (e) { $('#lxMsg').textContent = `Export failed: ${e.message}`; }
  finally { if (prev && (!session || session.id !== prev)) await loadSession(prev); btn.disabled = false; }
});
function libIndexHtml(items) {
  const esc2 = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sorted = [...items].sort((a, b) => (a.r.folder || '~').localeCompare(b.r.folder || '~') || a.r.name.localeCompare(b.r.name));
  let lastF = null;
  const rowsH = sorted.map(({ r, link, d }) => {
    const rs = reviewStatus(d);
    const head = r.folder !== lastF && items.some((q) => q.r.folder) ? `<tr><th colspan="7">${esc2(r.folder || 'Unfiled')}</th></tr>\n` : '';
    lastF = r.folder;
    return `${head}<tr><td>${link ? `<a href="${esc2(encodeURI(link))}">${esc2(exNameOf(r))}</a>` : esc2(r.name)}</td><td>${esc2(oneLine(d.system))}</td><td>${esc2(oneLine(d.owner))}</td><td>${esc2(tagList(d.tags).join(', '))}</td><td>${r.steps}</td><td>${r.mins ? esc2(fmtMins(r.mins)) : ''}</td><td>${esc2(d.reviewed || '')}${rs.state === 'due' ? ' <b style="color:#b45309">(review due)</b>' : ''}</td></tr>`;
  }).join('\n');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Runbook library</title><style>body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f6f7fb;color:#1d2433}main{max-width:1000px;margin:0 auto;padding:28px;background:#fff;min-height:100vh}h1{margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #dde1ec;vertical-align:top}th{background:#f6f7fb}a{color:#2a5bd7}</style></head><body><main><h1>Runbook library</h1><p>${items.length} guide${items.length === 1 ? '' : 's'} &middot; exported ${new Date().toLocaleDateString('en-CA')}</p><table><tr><th>Guide</th><th>System</th><th>Owner</th><th>Tags</th><th>Steps</th><th>Time</th><th>Last reviewed</th></tr>\n${rowsH}\n</table></main></body></html>\n`;
}
const exNameOf = (r) => r.name;

// ---------- sessions ----------
function fillSessionSelect() {
  const sel = $('#sessionSel');
  sel.replaceChildren(...recLive().map((s) => h('option', { value: s.id }, s.name)));
  if (session) sel.value = String(session.id);
  renderRecs();
}

async function loadSession(id) {
  flushDirty();
  for (const b of previews.values()) b.close();
  previews.clear();
  selected.clear();
  session = sessions.find((s) => s.id === id) || null;
  steps = session ? (await db.listSteps(session.id)).map(normalise) : [];
  if (session) await ensureDoc();
  $('#sessionName').value = session ? session.name : '';
  teamNote();
  $('#tplOffer').hidden = true;
  $('#sessionName').disabled = !session;
  $('#saveBtn').disabled = !session;
  $('#recFileBtn').disabled = !session;
  $('#mergeBtn').disabled = !session;
  $('#gdTplSave').disabled = !session; $('#gdTplSel').disabled = !session || !allTpls().length;
  $('#clearAllFmt').disabled = !session;
  $('#expDetails').disabled = !session;
  $('#settingsBtn').disabled = !session;
  setTimeout(updateBar, 0);
  $('#numBadges').disabled = !session;
  $('#numBadgesBtn').disabled = !session;
  $('#numBadges').checked = !!(session && session.numBadges);
  syncMenuChecks();
  $('#deleteSession').disabled = !session;
  if (session && recView === 'trash') recView = 'all';
  fillSessionSelect();
  if (session) history.replaceState(null, '', `#s=${session.id}`);
  renderAll();
  histInit();
}

$('#sessionSel').addEventListener('change', (e) => loadSession(Number(e.target.value)));
$('#sessionName').addEventListener('change', async (e) => {
  if (!session) return;
  session.name = e.target.value.trim() || session.name;
  await db.renameSession(session.id, session.name);
  fillSessionSelect();
  updateMd();
});
$('#runBtn').addEventListener('click', () => V2.openRun());
$('#mergeBtn').addEventListener('click', async () => {
  if (!session) return;
  const others = sessions.filter((x) => !x.trashed && x.id !== session.id).sort((x, y) => x.created - y.created);
  if (!others.length) { setStatus('There are no other recordings to merge.'); return; }
  const list = $('#mergeList');
  list.replaceChildren();
  for (const o of others) {
    const n = await db.countSteps(o.id);
    list.append(h('label', { class: 'mrow' }, h('input', { type: 'checkbox', value: o.id }),
      ` ${o.name} · ${n} step${n === 1 ? '' : 's'} · ${new Date(o.created).toLocaleString()}`));
  }
  $('#mergeDlg').showModal();
});
$('#mergeGo').addEventListener('click', async (e) => {
  e.preventDefault();
  const ids = [...$('#mergeList').querySelectorAll('input:checked')].map((i) => Number(i.value));
  $('#mergeDlg').close();
  if (!ids.length || !session) return;
  const { rec } = await chrome.storage.local.get('rec');
  if (rec && rec.active && (rec.sessionId === session.id || ids.includes(rec.sessionId))) {
    setStatus('Stop recording before merging the recording that is in progress.');
    return;
  }
  await Promise.all([...dirty.values()].map(save));
  await db.mergeSessions(session.id, ids);
  sessions = await db.listSessions();
  await loadSession(session.id);
  setStatus(`Merged ${ids.length} recording${ids.length === 1 ? '' : 's'} into this guide.`);
});
// "Markdown for" sets the three target-specific options together; the choice is worked out from them, so it is never stored
const MD_FOR = { any: { style: 'md', callouts: 'plain', front: false }, obsidian: { style: 'md', callouts: 'obsidian', front: true },
  docs: { style: 'md', callouts: 'plain', front: true } };
function mdForSync() {
  const cur = { style: $('#expStyle').value, callouts: $('#expCallout').value, front: $('#expFront').checked };
  const hit = Object.keys(MD_FOR).find((k) => Object.keys(cur).every((p) => MD_FOR[k][p] === cur[p]));
  $('#expFor').value = hit || 'custom';
  if (!hit) $('#mdMore').open = true;
}
$('#expFor').addEventListener('change', () => {
  const p = MD_FOR[$('#expFor').value]; if (!p) return;
  $('#expStyle').value = p.style; $('#expCallout').value = p.callouts; $('#expFront').checked = p.front; syncSegs();
});
for (const id of ['#expStyle', '#expCallout', '#expFront']) $(id).addEventListener('change', mdForSync);
// The ⋯ menu shows a tick in front of each option that is on
function syncMenuChecks() {
  $('#numBadgesBtn').setAttribute('aria-checked', String($('#numBadges').checked));
  $('#toggleMd').setAttribute('aria-checked', String(!$('#mdPane').hidden));
}
$('#numBadgesBtn').addEventListener('click', () => {
  const cb = $('#numBadges');
  cb.checked = !cb.checked;
  cb.dispatchEvent(new Event('change'));
});
$('#numBadges').addEventListener('change', async (e) => {
  syncMenuChecks();
  if (!session) return;
  session.numBadges = e.target.checked;
  await db.putSession(session);
  document.querySelectorAll('.card').forEach((c) => { if (c.__redraw) c.__redraw(); });
});
$('#toggleMd').addEventListener('click', () => { $('#mdPane').hidden = !$('#mdPane').hidden; updateMd(); syncMenuChecks(); });
$('#saveBtn').addEventListener('click', () => saveToFolder());
$('#recFileBtn').addEventListener('click', () => {
  if (!session) return;
  const risky = steps.some((x) => (x.redactions && x.redactions.length) || x.crop);
  $('#rbFlat').checked = risky;
  $('#rbFlat').disabled = !risky;
  $('#rbFlatHint').textContent = risky ? 'Recommended when you share the file. Your own guide is not changed.' : 'This guide has no black boxes, blur or crops.';
  $('#rbDlg').showModal();
});
$('#rbCancel').addEventListener('click', () => $('#rbDlg').close());
$('#rbGo').addEventListener('click', async () => {
  const flatten = $('#rbFlat').checked && !$('#rbFlat').disabled;
  $('#rbDlg').close();
  if (!session) return;
  try {
    // Ask where to save first, while the click still counts, then build the file. Browsers without the picker download it.
    let handle = null;
    if (window.showSaveFilePicker) {
      try {
        handle = await window.showSaveFilePicker({ id: 'runbook-file', suggestedName: `${slug(session.name) || 'guide'}.runbook`, types: [{ description: 'Runbook Recorder recording', accept: { 'application/zip': ['.runbook'] } }] });
      } catch (e) { if (e.name === 'AbortError') return; handle = null; }
    }
    await exportBackup(session.id, handle, flatten);
    setStatus(handle ? `Saved ${handle.name}. To open it, use Import in the sidebar or drop the file into the window.` : 'Saved the recording file. To open it, use Import in the sidebar or drop the file into the window.');
  } catch (e) { setStatus(`Could not save the recording file: ${e.message}`); }
});
$('#chooseFolder').addEventListener('click', chooseFolder);
$('#deleteSession').addEventListener('click', () => { if (session) trashSession(session); });
$('#delCancel').addEventListener('click', () => $('#delDlg').close());
$('#delGo').addEventListener('click', async () => {
  $('#delDlg').close();
  const gone = delQueue;
  delQueue = [];
  for (const x of gone) await db.deleteSession(x.id);
  sessions = await db.listSessions();
  if (session && !sessions.some((x) => x.id === session.id)) await loadSession(recLive()[0] ? recLive()[0].id : null);
  else renderRecs();
  if (gone.length) setStatus(gone.length === 1 ? 'Deleted the recording.' : `Deleted ${gone.length} recordings.`);
});

async function addCustomColor(c) {
  c = (c || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c) || [...COLORS, ...customColors].includes(c)) return;
  customColors.push(c);
  if (customColors.length > 8) customColors.shift();
  await db.setMeta('colors', customColors);
  document.dispatchEvent(new Event('palettechange'));
}

async function removeCustomColor(c) {
  customColors = customColors.filter((x) => x !== c);
  await db.setMeta('colors', customColors);
  document.dispatchEvent(new Event('palettechange'));
}

// ---------- backup / restore (all recordings) ----------
const META_KEYS = ['tpl', 'exp', 'colors', 'ann', 'dict', 'vid', 'cop', 'snow', 'clickCrop', 'navSteps', 'accents', 'gthemes', 'gtpl', 'folders', 'libViews'];

// Builds the .runbook / backup zip. With a session id it holds just that recording (no settings).
async function buildBackup(onlyId, flatten = false) {
  await Promise.all([...dirty.values()].map(save));
  const list = (await db.listSessions()).filter((s) => onlyId == null || s.id === onlyId);
  const files = [];
  const out = { app: 'runbook-recorder', version: 1, created: Date.now(), sessions: [], meta: {} };
  for (const sess of list) {
    const rows = [];
    for (let st of await db.listSteps(sess.id)) {
      if (flatten && st.image) { const fl = await flattenStep(st, st.image); if (fl) st = { ...st, ...fl }; }
      const rec = { ...st };
      delete rec.image;
      delete rec.audio;
      if (st.audio) {
        const an = `aud/${sess.id}-${st.id}.wav`;
        files.push({ name: an, data: new Uint8Array(await st.audio.arrayBuffer()) });
        rec.audioFile = an;
      }
      if (st.image) {
        const name = `img/${sess.id}-${st.id}.png`;
        files.push({ name, data: new Uint8Array(await st.image.arrayBuffer()) });
        rec.imageFile = name;
        rec.imageType = st.image.type || 'image/png';
      }
      rows.push(rec);
    }
    const uid = libsync.uidOf(sess.id);
    out.sessions.push({ session: { ...(onlyId == null ? sess : { ...sess, folder: '' }), ...(uid ? { uid } : {}) }, steps: rows });
  }
  if (onlyId != null && list[0] && list[0].themeId) { const th = themeById(list[0].themeId); if (th && !th.builtin) out.themes = [th]; }
  if (onlyId == null) for (const k of META_KEYS) { const v = await db.getMeta(k); if (v !== undefined) out.meta[k] = v; }
  files.unshift({ name: 'backup.json', data: new TextEncoder().encode(JSON.stringify(out)) });
  return { blob: makeZip(files), list };
}

// With a session id, writes just that recording (no settings) as a file someone else can restore.
async function exportBackup(onlyId, handle, flatten = false) {
  const { blob, list } = await buildBackup(onlyId, flatten);
  if (handle) {
    const w = await handle.createWritable();
    try { await w.write(blob); } finally { await w.close(); }
    return list.length;
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: onlyId == null ? `runbook-recorder-backup-${new Date().toLocaleDateString('en-CA')}.zip` : `${slug(list[0].name) || 'guide'}.runbook` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return list.length;
}


// ---------- imported steps are checked before they are stored ----------
// A .runbook can come from anyone. Numbers are made finite, lists and text are capped, and unknown mark types are dropped,
// so a damaged or hand-edited file can't stop a guide from opening.
const ANN_TYPES = new Set(['rect', 'frect', 'ellipse', 'line', 'arrow', 'text', 'badge', 'marker', 'highlight', 'zoom', 'spotlight']);
const fin = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
function cleanAnn(a) {
  if (!a || typeof a !== 'object' || !ANN_TYPES.has(a.type)) return null;
  const o = { id: str(a.id, 40) || newId(), type: a.type, color: /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#ff3d00', size: Math.min(3, Math.max(1, Math.round(fin(a.size, 2)))) };
  for (const k of ['x', 'y', 'w', 'h', 'x2', 'y2', 'ix', 'iy', 'k']) if (k in a) o[k] = fin(a[k]);
  if (a.type === 'text' || a.type === 'badge') o.text = str(a.text, 500);
  if ('fill' in a) o.fill = a.fill !== false;
  if (a.locked) o.locked = true;
  if (fin(a.opacity, 1) < 1) o.opacity = Math.min(1, Math.max(0.1, fin(a.opacity, 1)));
  if (a.type === 'marker') o.pts = (Array.isArray(a.pts) ? a.pts : []).slice(0, 5000).map((p) => [fin(p && p[0]), fin(p && p[1])]);
  return o;
}
const box = (b, mode) => (b && typeof b === 'object' ? { x: fin(b.x), y: fin(b.y), w: fin(b.w), h: fin(b.h), ...(mode && b.locked ? { locked: true } : {}), ...(mode ? { mode: b.mode === 'blur' ? 'blur' : 'black', ...(b.mode === 'blur' && (b.strength === 'light' || b.strength === 'strong') ? { strength: b.strength } : {}) } : {}) } : null);
function cleanImported(st) {
  const o = { ...st };
  delete o.__proto__;
  o.order = fin(st.order, Date.now());
  o.text = str(st.text, 20000); o.title = str(st.title, 300); o.kind = str(st.kind || 'click', 20); o.url = str(st.url, 2000);
  o.vw = fin(st.vw); o.vh = fin(st.vh);
  o.point = st.point && typeof st.point === 'object' ? { x: fin(st.point.x), y: fin(st.point.y) } : null;
  o.rect = box(st.rect);
  o.redactions = (Array.isArray(st.redactions) ? st.redactions : []).slice(0, 500).map((r) => box(r, true)).filter(Boolean);
  o.crop = box(st.crop);
  o.annotations = (Array.isArray(st.annotations) ? st.annotations : []).slice(0, 1000).map(cleanAnn).filter(Boolean);
  for (const k of ['calloutText', 'narration']) if (k in st) o[k] = str(st[k], 20000);
  if ('section' in st && st.section != null) o.section = str(st.section, 300);
  return o;
}

async function parseBackup(file) {
  const entries = readZip(new Uint8Array(await file.arrayBuffer()));
  const raw = entries.get('backup.json');
  if (!raw) throw new Error('This is not a Runbook Recorder file (backup.json is missing).');
  const data = JSON.parse(new TextDecoder().decode(raw));
  if (data.app !== 'runbook-recorder' || !Array.isArray(data.sessions)) throw new Error('This is not a Runbook Recorder file.');
  return { entries, data };
}

async function importBackup(file, parsed, opts = {}) {
  const { entries, data } = parsed || (await parseBackup(file));
  const have = await db.listSessions();
  let added = 0, skipped = 0, firstId = null;
  for (const k of META_KEYS) if (data.meta && data.meta[k] !== undefined && (await db.getMeta(k)) === undefined) await db.setMeta(k, data.meta[k]);
  // styles that came with the file: add the ones missing here. Same id and same content = same style. Same id but
  // different content (edited on one side) comes in as a renamed copy, so nothing is overwritten and the guide keeps its look.
  const themeMap = new Map();
  {
    const inc = [...(Array.isArray(data.themes) ? data.themes : []), ...((data.meta && data.meta.gthemes && data.meta.gthemes.list) || [])];
    await loadThemes(); await loadTpls();
    const used = new Set(data.sessions.filter(({ session: x }) => !have.some((y) => y.name === x.name && y.created === x.created)).map(({ session: x }) => x.themeId));
    const sig = (t) => JSON.stringify({ ...cleanTheme(t), id: '', name: '', builtin: false });
    let any = false;
    for (const t of inc) {
      if (!t || !t.id) continue;
      const mine = themeById(String(t.id));
      if (!mine) { gthemes.list.push({ ...cleanTheme(t), id: String(t.id), builtin: false }); any = true; continue; }
      if (mine.builtin || !used.has(String(t.id)) || themeMap.has(String(t.id)) || sig(mine) === sig(t)) continue;
      const copy = { ...cleanTheme(t), id: newThemeId(), builtin: false };
      copy.name = uniqueName(copy.name, allThemes().map((x) => x.name));
      gthemes.list.push(copy); themeMap.set(String(t.id), copy.id); any = true;
    }
    if (any) { await saveThemes(); fillThemeSelects(); }
  }
  for (const item of data.sessions) {
    const rows = item.steps;
    const sess = opts.copy ? { ...item.session, uid: '', name: `${item.session.name} (copy)`, created: Date.now() } : item.session;
    const sameUid = sess.uid && have.find((x) => libsync.uidOf(x.id) === sess.uid);
    if (sameUid && opts.replace) { await db.deleteSession(sameUid.id); libsync.forget(sameUid.id); }
    else if (sameUid || have.some((x) => x.name === sess.name && x.created === sess.created)) { skipped++; continue; }
    const rec = { ...sess, name: str(sess.name, 300) || 'Imported guide', created: fin(sess.created, Date.now()) };
    delete rec.id; delete rec.uid;
    if (opts.folder != null) rec.folder = cleanFolder(opts.folder);
    if (rec.themeId && themeMap.has(rec.themeId)) rec.themeId = themeMap.get(rec.themeId);
    const newId = await db.addSessionRecord(rec);
    for (const row of rows) {
      const st = { ...cleanImported(row), sessionId: newId };
      delete st.id;
      const bytes = row.imageFile ? entries.get(row.imageFile) : null;
      st.image = bytes ? new Blob([bytes], { type: row.imageType || 'image/png' }) : null;
      delete st.imageFile;
      delete st.imageType;
      const ab = row.audioFile ? entries.get(row.audioFile) : null;
      if (ab) st.audio = new Blob([ab], { type: 'audio/wav' }); else { st.audio = null; st.audioMs = 0; }
      delete st.audioFile;
      await db.addStep(st);
    }
    if (opts.path !== undefined) await libsync.adopt(newId, opts.copy ? '' : sess.uid, opts.copy ? '' : opts.path);
    if (firstId === null) firstId = newId;
    added++;
  }
  customColors = (await db.getMeta('colors')) || customColors;
  exp = { ...exp, ...((await db.getMeta('exp')) || {}) };
  sessions = await db.listSessions();
  if (opts.folder) await db.setMeta('folders', [...new Set([...((await db.getMeta('folders')) || []), cleanFolder(opts.folder)])]);
  if (opts.quiet) return { added, skipped, firstId };
  if (firstId !== null) await loadSession(firstId); else fillSessionSelect();
  return { added, skipped, firstId };
}

$('#backupExport').addEventListener('click', async () => {
  $('#backupMsg').textContent = 'Preparing…';
  try {
    const n = await exportBackup();
    $('#backupMsg').textContent = n ? `Downloaded a backup of ${n} recording${n === 1 ? '' : 's'}.` : 'There is nothing to back up yet.';
  } catch (e) { $('#backupMsg').textContent = `Backup failed: ${e.message}`; }
});
$('#backupImport').addEventListener('click', () => $('#backupFile').click());
$('#backupFile').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) { $('#backupMsg').textContent = ''; if ($('#appDlg').open) $('#appDlg').close(); openImportPreview(f); }
});

// ---------- import: button, drop anywhere, and a preview before anything is added ----------
let pendingImport = null;
async function openImportPreview(file) {
  let parsed;
  try { parsed = await parseBackup(file); }
  catch (err) { setStatus(`Could not open ${file.name}: ${err.message}`); return; }
  const have = await db.listSessions();
  const list = $('#impList');
  list.replaceChildren();
  let fresh = 0;
  for (const { session: sess, steps: rows } of parsed.data.sessions) {
    const dup = have.some((x) => x.name === sess.name && x.created === sess.created);
    if (!dup) fresh++;
    const shots = rows.filter((r) => r.imageFile).length;
    const when = sess.created ? new Date(sess.created).toLocaleDateString('en-CA') : '';
    list.append(h('li', { class: dup ? 'dup' : '' },
      h('span', { class: 'imp-name' }, sess.name || 'Untitled'),
      h('span', { class: 'imp-meta' }, `${rows.length} step${rows.length === 1 ? '' : 's'}, ${shots} screenshot${shots === 1 ? '' : 's'}${when ? ' · ' + when : ''}${dup ? ' · already here' : ''}`)));
  }
  const n = parsed.data.sessions.length;
  $('#impIntro').textContent = `${file.name} holds ${n} recording${n === 1 ? '' : 's'}. Importing adds ${n === 1 ? 'it' : 'them'} next to your existing recordings and never overwrites anything.`;
  $('#impMsg').textContent = fresh ? '' : 'Everything in this file is already here, so there is nothing to import.';
  $('#impGo').disabled = !fresh;
  pendingImport = { file, parsed };
  $('#importDlg').showModal();
}
$('#impCancel').addEventListener('click', () => { pendingImport = null; $('#importDlg').close(); });
$('#impGo').addEventListener('click', async () => {
  if (!pendingImport) return;
  const { file, parsed } = pendingImport;
  $('#impGo').disabled = true;
  $('#impMsg').textContent = 'Importing…';
  try {
    const { added, skipped } = await importBackup(file, parsed);
    pendingImport = null;
    $('#importDlg').close();
    setStatus(`Imported ${added} recording${added === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} already here` : ''}.`);
  } catch (err) { $('#impMsg').textContent = `Import failed: ${err.message}`; $('#impGo').disabled = false; }
});
$('#recImport').addEventListener('click', () => $('#impFile').click());
$('#impFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openImportPreview(f); });
const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
let dragDepth = 0;
const dragHasImage = (e) => { const its = [...((e.dataTransfer && e.dataTransfer.items) || [])]; return !its.length || its.some((i) => !i.type || i.type.startsWith('image/')); };
const dragHasRecording = (e) => { const its = [...((e.dataTransfer && e.dataTransfer.items) || [])]; return its.some((i) => /zip|octet-stream/.test(i.type)); };
const hintText = (e) => (session && dragHasImage(e) && !dragHasRecording(e) ? 'Drop screenshots to add them as steps' : 'Drop a recording file to import it');
const dropSpot = (e) => {
  const el = e.target && e.target.closest ? e.target : document.elementFromPoint(e.clientX, e.clientY);
  const c = el && el.closest ? el.closest('.card[data-id], .srow[data-id]') : null;
  if (!c) return null;
  const step = steps.find((s) => String(s.id) === c.dataset.id);
  if (!step) return null;
  const r = c.getBoundingClientRect();
  const shot = step.image && c.classList.contains('card') && el.closest('.imgwrap');
  return { el: c, step, after: e.clientY > r.top + r.height / 2, shot: shot || null };
};
const setHint = (e, replace) => { const d = $('#dropHint'), t = replace ? 'Drop to replace this screenshot' : hintText(e); d.querySelector('span').textContent = t; d.classList.toggle('img', t.startsWith('Drop screenshots') || replace); };
document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; setHint(e); $('#dropHint').hidden = false; } });
document.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('#dropHint').hidden = true; clearDropMarks(); } });
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  clearDropMarks();
  if (session && dragHasImage(e) && !dragHasRecording(e)) {
    const sp = dropSpot(e);
    if (sp && sp.shot) { sp.shot.classList.add('drop-replace'); setHint(e, true); }
    else { if (sp) sp.el.classList.add(sp.after ? 'drop-below' : 'drop-above'); setHint(e); }
  }
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('#dropHint').hidden = true;
  const sp = dropSpot(e);
  clearDropMarks();
  const all = [...e.dataTransfer.files];
  const rec = all.find((x) => /\.(zip|runbook)$/i.test(x.name));
  if (rec) { openImportPreview(rec); return; }
  const imgs = imageFiles(all);
  if (!imgs.length) { setStatus('Drop screenshots (PNG, JPG or WebP) to add them as steps, or a .runbook file to import a recording.'); return; }
  if (!session) { setStatus('Open a guide first, then drop screenshots onto it.'); return; }
  if (sp && sp.shot) putImages(sp.step, imgs);
  else if (sp) addImageSteps(imgs, sp.step, !sp.after);
  else addImageSteps(imgs, steps[steps.length - 1] || null);
});

// ---------- guide details (details per guide) ----------
const DOC_FIELDS = { docReviewEvery: 'reviewEvery', docDesc: 'description', docSystem: 'system', docPrereq: 'prerequisites', docTags: 'tags', docOwner: 'owner', docReviewed: 'reviewed', docNotes: 'notes', docScope: 'scope', docRoles: 'roles', docRefs: 'references', docId: 'docId', docApprover: 'approver', docEffective: 'effective' };
const templateOf = (d) => ({ system: d.system || '', prerequisites: d.prerequisites || '', tags: d.tags || '', owner: d.owner || '' });

async function ensureDoc() {
  if (!session) return;
  if (!session.doc) {
    const tpl = (await db.getMeta('tpl')) || {};
    session.doc = { description: '', system: '', prerequisites: '', tags: '', owner: exp.author || '', reviewed: '', notes: '', ...tpl };
    await db.putSession(session);
    return;
  }
  // "Purpose" was folded into "Description": keep any text a guide already has
  const d = session.doc;
  if (d.purpose !== undefined) {
    const p = String(d.purpose || '').trim();
    if (p) d.description = [String(d.description || '').trim(), p].filter(Boolean).join('\n\n');
    delete d.purpose;
    await db.putSession(session);
  }
}

function fillGuideSettings() {
  const d = session.doc || {};
  for (const [id, key] of Object.entries(DOC_FIELDS)) $('#' + id).value = d[key] || '';
  fillRevRows(d.revisions || []);
  updateReviewNote();
  if ($('#settingsDlg').open || true) gdBadges();
  $('#docReviewed').classList.remove('bad');
}

// Settings are grouped into tabs; it always opens on General unless a tab is asked for
const SET_TABS = ['general', 'recording', 'export', 'system'];
function setSettingsTab(t) {
  if (!SET_TABS.includes(t)) t = 'general';
  for (const b of $('#setTabs').querySelectorAll('button')) { const on = b.dataset.t === t; b.classList.toggle('a', on); b.setAttribute('aria-selected', String(on)); }
  for (const p of $('#appDlg').querySelectorAll('.set-pane')) p.hidden = p.dataset.pane !== t;
}

// ----- System tab: publishing switch, diagnostics, version -----
function sysPaint() {
  const m = chrome.runtime.getManifest();
  $('#sysVer').textContent = `Version ${m.version_name || m.version} \u00b7 Updated ${BUILD_DATE}`;
  const on = $('#pubOn').checked;
  $('#pubRow').hidden = !on || !team.supported;
  $('#pubGrp').hidden = !team.supported;
}
async function diagText() {
  const m = chrome.runtime.getManifest();
  let est = null; try { est = await navigator.storage.estimate(); } catch (e) { /* unavailable */ }
  const mb = (n) => (n == null ? 'unknown' : `${Math.round(n / 1048576)} MB`);
  const st = await chrome.storage.local.get(['extApps', 'extMax', 'lockNew', 'extDelay']);
  const yes = (v) => (v ? 'yes' : 'no');
  const lines = [
    'Runbook Recorder diagnostic information',
    `Created: ${new Date().toISOString()}`,
    `Version: ${m.version_name || m.version} (manifest ${m.version}), updated ${BUILD_DATE}`,
    `Browser: ${navigator.userAgent}`,
    `Language: ${navigator.language}`,
    '',
    'Browser features',
    `  Folder access: ${yes(typeof window.showDirectoryPicker === 'function')}`,
    `  Floating window (Picture-in-Picture for documents): ${yes('documentPictureInPicture' in window)}`,
    `  Window or screen sharing: ${yes(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)}`,
    `  Image capture: ${yes(typeof window.ImageCapture === 'function')}`,
    '',
    'Storage',
    `  Used: ${mb(est && est.usage)} of ${mb(est && est.quota)}`,
    `  Guides: ${sessions.length}`,
    '',
    'Folders',
    `  Sync folder connected: ${yes(libsync.isConnected())}${libsync.isConnected() ? `, guides ${libsync.isAuto() ? 'saved automatically' : 'saved by hand'}, settings sync ${setsync.isOn() ? 'on' : 'off'}` : ''}`,
    `  Shared folder connected: ${yes(team.isConnected())}${team.isConnected() ? `, ${team.styles.length} styles, ${team.templates.length} templates` : ''}`,
    `  Export folder chosen: ${yes(dirHandle)}`,
    '',
    'Settings',
    `  Other apps while recording: ${st.extApps || 'off'}; capture width ${st.extMax === 0 ? 'original' : (st.extMax || 2560)}; delay ${st.extDelay || 0} s`,
    `  Lock new black boxes and blurs: ${yes(st.lockNew)}`,
    `  Publishing switched on: ${yes($('#pubOn').checked)}`,
  ];
  return lines.join('\n');
}
$('#diagCopy').addEventListener('click', async () => {
  const t = await diagText();
  try { await navigator.clipboard.writeText(t); $('#diagOut').textContent = 'Copied. Paste it into your email.'; } catch (e) { $('#diagOut').textContent = 'Could not copy. Use Save as .txt instead.'; }
});
$('#diagSave').addEventListener('click', async () => {
  const url = URL.createObjectURL(new Blob([await diagText()], { type: 'text/plain' }));
  const a = h('a', { href: url, download: 'runbook-recorder-diagnostics.txt' }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  $('#diagOut').textContent = 'Saved.';
});
$('#sysTour').addEventListener('click', () => { $('#appDlg').close(); openTour(); });
$('#sysKeys').addEventListener('click', () => { $('#appDlg').close(); openKeys(); });
$('#sysAbout').addEventListener('click', () => $('#aboutBtn').click());
$('#pubOn').addEventListener('change', () => { chrome.storage.local.set({ pubOn: $('#pubOn').checked }); sysPaint(); });

async function openAppSettings(tab) {
  await fillAppSettings(); sysPaint(); syncSegs();
  setSettingsTab(tab);
  if (!$('#appDlg').open) $('#appDlg').showModal();
  const ab = $('#setTabs button.a'); if (ab) ab.focus();
}
$('#lockNew').addEventListener('change', () => { lockNewBoxes = $('#lockNew').checked; chrome.storage.local.set({ lockNew: lockNewBoxes }); });
$('#extMax').addEventListener('change', () => chrome.storage.local.set({ extMax: Number($('#extMax').value) }));
$('#extApps').addEventListener('change', () => chrome.storage.local.set({ extApps: $('#extApps').value }));
$('#setTabs').addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button[data-t]'); if (b) setSettingsTab(b.dataset.t); });
$('#eoSettings').addEventListener('click', (e) => { e.preventDefault(); openAppSettings('export'); });
// Accent colour: pick a preset or your own, with the section colour that goes with it. It shows at once; Save keeps it and Cancel puts the saved one back.
let accentSaved = null, accentPick = null, secSaved = null, secPick = null; // secPick null = the pairing that goes with the primary
let savedPairs = [], selPair = -1; // named pairs kept with the settings (up to 8); selPair is the index of the one in use
const MAX_PAIRS = 8;
const PAIR_NAMES = { Cyan: 'violet', Blue: 'pink', Violet: 'teal', Pink: 'teal', Red: 'indigo', Orange: 'blue', Green: 'violet' };
const sameHex = (a, b) => (a || '') === (b || '');
function applyAccentNow() {
  if (selPair >= 0 && savedPairs[selPair]) Object.assign(savedPairs[selPair], { p: accentPick, s: secPick }); // edits update the pair in use
  window.RRTheme.applyAccent(accentPick, secPick); drawSwatches(); syncAccPanel();
}
const pairIndex = () => savedPairs.findIndex((q) => sameHex(q.p, accentPick) && sameHex(q.s, secPick));
const cleanName = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 24);
function syncAccPanel() {
  const T = window.RRTheme; if (!T) return;
  const sec = secPick || T.pairFor(accentPick), pri = accentPick || '#00d5ff';
  const set = (id, v) => { const el = $(id); if (el !== document.activeElement) el.value = v; el.classList.remove('bad'); };
  set('#accPriC', pri); set('#accPriT', pri); set('#accSecC', sec); set('#accSecT', sec);
  const chip = $('#accChip'); chip.style.setProperty('--pc1', pri); chip.style.setProperty('--pc2', sec);
  const preset = T.PRESETS.find((x) => sameHex(x[1], accentPick));
  $('#accSum').textContent = secPick ? `Section colour: ${secPick}` : `Section colour: ${preset ? PAIR_NAMES[preset[0]] : sec} (automatic)`;
  $('#accNote').textContent = secPick ? 'Your own section colour.' : 'Goes with the primary colour.';
  $('#accReset').disabled = !secPick;
  const nm = $('#accName'), sel = selPair >= 0 ? savedPairs[selPair] : null;
  if (nm !== document.activeElement) nm.value = sel ? sel.name : (nm.value || '');
  $('#accSave').hidden = !!sel; $('#accDel').hidden = !sel;
  $('#accSave').disabled = !!sel || !cleanName(nm.value) || savedPairs.length >= MAX_PAIRS || savedPairs.some((q) => q.name.toLowerCase() === cleanName(nm.value).toLowerCase());
  if (!sel && savedPairs.length >= MAX_PAIRS) $('#accNote').textContent = 'You can save up to 8 pairs. Delete one to add another.';
  else if (sel) $('#accNote').textContent = 'Saved. Changes you make here update it.';
}
function drawSwatches() {
  const T = window.RRTheme, box = $('#swatches');
  if (!T || !box) return;
  const isPreset = T.PRESETS.some((p) => sameHex(p[1], accentPick));
  const pick = (hex) => { selPair = -1; accentPick = hex; secPick = null; applyAccentNow(); };
  const mk = (name, hex) => {
    const label = `${name}, with ${PAIR_NAMES[name]} section headings`;
    const b = h('button', { type: 'button', class: `sw${sameHex(hex, accentPick) && selPair < 0 ? ' on' : ''}`, title: label, role: 'radio', 'aria-checked': String(sameHex(hex, accentPick) && selPair < 0), 'aria-label': label, onclick: () => pick(hex) });
    b.style.setProperty('--sw', hex || '#00d5ff'); b.style.setProperty('--sw2', T.pairFor(hex));
    return b;
  };
  const custom = h('label', { class: `sw custom${!isPreset && accentPick ? ' on' : ''}`, title: 'Custom colour' });
  if (!isPreset && accentPick) custom.style.setProperty('--sw', accentPick);
  const ci = h('input', { type: 'color', 'aria-label': 'Custom accent colour' });
  ci.value = accentPick || '#00d5ff';
  ci.addEventListener('input', () => { selPair = -1; accentPick = T.cleanAccent(ci.value); applyAccentNow(); });
  custom.append(ci);
  const mkSaved = (q, i) => {
    const label = `${q.name}, saved colour pair`, on = i === selPair;
    const b = h('button', { type: 'button', class: `sw${on ? ' on' : ''}`, title: q.name, role: 'radio', 'aria-checked': String(on), 'aria-label': label,
      onclick: () => { selPair = i; accentPick = q.p; secPick = q.s; applyAccentNow(); $('#accPanel').open = true; } });
    b.style.setProperty('--sw', q.p || '#00d5ff'); b.style.setProperty('--sw2', q.s || T.pairFor(q.p));
    return b;
  };
  const add = h('button', { type: 'button', class: 'sw add', title: savedPairs.length >= MAX_PAIRS ? 'You can save up to 8 pairs' : 'Save this colour pair with a name', 'aria-label': 'Save this colour pair with a name', disabled: savedPairs.length >= MAX_PAIRS,
    onclick: () => { selPair = -1; $('#accPanel').open = true; $('#accName').value = ''; syncAccPanel(); $('#accName').focus(); } }, '+');
  box.replaceChildren(...T.PRESETS.map(([n, hx]) => mk(n, hx)), ...savedPairs.map(mkSaved), custom, add);
}
// The primary / section colour panel: colour boxes and hex fields both work; a bad hex is flagged and ignored.
function wireAccPanel() {
  const T = window.RRTheme; if (!T || wireAccPanel.done) return; wireAccPanel.done = true;
  const bind = (colorId, textId, apply) => {
    $(colorId).addEventListener('input', () => { apply(T.cleanAccent($(colorId).value)); });
    $(textId).addEventListener('input', () => {
      const v = T.cleanAccent($(textId).value.startsWith('#') ? $(textId).value : '#' + $(textId).value);
      if ($(textId).value.length < 4) { $(textId).classList.remove('bad'); return; }
      if (!v) { $(textId).classList.add('bad'); return; }
      apply(v);
    });
    $(textId).addEventListener('blur', syncAccPanel);
  };
  bind('#accPriC', '#accPriT', (v) => { accentPick = v; applyAccentNow(); });
  bind('#accSecC', '#accSecT', (v) => { secPick = v; applyAccentNow(); });
  $('#accReset').addEventListener('click', () => { secPick = null; applyAccentNow(); });
  $('#accName').addEventListener('input', () => {
    const v = cleanName($('#accName').value);
    if (selPair >= 0 && savedPairs[selPair]) { // renaming the pair in use
      if (v && !savedPairs.some((q, i) => i !== selPair && q.name.toLowerCase() === v.toLowerCase())) { savedPairs[selPair].name = v; drawSwatches(); }
      $('#accName').classList.toggle('bad', !v || savedPairs.some((q, i) => i !== selPair && q.name.toLowerCase() === v.toLowerCase()));
    } else {
      $('#accName').classList.toggle('bad', !!v && savedPairs.some((q) => q.name.toLowerCase() === v.toLowerCase()));
      syncAccPanel();
    }
  });
  $('#accName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#accSave').click(); } });
  $('#accSave').addEventListener('click', () => {
    const v = cleanName($('#accName').value);
    if (!v || savedPairs.length >= MAX_PAIRS || savedPairs.some((q) => q.name.toLowerCase() === v.toLowerCase())) return;
    savedPairs.push({ name: v, p: accentPick, s: secPick }); selPair = savedPairs.length - 1; drawSwatches(); syncAccPanel();
  });
  $('#accDel').addEventListener('click', () => {
    if (selPair < 0) return;
    savedPairs.splice(selPair, 1); selPair = -1; $('#accName').value = ''; drawSwatches(); syncAccPanel();
  });
}
async function fillAppSettings() {
  { const { pubOn } = await chrome.storage.local.get('pubOn'); $('#pubOn').checked = !!pubOn; }
  accentSaved = accentPick = window.RRTheme ? window.RRTheme.stored() : null;
  secSaved = secPick = window.RRTheme ? window.RRTheme.stored2() : null;
  { const a = await db.getMeta('accents'); savedPairs = Array.isArray(a) ? a.filter((q) => q && typeof q.name === 'string').slice(0, MAX_PAIRS).map((q) => ({ name: cleanName(q.name), p: window.RRTheme.cleanAccent(q.p), s: window.RRTheme.cleanAccent(q.s) })) : []; selPair = pairIndex(); }
  wireAccPanel(); drawSwatches(); syncAccPanel();
  $('#accPanel').open = !!secPick || (!!accentPick && !window.RRTheme.PRESETS.some((x) => sameHex(x[1], accentPick)));
  { let t = 'system'; try { t = localStorage.getItem('rrTheme') || 'system'; } catch (e) {} $('#theme').value = t; }
  try { if (localStorage.getItem('rrLayers') === '1') document.body.classList.add('layers-on'); } catch (e) { /* storage unavailable */ }
  $('#annTools').value = annIcons ? 'icons' : 'text';
  $('#folderName').textContent = dirHandle ? `Folder: ${dirHandle.name}` : 'No folder chosen';
  $('#expStyle').value = exp.linkStyle;
  $('#expCallout').value = exp.callouts || 'plain';
  $('#expDir').value = exp.imageDir;
  $('#expPrefix').checked = exp.prefix;
  $('#expFront').checked = exp.frontmatter; mdForSync();
  $('#expFlowOn').checked = !!exp.flow;
  $('#expMax').value = exp.maxWidth || '';
  $('#expBorder').checked = !!exp.border;
  $('#expShadow').checked = !!exp.shadow;
  $('#expPdfSave').checked = !!exp.pdf;
  $('#expNoUrls').checked = !!exp.noUrls;
  $('#expRemind').checked = exp.remind !== false;
  chrome.storage.local.get('lockNew').then(({ lockNew }) => { $('#lockNew').checked = !!lockNew; });
  chrome.storage.local.get('extMax').then(({ extMax }) => { $('#extMax').value = [0, 1920, 2560].includes(extMax) ? String(extMax) : '2560'; });
  chrome.storage.local.get('extApps').then(({ extApps }) => { $('#extApps').value = extApps === 'window' || extApps === 'screen' ? extApps : 'off'; });
  $('#capDelay').value = String(exp.capDelay ?? 3); $('#trashDays').value = String(exp.trashDays || 0); $('#shotQ').value = exp.shot || 'png'; $('#dateFmt').value = exp.dateFmt || 'iso'; $('#defOwner').value = exp.author || '';
  $('#clickCrop').checked = !!(await db.getMeta('clickCrop'));
  $('#navSteps').checked = !!(await db.getMeta('navSteps'));
  const { narr } = await chrome.storage.local.get('narr');
  $('#narrLead').value = narr && narr.lead !== undefined ? narr.lead : 2;
  $('#narrTranscribe').checked = !!(narr && narr.transcribe);
  const dc = getDictation();
  $('#dictOn').checked = dc.enabled && dictationSupported;
  $('#dictOn').disabled = !dictationSupported;
  $('#dictLang').value = dc.lang;
  $('#dictNote').textContent = dictationSupported ? '' : 'Speech recognition is not available in this browser.';
}

// Guide details is a panel docked on the right. It is open by default (and stays open when you switch
// recordings); the Guide details button or Close hides it, and that choice is remembered.
async function showGuidePanel() {
  const dlg = $('#settingsDlg');
  if (!session) { if (dlg.open) dlg.close(); return; }
  if (dlg.open) { fillGuideSettings(); return; }
  await ensureDoc();
  fillGuideSettings();
  gdTab('details');
  dlg.showModal();
}
function renderVars() {
  const names = scanVars();
  const box = $('#varRows');
  box.replaceChildren(...names.map((k) => {
    const inp = h('input', { type: 'text', value: varsOf(session)[k] || '', placeholder: 'Value', 'aria-label': `Value for ${k}`,
      oninput: () => { session.vars = { ...varsOf(session), [k]: inp.value }; clearTimeout(renderVars.t); renderVars.t = setTimeout(async () => { await db.putSession(session); updateMd(); gdBadges(); refreshExpPreview(); }, 400); } });
    return h('label', { class: 'var-row' }, h('code', {}, `{{${k}}}`), inp);
  }));
  $('#varNone').hidden = names.length > 0;
}
function gdTab(t) {
  if (t === 'vars') renderVars();
  if (t === 'versions') V2.renderVersions($('#gdForm [data-p=versions]'));
  for (const b of $('#gdTabs').querySelectorAll('button')) { const on = b.dataset.t === t; b.classList.toggle('a', on); b.setAttribute('aria-selected', String(on)); }
  for (const p of $('#gdForm').querySelectorAll('.gt-pane')) p.hidden = p.dataset.p !== t;
  $('#gdForm').scrollTop = 0;
}
$('#gdTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) gdTab(b.dataset.t); });
// small hints on the tab names: a dot when Content has text, a count for revisions
function gdBadges() {
  const set = (t, txt) => { const b = $('#gdTabs [data-t=' + t + ']'); b.querySelector('.n')?.remove(); if (txt) b.append(h('span', { class: 'n' }, txt)); };
  set('details', ['#docSystem', '#docOwner', '#docTags', '#docReviewEvery', '#docReviewed', '#docId', '#docApprover', '#docEffective'].some((i) => $(i).value.trim()) ? '✓' : '');
  set('content', ['#docDesc', '#docScope', '#docRoles', '#docPrereq', '#docNotes', '#docRefs'].some((i) => $(i).value.trim()) ? '✓' : '');
  const n = readRevRows().length;
  set('revisions', n ? `(${n})` : '');
  { const names = session ? scanVars() : []; const left = names.filter((k) => !String(varsOf(session)[k] || '').trim()).length; set('vars', names.length ? (left ? `(${left})` : '✓') : ''); }
}
$('#settingsDlg').addEventListener('input', gdBadges);
function refreshExpPreview() {
  if (!$('#expDlg').open) return;
  expCache.clear(); sizeReset();
  if (expTab === 'doc') docPreviewSoon(); else if (expTab === 'snow') snowPreviewSoon(); else if (expTab === 'vid') buildVidPreview();
}
$('#expDetails').addEventListener('click', () => { if (session) showGuidePanel(); });
$('#settingsDlg').addEventListener('close', refreshExpPreview);
$('#settingsBtn').addEventListener('click', () => { if (session) showGuidePanel(); });
$('#tplSave').addEventListener('click', async () => {
  const d = {};
  for (const [id, key] of Object.entries(DOC_FIELDS)) d[key] = $('#' + id).value;
  await db.setMeta('tpl', templateOf(d));
  $('#tplMsg').textContent = 'Saved. New recordings start with this system, prerequisites, tags and owner.';
});
$('#tplLoad').addEventListener('click', async () => {
  const tpl = await db.getMeta('tpl');
  if (!tpl) { $('#tplMsg').textContent = 'No default template saved yet.'; return; }
  $('#docSystem').value = tpl.system || '';
  $('#docPrereq').value = tpl.prerequisites || '';
  $('#docTags').value = tpl.tags || '';
  $('#docOwner').value = tpl.owner || '';
  $('#tplMsg').textContent = 'Template loaded into this guide.';
  saveGuideDetails();
});
// ---------- named guide templates ----------
const TPL_KEYS = ['description', 'scope', 'roles', 'system', 'prerequisites', 'tags', 'owner', 'approver', 'notes', 'references', 'reviewEvery'];
let gtpl = [];
const allTpls = () => [...gtpl, ...team.templates];
const cleanTpl = (t) => ({ id: String((t && t.id) || 'tpl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)), name: String((t && t.name) || 'Template').slice(0, 60),
  doc: Object.fromEntries(TPL_KEYS.map((k) => [k, String(((t && t.doc) || {})[k] || '').slice(0, 20000)])), themeId: String((t && t.themeId) || ''),
  revisions: Array.isArray(t && t.revisions) ? t.revisions.slice(0, 50).map((r) => ({ v: String(r.v || ''), date: String(r.date || ''), author: String(r.author || ''), change: String(r.change || '') })) : [] });
async function loadTpls() { const v = await db.getMeta('gtpl'); gtpl = Array.isArray(v) ? v.map(cleanTpl) : []; fillTplSel(); }
const saveTpls = () => db.setMeta('gtpl', gtpl);
function fillTplSel(sel) {
  const el = $('#tplSel');
  const keep = sel || el.value;
  el.replaceChildren(h('option', { value: '' }, gtpl.length ? 'Choose a template…' : 'No templates yet'), ...gtpl.map((t) => h('option', { value: t.id }, t.name)));
  el.value = gtpl.some((t) => t.id === keep) ? keep : '';
  fillTplEdit(); fillGdTpl();
}
const tplMsg = (m) => { $('#tplMsg2').textContent = m; };
// Save the open guide's details as a named template (a template with the same name is updated)
async function saveGuideAsTemplate(name, withRevs) {
  if (team.templates.some((t) => t.name.toLowerCase() === name.toLowerCase()) && !window.confirm(`A shared template called "${name}" exists. Your template will be kept separately under the same name. Continue?`)) return null;
  if (gtpl.some((t) => t.name.toLowerCase() === name.toLowerCase()) && !window.confirm(`A template called "${name}" already exists. Replace it with this guide's details?`)) return null;
  const doc = Object.fromEntries(TPL_KEYS.map((k) => [k, $('#' + Object.keys(DOC_FIELDS).find((i) => DOC_FIELDS[i] === k)).value]));
  const prev = gtpl.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const t = cleanTpl({ id: prev && prev.id, name, doc, themeId: session && session.themeId, revisions: withRevs ? readRevRows() : [] });
  gtpl = prev ? gtpl.map((x) => (x === prev ? t : x)) : [...gtpl, t];
  await saveTpls();
  fillTplSel(t.id);
  return !!prev;
}
$('#tplNew').addEventListener('click', async () => {
  const name = $('#tplName').value.trim();
  if (!name) { tplMsg('Type a template name first.'); $('#tplName').focus(); return; }
  const upd = await saveGuideAsTemplate(name, $('#tplRevs').checked);
  if (upd === null) return;
  $('#tplName').value = '';
  tplMsg(upd ? 'Template updated.' : 'Template saved.');
});
// ---- Guide details: apply or save a template without leaving the dialog
const gdMsg = (m) => { $('#gdTplMsg').textContent = m; };
function fillGdTpl() {
  const el = $('#gdTplSel');
  const tplOpts = () => (team.templates.length ? [h('optgroup', { label: 'My templates' }, ...gtpl.map((t) => h('option', { value: t.id }, t.name))), h('optgroup', { label: 'Shared templates' }, ...team.templates.map((t) => h('option', { value: t.id }, t.name)))] : gtpl.map((t) => h('option', { value: t.id }, t.name)));
  el.replaceChildren(h('option', { value: '' }, allTpls().length ? 'Apply a template\u2026' : 'No templates yet'), ...tplOpts());
  el.value = ''; el.disabled = !allTpls().length;
  const o = $('#tplOfferSel');
  o.replaceChildren(h('option', { value: '' }, 'Choose\u2026'), ...tplOpts());
}
// Fill the guide from a template. Blank fields are filled; fields that already have different text are replaced only if overwrite is true.
function tplConflicts(x, t) { const d = x.doc || {}; return TPL_KEYS.filter((k) => t.doc[k] && String(d[k] || '').trim() && String(d[k]).trim() !== t.doc[k].trim()); }
async function applyTplToGuide(t, overwrite) {
  const d = { ...(session.doc || {}) };
  for (const k of TPL_KEYS) if (t.doc[k] && (overwrite || !String(d[k] || '').trim())) d[k] = t.doc[k];
  if (t.revisions.length && (overwrite || !(d.revisions || []).length)) d.revisions = t.revisions.map((r) => ({ ...r }));
  session.doc = d;
  if (t.themeId && themeById(t.themeId)) session.themeId = t.themeId;
  await db.putSession(session);
  const inList = sessions.find((q) => q.id === session.id);
  if (inList && inList !== session) { inList.doc = session.doc; inList.themeId = session.themeId; }
  fillGuideSettings(); fillThemeSelects(); updateMd(); renderRecs();
}
async function pickTemplate(id) {
  const t = allTpls().find((x) => x.id === id);
  if (!t || !session) return false;
  await ensureDoc();
  const c = tplConflicts(session, t);
  const over = c.length ? window.confirm(`Replace ${c.length} filled field${c.length === 1 ? '' : 's'} with the text from "${t.name}"? Choose Cancel to fill only the empty fields.`) : false;
  await applyTplToGuide(t, over);
  return c.length ? (over ? `Applied "${t.name}". ${c.length} filled field${c.length === 1 ? '' : 's'} replaced.` : `Applied "${t.name}" to the empty fields. Filled fields kept.`) : `Applied "${t.name}".`;
}
$('#gdTplSel').addEventListener('change', async () => {
  const id = $('#gdTplSel').value; if (!id) return;
  const m = await pickTemplate(id); $('#gdTplSel').value = '';
  if (m) gdMsg(m);
});
$('#gdTplSave').addEventListener('click', () => { $('#gdTplSaveRow').hidden = false; $('#gdTplName').focus(); });
$('#gdTplCancel').addEventListener('click', () => { $('#gdTplSaveRow').hidden = true; $('#gdTplName').value = ''; });
$('#gdTplOk').addEventListener('click', async () => {
  const name = $('#gdTplName').value.trim();
  if (!name) { gdMsg('Type a template name first.'); $('#gdTplName').focus(); return; }
  if (!session) return;
  await ensureDoc(); saveGuideDetails();
  const upd = await saveGuideAsTemplate(name, $('#gdTplRevs').checked);
  if (upd === null) return;
  $('#gdTplSaveRow').hidden = true; $('#gdTplName').value = ''; $('#gdTplRevs').checked = false;
  gdMsg(upd ? `Updated template "${name}".` : `Saved template "${name}".`);
});
$('#gdTplManage').addEventListener('click', () => openTemplates('manage'));
$('#tplManage').addEventListener('click', () => openTemplates('manage'));
// ---- offer a template on a new recording
let offerFor = null;
function offerTemplate() {
  if (!session || !allTpls().length) { $('#tplOffer').hidden = true; return; }
  offerFor = session.id; fillGdTpl(); $('#tplOffer').hidden = false;
}
$('#tplOfferX').addEventListener('click', () => { $('#tplOffer').hidden = true; });
$('#tplOfferGo').addEventListener('click', async () => {
  const id = $('#tplOfferSel').value; if (!id || !session || session.id !== offerFor) return;
  const m = await pickTemplate(id); $('#tplOffer').hidden = true; if (m) setStatus(m);
});
let tplCtx = 'guide';
let teRevs = [];
const teFields = { system: '#teSystem', owner: '#teOwner', tags: '#teTags', description: '#teDesc', scope: '#teScope', roles: '#teRoles', prerequisites: '#tePrereq', approver: '#teApprover', notes: '#teNotes', references: '#teRefs' };
function fillTplEdit() {
  const t = gtpl.find((x) => x.id === $('#tplSel').value);
  $('#tplEdit').hidden = !t;
  if (!t) return;
  $('#teName').value = t.name;
  for (const [k, id] of Object.entries(teFields)) $(id).value = t.doc[k] || '';
  $('#teReview').replaceChildren(...[...$('#docReviewEvery').options].map((o) => h('option', { value: o.value }, o.value ? o.textContent : 'Leave unchanged')));
  $('#teReview').value = t.doc.reviewEvery || '';
  $('#teTheme').replaceChildren(h('option', { value: '' }, 'Leave the guide\u2019s style'), ...allThemes().map((x) => h('option', { value: x.id }, x.name)));
  $('#teTheme').value = t.themeId && themeById(t.themeId) ? t.themeId : '';
  teRevs = t.revisions.map((r) => ({ ...r }));
  $('#teRevInfo').textContent = teRevs.length ? `${teRevs.length} revision row${teRevs.length === 1 ? '' : 's'} included` : 'No revision rows';
  $('#teRevClear').hidden = !teRevs.length;
}
$('#tplSel').addEventListener('change', fillTplEdit);
$('#teRevClear').addEventListener('click', () => { teRevs = []; $('#teRevInfo').textContent = 'Revision rows will be removed when you save'; $('#teRevClear').hidden = true; });
$('#teSave').addEventListener('click', async () => {
  const t = gtpl.find((x) => x.id === $('#tplSel').value);
  if (!t) return;
  const name = $('#teName').value.trim();
  if (!name) { tplMsg('A template needs a name.'); $('#teName').focus(); return; }
  if (gtpl.some((x) => x !== t && x.name.toLowerCase() === name.toLowerCase())) { tplMsg('Another template already has that name.'); return; }
  const doc = {};
  for (const [k, id] of Object.entries(teFields)) doc[k] = $(id).value;
  doc.reviewEvery = $('#teReview').value;
  const n = cleanTpl({ id: t.id, name, doc, themeId: $('#teTheme').value, revisions: teRevs });
  gtpl = gtpl.map((x) => (x === t ? n : x));
  await saveTpls();
  fillTplSel(n.id); fillTplEdit();
  tplMsg(`Saved changes to "${n.name}".`);
});
$('#tplBlank').addEventListener('click', async () => {
  const name = $('#tplName').value.trim();
  if (!name) { tplMsg('Type a template name first.'); $('#tplName').focus(); return; }
  if (gtpl.some((t) => t.name.toLowerCase() === name.toLowerCase())) { tplMsg('A template with that name already exists. Choose it above to edit it.'); return; }
  const t = cleanTpl({ name, doc: {}, themeId: '', revisions: [] });
  gtpl = [...gtpl, t]; await saveTpls(); fillTplSel(t.id); fillTplEdit(); $('#tplName').value = '';
  tplMsg('Blank template created. Fill in its contents below, then Save changes.');
});
function applyTplTo(x, t) {
  const d = { ...(x.doc || {}) };
  for (const k of TPL_KEYS) if (t.doc[k]) d[k] = t.doc[k];
  if (t.revisions.length) d.revisions = t.revisions.map((r) => ({ ...r }));
  x.doc = d;
  if (t.themeId && themeById(t.themeId)) x.themeId = t.themeId;
}
$('#tplApply').addEventListener('click', async () => {
  const t = gtpl.find((x) => x.id === $('#tplSel').value);
  if (!t) { tplMsg('Choose a template first.'); return; }
  const targets = tplCtx === 'library' ? libSel().map((r) => r.rec) : session ? [session] : [];
  if (!targets.length) { tplMsg('Select one or more guides in the Library first.'); return; }
  if (targets.length > 1 && !window.confirm(`Apply "${t.name}" to ${targets.length} guides? Fields it fills in will replace the current text.`)) return;
  for (const x of targets) {
    applyTplTo(x, t);
    await db.putSession(x);
    const inList = sessions.find((q) => q.id === x.id);
    if (inList && inList !== x) { inList.doc = x.doc; inList.themeId = x.themeId; }
    if (session && x.id === session.id && x !== session) { session.doc = x.doc; session.themeId = x.themeId; }
  }
  if (session) { fillGuideSettings(); fillThemeSelects(); updateMd(); }
  renderRecs();
  if ($('#libDlg').open) await libReload();
  tplMsg(targets.length > 1 ? `Applied "${t.name}" to ${targets.length} guides.` : `Applied "${t.name}". Fields it leaves blank keep their current text.`);
});
async function openTemplates(ctx) {
  tplCtx = ctx === 'library' ? 'library' : 'guide';
  const lib_ = ctx === 'library';
  if (!lib_ && session) { await ensureDoc(); fillGuideSettings(); }
  $('#tplNew').hidden = true; $('#tplRevs').parentElement.hidden = true;
  $('#tplDefaultGrp').hidden = lib_ || !session;
  $('#tplApply').hidden = !lib_;
  $('#tplCtxNote').textContent = lib_ ? (lib.sel.size ? `${lib.sel.size} guide${lib.sel.size === 1 ? '' : 's'} selected in the Library.` : 'Select guides in the Library, then apply a template to them. To save a template, open a guide and use Save as template in Guide details.') : 'To apply or save a template, open a guide and use Guide details.';
  $('#tplApply').textContent = 'Apply to selected guides';
  tplMsg(''); $('#tplMsg').textContent = '';
  fillTplSel();
  if (!$('#tplDlg').open) $('#tplDlg').showModal();
}
$('#libTpl').addEventListener('click', () => openTemplates('library'));
$('#tplGo').addEventListener('click', (e) => { e.preventDefault(); $('#tplDlg').close(); });
$('#tplDel').addEventListener('click', async () => {
  const t = gtpl.find((x) => x.id === $('#tplSel').value);
  if (!t) { tplMsg('Choose a template first.'); return; }
  if (!window.confirm(`Delete the template "${t.name}"? This can't be undone.`)) return;
  gtpl = gtpl.filter((x) => x !== t);
  await saveTpls();
  fillTplSel('');
  tplMsg(`Deleted "${t.name}".`);
});
$('#tplExp').addEventListener('click', () => {
  const t = gtpl.find((x) => x.id === $('#tplSel').value);
  const payload = t ? { runbookTemplate: 1, ...t } : { runbookTemplates: 1, list: gtpl };
  if (!t && !gtpl.length) { tplMsg('Nothing to export yet.'); return; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' }));
  const a = h('a', { href: url, download: t ? `${slug(t.name) || 'template'}.template.json` : 'templates.json' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  tplMsg(t ? 'Exported the selected template.' : 'Exported all templates.');
});
$('#tplImp').addEventListener('click', () => $('#tplFile').click());
$('#tplFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    const incoming = j.runbookTemplate ? [j] : j.runbookTemplates && Array.isArray(j.list) ? j.list : null;
    if (!incoming) throw new Error('not a Runbook Recorder template file');
    let n = 0;
    for (const raw of incoming.slice(0, 50)) {
      const t = cleanTpl(raw);
      if (gtpl.some((x) => x.id === t.id)) t.id = cleanTpl({}).id;
      t.name = uniqueName(t.name, gtpl.map((x) => x.name), 60);
      gtpl.push(t); n++;
    }
    await saveTpls();
    fillTplSel();
    tplMsg(`Imported ${n} template${n === 1 ? '' : 's'}.`);
  } catch (err) { tplMsg(`Could not import: ${err.message}`); }
});

// flow diagram picture for the exports (only when the theme asks for it)
async function flowFor(kind) {
  const th = curTheme();
  const list = exportSteps();
  if (!th.flow || !list.length || list.length > FLOW_MAX_STEPS) return null;
  const f = flowSvg(list.map((s) => { const dc = decisionOf(s); return { section: sectionOf(s), title: s.title, decision: dc }; }), { accent: th.accent || '#2a5bd7' });
  if (kind === 'svg') return f;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(f.svg);
  await img.decode();
  const k = 2, c = document.createElement('canvas');
  c.width = f.w * k; c.height = f.h * k;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => (kind === 'jpeg' ? c.toBlob(r, 'image/jpeg', 0.92) : c.toBlob(r, 'image/png')));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return kind === 'jpeg' ? { bytes, w: c.width, h: c.height, cw: f.w, ch: f.h } : { ext: 'png', bytes, w: Math.min(f.w, 560), h: Math.round(f.h * Math.min(1, 560 / f.w)) };
}

function updateReviewNote() {
  const rs = reviewStatus({ reviewEvery: $('#docReviewEvery').value, reviewed: $('#docReviewed').value });
  $('#docReviewNote').textContent = rs.state === 'off' ? 'Choose a period to be reminded in the Library when this guide is due for review.' : rs.state === 'never' ? 'Set a Last reviewed date to start the clock.' : rs.state === 'due' ? `Review overdue since ${rs.due}.` : `Next review ${rs.due}.`;
}
$('#settingsDlg').addEventListener('input', updateReviewNote);
$('#settingsDlg').addEventListener('change', updateReviewNote);
function fillRevRows(rows) {
  const box = $('#revRows');
  box.replaceChildren();
  rows.forEach((r) => addRevRow(r));
}
function addRevRow(r = {}) {
  const ch = (k, ph, cls) => h('input', { type: 'text', 'data-k': k, placeholder: ph, value: r[k] || '', class: cls || '', maxlength: k === 'change' ? 300 : 60 });
  const row = h('div', { class: 'rev-row' }, ch('v', '1.0'), ch('date', 'yyyy-mm-dd'),
    h('button', { type: 'button', class: 'ico danger', title: 'Remove this revision', 'aria-label': 'Remove revision', onclick: () => { row.remove(); saveGuideDetails(); } }, '✕'),
    ch('author', 'Author'), ch('change', 'What changed', 'rev-ch'));
  row.addEventListener('input', () => saveGuideDetailsSoon());
  $('#revRows').append(row);
  return row;
}
function readRevRows() {
  return [...document.querySelectorAll('#revRows .rev-row')].map((row) => {
    const o = {};
    row.querySelectorAll('input[data-k]').forEach((i) => { o[i.dataset.k] = i.value.trim(); });
    return o;
  }).filter((o) => o.v || o.date || o.author || o.change);
}
let revTimer = null;
function saveGuideDetailsSoon() { clearTimeout(revTimer); revTimer = setTimeout(saveGuideDetails, 600); }
$('#revAdd').addEventListener('click', () => {
  const rows = $('#revRows').children.length, last = readRevRows().slice(-1)[0];
  const next = last && /^\d+(\.\d+)*$/.test(last.v) ? last.v.replace(/(\d+)$/, (m) => String(Number(m) + 1)) : '1.0';
  const row = addRevRow({ v: rows ? next : '1.0', date: new Date().toLocaleDateString('en-CA'), author: (session && session.doc && session.doc.owner) || '' });
  row.querySelector('[data-k=change]').focus();
});
async function saveGuideDetails() {
  const sess = session;
  if (!sess) return;
  const doc = { ...(sess.doc || {}) };
  for (const [id, key] of Object.entries(DOC_FIELDS)) doc[key] = $('#' + id).value;
  doc.reviewed = checkReviewed() || '';
  doc.revisions = readRevRows();
  if (!doc.revisions.length) delete doc.revisions;
  if (JSON.stringify(doc) === JSON.stringify(sess.doc || {})) return;
  sess.doc = doc;
  await db.putSession(sess);
  { const inList = sessions.find((x) => x.id === sess.id); if (inList && inList !== sess) inList.doc = doc; renderRecs(); }
  if (sess === session) { updateMd(); setStatus('Guide details saved.'); }
  refreshExpPreview();
}
$('#settingsGo').addEventListener('click', async (e) => {
  e.preventDefault();
  await saveGuideDetails();
  $('#settingsDlg').close();
});
{
  const dlg = $('#settingsDlg');
  dlg.addEventListener('change', () => saveGuideDetails()); // runs before a click elsewhere switches recording
  dlg.addEventListener('focusout', () => saveGuideDetails());
  dlg.addEventListener('cancel', () => { saveGuideDetails(); });
}
// Cancel, Esc or any other way out puts the saved accent back
$('#appDlg').addEventListener('close', () => { if (window.RRTheme && (!sameHex(accentPick, accentSaved) || !sameHex(secPick, secSaved))) { window.RRTheme.applyAccent(accentSaved, secSaved); accentPick = accentSaved; secPick = secSaved; } });
$('#capTest').addEventListener('click', () => V2.testCapture($('#capOut')));
$('#appGo').addEventListener('click', async (e) => {
  e.preventDefault();
  if (window.RRTheme) { window.RRTheme.setAccent(accentPick, secPick); accentSaved = accentPick; secSaved = secPick; }
  await db.setMeta('accents', savedPairs); // before close, or the close handler would undo it
  $('#appDlg').close();
  exp = { linkStyle: $('#expStyle').value, imageDir: $('#expDir').value.trim(), prefix: $('#expPrefix').checked, frontmatter: $('#expFront').checked, flow: $('#expFlowOn').checked,
    maxWidth: Math.max(0, Math.round(Number($('#expMax').value) || 0)), border: $('#expBorder').checked, shadow: $('#expShadow').checked, pdf: $('#expPdfSave').checked, callouts: $('#expCallout').value, noUrls: $('#expNoUrls').checked, remind: $('#expRemind').checked,
    capDelay: Number($('#capDelay').value) || 0, trashDays: Number($('#trashDays').value) || 0, shot: $('#shotQ').value, dateFmt: $('#dateFmt').value, author: $('#defOwner').value.trim().slice(0, 80) };
  chrome.storage.local.set({ shot: exp.shot });
  purgeTrash();
  const { narr } = await chrome.storage.local.get('narr');
  await chrome.storage.local.set({ narr: { on: false, transcribe: false, ...(narr || {}), lead: Math.min(10, Math.max(0, Number($('#narrLead').value) || 0)), transcribe: $('#narrTranscribe').checked } });
  const dict = { enabled: $('#dictOn').checked, lang: $('#dictLang').value };
  setDictation(dict);
  window.rrSetTheme($('#theme').value);
  const wantIcons = $('#annTools').value === 'icons';
  const iconsChanged = wantIcons !== annIcons;
  annIcons = wantIcons;
  await Promise.all([db.setMeta('exp', exp), db.setMeta('dict', dict), db.setMeta('annIcons', annIcons), db.setMeta('clickCrop', $('#clickCrop').checked), db.setMeta('navSteps', $('#navSteps').checked)]);
  if (iconsChanged && session) renderAll();
  updateMd();
  setStatus('Settings saved.');
});
// Last reviewed: always yyyy-mm-dd (a plain text box, because the browser's date picker follows the computer's regional format)
const isoDate = (t) => {
  const s = String(t || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s) || /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return s ? null : '';
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
const checkReviewed = () => {
  const el = $('#docReviewed'), v = isoDate(el.value);
  el.classList.toggle('bad', v === null);
  if (v) el.value = v;
  return v;
};
$('#docReviewed').addEventListener('change', checkReviewed);
$('#docEffective').addEventListener('change', () => { const el = $('#docEffective'), v = isoDate(el.value); el.classList.toggle('bad', v === null); if (v) el.value = v; });
$('#docReviewedToday').addEventListener('click', () => { setTimeout(updateReviewNote, 0); $('#docReviewed').value = new Date().toLocaleDateString('en-CA'); checkReviewed(); });
$('#settingsDlg').addEventListener('close', () => { $('#tplMsg').textContent = ''; });
// mic buttons on the longer guide-detail fields
for (const id of ['docDesc', 'docScope', 'docRoles', 'docSystem', 'docPrereq', 'docNotes', 'docRefs']) {
  const el = $('#' + id);
  const lab = el.closest('label');
  lab.classList.add('hasmic');
  lab.append(micButton(el, (m) => { $('#tplMsg').textContent = m; }));
}

// ---------- sidebar: recordings, step outline, drag to reorder ----------
const sideThumbs = new Map(); // step id -> { blob, url }
let outlineSig = '';
let sideDrag = null;
const sideEl = $('#side');
$('#sideFind').title = 'Find a recording';
$('#fmtB').title = `Bold (${keyHint('Ctrl+B')})`;
$('#fmtI').title = `Italic (${keyHint('Ctrl+I')})`;
$('#prefBtn').title = "Settings, user guide, what's new and about. Press ? for keyboard shortcuts.";
$('#sideKbd').textContent = isMac ? '⌘K' : 'Ctrl K';
$('#sideVer').textContent = (chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version);

const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17.2 6.6 20.2l1.1-6.1L3.2 9.9l6.1-.8z"/></svg>';
const RESTORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/></svg>';
let recView = 'all';
const recLive = () => sessions.filter((x) => !x.trashed);
const recInView = () => (recView === 'trash' ? sessions.filter((x) => x.trashed) : recView === 'starred' ? recLive().filter((x) => x.starred) : recLive());
function fillSideFolders() {
  const el = $('#sideFolder');
  const all = [...new Set([...folderMeta, ...sessions.filter((x) => !x.trashed).map((x) => x.folder).filter(Boolean)].flatMap((f) => f.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))].sort((a, b) => a.localeCompare(b));
  const sig = all.join('|');
  el.hidden = !all.length;
  if (el.dataset.sig === sig) return;
  const keep = el.value;
  el.dataset.sig = sig;
  el.replaceChildren(h('option', { value: '' }, 'All folders'), h('option', { value: '\u0000none' }, 'No folder'), ...all.map((f) => h('option', { value: f }, `${'\u2003'.repeat(f.split('/').length - 1)}${f.split('/').pop()}`)));
  el.value = [...el.options].some((o) => o.value === keep) ? keep : '';
}
let folderMeta = [];
db.getMeta('folders').then((v) => { folderMeta = v || []; renderRecs(); }).catch(() => {});
function renderRecs() {
  const list = $('#recList');
  if (!list) return;
  const q = $('#sideFind').value.trim().toLowerCase();
  list.replaceChildren();
  const trashed = sessions.filter((x) => x.trashed).length;
  $('#trashN').textContent = trashed ? String(trashed) : '';
  for (const t of $('#recTabs').querySelectorAll('button')) {
    const on = t.dataset.v === recView;
    t.classList.toggle('a', on);
    t.setAttribute('aria-selected', String(on));
  }
  $('#recHead').textContent = recView === 'trash' ? 'Trash' : recView === 'starred' ? 'Starred' : 'Guides';
  $('#recImport').hidden = recView === 'trash';
  $('#recEmpty').hidden = !(recView === 'trash' && trashed);
  fillSideFolders();
  const sf = $('#sideFolder').value;
  const pool = recInView().filter((x) => !sf || (sf === '\u0000none' ? !x.folder : x.folder === sf || (x.folder || '').startsWith(`${sf}/`)));
  const shown = pool.filter((x) => !q || `${x.name} ${(x.doc && x.doc.system) || ''} ${(x.doc && x.doc.tags) || ''}`.toLowerCase().includes(q));
  for (const x of shown) {
    if (recView === 'trash') {
      const row = h('div', { class: 'rec gone', tabindex: '0', title: `${x.name} (in the Trash)`, 'data-rid': x.id }, h('span', { class: 'rn' }, x.name));
      const rest = h('button', { type: 'button', class: 'rrest', title: 'Restore', 'aria-label': 'Restore recording', onclick: (e) => { e.stopPropagation(); restoreSession(x); } });
      setSvg(rest, RESTORE);
      const del = h('button', { type: 'button', class: 'rdel', title: 'Delete for good', 'aria-label': 'Delete for good', onclick: (e) => { e.stopPropagation(); askDelete([x]); } });
      setSvg(del, TRASH);
      row.append(rest, del);
      list.append(row);
      continue;
    }
    const active = session && x.id === session.id;
    const row = h('div', { class: `rec${active ? ' a' : ''}`, tabindex: '0', role: 'button', title: x.name, 'data-rid': x.id,
      onclick: () => { if (!session || x.id !== session.id) loadSession(x.id); } }, h('span', { class: 'rn' }, x.name));
    const star = h('button', { type: 'button', class: `rstar${x.starred ? ' on' : ''}`, title: x.starred ? 'Remove the star' : 'Star this recording', 'aria-label': x.starred ? 'Remove the star' : 'Star this recording', 'aria-pressed': String(!!x.starred),
      onclick: (e) => { e.stopPropagation(); toggleStar(x); } });
    setSvg(star, STAR);
    { const rs = reviewStatus(x.doc); if (rs.state === 'due' || rs.state === 'never') row.append(h('span', { class: 'rbadge', title: rs.state === 'never' ? 'A review period is set but this guide has no Last reviewed date' : `Review was due ${rs.due}` }, rs.state === 'never' ? 'Not reviewed' : 'Review due')); }
    row.append(star);
    if (active) {
      const del = h('button', { type: 'button', class: 'rdel', title: 'Move to Trash', 'aria-label': 'Move to Trash',
        onclick: (e) => { e.stopPropagation(); trashSession(x); } });
      setSvg(del, TRASH);
      row.append(del);
    }
    list.append(row);
  }
  if (!shown.length) {
    const none = recView === 'trash' ? 'The Trash is empty. Deleted guides wait here until you empty it.' : recView === 'starred' ? 'No starred guides. Click the star next to a guide to pin it here.' : 'No guides yet.';
    list.append(h('div', { class: 'sidehint' }, pool.length ? 'No recordings match.' : none));
  }
  updateGuideHeader();
}
// Current-guide header: the open guide's name with star and Trash, and a switcher popover that holds the full guide list
const guidePop = $('#guidePop');
function setGuidePop(open) {
  guidePop.hidden = !open;
  $('#guideSwitch').setAttribute('aria-expanded', String(open));
}
function updateGuideHeader() {
  const nm = $('#guideName');
  if (!nm) return;
  nm.textContent = session ? session.name : 'No guide open';
  fillThemeSelects();
  $('#guideSwitch').title = session ? `${session.name}. Open the command palette (${isMac ? '\u2318K' : 'Ctrl K'})` : 'Open the command palette';
}
$('#guideSwitch').addEventListener('click', () => { setGuidePop(false); palette.open(); });
document.addEventListener('pointerdown', (e) => { if (!guidePop.hidden && !e.target.closest('#curWrap')) setGuidePop(false); });
guidePop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setGuidePop(false); $('#guideSwitch').focus(); } });
guidePop.addEventListener('click', (e) => { if (e.target.closest('.rec') && !e.target.closest('button')) setGuidePop(false); });
async function toggleStar(x) {
  x.starred = !x.starred;
  await db.putSession(x);
  renderRecs();
}
async function trashSession(x) {
  const { rec } = await chrome.storage.local.get('rec');
  if (rec && rec.active && rec.sessionId === x.id) { setStatus('Stop recording before moving this recording to the Trash.'); return; }
  flushDirty();
  x.trashed = Date.now();
  await db.putSession(x);
  if (session && session.id === x.id) { const next = recLive()[0]; await loadSession(next ? next.id : null); } else renderRecs();
  setStatus(`Moved "${x.name}" to the Trash. Open Trash in the sidebar to restore it.`);
}
async function restoreSession(x) {
  delete x.trashed;
  await db.putSession(x);
  if (!session) await loadSession(x.id); else renderRecs();
  setStatus(`Restored "${x.name}".`);
}
// Guides left in the Trash longer than the chosen time are deleted for good (never by default)
async function purgeTrash() {
  const days = Number(exp.trashDays) || 0;
  if (!days) return;
  const cut = Date.now() - days * 86400000;
  const old = sessions.filter((x) => x.trashed && x.trashed < cut);
  if (!old.length) return;
  const { rec } = await chrome.storage.local.get('rec');
  for (const x of old) { if (rec && rec.active && rec.sessionId === x.id) continue; await db.deleteSession(x.id); }
  sessions = await db.listSessions();
  if (session && !sessions.some((x) => x.id === session.id)) await loadSession(recLive()[0] ? recLive()[0].id : null); else renderRecs();
}
let delQueue = [];
function askDelete(list) {
  delQueue = list;
  const one = list.length === 1;
  $('#delTitle').textContent = one ? 'Delete this recording for good?' : `Delete ${list.length} recordings for good?`;
  $('#delBody').textContent = one ? `"${list[0].name}" and all its steps will be deleted. This can't be undone. Use Back up or restore in Settings first if you want a copy.` : 'They and all their steps will be deleted. This can\'t be undone.';
  $('#delDlg').showModal();
}
$('#recTabs').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button[data-v]');
  if (!b) return;
  recView = b.dataset.v;
  renderRecs();
});
$('#recEmpty').addEventListener('click', () => askDelete(sessions.filter((x) => x.trashed)));
$('#sideFolder').addEventListener('change', renderRecs);
$('#sideFind').addEventListener('input', renderRecs);
$('#sideFind').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; renderRecs(); e.target.blur(); }
  else if (e.key === 'Enter') { const first = $('#recList .rec'); if (first) first.click(); e.target.blur(); }
});
$('#recList').addEventListener('keydown', (e) => {
  const row = e.target.closest && e.target.closest('.rec');
  if (!row) return;
  const rows = [...$('#recList').querySelectorAll('.rec')], i = rows.indexOf(row);
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); (rows[i + 1] || row).focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); (rows[i - 1] || row).focus(); }
});

const setSide = (collapsed, keep) => {
  sideEl.classList.toggle('collapsed', collapsed);
  const b = $('#sideToggle');
  b.title = b.ariaLabel = collapsed ? 'Expand the sidebar' : 'Collapse the sidebar';
  b.setAttribute('aria-expanded', String(!collapsed));
  if (!keep) { try { localStorage.setItem('rrSide', collapsed ? '1' : '0'); } catch (e) { /* storage unavailable */ } }
};
{
  let saved = null;
  try { saved = localStorage.getItem('rrSide'); } catch (e) { /* storage unavailable */ }
  setSide(saved === null ? window.innerWidth < 1300 : saved === '1', true);
}
$('#sideToggle').addEventListener('click', () => setSide(!sideEl.classList.contains('collapsed')));
// a window made narrow after opening folds the sidebar away too, unless you have chosen how you want it
window.addEventListener('resize', () => { let saved = null; try { saved = localStorage.getItem('rrSide'); } catch (e) { /* storage unavailable */ } if (saved === null && window.innerWidth < 900 && !sideEl.classList.contains('collapsed')) setSide(true, true); });
// ---------- Command palette (Ctrl/Cmd K) ----------
const palette = initPalette({ dlg: $('#palette'), input: $('#palIn'), list: $('#palList'), items: () => paletteItems() });
function openGuideList(view) { if (sideEl.classList.contains('collapsed')) setSide(false); if (view) { recView = view; renderRecs(); } setGuidePop(true); $('#sideFind').focus(); }
async function guideDetailsAt(tab) { await showGuidePanel(); gdTab(tab); }
function clickIf(sel) { const b = $(sel); if (b && !b.disabled) b.click(); }
const stepHasText = (s) => !!String(s.text || '').trim();
function gotoNextEmpty() {
  const list = steps.filter((s) => !s.hidden && !stepHasText(s));
  if (!list.length) { setStatus('Every step has text.'); return; }
  const cur = document.activeElement && document.activeElement.closest && document.activeElement.closest('.card');
  const curId = cur && cur.dataset.id;
  const i = steps.findIndex((s) => String(s.id) === String(curId));
  const next = steps.slice(i + 1).find((s) => list.includes(s)) || list[0];
  const card = stepsRoot().querySelector(`.card[data-id="${next.id}"]`);
  if (card) { card.scrollIntoView({ block: 'start' }); const t = card.querySelector('textarea, [contenteditable]'); if (t) t.focus({ preventScroll: true }); }
}
async function imageInfo(st) {
  const el = $('#inspImg'); if (!el) return;
  el.textContent = '';
  if (!st || !st.image) return;
  try { const b = await createImageBitmap(st.image); const w = b.width, hh = b.height; b.close(); if ($('#inspImg') && whoStep(inspCard) === st) el.textContent = `Screenshot ${w} \u00d7 ${hh} px \u00b7 ${st.image.size >= 1048576 ? (st.image.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(st.image.size / 1024)) + ' KB'}`; } catch (e) { /* not an image */ }
}
function paletteItems() {
  const out = [];
  const add = (kind, label, sub, run, more = '', key = '') => out.push({ kind, label, sub, run, more, key: key || `${kind}:${label}` });
  const has = !!session;
  const live = recLive().slice().sort((a, b) => (b.created || 0) - (a.created || 0));
  for (const s of live) add('Guide', s.name, s === session ? 'Open now' : (s.folder || ''), () => loadSession(s.id), 'open switch guide recording', `guide:${s.id}`);
  if (has) steps.forEach((s, i) => add('Step', `${i + 1}. ${noteOf(s)}`, sectionOf(s) || '', () => {
    const card = stepsRoot().querySelector(`.card[data-id="${s.id}"]`);
    if (card) { card.scrollIntoView({ block: 'start' }); const t = card.querySelector('textarea, [contenteditable]'); if (t) t.focus({ preventScroll: true }); }
  }, 'go to jump step', `step:${s.id}`));
  add('Go to', 'Library', 'Browse, filter and export all your guides', () => libOpen(), 'guides all');
  add('Go to', 'Starred guides', 'Your starred guides', () => openGuideList('starred'), 'favourites favorites');
  add('Go to', 'Trash', 'Deleted guides stay here until you delete them for good', () => openGuideList('trash'), 'deleted bin');
  add('Go to', 'Manage guides', 'The full guide list with folders, stars and Trash', () => openGuideList('all'), 'folders list');
  add('Action', 'Import a guide', 'Open a .runbook file', () => $('#recImport').click(), 'runbook file open');
  for (const [t, label, sub] of [['general', 'General', 'Appearance, theme, accent colour'], ['recording', 'Recording & editing', 'Screenshots, capture, editing defaults'], ['export', 'Save & export', 'Export folder, sync folder, shared styles'], ['system', 'System', 'Publishing, diagnostics, version, backup']])
    add('Settings', label, sub, () => openAppSettings(t), 'preferences options');
  add('Settings', 'Sync folder', 'Keep guides in a folder (OneDrive, SharePoint)', () => openAppSettings('export'), 'onedrive library backup');
  add('Settings', 'Screen capture', 'Countdown and delay for capturing a window', () => openAppSettings('recording'), 'window capture screen share');
  add('Settings', 'Test screen capture', 'Check this browser lets you capture a window', () => openAppSettings('system'), 'diagnostic');
  add('Settings', 'Publish shared styles and templates', 'Write your styles and templates to a shared folder', () => openAppSettings('system'), 'team admin');
  add('Settings', 'Back up or restore', 'Save everything to a file, or bring it back', () => openAppSettings('system'), 'backup export import');
  add('Settings', 'System', 'Publishing, diagnostics, version, backup and bulk settings', () => openAppSettings('system'), 'publish diagnostic version support admin');
  add('Settings', 'Copy diagnostic information', 'A short summary for a support email', () => { openAppSettings('system').then(() => $('#diagCopy').click()); }, 'support debug info');
  if (has) {
    for (const [t, label, sub] of [['details', 'Details', 'Owner, system, tags, review date'], ['content', 'Content', 'Prerequisites, purpose, notes'], ['revisions', 'Revisions', 'Revision history table'], ['vars', 'Placeholders', 'Values that fill in {{name}} throughout the guide'], ['versions', 'Versions', 'Save, compare and restore versions']])
      add('Guide details', label, sub, () => guideDetailsAt(t), 'settings guide');
    add('Export', 'Preview & export', 'See the guide, choose options, then download', () => openExport('doc'), 'download preview');
    for (const [label, sub, more] of [['PDF', 'Fixed layout for printing or sending', 'pdf print'], ['Word (.docx)', 'Editable document', 'word docx'], ['Web page (.html)', 'One file that opens in any browser', 'html web page'], ['Markdown', 'Text with images, for Obsidian or GitHub', 'md obsidian github']])
      add('Export', label, sub, async () => { await openExport('doc'); for (let i = 0; i < 30 && $('#expDlBtn').disabled; i++) await new Promise((r) => setTimeout(r, 100)); clickIf('#expDlBtn'); }, `${more} download`);
    add('Export', 'Video or GIF', 'Walk through the steps as a recording', () => openExport('vid'), 'movie animation mp4 webm');
    add('Export', 'Copy as text', 'Markdown, Mermaid flow, KBA HTML, Copilot', () => openExport('text'), 'clipboard kba servicenow loop copilot mermaid flow');
    add('Export', 'Save to folder', 'Markdown and images into your export folder', () => clickIf('#saveBtn'), 'markdown images');
    add('Export', 'Save as .runbook file', 'One file someone else can open and keep editing', () => clickIf('#recFileBtn'), 'share backup');
    add('Guide', 'Next step without text', 'Jump to the next step with no instruction', () => gotoNextEmpty(), 'empty missing blank instruction describe');
    add('Guide', 'Run this guide', 'Work through it one step at a time and keep a record', () => V2.openRun(), 'checklist execute');
    add('Guide', 'Record more steps', 'Onto the end of this guide', () => recordAfter(steps[steps.length - 1] || null), 'capture add');
    add('Guide', 'Merge recordings', 'Append other recordings to this guide', () => clickIf('#mergeBtn'), 'combine');
    add('Guide', 'Markdown preview', 'Show or hide the Markdown pane', () => clickIf('#toggleMd'), 'md');
    add('Guide', 'Step badges', 'Show step numbers on screenshots', () => clickIf('#numBadgesBtn'), 'numbers');
    add('Guide', 'Clear formatting from all steps', 'Bold, italic, strikethrough and code', () => clickIf('#clearAllFmt'), 'remove');
    add('Guide', 'Undo', 'Step back one change', () => clickIf('#undoBtn'), 'ctrl z');
    add('Guide', 'Redo', 'Step forward one change', () => clickIf('#redoBtn'), 'ctrl y');
  }
  for (const [v, label] of [['light', 'Light theme'], ['dark', 'Dark theme'], ['system', 'Follow the system theme']]) add('Theme', label, 'Colours', () => window.rrSetTheme(v), 'appearance colour mode');
  add('Help', 'User guide', 'Opens in a new tab', () => window.open(chrome.runtime.getURL('guide.html')), 'help manual docs');
  add('Help', "What's new", 'Opens in a new tab', () => { chrome.storage.local.set({ seenVersion: chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version }); window.open(chrome.runtime.getURL('changelog.html')); }, 'changelog release');
  add('Guide', 'New guide from a template', 'How-to, access request, troubleshooting, maintenance', () => openStarters(), 'starter outline blank new');
  add('Help', 'Quick tour', 'A few tips on using the editor', () => openTour(), 'tips walkthrough');
  add('Help', 'Keyboard shortcuts', 'Every shortcut', () => openKeys(), 'keys hotkeys');
  add('Help', 'About', 'Version and build date', () => clickIf('#aboutBtn'), 'version');
  return out;
}
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (palette.isOpen()) palette.close(); else palette.open();
  }
});

let lockNewBoxes = false;
chrome.storage.local.get('lockNew').then(({ lockNew }) => { lockNewBoxes = !!lockNew; });
const noteOf = (s) => oneLineSimple(stripMd(s.title)) || oneLineSimple(stripMd(String(s.text || '').split('\n')[0])) || 'Untitled step';
function thumbUrl(s) {
  let t = sideThumbs.get(s.id);
  if (!t || t.blob !== s.image) {
    if (t) URL.revokeObjectURL(t.url);
    t = { blob: s.image, url: URL.createObjectURL(s.image) };
    sideThumbs.set(s.id, t);
  }
  return t.url;
}
const sigOfOutline = () => (session ? session.id : 0) + '|' + steps.map((s) => `${s.id}:${sectionOf(s)}:${s.hidden ? 1 : 0}:${s.image ? (s.image.size || 1) : 0}`).join(',');
function syncOutline() {
  const sig = sigOfOutline();
  if (sig !== outlineSig) { renderOutline(); return; }
  for (const row of $('#outline').querySelectorAll('.srow[data-id]')) {
    const s = steps.find((x) => String(x.id) === row.dataset.id);
    const l = row.querySelector('.sl');
    if (s && l && l.textContent !== noteOf(s)) { l.textContent = noteOf(s); row.title = noteOf(s); }
  }
}
function renderOutline() {
  const box = $('#outline');
  if (!box) return;
  outlineSig = sigOfOutline();
  const keep = box.scrollTop;
  box.replaceChildren();
  for (const [id, t] of sideThumbs) if (!steps.some((s) => s.id === id)) { URL.revokeObjectURL(t.url); sideThumbs.delete(id); }
  if (!session || !steps.length) { box.append(h('div', { class: 'sidehint' }, session ? 'No steps yet.' : '')); return; }
  for (const s of steps) {
    const sec = sectionOf(s);
    if (sec) box.append(h('div', { class: 'srow sec', draggable: 'true', tabindex: '0', title: sec, 'data-sec': s.id }, h('span', { class: 'sl' }, sec)));
    box.append(h('div', { class: `srow${s.hidden ? ' hid' : ''}`, draggable: 'true', tabindex: '0', title: noteOf(s), 'data-id': s.id },
      h('span', { class: 'sn' }, s.hidden ? '–' : String(visNo(s))),
      s.image ? h('img', { class: 'sth', src: thumbUrl(s), loading: 'lazy', decoding: 'async', draggable: 'false', alt: '' }) : h('span', { class: 'sth empty' }),
      h('span', { class: 'sl' }, noteOf(s))));
  }
  box.scrollTop = keep;
  markOutline();
  syncPicked();
}
function markOutline() {
  const box = $('#outline');
  if (!box) return;
  let hit = null;
  for (const row of box.querySelectorAll('.srow[data-id]')) {
    const on = row.dataset.id === String(viewId);
    row.classList.toggle('a', on);
    if (on) hit = row;
  }
  if (hit) {
    const top = hit.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 4;
    else if (top + hit.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + hit.offsetHeight - box.clientHeight + 4;
  }
}
const cardOf = (s) => [...stepsRoot().querySelectorAll('.card')].find((c) => c.dataset.id === String(s.id));
let navUntil = 0;
function goStep(s) {
  const card = cardOf(s);
  if (!card) return;
  navUntil = Date.now() + 1200; // scroll tracking waits while the page scrolls to this step
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (card.__ann) activateCard(card);
  inspectCard(card);
  viewId = String(s.id);
  markOutline();
}
// Click a step to go to it. Shift+click selects the range from the last step you clicked, Ctrl/Cmd+click ticks or unticks one.
let selAnchor = null;
$('#outline').addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); }); // no text highlighting on a range click
$('#outline').addEventListener('click', (e) => {
  const row = e.target.closest && e.target.closest('.srow');
  if (!row) return;
  const s = steps.find((x) => String(x.id) === (row.dataset.id || row.dataset.sec));
  if (!s) return;
  if (e.shiftKey) {
    const from = steps.findIndex((x) => x.id === (selAnchor != null ? selAnchor : Number(viewId)));
    const to = steps.indexOf(s);
    const a = from < 0 ? to : from;
    if (!(e.ctrlKey || e.metaKey)) selected.clear();
    for (let i = Math.min(a, to); i <= Math.max(a, to); i++) selected.add(steps[i].id);
    updateMergeBar();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    if (selected.has(s.id)) selected.delete(s.id); else selected.add(s.id);
    selAnchor = s.id;
    updateMergeBar();
    return;
  }
  selAnchor = s.id;
  goStep(s);
});
{
  let raf = 0;
  const sync = () => {
    raf = 0;
    if (Date.now() < navUntil) return; // a click on the outline is scrolling the page: the step you picked stays current until it lands
    const cards = [...stepsRoot().querySelectorAll('.card')];
    if (!cards.length) return;
    // the current step is the one with the most of itself showing below the toolbar
    const top = $('#annHost').getBoundingClientRect().bottom, bottom = window.innerHeight;
    const shown = (c) => { const r = c.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, bottom) - Math.max(r.top, top)); };
    let cur = null, best = -1;
    for (const c of cards) { const v = shown(c); if (v > best) { best = v; cur = c; } if (c.getBoundingClientRect().top > bottom) break; }
    // a step that is mostly showing stays current until another clearly shows more (no flicker between two half-visible steps)
    const have = inspCard && inspCard.isConnected ? inspCard : null;
    if (have && cur !== have && shown(have) >= Math.min(120, best) && shown(have) >= best - 80) cur = have;
    // while you are working in a card or the inspector, that step stays current; scrolling only takes over otherwise
    const a = document.activeElement;
    if ($('#insp').contains(a) || (a && a.closest && a.closest('#steps .card'))) return;
    if (viewId !== cur.dataset.id) { viewId = cur.dataset.id; markOutline(); }
    inspectCard(cur);
    if (sharedTool === 'select' && cur.__ann) activateCard(cur); // the toolbar follows too, unless a draw tool is armed
  };
  window.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(sync); if (navUntil > Date.now()) navUntil = Math.max(navUntil, Date.now() + 250); }, { passive: true }); // keeps waiting while the smooth scroll is still moving
}

// Reordering from the outline. A section heading belongs to the first step under it, so a heading
// moves with its steps; moving a heading-holder out of a section passes the heading to the step after it.
function blockOf(st) {
  let a = steps.indexOf(st);
  while (a > 0 && !sectionOf(steps[a])) a--;
  let b = steps.indexOf(st) + 1;
  while (b < steps.length && !sectionOf(steps[b])) b++;
  return steps.slice(a, b);
}
function refreshCard(s) {
  const old = cardOf(s);
  if (!old) return;
  const wasActive = old === activeCard;
  if (wasActive) activeCard = null;
  const nc = buildCard(s);
  old.replaceWith(nc);
  if (wasActive) ensureActiveCard(s.id);
}
async function moveStepSmart(src, target, after, into) {
  if (!src || !target || src === target) return;
  const i = steps.indexOf(src), want = steps.indexOf(target) + (after ? 1 : 0);
  if (!into && (want === i || want === i + 1)) return; // already there
  const touched = new Set();
  const nextS = steps[i + 1];
  if (sectionOf(src) && nextS && !sectionOf(nextS)) { nextS.section = src.section; src.section = null; touched.add(nextS); touched.add(src); }
  if (into) { src.section = target.section; target.section = null; touched.add(src); touched.add(target); }
  if (touched.size) { await db.putSteps([...touched]); touched.forEach(refreshCard); }
  await reorderTo(src, target, after);
}
async function moveBlock(block, ref, after) {
  const rest = steps.filter((x) => !block.includes(x));
  const ti = rest.indexOf(ref) + (after ? 1 : 0);
  if (ti === steps.indexOf(block[0])) return;
  const prev = rest[ti - 1], next = rest[ti], n = block.length;
  const gap = prev && next ? (next.order - prev.order) / (n + 1) : 1;
  let list = block;
  if (gap < 0.001) {
    rest.splice(ti, 0, ...block);
    rest.forEach((x, k) => { x.order = k + 1; });
    list = rest;
  } else block.forEach((x, k) => { x.order = prev && next ? prev.order + gap * (k + 1) : prev ? prev.order + k + 1 : next.order - n + k; });
  await db.putSteps(list);
  steps.sort((x, y) => x.order - y.order);
  const root = stepsRoot();
  const cards = new Map([...root.querySelectorAll('.card')].map((c) => [c.dataset.id, c]));
  const after2 = steps[steps.indexOf(block[n - 1]) + 1];
  const anchor = after2 ? cards.get(String(after2.id)) : root.querySelector('.addrow');
  block.forEach((x) => { const c = cards.get(String(x.id)); if (c) root.insertBefore(c, anchor); });
  renumber();
  commit('Move section');
}

const outBox = $('#outline');
const clearSideMarks = () => outBox.querySelectorAll('.drop-above,.drop-below').forEach((r) => r.classList.remove('drop-above', 'drop-below'));
const rowStep = (row) => steps.find((x) => String(x.id) === (row.dataset.id || row.dataset.sec));
const rowFor = (s, sec) => outBox.querySelector(sec ? `.srow[data-sec="${s.id}"]` : `.srow[data-id="${s.id}"]`);
function dropTarget(e) {
  const row = e.target.closest && e.target.closest('.srow');
  if (!row || !sideDrag) return null;
  const st = rowStep(row);
  if (!st) return null;
  const r = row.getBoundingClientRect();
  const lower = e.clientY > r.top + r.height / 2;
  const isSec = !!row.dataset.sec;
  if (sideDrag.kind === 'sec') {
    const blk = blockOf(st);
    if (blk[0] === sideDrag.block[0]) return null;
    const after = !isSec && lower;
    const ref = after ? blk[blk.length - 1] : blk[0];
    const ind = after ? rowFor(ref, false) : (sectionOf(blk[0]) ? rowFor(blk[0], true) : rowFor(blk[0], false));
    return ind ? { row: ind, after, ref } : null;
  }
  const src = sideDrag.step;
  if (isSec) return st === src ? null : { row, after: lower, ref: st, into: lower, secRow: true };
  if (st === src) return null;
  const starter = !!sectionOf(st);
  if (starter && !lower) return { row, after: false, ref: st, into: true };
  return { row, after: lower, ref: st, into: false };
}
outBox.addEventListener('dragstart', (e) => {
  const row = e.target.closest && e.target.closest('.srow');
  if (!row || !session) return;
  const st = rowStep(row);
  if (!st) return;
  sideDrag = row.dataset.sec ? { kind: 'sec', block: blockOf(st) } : { kind: 'step', step: st };
  e.dataTransfer.setData('text/plain', 'step');
  e.dataTransfer.effectAllowed = 'move';
  row.classList.add('dragging');
});
outBox.addEventListener('dragend', () => { sideDrag = null; clearSideMarks(); outBox.querySelectorAll('.dragging').forEach((r) => r.classList.remove('dragging')); });
outBox.addEventListener('dragover', (e) => {
  if (!sideDrag) return;
  const t = dropTarget(e);
  clearSideMarks();
  const b = outBox.getBoundingClientRect();
  if (e.clientY < b.top + 28) outBox.scrollTop -= 12; else if (e.clientY > b.bottom - 28) outBox.scrollTop += 12;
  if (!t) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  t.row.classList.add(t.after && !t.secRow ? 'drop-below' : 'drop-above');
  if (t.secRow && t.into) { clearSideMarks(); t.row.classList.add('drop-below'); }
});
outBox.addEventListener('dragleave', (e) => { if (!outBox.contains(e.relatedTarget)) clearSideMarks(); });
outBox.addEventListener('drop', async (e) => {
  if (!sideDrag) return;
  e.preventDefault();
  const t = dropTarget(e), d = sideDrag;
  sideDrag = null;
  clearSideMarks();
  if (!t) return;
  if (d.kind === 'sec') await moveBlock(d.block, t.ref, t.after);
  else await moveStepSmart(d.step, t.ref, t.secRow ? false : t.after, !!t.into);
});
outBox.addEventListener('keydown', async (e) => {
  const row = e.target.closest && e.target.closest('.srow');
  if (!row) return;
  const rows = [...outBox.querySelectorAll('.srow')], i = rows.indexOf(row);
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && row.dataset.id) {
    e.preventDefault();
    const st = rowStep(row), other = steps[steps.indexOf(st) + (e.key === 'ArrowUp' ? -1 : 1)];
    if (other) { await moveStepSmart(st, other, e.key === 'ArrowDown', false); const again = rowFor(st, false); if (again) again.focus(); }
  } else if (e.key === 'ArrowDown') { e.preventDefault(); (rows[i + 1] || row).focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); (rows[i - 1] || row).focus(); }
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
});

// Browsers without the folder picker (Firefox) get downloads only: hide the folder controls
function hideFolderUi() {
  const hide = (el) => { if (el) { el.hidden = true; el.style.display = 'none'; } };
  hide($('#saveBtn')); hide($('#expSave'));
  hide($('#saveBtn').previousElementSibling); // the "Save" menu heading
  hide($('#chooseFolder').closest('.grp'));
  hide($('#expPdfSave').closest('.grp'));
  hide($('#lsChoose').closest('.grp'));
  hide($('#tmGrp'));
}


// ----- shared folder: read-only styles and templates published by others (code and ids still say team) -----
function teamPaint() {
  const on = team.isConnected();
  const el = $('#tmName'); if (!el) return;
  el.textContent = on ? `Folder: ${team.folderName()}` : 'No folder chosen';
  $('#tmChoose').textContent = on ? 'Change folder' : 'Choose folder';
  $('#tmOff').hidden = !on; $('#tmRefresh').hidden = !on;
  const n = team.styles.length + team.templates.length;
  $('#tmStatus').textContent = team.statusText() || (on ? `${team.styles.length} style${team.styles.length === 1 ? '' : 's'} and ${team.templates.length} template${team.templates.length === 1 ? '' : 's'}${team.updatedAt() ? `, last read ${new Date(team.updatedAt()).toLocaleString()}` : ''}.` : '');
  if (!on && !n) $('#tmStatus').textContent = '';
}
function teamChanged() {
  fillThemeSelects(); fillTplSel(); teamPaint(); teamNote();
  if (session) { try { curTheme(); } catch (e) { /* no guide */ } }
}
// A guide that uses a shared style the shared folder does not have (here, or at all): say so once
let teamNoted = '';
function teamNote() {
  const id = session && session.themeId;
  if (!id || !team.isTeamId(id) || themeById(id)) return;
  const key = `${session.id}:${id}`; if (teamNoted === key) return; teamNoted = key;
  setStatus(team.isConnected() ? 'This guide uses a shared style that was not found in the shared folder. The standard style is shown, and the guide keeps its choice.' : 'This guide uses a shared style, but no shared folder is chosen on this computer. The standard style is shown, and the guide keeps its choice. Choose the shared folder in Settings.');
}
$('#tmChoose').addEventListener('click', async () => {
  const name = await team.connect();
  teamChanged();
  if (name) setStatus(`Shared folder chosen: ${name}.`);
});
$('#tmRefresh').addEventListener('click', async () => { await team.refresh(true); teamChanged(); });
$('#tmOff').addEventListener('click', async () => { await team.disconnect(); teamChanged(); });
$('#tmPublish').addEventListener('click', () => openPublish());
async function openPublish() {
  const mine = gthemes.list, tp = gtpl;
  if (!mine.length && !tp.length) { $('#tmStatus').textContent = 'You have no styles or templates of your own to publish yet.'; return; }
  const target = await team.pickTarget();
  if (!target) return;
  if (target.error) { setStatus(`Could not open the folder: ${target.error}`); return; }
  const me = { id: await team.publisherId(), name: String((exp && exp.author) || '').trim() };
  let plan;
  try { plan = await team.planPublish(target, mine, tp, me); } catch (e) { setStatus(`Could not read the folder: ${e.message}`); return; }
  const LABEL = { new: 'New', update: 'Update', unchanged: 'Unchanged', other: 'Published elsewhere', samename: 'Same name' };
  const rows = plan.map((p) => {
    const cb = h('input', { type: 'checkbox', checked: p.status === 'new' || p.status === 'update', disabled: p.status === 'unchanged' });
    return { p, cb, el: h('label', { class: `chk pubrow pub-${p.status}` }, cb, h('span', { class: 'pubname' }, ` ${p.item.name} `), h('span', { class: 'pubbadge' }, LABEL[p.status]), p.note ? h('span', { class: 'hint pubnote' }, p.note + (p.status === 'other' || p.status === 'samename' ? ' Tick it to replace or add anyway.' : '')) : null) };
  });
  const dlg = h('dialog', { class: 'startdlg', 'aria-label': 'Publish to a shared folder' });
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
  dlg.addEventListener('close', () => dlg.remove());
  const note = h('p', { class: 'hint', role: 'status' });
  const group = (kind, title) => (rows.some((r) => r.p.kind === kind) ? h('div', {}, h('b', {}, title), h('div', { class: 'replist' }, ...rows.filter((r) => r.p.kind === kind).map((r) => r.el))) : null);
  dlg.append(h('h3', {}, `Publish to \u201c${target.folder}\u201d`),
    h('p', { class: 'hint' }, 'Items that are unchanged are skipped. Anything published from another computer or profile is left unticked, so it is only replaced if you choose.'),
    group('style', 'Styles'), group('tpl', 'Templates'), note,
    h('menu', { class: 'dlgbtns' }, h('button', { type: 'button', onclick: close }, 'Cancel'), h('button', { type: 'button', class: 'primary', onclick: async () => {
      const chosen = rows.filter((r) => r.cb.checked && !r.cb.disabled).map((r) => r.p);
      if (!chosen.length) { note.textContent = 'Tick at least one item.'; return; }
      try { const n = await team.writePublish(chosen, me); close(); setStatus(`Published ${n} item${n === 1 ? '' : 's'} to \u201c${target.folder}\u201d.`); } catch (e) { note.textContent = `Could not publish: ${e.message}`; }
    } }, 'Publish')));
  document.body.append(dlg); dlg.showModal();
}

// ----- synced library folder (OneDrive or a share) -----
function lsPaint() {
  const on = libsync.isConnected();
  $('#lsName').textContent = on ? `Folder: ${libsync.folderName()}` : 'No folder chosen';
  $('#lsChoose').textContent = on ? 'Change folder' : 'Choose folder';
  $('#lsOff').hidden = !on;
  $('#lsSync').disabled = !on; $('#lsOpen').disabled = !on; $('#lsSetSave').disabled = !on; $('#lsSetLoad').disabled = !on;
  $('#lsAuto').checked = libsync.isAuto(); $('#lsAuto').disabled = !on;
  $('#lsSetAuto').checked = setsync.isOn(); $('#lsSetAuto').disabled = !on;
  $('#lsSetSave').disabled = !on || setsync.isOn(); $('#lsSetLoad').disabled = !on || setsync.isOn();
  $('#tsNote').hidden = !(on && setsync.isOn());
  syncSegs();
  $('#lsStatus').textContent = libsync.statusText();
  syncSegs();
}
$('#lsChoose').addEventListener('click', async () => {
  const name = await libsync.connect();
  lsPaint();
  if (name) { await libsync.pushAll(true); lsPaint(); }
});
$('#lsOff').addEventListener('click', async () => { await libsync.disconnect(); lsPaint(); });
$('#lsSync').addEventListener('click', async () => { await libsync.pushAll(true); if (setsync.isOn()) await setsync.syncNow(true); lsPaint(); });
$('#lsAuto').addEventListener('change', async () => { await libsync.setAuto($('#lsAuto').checked); });
$('#lsSetAuto').addEventListener('change', async () => { await setsync.setOn($('#lsSetAuto').checked); lsPaint(); });


// ----- settings in the library folder: styles, templates and shared options -----
const SET_OPTION_KEYS = setsync.OPT_KEYS;
$('#lsSetSave').addEventListener('click', async () => {
  try {
    const r = await setsync.saveAll();
    setLsMsg(r ? `Saved ${r.styles} style${r.styles === 1 ? '' : 's'}, ${r.templates} template${r.templates === 1 ? '' : 's'} and your options to the folder.` : 'No access to the folder.');
  } catch (e) { setLsMsg(`Could not save the settings: ${e.message}`); }
});
function setLsMsg(t) { $('#lsStatus').textContent = t; const b = $('#sysBulkMsg'); if (b) b.textContent = t; }
let setPlan = null;
const sigJson = (o, drop) => JSON.stringify({ ...o, ...Object.fromEntries(drop.map((k) => [k, ''])) });
async function setBuildPlan(d) {
  const g = (await db.getMeta('gthemes')) || {}, myStyles = (Array.isArray(g.list) ? g.list : []).map((t) => ({ ...cleanTheme(t), id: String(t.id) }));
  const myTpl = ((await db.getMeta('gtpl')) || []).map(cleanTpl);
  const plan = { styles: [], templates: [], colors: [], pairs: [], views: [], folders: [], options: false, d };
  const taken = myStyles.map((t) => t.name);
  for (const t of (Array.isArray(d.styles) ? d.styles : []).slice(0, 200)) {
    if (!t || !t.id) continue;
    const inc = { ...cleanTheme(t), id: String(t.id), builtin: false }, mine = myStyles.find((x) => x.id === inc.id);
    if (!mine) { plan.styles.push(inc); taken.push(inc.name); }
    else if (sigJson(cleanTheme(mine), ['id', 'builtin']) !== sigJson(cleanTheme(inc), ['id', 'builtin'])) { plan.styles.push({ ...inc, id: newThemeId(), name: uniqueName(inc.name, taken) }); taken.push(inc.name); }
  }
  const tn = myTpl.map((t) => t.name);
  for (const t of (Array.isArray(d.templates) ? d.templates : []).slice(0, 200)) {
    const inc = cleanTpl(t), mine = myTpl.find((x) => x.id === inc.id);
    if (!mine) { plan.templates.push(inc); tn.push(inc.name); }
    else if (JSON.stringify({ ...mine, id: '' }) !== JSON.stringify({ ...inc, id: '' })) { plan.templates.push({ ...inc, id: `tpl${Date.now().toString(36)}${plan.templates.length}`, name: uniqueName(inc.name, tn, 60) }); tn.push(inc.name); }
  }
  const myCol = (await db.getMeta('colors')) || [];
  plan.colors = (Array.isArray(d.colors) ? d.colors : []).filter((c) => /^#[0-9a-f]{6}$/i.test(c) && !myCol.some((m) => m.toLowerCase() === c.toLowerCase())).slice(0, 50);
  const myPairs = (await db.getMeta('accents')) || [];
  plan.pairs = (Array.isArray(d.pairs) ? d.pairs : []).filter((q) => q && typeof q.name === 'string' && !myPairs.some((m) => m.name.toLowerCase() === q.name.toLowerCase())).slice(0, Math.max(0, MAX_PAIRS - myPairs.length));
  const myViews = (await db.getMeta('libViews')) || [];
  plan.views = (Array.isArray(d.views) ? d.views : []).filter((v) => v && typeof v.name === 'string' && !myViews.some((m) => m.name === v.name)).slice(0, 100);
  const myFo = (await db.getMeta('folders')) || [];
  plan.folders = (Array.isArray(d.folders) ? d.folders : []).map(cleanFolder).filter((f) => f && !myFo.includes(f)).slice(0, 500);
  plan.options = !!(d.options && typeof d.options === 'object' && Object.keys(d.options).some((k) => SET_OPTION_KEYS.includes(k)));
  return plan;
}
$('#lsSetLoad').addEventListener('click', async () => {
  const d = await setsync.readAll();
  if (d === null) { setLsMsg('No access to the folder.'); return; }
  if (d === undefined) { setLsMsg('There are no settings in the folder yet. On the computer that has your styles and templates, choose Save settings to folder.'); return; }
  setPlan = await setBuildPlan(d);
  const rows = [['styles', 'Styles', setPlan.styles.length, true], ['templates', 'Templates', setPlan.templates.length, true], ['views', 'Saved library views', setPlan.views.length, true],
    ['folders', 'Library folders', setPlan.folders.length, true], ['colors', 'Custom colours', setPlan.colors.length, true], ['pairs', 'Saved colour pairs', setPlan.pairs.length, true]];
  $('#lsSetRows').replaceChildren(...rows.filter((r) => r[2]).map(([k, label, n]) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: true, 'data-k': k }), h('span', {}, h('b', {}, label), `: ${n} new`))),
    ...(setPlan.options ? [h('label', { class: 'chk' }, h('input', { type: 'checkbox', 'data-k': 'options' }), h('span', {}, h('b', {}, 'Export, video and other options'), h('br'), h('small', {}, 'Replaces your own. Includes the default style.')))] : []));
  const none = !$('#lsSetRows').children.length;
  $('#lsSetNone').hidden = !none; $('#lsSetGo').disabled = none;
  $('#lsSetDlg').showModal();
});
$('#lsSetX').addEventListener('click', () => $('#lsSetDlg').close());
$('#lsSetGo').addEventListener('click', async () => {
  const on = new Set([...$('#lsSetRows').querySelectorAll('input:checked')].map((i) => i.dataset.k));
  const p = setPlan; if (!p) return;
  if (on.has('styles') && p.styles.length) { const g = (await db.getMeta('gthemes')) || { list: [], def: 'default' }; await db.setMeta('gthemes', { list: [...(g.list || []), ...p.styles], def: g.def || 'default' }); }
  if (on.has('templates') && p.templates.length) await db.setMeta('gtpl', [...((await db.getMeta('gtpl')) || []), ...p.templates]);
  if (on.has('views') && p.views.length) await db.setMeta('libViews', [...((await db.getMeta('libViews')) || []), ...p.views]);
  if (on.has('folders') && p.folders.length) await db.setMeta('folders', [...new Set([...((await db.getMeta('folders')) || []), ...p.folders])]);
  if (on.has('colors') && p.colors.length) await db.setMeta('colors', [...((await db.getMeta('colors')) || []), ...p.colors]);
  if (on.has('pairs') && p.pairs.length) await db.setMeta('accents', [...((await db.getMeta('accents')) || []), ...p.pairs]);
  if (on.has('options')) {
    for (const k of SET_OPTION_KEYS) if (p.d.options[k] !== undefined) await db.setMeta(k, p.d.options[k]);
    const g = (await db.getMeta('gthemes')) || { list: [], def: 'default' };
    const known = ['default', ...(g.list || []).map((t) => t.id)];
    if (p.d.defaultStyle && known.includes(p.d.defaultStyle)) await db.setMeta('gthemes', { list: g.list || [], def: p.d.defaultStyle });
  }
  $('#lsSetDlg').close();
  location.reload(); // everything is read from storage at start-up, so a reload picks the new settings up cleanly
});

// After the sync brings new settings in, re-read them into the open editor (no reload)
async function setRefreshLive() {
  await loadThemes(); await loadTpls(); fillThemeSelects();
  if (team.isConnected()) team.refresh(false).then(() => teamChanged());
  exp = { ...exp, ...((await db.getMeta('exp')) || {}) };
  chrome.storage.local.set({ shot: exp.shot || 'png' });
  vid = { ...vid, ...((await db.getMeta('vid')) || {}) };
  cop = { ...cop, ...((await db.getMeta('cop')) || {}) };
  snow = { ...snow, ...((await db.getMeta('snow')) || {}) };
  annIcons = (await db.getMeta('annIcons')) !== false;
  customColors = (await db.getMeta('colors')) || [];
  { const a = await db.getMeta('accents'); savedPairs = Array.isArray(a) ? a.filter((q) => q && typeof q.name === 'string').slice(0, MAX_PAIRS) : []; }
  folderMeta = (await db.getMeta('folders')) || [];
  libViews = (await db.getMeta('libViews')) || [];
  document.dispatchEvent(new Event('palettechange'));
}

const lfLabel = { new: 'New', update: 'Newer in folder', conflict: 'Changed in both', same: 'Up to date' };
async function lfRender() {
  const items = await libsync.list();
  if (!items) { setStatus('No access to the folder.'); return; }
  $('#lfEmpty').hidden = items.length > 0;
  $('#lfCount').textContent = items.length ? `${items.length} guide${items.length === 1 ? '' : 's'} in the folder` : '';
  const newOnes = items.filter((e) => e.status === 'new');
  $('#lfAll').hidden = newOnes.length < 2;
  $('#lfAll').onclick = async () => { $('#lfAll').disabled = true; for (const e of newOnes) await lfImport(e, true); $('#lfAll').disabled = false; await lfRender(); };
  $('#lfRows').replaceChildren(...items.map((e) => {
    const act = e.status === 'new' ? ['Import', 'Add this guide to your library']
      : e.status === 'update' ? ['Update', 'Replace your copy with the newer one from the folder']
      : e.status === 'conflict' ? ['Import as copy', 'You changed this guide here and it changed in the folder too. Import the folder version as a separate copy.'] : null;
    return h('tr', {}, h('td', { class: 'lf-name' }, libsync.titleOf(e.name), e.folder ? h('small', {}, ` ${e.folder}`) : ''),
      h('td', { class: `lf-st ${e.status}` }, lfLabel[e.status]),
      h('td', {}, act ? h('button', { type: 'button', title: act[1], onclick: async (ev) => { ev.target.disabled = true; await lfImport(e); await lfRender(); } }, act[0]) : ''));
  }));
}
async function lfImport(e, quiet) {
  try {
    const f = await e.handle.getFile();
    const r = await importBackup(f, null, { folder: e.folder, path: e.path, quiet: true, replace: e.status === 'update', copy: e.status === 'conflict' });
    renderRecs(); fillSessionSelect();
    if (!quiet && r.firstId != null) setStatus('Imported.');
  } catch (err) { setStatus(`Could not open ${e.name}: ${err.message}`); }
}
$('#lsOpen').addEventListener('click', async () => { $('#lfDlg').showModal(); await lfRender(); });
$('#lfX').addEventListener('click', () => $('#lfDlg').close());

const folderApi = typeof window.showDirectoryPicker === 'function';

(async function init() {
  setTimeout(updateBar, 600);
  if (!folderApi) hideFolderUi();
  dirHandle = (await db.getMeta('dir')) || null;
  setsync.init({ cleanTpl, onStatus: (t) => { const el = $('#lsStatus'); if (el) el.textContent = t; }, refresh: setRefreshLive });
  libsync.init({ onMeta: setsync.touchMeta, buildBackup, flush: () => Promise.all([...dirty.values()].map(save)), onStatus: (t) => { const el = $('#lsStatus'); if (el) el.textContent = t; } });
  await libsync.load(); lsPaint();
  team.init({ cleanTpl });
  await team.load(); teamPaint();
  if (libsync.isConnected() && setsync.isOn()) setTimeout(() => setsync.syncNow(false), 2500);
  customColors = (await db.getMeta('colors')) || [];
  await loadThemes(); await loadTpls(); fillThemeSelects();
  exp = { ...exp, ...((await db.getMeta('exp')) || {}) };
  setDictation({ ...getDictation(), ...((await db.getMeta('dict')) || {}) });
  vid = { ...vid, ...((await db.getMeta('vid')) || {}) };
  lastUsed = { ...lastUsed, ...((await db.getMeta('ann')) || {}) };
  annIcons = (await db.getMeta('annIcons')) !== false;
  $('#folderName').textContent = dirHandle ? `Folder: ${dirHandle.name}` : 'No folder chosen';
  sessions = await db.listSessions();
  const hash0 = location.hash; // loadSession rewrites the hash, so keep the original for #settings
  const m = hash0.match(/s=(\d+)/);
  const wanted = m ? Number(m[1]) : null;
  const auto = /auto=1/.test(hash0);
  const first = recLive().find((x) => x.id === wanted) || recLive()[0];
  await loadSession(first ? first.id : null);
  chrome.storage.local.set({ shot: exp.shot || 'png' });
  purgeTrash();
  if (auto && session) offerTemplate();
  // The popup's "Change in Settings" link opens the editor with #settings
  { const m = hash0.match(/(^|[#&])settings(?:=(\w+))?/); if (m) { history.replaceState(null, '', location.pathname); openAppSettings(m[2]); } }
})();

// Make the header logo the same height as the recording selector next to it
{
  const fit = () => { const s = $('#sessionSel'), l = $('.applogo'); if (s && l && s.offsetHeight) { l.style.width = l.style.height = `${s.offsetHeight}px`; } };
  fit();
  window.addEventListener('load', fit);
  window.addEventListener('resize', fit);
}

// Keep the draw bar just below the header, whatever height the header wraps to
{
  const hd = document.querySelector('header');
  const ah = document.getElementById('annHost');
  const fit = () => {
    document.documentElement.style.setProperty('--hdr', `${hd.offsetHeight}px`);
    document.documentElement.style.setProperty('--stk', `${hd.offsetHeight + ah.offsetHeight}px`);
  };
  fit();
  new ResizeObserver(fit).observe(hd);
  new ResizeObserver(fit).observe(ah);
}


// On/Off switches in Settings drive the hidden checkbox with the same id, so the rest of the code is unchanged
function syncSegs() {
  document.querySelectorAll('.segmented[data-for]').forEach((g) => {
    const cb = $('#' + g.dataset.for), on = cb.checked;
    g.querySelectorAll('button').forEach((b) => { const v = (b.dataset.v === '1') === on; b.classList.toggle('on', v); b.setAttribute('aria-pressed', String(v)); b.disabled = cb.disabled; });
  });
}
document.querySelectorAll('.segmented[data-for]').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const cb = $('#' + g.dataset.for);
  cb.checked = b.dataset.v === '1';
  cb.dispatchEvent(new Event('input', { bubbles: true })); cb.dispatchEvent(new Event('change', { bubbles: true }));
  syncSegs();
}));
$('#appDlg').addEventListener('toggle', syncSegs);
new MutationObserver(syncSegs).observe($('#appDlg'), { attributes: true, attributeFilter: ['open'] });
syncSegs();


// ----- quick tour (shown once, also under Settings menu) -----

// ---------- starter guides: text-only outlines to start from ----------
const STARTERS = [
  { id: 'howto', name: 'How-to guide', desc: 'Open, do the task, check it worked.', steps: [
    ['Before you start', 'Say what this guide does and who it is for. List anything needed first, such as access or a file.'],
    ['Open the starting page', 'Tell the reader where to go and what they should see.'],
    ['Do the main task', 'Describe the action. Add a screenshot of the page with the button or field marked.'],
    ['Check it worked', 'Say what the reader should see when it has worked.'] ] },
  { id: 'access', name: 'Access request', desc: 'Request, approve, grant and confirm access.', steps: [
    ['Raise the request', 'Open the request form and fill in who needs access, to what, and why.'],
    ['Approval', 'Say who approves the request and how long it usually takes.'],
    ['Grant the access', 'Describe where and how access is given.'],
    ['Confirm with the person', 'Ask them to sign in and check the access. Note how to close the request.'] ] },
  { id: 'trouble', name: 'Troubleshooting', desc: 'Symptom, checks, fixes and when to escalate.', steps: [
    ['The problem', 'Describe what the person sees or reports.'],
    ['Quick checks', 'List the first things to check: sign-in, network, recent changes.'],
    ['Fix the common cause', 'Describe the usual fix, step by step.'],
    ['If it is still not fixed', 'Say who to escalate to and what details to send them.'] ] },
  { id: 'maint', name: 'Maintenance checklist', desc: 'Prepare, change, verify and roll back.', steps: [
    ['Before the change', 'Note the backup, the approval and who has been told.'],
    ['Make the change', 'Describe each action in order.'],
    ['Verify', 'Say how to check the change worked and nothing else broke.'],
    ['Roll back', 'Describe how to undo the change if the checks fail.'] ] },
];
async function startFromStarter(t) {
  const sid = await db.addSession(t.name);
  let o = Date.now();
  for (const [title, text] of t.steps) {
    await db.addStep(normalise({ sessionId: sid, order: (o += 1000), text, title, kind: 'manual', image: null, vw: 0, vh: 0, point: null, rect: null, showMarker: true, url: '', created: Date.now() }));
  }
  sessions = await db.listSessions();
  await loadSession(sid);
  setStatus(`Started \u201c${t.name}\u201d. Replace the prompts with your own steps, and add screenshots by pasting or recording.`);
}
function openStarters() {
  const dlg = h('dialog', { class: 'startdlg', 'aria-label': 'Start from a template' });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(h('h3', {}, 'Start from a template'), h('p', { class: 'hint' }, 'A guide with the steps outlined in words. Replace each prompt with your own, then add screenshots.'),
    h('div', { class: 'startlist' }, ...STARTERS.map((t) => h('button', { type: 'button', class: 'startitem', onclick: async () => { close(); await startFromStarter(t); } }, h('b', {}, t.name), h('span', { class: 'hint' }, `${t.desc} ${t.steps.length} steps.`)))),
    h('menu', { class: 'dlgbtns' }, h('button', { type: 'button', onclick: close }, 'Cancel')));
  document.body.append(dlg); dlg.showModal();
}

const canPickFolder = typeof window.showDirectoryPicker === 'function';
function openTour() {
  const tips = [
    ['Edit the text', 'Click any step title or description and type. Changes save as you go, and Undo (Ctrl/Cmd+Z) reverses them.'],
    ['Mark up the screenshot', 'Use the tools above the steps: draw boxes and arrows, highlight or zoom in, and black out anything private.'],
    ['Describe the guide', 'Guide details holds the owner, tags, prerequisites and review date that appear at the top of every export. Apply a template there, or save your details as one, so you only fill them in once.'],
    ['Check before you share', 'Nothing is hidden for you. Look at every screenshot and black out anything private (names, emails, IDs, tokens). Black box is the safest tool. A reminder appears before each export.'],
    ['Bring in screenshots', 'Drop screenshots onto the page, or press Ctrl/Cmd+V to paste one from your clipboard (CleanShot X works). Each becomes a step. Use Mark click to box the control, and drop one onto an existing screenshot to replace it.'],
    ['Share it', 'Export opens a preview where you pick a web page, PDF, Word, video or text, with a style if you want one. You can reopen this tour from Settings, then Quick tour.'],
    ...(canPickFolder && !libsync.isConnected() ? [['Keep your guides in a folder', 'Choose a folder, such as one in OneDrive or SharePoint, and your guides are saved there automatically. It is a backup, and it lets you open them on another computer. Your guides stay on this computer either way. Your styles, templates and options can be kept there too: turn that on under Settings > Sync folder. If your organisation shares styles and templates, add their folder under Settings > Shared styles and templates.']] : []),
  ];
  const last = () => i === tips.length - 1;
  const folderStep = () => last() && tips[i][0].startsWith('Keep your guides');
  let i = 0;
  const dlg = h('dialog', { id: 'tourDlg' });
  const draw = () => {
    dlg.replaceChildren(h('h3', {}, `Quick tour (${i + 1} of ${tips.length})`), h('h4', {}, tips[i][0]), h('p', {}, RRKeys.t(tips[i][1])),
      h('div', { class: 'row2' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Skip'), h('span', { class: 'grow' }),
        i ? h('button', { type: 'button', onclick: () => { i--; draw(); } }, 'Back') : null,
        folderStep() ? h('button', { type: 'button', onclick: () => dlg.close() }, 'Not now') : null,
        h('button', { type: 'button', class: 'primary', onclick: async () => {
          if (!last()) { i++; draw(); return; }
          const pick = folderStep();
          dlg.close();
          if (pick) { const name = await libsync.connect(); lsPaint(); if (name) { await libsync.pushAll(true); lsPaint(); setStatus(`Guides will be saved to \u201c${name}\u201d.`); } }
        } }, !last() ? 'Next' : folderStep() ? 'Choose folder\u2026' : 'Done')));
  };
  dlg.addEventListener('close', () => { dlg.remove(); try { localStorage.setItem('rrTour', '1'); } catch (e) { /* storage unavailable */ } });
  document.body.append(dlg); draw(); dlg.show();
}
{ let seen = '1'; try { seen = localStorage.getItem('rrTour'); } catch (e) { /* storage unavailable */ }
  if (!seen) setTimeout(() => { if (session && !document.querySelector('dialog[open]')) openTour(); }, 1800); }


// Controls that only carry a tooltip get it as their accessible name too (screen readers ignore title on many controls)
{
  const name = (root) => { for (const el of (root.querySelectorAll ? root.querySelectorAll('select[title],input[title],textarea[title]') : [])) if (!el.hasAttribute('aria-label') && !el.labels.length && !el.hasAttribute('aria-labelledby')) el.setAttribute('aria-label', el.title); };
  name(document);
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches && n.matches('select[title],input[title],textarea[title]') && !n.hasAttribute('aria-label') && !n.labels.length) n.setAttribute('aria-label', n.title); name(n); } }).observe(document.body, { childList: true, subtree: true });
}

// Anything unexpected is shown as a message instead of failing silently. Work is saved as you go, so nothing is lost.
{
  let lastOops = 0;
  const oops = (e) => {
    console.error(e);
    if (/ResizeObserver|AbortError|The user aborted/i.test(String((e && e.message) || e))) return;
    if (Date.now() - lastOops < 10000) return;
    lastOops = Date.now();
    try { setStatus('Something went wrong. Your work is saved as you go. If this keeps happening, reload this page.'); } catch (x) { /* ignore */ }
  };
  window.addEventListener('unhandledrejection', (ev) => oops(ev.reason));
  window.addEventListener('error', (ev) => oops(ev.error || ev.message));
}

// Plain On/Off switches get a neutral Off (see .onoff in editor.css)
for (const [id, ic] of [['fmtL','link'],['fmtX','clearfmt']]) { const b = document.getElementById(id); if (b) { setSvg(b, ICONS[ic]); b.setAttribute('aria-label', id === 'fmtL' ? 'Link' : 'Clear formatting'); b.classList.add('fico'); } }
document.querySelectorAll('.segmented').forEach((g) => { const t = [...g.querySelectorAll('button')].map((b) => b.textContent.trim()); if (t.length === 2 && t[0] === 'On' && t[1] === 'Off') g.classList.add('onoff'); });
