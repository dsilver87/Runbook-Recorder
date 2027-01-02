// Runbook Recorder 2.0: capture a window or screen, shared steps, saved versions, run mode.
import { frameBlob } from './grab.js';
// The editor passes in what these features need (see init in editor.js), so this file has no
// direct reach into the editor's own variables.
let C = null; // context
export function initV2(ctx) { C = ctx; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);

// =====================================================================================
// Capture a window or screen (browser screen-share picker; no extension permission)
// =====================================================================================
const BLOCK_KEY = 'rrCapBlocked';
export const capture = {
  supported: () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia),
  blocked: () => { try { return localStorage.getItem(BLOCK_KEY) === '1'; } catch (e) { return false; } },
  setBlocked: (v) => { try { if (v) localStorage.setItem(BLOCK_KEY, '1'); else localStorage.removeItem(BLOCK_KEY); } catch (e) { /* storage unavailable */ } },
  available: () => capture.supported() && !capture.blocked(),
  why: () => (!capture.supported() ? 'This browser can\u2019t capture a window or screen.' : capture.blocked() ? 'Screen capture is blocked by your browser or organisation. Use Settings \u203a Recording & editing \u203a Test screen capture to check again.' : ''),
};
let capBar = null, capCancelled = false;
function showBar(msg, cancellable = true) {
  if (!capBar) {
    capBar = C.h('div', { class: 'capbar', role: 'status', 'aria-live': 'polite' }, C.h('span', { class: 'capmsg' }), C.h('button', { type: 'button', class: 'capcancel', onclick: () => { capCancelled = true; } }, 'Cancel'));
    document.body.append(capBar);
  }
  capBar.querySelector('.capmsg').textContent = msg;
  capBar.querySelector('.capcancel').hidden = !cancellable;
  capBar.hidden = false;
}
const hideBar = () => { if (capBar) capBar.hidden = true; };
// Resolves to a PNG Blob. Rejects with err.code: 'unsupported' | 'blocked' | 'cancel' | 'error'
export async function grabWindow(delaySec = 3) {
  if (!capture.supported()) { const e = new Error('unsupported'); e.code = 'unsupported'; throw e; }
  capCancelled = false;
  const t0 = performance.now();
  let stream;
  try {
    showBar('Pick the window or screen to capture\u2026', false);
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'always' }, audio: false });
  } catch (err) {
    hideBar();
    const e = new Error(err.message || err.name);
    // A blocked feature is refused almost at once. A person can't dismiss a picker that fast.
    e.code = err.name === 'NotAllowedError' ? (performance.now() - t0 < 300 ? 'blocked' : 'cancel') : err.name === 'NotSupportedError' ? 'unsupported' : 'error';
    throw e;
  }
  const track = stream.getVideoTracks()[0];
  try {
    for (let s = Math.max(0, delaySec); s > 0; s--) {
      showBar(`Capturing in ${s}\u2026 switch to the window now.`);
      await sleep(1000);
      if (capCancelled) { const e = new Error('cancel'); e.code = 'cancel'; throw e; }
    }
    if (delaySec <= 0) await sleep(250);
    showBar('Capturing\u2026', false);
    return await frameBlob(track, stream);
  } finally { stream.getTracks().forEach((t) => t.stop()); hideBar(); }
}
const capFile = (blob) => new File([blob], 'window-capture.png', { type: 'image/png', lastModified: Date.now() });
function capMessage(e) {
  if (e.code === 'blocked') { capture.setBlocked(true); return 'Screen capture is blocked by your browser or organisation, so this option is now greyed out. Settings \u203a Recording & editing \u203a Test screen capture checks again.'; }
  if (e.code === 'cancel') return 'Capture cancelled.';
  if (e.code === 'unsupported') return 'This browser can\u2019t capture a window or screen.';
  return 'Could not capture: ' + (e.message || 'unknown error');
}
// mode: 'below' | 'above' | 'end' | 'replace'
export async function captureInto(mode, step) {
  if (!C.getSession()) return;
  if (!capture.available()) { C.setStatus(capture.why()); return; }
  try {
    const blob = await grabWindow(C.getExp().capDelay ?? 3);
    const f = capFile(blob);
    window.focus();
    if (mode === 'replace' && step) await C.putImages(step, [f]);
    else if (mode === 'end') await C.addImageSteps([f], C.getSteps()[C.getSteps().length - 1] || null, false);
    else await C.addImageSteps([f], step, mode === 'above');
    C.setStatus(mode === 'replace' ? 'Replaced the screenshot with the capture. Use Undo to bring the old one back.' : 'Added the capture as a new step. Use Mark click to box what was clicked.');
  } catch (e) { C.setStatus(capMessage(e)); }
  C.refreshCaptureUi();
}
// Settings > Test screen capture: asks the browser once and reports what happened
export async function testCapture(out) {
  out.textContent = 'Pick any window or screen\u2026';
  capture.setBlocked(false);
  try {
    const b = await grabWindow(0);
    out.textContent = `Works. Captured ${(b.size / 1024).toFixed(0)} KB. Nothing was saved.`;
  } catch (e) { out.textContent = capMessage(e); }
  C.refreshCaptureUi();
}

// =====================================================================================
// Small shared helpers
// =====================================================================================
const when = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function saveFile(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const safeName = (t) => String(t || 'guide').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().slice(0, 60) || 'guide';
// Minimal, safe inline Markdown for step text: bold, italic, code and http(s) links
function mdHtml(t) {
  let s = esc(t);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return s.replace(/\n/g, '<br>');
}
// Same inline Markdown as mdHtml, built as DOM nodes (no innerHTML)
function mdNodes(t) {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\n]+)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\n/g;
  let last = 0, m; const s = String(t || '');
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(document.createTextNode(s.slice(last, m.index)));
    if (m[1] != null) out.push(C.h('code', {}, m[1]));
    else if (m[2] != null) out.push(C.h('b', {}, m[2]));
    else if (m[3] != null) out.push(C.h('i', {}, m[3]));
    else if (m[4] != null) out.push(C.h('a', { href: m[5], target: '_blank', rel: 'noreferrer' }, m[4]));
    else out.push(document.createElement('br'));
    last = re.lastIndex;
  }
  if (last < s.length) out.push(document.createTextNode(s.slice(last)));
  return out;
}
function openDlg(cls, kids) {
  const d = C.h('dialog', { class: 'v2dlg ' + cls }, ...kids);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}
const btn = (t, fn, cls = '', title = '') => C.h('button', { type: 'button', class: cls, title, onclick: fn }, t);
function askName(title, label, value = '') {
  return new Promise((res) => {
    const inp = C.h('input', { type: 'text', value, maxlength: 80, 'aria-label': label, style: 'width:100%' });
    let out = null;
    const d = openDlg('askdlg', [C.h('h3', {}, title), C.h('label', { class: 'fld' }, label, inp),
      C.h('menu', { class: 'dlgbtns' }, btn('Cancel', () => d.close()), btn('Save', () => { out = inp.value.trim(); if (out) d.close(); else inp.focus(); }, 'primary'))]);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); out = inp.value.trim(); if (out) d.close(); } });
    d.addEventListener('close', () => res(out));
    inp.focus(); inp.select();
  });
}
// two-click confirm on a button, without a modal box
function twoClick(b, label, fn) {
  const orig = b.textContent; let armed = false, t;
  b.addEventListener('click', () => {
    if (!armed) { armed = true; b.textContent = label; b.classList.add('danger'); t = setTimeout(() => { armed = false; b.textContent = orig; b.classList.remove('danger'); }, 4000); return; }
    clearTimeout(t); fn();
  });
}

// =====================================================================================
// Shared steps
// =====================================================================================
export const shared = { map: new Map(), loaded: false };
const SHARE_FIELDS = ['title', 'text', 'image', 'annotations', 'redactions', 'crop', 'point', 'rect', 'showMarker', 'calloutType', 'calloutText', 'minutes', 'vw', 'vh', 'url', 'includeUrl'];
const pack = (st) => { const o = {}; for (const k of SHARE_FIELDS) o[k] = k === 'image' ? st.image : structuredClone(st[k] ?? null); return o; };
export async function loadShared() {
  shared.map = new Map((await C.db.allOf('shared')).map((r) => [r.id, r]));
  shared.loaded = true;
}
export function sessionOpened() {
  loadShared().then(() => {
    const steps = C.getSteps();
    const linked = steps.filter((s) => s.shared);
    if (!linked.length) return;
    C.renderAll();
    const n = linked.filter((s) => { const m = shared.map.get(s.shared.id); return m && m.ver > s.shared.ver; }).length;
    if (n) C.setStatus(`${n} shared step${n === 1 ? ' has' : 's have'} a newer version. Use Update on the step.`);
  }).catch(() => {});
}
function applyMaster(step, rec, save = true) {
  for (const k of SHARE_FIELDS) step[k] = k === 'image' ? rec.step.image : structuredClone(rec.step[k] ?? null);
  step.rev = (step.rev || 0) + 1;
  step.shared = { id: rec.id, ver: rec.ver };
  step.decision = step.decision || null;
  C.normalise(step);
  if (save) C.saveSoon(step);
}
export async function shareStep(step) {
  const cur = step.shared && shared.map.get(step.shared.id);
  if (cur) { // push this step's changes to the shared copy
    cur.ver += 1; cur.updated = Date.now(); cur.step = pack(step);
    await C.db.putOne('shared', cur);
    step.shared = { id: cur.id, ver: cur.ver };
    C.saveSoon(step); C.renderAll(); C.commit('Update shared step');
    C.setStatus(`Updated the shared step \u201c${cur.name}\u201d. Other guides show an Update button on their copy.`);
    return;
  }
  const name = await askName('Save as a shared step', 'Name', step.title || 'Shared step');
  if (!name) return;
  const rec = { id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, ver: 1, updated: Date.now(), step: pack(step) };
  await C.db.putOne('shared', rec);
  shared.map.set(rec.id, rec);
  step.shared = { id: rec.id, ver: 1 };
  C.saveSoon(step); C.renderAll(); C.commit('Share step');
  C.setStatus(`Saved \u201c${name}\u201d as a shared step. Insert it into any guide from Add step \u203a Insert shared step.`);
}
export async function insertShared(anchor, before) {
  await loadShared();
  const list = C.h('div', { class: 'shlist' });
  const urls = [];
  const draw = () => {
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const recs = [...shared.map.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (!recs.length) { list.replaceChildren(C.h('p', { class: 'hint' }, 'No shared steps yet. Open a step\u2019s \u22EF menu and choose \u201cSave as shared step\u2026\u201d to add one.')); return; }
    list.replaceChildren(...recs.map((r) => {
      const img = r.step.image ? (() => { const u = URL.createObjectURL(r.step.image); urls.push(u); return C.h('img', { src: u, alt: '', class: 'shthumb' }); })() : C.h('span', { class: 'shthumb none' }, 'No picture');
      const rename = btn('Rename', async () => { const n = await askName('Rename shared step', 'Name', r.name); if (n) { r.name = n; await C.db.putOne('shared', r); draw(); } });
      const del = btn('Delete', () => {}, '', 'Remove from the shared list. Guides that already use it keep their copy.');
      twoClick(del, 'Delete?', async () => { await C.db.deleteOne('shared', r.id); shared.map.delete(r.id); draw(); });
      return C.h('div', { class: 'shrow' }, img,
        C.h('div', { class: 'shtxt' }, C.h('b', {}, r.name), C.h('span', { class: 'hint' }, `${r.step.title ? r.step.title + ' \u00b7 ' : ''}version ${r.ver}, ${when(r.updated)}`)),
        C.h('div', { class: 'shbtn' }, btn('Insert', async () => { d.close(); await insertFrom(r, anchor, before); }, 'primary'), rename, del));
    }));
  };
  const d = openDlg('shdlg', [C.h('h3', {}, 'Insert a shared step'), C.h('p', { class: 'hint' }, 'The step is inserted as a linked copy. If the shared step changes later, the copy shows an Update button.'), list, C.h('menu', { class: 'dlgbtns' }, btn('Close', () => d.close()))]);
  d.addEventListener('close', () => urls.forEach((u) => URL.revokeObjectURL(u)));
  draw();
}
async function insertFrom(rec, anchor, before) {
  const steps = C.getSteps();
  const order = !anchor ? (steps.length ? C.orderAfter(steps[steps.length - 1]) : Date.now()) : before ? C.orderBefore(anchor) : C.orderAfter(anchor);
  const s = C.newStep(order);
  applyMaster(s, rec, false);
  s.decision = null;
  s.id = await C.db.addStep(s);
  if (C.insertLocal(s)) C.renderAll();
  C.commit('Insert shared step');
  C.setStatus(`Inserted \u201c${rec.name}\u201d.`);
}
// the chip shown on a linked step
export function sharedChip(step) {
  if (!step.shared) return null;
  const rec = shared.map.get(step.shared.id);
  if (!shared.loaded) return null;
  const unlink = btn('Unlink', () => { delete step.shared; C.saveSoon(step); C.renderAll(); C.commit('Unlink shared step'); }, 'chipbtn', 'Make this an ordinary step again');
  if (!rec) return C.h('div', { class: 'sharedchip missing' }, C.h('span', {}, 'Shared step not found on this computer.'), unlink);
  const newer = rec.ver > step.shared.ver;
  return C.h('div', { class: 'sharedchip' + (newer ? ' newer' : '') },
    C.h('span', { class: 'shname' }, 'Shared: ', C.h('b', {}, rec.name), C.h('span', { class: 'hint' }, newer ? ` \u00b7 a newer version (${rec.ver}) is available` : ` \u00b7 version ${rec.ver}`)),
    newer ? btn('Update', () => { applyMaster(step, rec); C.renderAll(); C.commit('Update from shared step'); C.setStatus('Updated this step from the shared version. Undo brings back the old one.'); }, 'chipbtn primary', 'Replace this step\u2019s content with the newest shared version') : null,
    btn('Update shared from this step', () => shareStep(step), 'chipbtn', 'Make this step\u2019s content the new shared version'),
    unlink);
}

// =====================================================================================
// Run mode
// =====================================================================================
export async function openRun() {
  const sess = C.getSession();
  if (!sess) return;
  const names = C.scanVars();
  const stepsNow = C.exportSteps();
  if (!stepsNow.length) { C.setStatus('This guide has no steps to run.'); return; }
  const prev = await C.db.bySession('runs', sess.id);
  const operator = C.h('input', { type: 'text', value: C.getExp().author || '', placeholder: 'Your name', 'aria-label': 'Operator name', maxlength: 80 });
  const vInputs = names.map((k) => [k, C.h('input', { type: 'text', value: (sess.vars || {})[k] || '', 'aria-label': `Value for ${k}`, placeholder: 'Value for this run' })]);
  const shots = C.h('input', { type: 'checkbox', checked: true });
  const body = C.h('div', { class: 'runbody' });
  const setBody = (...k) => body.replaceChildren(...k.flat().filter(Boolean));
  const d = openDlg('rundlg', [body]);
  let run = null, idx = 0, list = [], objUrl = null;
  const stats = () => { const c = { done: 0, skipped: 0, failed: 0 }; run.results.forEach((r) => { if (r) c[r.status]++; }); return c; };
  const closeBtn = btn('Close', () => d.close());

  function setup() {
    setBody(
      C.h('h3', {}, 'Run this guide'),
      C.h('p', { class: 'hint' }, 'Work through the steps one at a time and mark each Done, Skipped or Failed. The finished run is kept here, and you can download it as a record. The guide itself is not changed.'),
      C.h('label', { class: 'fld' }, 'Operator', operator),
      vInputs.length ? C.h('div', { class: 'runvars' }, C.h('b', {}, 'Values for this run'), ...vInputs.map(([k, i]) => C.h('label', { class: 'var-row' }, C.h('code', {}, `{{${k}}}`), i))) : null,
      C.h('label', { class: 'chk' }, shots, ' Include screenshots in the downloaded record'),
      C.h('menu', { class: 'dlgbtns' }, prev.length ? btn(`Previous runs (${prev.length})`, history) : null, closeBtn, btn('Start run', start, 'primary')));
    operator.focus();
  }
  async function start() {
    const vars = { ...(sess.vars || {}) };
    vInputs.forEach(([k, i]) => { if (i.value.trim()) vars[k] = i.value.trim(); });
    const keep = sess.vars; sess.vars = vars;
    try { list = C.exportSteps(); } finally { sess.vars = keep; }
    run = { sessionId: sess.id, guide: C.exName ? C.exName(Object.assign({}, sess, { vars })) : sess.name, operator: operator.value.trim(), started: Date.now(), finished: 0, vars, includeShots: shots.checked, results: list.map(() => null), titles: list.map((s, i) => ({ n: i + 1, title: s.title || '', text: s.text || '' })) };
    idx = 0; step();
  }
  async function step() {
    if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
    const s = list[idx], n = list.length, c = stats();
    const res = run.results[idx];
    const note = C.h('textarea', { rows: 2, placeholder: 'Note (optional)', 'aria-label': 'Note for this step', value: res ? res.note : '' });
    note.value = res ? res.note : '';
    const mark = (status) => () => { run.results[idx] = { stepId: s.id, n: idx + 1, title: s.title || '', status, ts: Date.now(), note: note.value.trim() }; if (idx < n - 1) { idx++; step(); } else { const left = run.results.filter((r) => !r).length; if (left) { idx = run.results.findIndex((r) => !r); step(); } else finish(); } };
    const media = C.h('div', { class: 'runimg' });
    setBody(
      C.h('div', { class: 'runhead' }, C.h('h3', {}, `Step ${idx + 1} of ${n}`), C.h('span', { class: 'hint', role: 'status' }, `${c.done} done${c.skipped ? ', ' + c.skipped + ' skipped' : ''}${c.failed ? ', ' + c.failed + ' failed' : ''}`)),
      C.h('progress', { max: n, value: run.results.filter(Boolean).length, 'aria-label': 'Run progress' }),
      s.section ? C.h('div', { class: 'runsec' }, s.section) : null,
      s.title ? C.h('h4', {}, s.title) : null,
      media,
      s.text ? C.h('div', { class: 'runtext' }, ...mdNodes(s.text)) : null,
      s.calloutText ? C.h('div', { class: 'runcall' }, (s.calloutType ? s.calloutType.toUpperCase() + ': ' : '') + s.calloutText) : null,
      s.minutes ? C.h('p', { class: 'hint' }, `About ${s.minutes} min`) : null,
      res ? C.h('p', { class: 'hint' }, `Marked ${res.status} at ${new Date(res.ts).toLocaleTimeString()}. Choose again to change it.`) : null,
      note,
      C.h('menu', { class: 'dlgbtns runbtns' },
        btn('Back', () => { idx = Math.max(0, idx - 1); step(); }, '', 'Previous step'), btn('Stop run', () => d.close(), '', 'Stop without saving this run'),
        btn('Failed', mark('failed'), 'danger'), btn('Skip', mark('skipped')), btn(idx === n - 1 ? 'Done and finish' : 'Done', mark('done'), 'primary')));
    if (s.image) { try { const cv = await C.finalCanvas(list, idx); cv.className = 'runcv'; media.append(cv); } catch (e) { media.textContent = 'Could not draw the screenshot.'; } }
  }
  async function finish() {
    run.finished = Date.now();
    run.results = run.results.map((r, i) => r || { stepId: list[i].id, n: i + 1, title: list[i].title || '', status: 'notdone', ts: 0, note: '' });
    const rec = { ...run };
    if (run.includeShots) { rec.shots = []; for (let i = 0; i < list.length; i++) { try { rec.shots.push(list[i].image ? (await C.finalCanvas(list, i)).toDataURL('image/jpeg', 0.7) : ''); } catch (e) { rec.shots.push(''); } } }
    const key = await C.db.putOne('runs', { ...rec, shots: undefined, hasShots: !!rec.shots });
    run.id = key; prev.push(run);
    const c = stats();
    setBody(C.h('h3', {}, 'Run finished'),
      C.h('p', {}, `${c.done} done, ${c.skipped} skipped, ${c.failed} failed, taking ${dur(run.finished - run.started)}.`),
      C.h('p', { class: 'hint' }, 'The run is saved on this computer. Download the record to keep or share it.'),
      C.h('menu', { class: 'dlgbtns' }, closeBtn, btn('Download record', () => saveFile(`${safeName(run.guide)} run ${new Date(run.started).toISOString().slice(0, 10)}.html`, new Blob([recordHtml(run, rec.shots)], { type: 'text/html' })), 'primary')));
  }
  function history() {
    const rows = prev.slice().sort((a, b) => b.started - a.started).map((r) => {
      const c = { done: 0, skipped: 0, failed: 0 }; (r.results || []).forEach((x) => { if (x && c[x.status] != null) c[x.status]++; });
      const del = btn('Delete', () => {}); twoClick(del, 'Delete?', async () => { await C.db.deleteOne('runs', r.id); prev.splice(prev.indexOf(r), 1); history(); });
      return C.h('div', { class: 'shrow' }, C.h('div', { class: 'shtxt' }, C.h('b', {}, when(r.started)), C.h('span', { class: 'hint' }, `${r.operator || 'No name'} \u00b7 ${c.done} done, ${c.skipped} skipped, ${c.failed} failed`)),
        C.h('div', { class: 'shbtn' }, btn('Download', () => saveFile(`${safeName(r.guide)} run ${new Date(r.started).toISOString().slice(0, 10)}.html`, new Blob([recordHtml(r, null)], { type: 'text/html' }))), del));
    });
    setBody(C.h('h3', {}, 'Previous runs'), C.h('p', { class: 'hint' }, 'Records downloaded from here have no screenshots; tick the option when you start a run to include them in that run\u2019s download.'), C.h('div', { class: 'shlist' }, ...(rows.length ? rows : [C.h('p', { class: 'hint' }, 'None yet.')])), C.h('menu', { class: 'dlgbtns' }, btn('Back', setup), closeBtn));
  }
  d.addEventListener('close', () => { if (objUrl) URL.revokeObjectURL(objUrl); });
  setup();
}
const dur = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const STAT = { done: 'Done', skipped: 'Skipped', failed: 'Failed', notdone: 'Not done' };
function recordHtml(run, shots) {
  const c = { done: 0, skipped: 0, failed: 0, notdone: 0 }; run.results.forEach((r) => { if (r && c[r.status] != null) c[r.status]++; });
  const vars = Object.entries(run.vars || {}).filter(([, v]) => String(v).trim());
  const rows = run.results.map((r, i) => `<section class="s ${esc(r.status)}"><h3>${r.n}. ${esc(r.title || 'Step ' + r.n)} <span class="b">${STAT[r.status] || ''}</span></h3>${r.ts ? `<p class="m">${esc(new Date(r.ts).toLocaleString())}</p>` : ''}${r.note ? `<p class="n">${mdHtml(r.note)}</p>` : ''}${shots && shots[i] ? `<img src="${shots[i]}" alt="">` : ''}</section>`).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(run.guide)} \u2013 run record</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:24px auto;padding:0 16px;color:#1a1d21}h1{margin:0 0 4px}.m{color:#5b6470;margin:2px 0}table{border-collapse:collapse;margin:12px 0}td{padding:3px 14px 3px 0}.s{border:1px solid #d0d5dc;border-radius:8px;padding:10px 14px;margin:10px 0;break-inside:avoid}.s h3{margin:0;font-size:16px}.b{font-size:12px;border-radius:10px;padding:1px 9px;margin-left:8px;background:#e6e9ee}.done .b{background:#d6f0dc}.failed .b{background:#f8d7d7}.skipped .b{background:#fdf0c8}.n{background:#f4f6f8;padding:6px 10px;border-radius:6px}img{max-width:100%;border:1px solid #d0d5dc;border-radius:6px;margin-top:8px}</style><h1>${esc(run.guide)}</h1><p class="m">Run record</p><table><tr><td>Operator</td><td>${esc(run.operator || 'Not recorded')}</td></tr><tr><td>Started</td><td>${esc(new Date(run.started).toLocaleString())}</td></tr><tr><td>Finished</td><td>${run.finished ? esc(new Date(run.finished).toLocaleString()) : 'Not finished'}</td></tr><tr><td>Result</td><td>${c.done} done, ${c.skipped} skipped, ${c.failed} failed${c.notdone ? ', ' + c.notdone + ' not done' : ''}</td></tr>${vars.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>${rows}</html>`;
}

// =====================================================================================
// Saved versions: snapshot, compare, restore
// =====================================================================================
const MAX_VERSIONS = 20;
const GUIDE_KEYS = ['name'];
export async function saveVersion(label) {
  const sess = C.getSession();
  const snaps = C.snapSteps();
  const rec = { sessionId: sess.id, ts: Date.now(), label: label || '', name: sess.name, doc: structuredClone(sess.doc || {}), vars: structuredClone(sess.vars || {}), steps: snaps, count: snaps.length };
  rec.id = await C.db.putOne('versions', rec);
  const all = (await C.db.bySession('versions', sess.id)).sort((a, b) => a.ts - b.ts);
  for (const old of all.slice(0, Math.max(0, all.length - MAX_VERSIONS))) await C.db.deleteOne('versions', old.id);
  return rec;
}
export async function renderVersions(pane) {
  const sess = C.getSession();
  const list = pane.querySelector('#verRows');
  const lab = pane.querySelector('#verLabel');
  const msg = pane.querySelector('#verMsg');
  const draw = async () => {
    const recs = (await C.db.bySession('versions', sess.id)).sort((a, b) => b.ts - a.ts);
    list.replaceChildren(...(recs.length ? recs.map((r) => {
      const del = btn('Delete', () => {}); twoClick(del, 'Delete?', async () => { await C.db.deleteOne('versions', r.id); draw(); });
      const rest = btn('Restore', () => {}, '', 'Go back to this version. The current guide is saved as \u201cBefore restore\u201d first, and Undo also works.');
      twoClick(rest, 'Restore?', async () => {
        await saveVersion('Before restore');
        sess.name = r.name; sess.doc = structuredClone(r.doc); sess.vars = structuredClone(r.vars);
        await C.db.putSession(sess); await C.db.renameSession(sess.id, sess.name);
        await C.restoreSnapshot(r.steps, 'Restore version');
        C.afterGuideChange();
        msg.textContent = `Restored \u201c${r.label || when(r.ts)}\u201d. The previous state is saved as \u201cBefore restore\u201d.`;
        draw();
      });
      return C.h('div', { class: 'shrow verrow' }, C.h('div', { class: 'shtxt' }, C.h('b', {}, r.label || 'Untitled version'), C.h('span', { class: 'hint' }, `${when(r.ts)} \u00b7 ${r.count} step${r.count === 1 ? '' : 's'}`)),
        C.h('div', { class: 'shbtn' }, btn('Compare', () => compareDlg(r), '', 'See what changed between this version and the guide now'), rest, del));
    }) : [C.h('p', { class: 'hint' }, 'No saved versions yet. Save one before a big change so you can compare or go back.')]));
  };
  pane.querySelector('#verSave').onclick = async () => { const r = await saveVersion(lab.value.trim()); lab.value = ''; msg.textContent = `Saved \u201c${r.label || when(r.ts)}\u201d.`; draw(); };
  msg.textContent = '';
  await draw();
}

const plain = (t) => String(t || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
const tok = (t) => plain(t).split(/(\s+)/).filter((x) => x !== '');
function wordDiff(a, b) {
  const A = tok(a), B = tok(b); a = plain(a); b = plain(b);
  if (A.length * B.length > 250000) return [['del', a], ['ins', b]];
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  const push = (k, t) => { const l = out[out.length - 1]; if (l && l[0] === k) l[1] += t; else out.push([k, t]); };
  while (i < A.length && j < B.length) { if (A[i] === B[j]) { push('eq', A[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) push('del', A[i++]); else push('ins', B[j++]); }
  while (i < A.length) push('del', A[i++]);
  while (j < B.length) push('ins', B[j++]);
  return out;
}
const diffEl = (a, b) => C.h('div', { class: 'wdiff' }, ...wordDiff(a, b).map(([k, t]) => (k === 'eq' ? document.createTextNode(t) : C.h(k === 'ins' ? 'ins' : 'del', {}, t))));
async function sameBlob(a, b) {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const p = new Uint8Array(x), q = new Uint8Array(y);
  for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  return true;
}
const J = (x) => JSON.stringify(x ?? null);
const FIELDS = [['title', 'Title'], ['text', 'Text'], ['calloutType', 'Callout type'], ['calloutText', 'Callout text'], ['minutes', 'Minutes'], ['section', 'Section heading'], ['hidden', 'Hidden'], ['decision', 'Decision'], ['crop', 'Crop'], ['redactions', 'Black boxes and blurs'], ['annotations', 'Marks'], ['point', 'Click point'], ['rect', 'Click box'], ['showMarker', 'Click marker']];
// Pure comparison of two step lists. Returns [{kind, id, a, b, n, changes[], imageChanged}]
export async function diffSteps(oldSteps, newSteps) {
  const oi = new Map(oldSteps.map((s, i) => [s.id, i])), ni = new Map(newSteps.map((s, i) => [s.id, i]));
  const commonOld = oldSteps.filter((s) => ni.has(s.id)).map((s) => s.id), commonNew = newSteps.filter((s) => oi.has(s.id)).map((s) => s.id);
  const rows = [];
  for (const [k, s] of newSteps.entries()) {
    const o = oldSteps[oi.get(s.id)];
    if (!o) { rows.push({ kind: 'added', id: s.id, b: s, n: k + 1, changes: [] }); continue; }
    const changes = FIELDS.filter(([f]) => J(o[f]) !== J(s[f])).map(([f, l]) => l);
    const imageChanged = !(await sameBlob(o.image, s.image));
    if (imageChanged) changes.unshift('Screenshot');
    const moved = commonOld.indexOf(s.id) !== commonNew.indexOf(s.id);
    if (changes.length || moved) rows.push({ kind: changes.length ? 'changed' : 'moved', id: s.id, a: o, b: s, n: k + 1, changes, imageChanged, moved });
    else rows.push({ kind: 'same', id: s.id, a: o, b: s, n: k + 1, changes: [] });
  }
  for (const [k, s] of oldSteps.entries()) if (!ni.has(s.id)) rows.push({ kind: 'removed', id: s.id, a: s, n: k + 1, changes: [] });
  return rows;
}
async function compareDlg(rec) {
  const sess = C.getSession();
  const cur = C.snapSteps();
  const rows = await diffSteps(rec.steps, cur);
  const cnt = (k) => rows.filter((r) => r.kind === k).length;
  const guideChanges = [];
  if (rec.name !== sess.name) guideChanges.push('Guide name');
  for (const k of new Set([...Object.keys(rec.doc || {}), ...Object.keys(sess.doc || {})])) if (J((rec.doc || {})[k]) !== J((sess.doc || {})[k])) guideChanges.push(k);
  if (J(rec.vars || {}) !== J(sess.vars || {})) guideChanges.push('Placeholder values');
  const same = rows.filter((r) => r.kind === 'same').length;
  const showSame = C.h('input', { type: 'checkbox' });
  const box = C.h('div', { class: 'cmprows' });
  const label = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' };
  const imgOf = async (s, n) => { if (!s || !s.image) return null; try { const cv = await C.stepCanvas(s, n); cv.className = 'cmpcv'; return cv; } catch (e) { return null; } };
  const draw = async () => {
    box.replaceChildren();
    for (const r of rows) {
      if (r.kind === 'same' && !showSame.checked) continue;
      const s = r.b || r.a;
      const el = C.h('div', { class: 'cmprow ' + r.kind }, C.h('div', { class: 'cmphd' }, C.h('span', { class: 'cmpbadge ' + r.kind }, r.kind === 'same' ? 'Unchanged' : label[r.kind]), C.h('b', {}, `Step ${r.n}${s.title ? ': ' + s.title : ''}`), r.changes.length ? C.h('span', { class: 'hint' }, r.changes.join(', ') + (r.moved ? ', moved' : '')) : r.moved ? C.h('span', { class: 'hint' }, 'Position changed') : null));
      if (r.kind === 'changed') {
        if (J(r.a.title) !== J(r.b.title)) el.append(C.h('div', { class: 'cmpf' }, C.h('small', {}, 'Title'), diffEl(r.a.title, r.b.title)));
        if (r.a.text !== r.b.text) el.append(C.h('div', { class: 'cmpf' }, C.h('small', {}, 'Text'), diffEl(r.a.text, r.b.text)));
        if (r.a.calloutText !== r.b.calloutText) el.append(C.h('div', { class: 'cmpf' }, C.h('small', {}, 'Callout'), diffEl(r.a.calloutText, r.b.calloutText)));
        const visual = r.imageChanged || r.changes.some((c) => ['Marks', 'Black boxes and blurs', 'Crop', 'Click point', 'Click box', 'Click marker'].includes(c));
        if (visual) { const [x, y] = await Promise.all([imgOf(r.a, r.n), imgOf(r.b, r.n)]); el.append(C.h('div', { class: 'cmpimgs' }, C.h('figure', {}, x || C.h('span', { class: 'hint' }, 'No picture'), C.h('figcaption', {}, 'Saved version')), C.h('figure', {}, y || C.h('span', { class: 'hint' }, 'No picture'), C.h('figcaption', {}, 'Now')))); }
      } else if (r.kind === 'added' || r.kind === 'removed') {
        if (s.text) el.append(C.h('div', { class: 'cmpf' }, C.h('small', {}, 'Text'), C.h('div', {}, plain(s.text))));
        const im = await imgOf(s, r.n); if (im) el.append(C.h('div', { class: 'cmpimgs' }, C.h('figure', {}, im)));
      }
      box.append(el);
    }
    if (!box.children.length) box.append(C.h('p', { class: 'hint' }, 'No differences in the steps.'));
  };
  showSame.addEventListener('change', draw);
  const d = openDlg('cmpdlg', [C.h('h3', {}, `Compare: ${rec.label || 'Untitled version'} (${when(rec.ts)}) with now`),
    C.h('p', { class: 'cmpsum', role: 'status' }, `${cnt('added')} added, ${cnt('removed')} removed, ${cnt('changed')} changed, ${cnt('moved')} moved, ${same} unchanged.`),
    guideChanges.length ? C.h('p', { class: 'hint' }, 'Guide details changed: ' + guideChanges.join(', ')) : null,
    C.h('label', { class: 'chk' }, showSame, ' Show unchanged steps'), box, C.h('menu', { class: 'dlgbtns' }, btn('Close', () => d.close()))]);
  await draw();
}

// =====================================================================================
// Repeat a black box or blur on other steps
// =====================================================================================
export function repeatRedaction(red, fromStep) {
  const steps = C.getSteps().filter((s) => s !== fromStep && s.image);
  if (!steps.length) { C.setStatus('There are no other steps with a screenshot.'); return; }
  const checks = steps.map((s) => ({ s, cb: C.h('input', { type: 'checkbox' }) }));
  const rows = checks.map(({ s, cb }) => C.h('label', { class: 'chk reprow' }, cb, ` Step ${C.getSteps().indexOf(s) + 1}${s.title ? ': ' + s.title : ''}`));
  const note = C.h('p', { class: 'hint', role: 'status' });
  const d = openDlg('repdlg', [C.h('h3', {}, `Repeat this ${red.mode === 'blur' ? 'blur' : 'black box'}`),
    C.h('p', { class: 'hint' }, 'Adds a copy in the same place on the steps you tick. Useful when a name or address sits in the same spot on every screenshot. Check each step afterwards.'),
    C.h('div', { class: 'menurow' }, btn('All', () => checks.forEach((c) => (c.cb.checked = true))), btn('None', () => checks.forEach((c) => (c.cb.checked = false)))),
    C.h('div', { class: 'replist' }, ...rows), note,
    C.h('menu', { class: 'dlgbtns' }, btn('Cancel', () => d.close()), btn('Add to ticked steps', async () => {
      const picked = checks.filter((c) => c.cb.checked).map((c) => c.s);
      if (!picked.length) { note.textContent = 'Tick at least one step.'; return; }
      for (const s of picked) { const c = { x: red.x, y: red.y, w: red.w, h: red.h, mode: red.mode }; if (red.strength) c.strength = red.strength; s.redactions = [...(s.redactions || []), c]; s.rev = (s.rev || 0) + 1; C.saveSoon(s); }
      d.close(); C.renderAll(); C.commit('Repeat redaction');
      C.setStatus(`Added to ${picked.length} step${picked.length === 1 ? '' : 's'}. Undo removes them all.`);
    }, 'primary'))]);
}

// Apply one step's crop, in the same place, to other steps (for shots of the same window or screen).
export function repeatCrop(fromStep) {
  const crop = fromStep.crop; if (!crop) return;
  const all = C.getSteps();
  const steps = all.filter((s) => s !== fromStep && s.image);
  if (!steps.length) { C.setStatus('There are no other steps with a screenshot.'); return; }
  const checks = steps.map((s) => ({ s, cb: C.h('input', { type: 'checkbox', checked: !!fromStep.source && s.source === fromStep.source }) }));
  const rows = checks.map(({ s, cb }) => C.h('label', { class: 'chk reprow' }, cb, ` Step ${all.indexOf(s) + 1}${s.title ? ': ' + s.title : ''}${s.crop ? ' (replaces its crop)' : ''}`));
  const note = C.h('p', { class: 'hint', role: 'status' });
  const d = openDlg('repdlg', [C.h('h3', {}, 'Crop other steps the same way'),
    C.h('p', { class: 'hint' }, 'Uses the same area of the screenshot. It suits shots of the same window or screen at the same size. Check each step afterwards.'),
    C.h('div', { class: 'menurow' }, btn('All', () => checks.forEach((c) => (c.cb.checked = true))), btn('None', () => checks.forEach((c) => (c.cb.checked = false)))),
    C.h('div', { class: 'replist' }, ...rows), note,
    C.h('menu', { class: 'dlgbtns' }, btn('Cancel', () => d.close()), btn('Crop ticked steps', () => {
      const picked = checks.filter((c) => c.cb.checked).map((c) => c.s);
      if (!picked.length) { note.textContent = 'Tick at least one step.'; return; }
      for (const s of picked) s.crop = { ...crop };
      d.close(); C.renderAll(); C.commit('Crop other steps');
      C.setStatus(`Cropped ${picked.length} step${picked.length === 1 ? '' : 's'}. Undo reverses them all.`);
    }, 'primary'))]);
}
