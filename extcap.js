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
  el.cap.disabled = busy || done || paused;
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
  const stop = mk('button', { type: 'button', class: 'ecbtn', id: 'ecStop', onclick: stopRecording }, 'Stop & edit');
  const root = mk('main', { class: 'ecroot', id: 'ecRoot' },
    mk('h1', {}, dot, status), shared, msg,
    mk('div', { class: 'ecrow' }, cap, other), mk('div', { class: 'ecrow' }, pause, stop));
  el = { root, dot, status, shared, msg, cap, other, pause, stop };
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
  if (busy || done || paused) return;
  busy = true; paint(); say('');
  try {
    if (pickNew || !live()) { releaseStream(); adopt(await getStream(ctl.win)); }
    paint();
    await sleep(pickNew || mode === 'window' ? 350 : 0); // let the picker close before the frame
    const blob = await frameBlob(track(), stream);
    const bmp = await createImageBitmap(blob); const vw = bmp.width, vh = bmp.height; bmp.close();
    await db.setMeta('extShot', blob);
    await chrome.runtime.sendMessage({ type: 'ext-step', title: label, vw, vh });
    say('Added a step.');
  } catch (e) { say(errText(e), true); }
  busy = false; paint(); refreshCount();
}

async function togglePause() { await chrome.runtime.sendMessage({ type: paused ? 'resume' : 'pause' }); await refreshCount(); }
async function stopRecording() { await chrome.runtime.sendMessage({ type: 'stop' }); finish(); }

async function refreshCount() {
  try {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    if (!st || !st.active) { finish(); return; }
    count = st.count || 0; paused = !!st.paused; paint();
  } catch (e) { /* worker restarting */ }
}
function finish() {
  if (done) return;
  done = true; releaseStream(); paint();
  try { if (pip) pip.close(); } catch (e) { /* closed */ }
  setTimeout(() => window.close(), 900);
}

async function start() {
  $('#go').disabled = true;
  const startDoc = document;
  let pipWin = null, s = null, pErr = null;
  // both are started inside the click, while the browser still counts it as a deliberate action
  const dpip = window.documentPictureInPicture;
  const pipP = dpip && dpip.requestWindow ? dpip.requestWindow({ width: 300, height: 190 }).catch(() => null) : Promise.resolve(null);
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
