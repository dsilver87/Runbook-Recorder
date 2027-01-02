// Capture other apps while recording: holds the screen or window share and a small always-on-top control.
// The recorded page's clicks are still captured automatically by the extension as usual; this adds the
// steps you take outside the browser into the same guide, in order.
import { frameBlob } from './grab.js';
import * as db from './db.js';

const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search);
const mode = q.get('mode') === 'screen' ? 'screen' : 'window';
const prevWin = Number(q.get('prev')) || 0;

let ctl = null;          // { win, doc } where the controls live: the floating window, or this window as a fallback
let pip = null;
let stream = null, label = '';
let busy = false, done = false, paused = false, count = 0;
let delay = 0, left = 0, counting = false, cancelCount = false, thumbUrl = null;
const DELAYS = [0, 3, 5, 10];
let el = {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const track = () => (stream && stream.getVideoTracks()[0]) || null;
const live = () => { const t = track(); return !!(t && t.readyState === 'live'); };

function say(text, err) { if (el.msg) { el.msg.textContent = text; el.msg.classList.toggle('err', !!err); } }

function paint() {
  if (!el.root) return;
  const on = live();
  el.status.textContent = done ? 'Recording stopped' : `${paused ? 'Paused' : 'Recording'} \u00b7 ${count} step${count === 1 ? '' : 's'}`;
  el.dot.classList.toggle('live', !done && !paused);
  el.cap.textContent = mode === 'screen' ? 'Capture screen' : on ? 'Capture this window' : 'Capture a window\u2026';
  el.cap.title = mode === 'screen' ? 'Add what is on the screen now as a step' : on ? `Add another step from the same window (${label || 'shared window'})` : 'Pick a window, then add it as a step';
  el.cap.disabled = (busy && !counting) || done || paused;
  if (counting) { el.cap.textContent = `Cancel (${left})`; el.cap.title = 'Cancel this capture'; }
  el.undo.disabled = done || busy || count < 1;
  el.thumb.hidden = !thumbUrl;
  el.other.hidden = mode === 'screen' ? !on : !on; // a different window, or (screen) stop sharing
  el.other.textContent = mode === 'screen' ? 'Stop sharing' : 'Different window\u2026';
  el.pause.textContent = paused ? 'Resume' : 'Pause';
  el.pause.disabled = done;
  el.stop.disabled = done;
  if (on && mode === 'window') el.shared.textContent = `Sharing: ${label || 'a window'}`;
  else if (on) el.shared.textContent = 'Sharing the screen';
  else el.shared.textContent = mode === 'screen' ? 'Not sharing. Capture will ask which screen.' : 'Capture asks which window each time you start.';
}

function build(doc) {
  const mk = (tag, props = {}, ...kids) => { const n = doc.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); } n.append(...kids); return n; };
  const dot = mk('span', { class: 'dot' });
  const status = mk('span');
  const shared = mk('p', { class: 'hint' });
  const msg = mk('p', { class: 'ecmsg', role: 'status', 'aria-live': 'polite' });
  const cap = mk('button', { type: 'button', class: 'primary ecbtn', id: 'ecCap', onclick: () => capture(false) }, 'Capture');
  const other = mk('button', { type: 'button', class: 'ecbtn', id: 'ecOther', onclick: () => (mode === 'screen' ? stopShare() : capture(true)) }, 'Different window\u2026');
  const pause = mk('button', { type: 'button', class: 'ecbtn', id: 'ecPause', onclick: togglePause }, 'Pause');
  const undo = mk('button', { type: 'button', class: 'ecbtn', id: 'ecUndo', onclick: undoLast, title: 'Remove the last step added to this guide' }, 'Undo last');
  const dsel = mk('select', { id: 'ecDelay', 'aria-label': 'Wait before capturing', onchange: () => { delay = Number(dsel.value) || 0; chrome.storage.local.set({ extDelay: delay }); } },
    ...DELAYS.map((n) => { const o = mk('option', { value: String(n) }, n ? `${n} seconds` : 'No delay'); if (n === delay) o.selected = true; return o; }));
  const dlab = mk('label', { class: 'ecdelay', title: 'Wait before the capture, so you can open a menu or tooltip first' }, 'Wait ', dsel);
  const ring = mk('span', { class: 'ecring', hidden: '' });
  const img = mk('img', { alt: 'Last capture. Click where you clicked to mark it on the step.' });
  const thumb = mk('div', { class: 'ecthumb', id: 'ecThumb', hidden: '' }, mk('span', { class: 'echint' }, 'Last capture. Click it where you clicked, to mark the step (optional).'),
    mk('div', { class: 'ecpick', id: 'ecPick', title: 'Click where you clicked in that app', onclick: (ev) => markAt(ev) }, img, ring));
  const stop = mk('button', { type: 'button', class: 'ecbtn', id: 'ecStop', onclick: stopRecording }, 'Stop & edit');
  const root = mk('main', { class: 'ecroot', id: 'ecRoot' },
    mk('h1', {}, dot, status), shared, msg,
    mk('div', { class: 'ecrow' }, cap, other), mk('div', { class: 'ecrow ecmeta' }, dlab), mk('div', { class: 'ecrow' }, undo, pause, stop), thumb);
  el = { root, dot, status, shared, msg, cap, other, pause, stop, undo, thumb, ring, img };
  return root;
}

async function getStream(win) {
  const md = win.navigator.mediaDevices;
  const video = { cursor: 'always', displaySurface: mode === 'screen' ? 'monitor' : 'window' };
  return md.getDisplayMedia({ video, audio: false });
}
function adopt(s) {
  stream = s;
  const t = track();
  label = mode === 'window' && t ? String(t.label || '').replace(/^(window|screen|web-contents-media-stream):.*$/i, '').trim() : '';
  if (t) t.addEventListener('ended', () => { stream = null; label = ''; paint(); say('Sharing stopped.'); });
}
function releaseStream() { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; label = ''; }
const errText = (e) => (e && e.name === 'NotAllowedError' ? 'Not shared. Pick a window to capture, or check that your browser or organisation allows screen capture.' : `Could not capture: ${(e && e.message) || 'unknown error'}`);

function stopShare() { releaseStream(); paint(); say('Sharing stopped.'); }

async function capture(pickNew) {
  if (counting) { cancelCount = true; return; }
  if (busy || done || paused) return;
  busy = true; paint(); say('');
  try {
    if (pickNew || !live()) { releaseStream(); adopt(await getStream(ctl.win)); }
    paint();
    await sleep(pickNew || mode === 'window' ? 350 : 0); // let the picker close before the frame
    if (delay) {
      counting = true; cancelCount = false;
      for (left = delay; left > 0 && !cancelCount && !done; left--) { paint(); await sleep(1000); }
      counting = false;
      if (cancelCount) { say('Cancelled.'); busy = false; paint(); return; }
    }
    let mx = 2560; try { const { extMax } = await chrome.storage.local.get('extMax'); if ([0, 1920, 2560].includes(extMax)) mx = extMax; } catch (err) { /* default */ }
    const blob = await frameBlob(track(), stream, mx);
    const bmp = await createImageBitmap(blob); const vw = bmp.width, vh = bmp.height; bmp.close();
    await db.setMeta('extShot', blob);
    const r = await chrome.runtime.sendMessage({ type: 'ext-step', title: label, vw, vh });
    if (r && r.ok) { if (thumbUrl) URL.revokeObjectURL(thumbUrl); thumbUrl = URL.createObjectURL(blob); setThumb(); if (el.ring) el.ring.hidden = true; growWindow(true); say('Added a step. Click where you clicked on the picture to mark it, or just carry on.'); } else say('Not added. Is the recording paused or stopped?', true);
  } catch (e) { counting = false; say(errText(e), true); }
  busy = false; paint(); refreshCount();
}
function setThumb() { if (el.img && thumbUrl) el.img.src = thumbUrl; }
const BASE_H = 250, PICK_H = 430;
function growWindow(open) { try { if (pip && pip.resizeTo) pip.resizeTo(300, open ? PICK_H : BASE_H); } catch (e) { /* needs a fresh click; the picture still works at its current size */ } }
async function markAt(ev) {
  const box = el.img.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const fx = Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), fy = Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height));
  const r = await chrome.runtime.sendMessage({ type: 'ext-mark', fx, fy });
  if (r && r.ok) {
    el.ring.hidden = false; el.ring.style.left = `${fx * 100}%`; el.ring.style.top = `${fy * 100}%`;
    say('Marked. Click again to move it.');
  } else say(r && r.reason === 'not-last' ? 'That picture is no longer the last step. Use Mark click in the editor.' : 'Could not mark that step.', true);
}
async function undoLast() {
  await chrome.runtime.sendMessage({ type: 'undo' });
  if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
  growWindow(false);
  say('Removed the last step.'); await refreshCount();
}

async function togglePause() { await chrome.runtime.sendMessage({ type: paused ? 'resume' : 'pause' }); await refreshCount(); }
async function stopRecording() { await chrome.runtime.sendMessage({ type: 'stop' }); finish(); }

async function refreshCount() {
  try {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    if (!st || !st.active) { finish(); return; }
    count = st.count || 0; paused = !!st.paused; paint(); setThumb();
  } catch (e) { /* worker restarting */ }
}
function finish() {
  if (done) return;
  done = true; releaseStream(); paint();
  try { if (pip) pip.close(); } catch (e) { /* closed */ }
  setTimeout(() => window.close(), 900);
}

async function start() {
  try { const { extDelay } = await chrome.storage.local.get('extDelay'); delay = DELAYS.includes(extDelay) ? extDelay : 0; } catch (e) { /* default */ }
  $('#go').disabled = true;
  const startDoc = document;
  let pipWin = null, s = null, pErr = null;
  // both are started inside the click, while the browser still counts it as a deliberate action
  const dpip = window.documentPictureInPicture;
  const pipP = dpip && dpip.requestWindow ? dpip.requestWindow({ width: 300, height: 250 }).catch(() => null) : Promise.resolve(null);
  const shareP = mode === 'screen' ? getStream(window).catch((e) => { pErr = e; return null; }) : Promise.resolve(null);
  [pipWin, s] = await Promise.all([pipP, shareP]);
  if (mode === 'screen' && !s) { $('#go').disabled = false; $('#hostMsg').textContent = errText(pErr); $('#hostMsg').classList.add('err'); try { if (pipWin) pipWin.close(); } catch (e) { /* closed */ } return; }
  if (pipWin) {
    pip = pipWin;
    for (const a of document.documentElement.attributes) pipWin.document.documentElement.setAttribute(a.name, a.value);
    pipWin.document.documentElement.style.cssText = document.documentElement.style.cssText;
    for (const l of document.querySelectorAll('link[rel=stylesheet]')) { const c = pipWin.document.createElement('link'); c.rel = 'stylesheet'; c.href = l.href; pipWin.document.head.append(c); }
    pipWin.document.title = 'Runbook Recorder';
    ctl = { win: pipWin, doc: pipWin.document };
    pipWin.document.body.append(build(pipWin.document));
    pipWin.addEventListener('pagehide', () => { if (!done) { pip = null; ctl = { win: window, doc: document }; showHere(); } });
    $('#host').replaceChildren(...[Object.assign(document.createElement('p'), { className: 'hint', textContent: 'The recording control is floating on top of your other windows. You can leave this window minimised.' })]);
  } else {
    ctl = { win: window, doc: document };
    showHere();
  }
  if (s) adopt(s);
  paint(); refreshCount();
  // hand focus back to the page being recorded, and tuck this window away when the control is floating
  try {
    if (pipWin) { const w = await chrome.windows.getCurrent(); await chrome.windows.update(w.id, { state: 'minimized' }); }
    if (prevWin) await chrome.windows.update(prevWin, { focused: true });
  } catch (e) { /* window closed */ }
}
function showHere() { $('#host').replaceChildren(build(document)); $('#host').append(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Your browser cannot float this control over other windows, so keep this window where you can reach it.' })); paint(); refreshCount(); }

$('#intro').textContent = mode === 'screen'
  ? 'Share your screen once. Each Capture then adds what is on screen as a step in the guide you are recording. Clicks in your browser keep being recorded automatically.'
  : 'Each Capture asks which window to add. Clicks in your browser keep being recorded automatically, and Capture adds the other apps in order.';
$('#go').addEventListener('click', start);
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.rec) refreshCount(); });
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'ext-close') finish(); });
window.addEventListener('pagehide', () => { releaseStream(); try { if (pip) pip.close(); } catch (e) { /* closed */ } });
