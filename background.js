import * as db from './db.js';
import { clickCrop } from './zoom.js';

let seq = 0;
let ins = null; // progress of a recording into an existing guide: { sid, cursor, limit }
let last = { tabId: null, time: 0, promise: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (Number.isFinite(v) ? v : 0);

async function getRec() {
  const { rec } = await chrome.storage.local.get('rec');
  return rec || { active: false, paused: false, sessionId: null };
}

async function setRec(rec) {
  await chrome.storage.local.set({ rec });
  await updateBadge(rec);
}

async function updateBadge(rec) {
  if (!rec.active) return chrome.action.setBadgeText({ text: '' });
  if (rec.paused) {
    await chrome.action.setBadgeBackgroundColor({ color: '#777777' });
    return chrome.action.setBadgeText({ text: 'II' });
  }
  await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
  const n = rec.sessionId ? await recordedCount(rec) : 0;
  return chrome.action.setBadgeText({ text: String(n) });
}

// Steps added by this recording (all of them, or only the new ones when recording into an existing guide).
async function recordedCount(rec) {
  if (!rec.insert) return db.countSteps(rec.sessionId);
  const list = await db.listSteps(rec.sessionId);
  return list.filter((s) => s.order > rec.insert.cursor && (rec.insert.limit == null || s.order < rec.insert.limit)).length;
}

async function bump() {
  await chrome.storage.local.set({ tick: Date.now() }); // lets open editors refresh
}

async function undoLast() {
  const rec = await getRec();
  if (!rec.active || !rec.sessionId) return false;
  let ok;
  if (rec.insert) {
    // recording into an existing guide: remove the newest step among the ones this recording added
    const list = (await db.listSteps(rec.sessionId)).filter((s) => s.order > rec.insert.cursor && (rec.insert.limit == null || s.order < rec.insert.limit));
    const last = list[list.length - 1];
    ok = !!last;
    if (last) {
      await db.deleteStep(last.id);
      const prev = list.length > 1 ? list[list.length - 2].order : rec.insert.cursor;
      ins = { sid: rec.sessionId, cursor: prev, limit: rec.insert.limit };
      await chrome.storage.local.set({ insState: ins });
    }
  } else ok = await db.deleteLastStep(rec.sessionId);
  await updateBadge(await getRec());
  await bump();
  return ok;
}

async function flashError() {
  await chrome.action.setBadgeBackgroundColor({ color: '#b00020' });
  await chrome.action.setBadgeText({ text: '!' });
  setTimeout(async () => updateBadge(await getRec()), 2000);
}

// Screenshot file size (Settings > Recording): PNG, or JPEG at 90 or 75 for smaller files
async function shotOpts() {
  const { shot } = await chrome.storage.local.get('shot');
  return shot === 'j90' ? { format: 'jpeg', quality: 90 } : shot === 'j75' ? { format: 'jpeg', quality: 75 } : { format: 'png' };
}
async function capture(windowId) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const o = await shotOpts();
      const url = await chrome.tabs.captureVisibleTab(windowId, o);
      return await (await fetch(url)).blob();
    } catch (e) {
      lastErr = e;
      // captureVisibleTab is rate limited (about 2 calls/second)
      if (/quota|MAX_CAPTURE|exceeded/i.test(String(e && e.message))) { await sleep(600); continue; }
      throw e;
    }
  }
  throw lastErr;
}

function defaultName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `Recording ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function openNarration(sessionId, since) {
  try {
    // remember the window being recorded in, so the narration window can hand focus back after a microphone prompt
    let prev = null;
    try { prev = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }); } catch (e) { /* none */ }
    const w = await chrome.windows.create({ url: chrome.runtime.getURL(`narrate.html?s=${sessionId}${since ? `&since=${since}` : ''}${prev ? `&prev=${prev.id}` : ''}`), type: 'popup', width: 360, height: 330, focused: false });
    return w && w.id;
  } catch (e) { return null; }
}

// "Include other apps": a small window that holds the screen or window share and a floating control.
// extApps is 'off', 'window' (pick a window as needed) or 'screen' (share the screen once).
async function openExtCap(sessionId) {
  try {
    const { extApps } = await chrome.storage.local.get('extApps');
    if (extApps !== 'window' && extApps !== 'screen') return null;
    let prev = null;
    try { prev = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }); } catch (e) { /* none */ }
    const w = await chrome.windows.create({ url: chrome.runtime.getURL(`extcap.html?s=${sessionId}&mode=${extApps}${prev ? `&prev=${prev.id}` : ''}`), type: 'popup', width: 340, height: 230, focused: true });
    if (w && w.id) { const r = await getRec(); if (r.active) await setRec({ ...r, extWin: w.id, extClosed: false }); }
    return w && w.id;
  } catch (e) { return null; }
}
// A step captured by the extcap window: its PNG was left in the meta store, then this message adds it to the recording.
async function extStep(msg) {
  const rec = await getRec();
  if (!rec.active || rec.paused || !rec.sessionId) return { ok: false };
  const blob = await db.getMeta('extShot');
  await db.setMeta('extShot', null);
  if (!blob) return { ok: false };
  const title = String(msg.title || '').trim().slice(0, 200);
  await addStep(rec, { text: '', kind: 'manual', source: 'app', title, vw: msg.vw, vh: msg.vh, url: '' }, blob);
  return { ok: true };
}

// The floating control lets you tap where you clicked on the last other-app capture: that becomes the step's click marker.
async function extMark(msg) {
  const rec = await getRec();
  if (!rec.active || !rec.sessionId) return { ok: false };
  const st = await db.lastStep(rec.sessionId);
  if (!st || st.source !== 'app' || !st.vw || !st.vh) return { ok: false, reason: 'not-last' };
  const fx = Number(msg.fx), fy = Number(msg.fy);
  if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return { ok: false };
  await db.patchStep(st.id, { point: { x: Math.round(fx * st.vw), y: Math.round(fy * st.vh) }, rect: null, showMarker: true, rev: Date.now() });
  await bump();
  return { ok: true };
}

// Which tabs a recording listens to. scope 'tab' follows the tab it started in, plus tabs that tab opens
// (an SSO pop-up, a link that opens in a new tab). Anything else, including recordings started by an
// older version (no scope), records everywhere.
const trackedTab = (rec, tabId) => rec.scope !== 'tab' || (rec.tabs || []).includes(tabId);

async function start(name, scope) {
  ins = null;
  await chrome.storage.local.remove(['insState', 'recap']);
  const id = await db.addSession((name || '').trim() || defaultName());
  const tabScope = scope !== 'all';
  const tab = tabScope ? await activeTab() : null;
  // If the starting page is one of our own (the editor), the first page you click in becomes the tab
  const tabs = tab && !isOwnPage(tab) ? [tab.id] : [];
  await setRec({ active: true, paused: false, sessionId: id, scope: tabScope ? 'tab' : 'all', tabs });
  const { narr } = await chrome.storage.local.get('narr');
  if (narr && narr.on) await openNarration(id);
  await openExtCap(id);
  return id;
}

// The tab to capture for manual / whole-page captures: the active tab of the last focused normal window
// (so the small narration window never gets captured by mistake).
async function activeTab() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    if (tab) return tab;
  } catch (e) { /* fall through */ }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

// Begin a recording that adds steps into an existing guide, after step `afterId` (or at the end).
async function startInsert(sessionId, afterId, atStart) {
  const cur = await getRec();
  if (cur.active) return { error: 'A recording is already running. Stop it first.' };
  const list = await db.listSteps(sessionId);
  let cursor = list.length ? list[list.length - 1].order : 0;
  if (atStart) cursor = 0; // before the first step
  else if (afterId != null) {
    const i = list.findIndex((s) => s.id === afterId);
    if (i >= 0) cursor = list[i].order;
  }
  const next = list.find((s) => s.order > cursor);
  const limit = next ? next.order : null;
  ins = { sid: sessionId, cursor, limit };
  await chrome.storage.local.remove('recap');
  await chrome.storage.local.set({ insState: ins });
  const since = Date.now();
  await setRec({ active: true, paused: false, sessionId, insert: { cursor, limit, since }, scope: 'tab', tabs: [] });
  const { narr } = await chrome.storage.local.get('narr');
  if (narr && narr.on) await openNarration(sessionId, since);
  await openExtCap(sessionId);
  return { ok: true };
}

async function nextOrder(rec) {
  if (!rec.insert) return Date.now() + (seq++ % 1000) / 1000;
  if (!ins || ins.sid !== rec.sessionId) {
    const { insState } = await chrome.storage.local.get('insState');
    if (!ins || ins.sid !== rec.sessionId) ins = insState && insState.sid === rec.sessionId ? insState : { sid: rec.sessionId, cursor: rec.insert.cursor, limit: rec.insert.limit };
  }
  const gap = ins.limit == null ? 1 : Math.min(1, (ins.limit - ins.cursor) / 2);
  ins.cursor += gap;
  chrome.storage.local.set({ insState: ins });
  return ins.cursor;
}

// Bring the open editor to the front (or open one).
async function focusEditor(sessionId) {
  const base = chrome.runtime.getURL('editor.html');
  const tabs = (await chrome.tabs.query({})).filter((t) => t.url && t.url.startsWith(base));
  if (tabs.length) {
    const t = tabs[0];
    await chrome.tabs.update(t.id, { active: true });
    try { await chrome.windows.update(t.windowId, { focused: true }); } catch (e) { /* ignore */ }
    await bump();
    return;
  }
  await openEditor(sessionId, false);
}

async function openEditor(sessionId, auto) {
  const url = chrome.runtime.getURL('editor.html') + (sessionId ? `#s=${sessionId}${auto ? '&auto=1' : ''}` : '');
  await chrome.tabs.create({ url });
}

async function stop() {
  const rec = await getRec();
  await setRec({ active: false, paused: false, sessionId: null });
  chrome.runtime.sendMessage({ type: 'ext-close' }).catch(() => {});
  if (!rec.sessionId) return;
  if (rec.insert) {
    chrome.runtime.sendMessage({ type: 'narr-stop', sessionId: rec.sessionId }).catch(() => {});
    ins = null;
    await chrome.storage.local.remove('insState');
    await focusEditor(rec.sessionId);
    return;
  }
  // tell the narration window (if any) to finish and attach audio to the steps
  const narrating = chrome.runtime.sendMessage({ type: 'narr-stop', sessionId: rec.sessionId }).catch(() => {});
  if ((await db.countSteps(rec.sessionId)) === 0) {
    await narrating;
    await db.deleteSession(rec.sessionId);
    return;
  }
  await openEditor(rec.sessionId, true);
}

// "Re-capture" from the editor: the next manual or whole-page capture replaces that step's screenshot.
async function applyRecap(fields, blob) {
  const { recap } = await chrome.storage.local.get('recap');
  if (!recap) return false;
  await chrome.storage.local.remove('recap');
  if (recap.until < Date.now()) return false;
  const ok = await db.patchStep(recap.stepId, {
    image: blob, vw: num(fields.vw), vh: num(fields.vh), url: String(fields.url || '').slice(0, 2000),
    point: null, rect: null, redactions: [], crop: null, annotations: [], showMarker: false, rev: Date.now(),
  });
  if (ok) await focusEditor(recap.sessionId);
  await bump();
  return true;
}

async function addStep(rec, fields, blob) {
  if ((fields.kind === 'manual' || fields.kind === 'fullpage') && (await applyRecap(fields, blob))) return;
  const order = await nextOrder(rec);
  const kind = String(fields.kind || 'click').slice(0, 20);
  const point = fields.point ? { x: num(fields.point.x), y: num(fields.point.y) } : null;
  const rect = fields.rect ? { x: num(fields.rect.x), y: num(fields.rect.y), w: num(fields.rect.w), h: num(fields.rect.h) } : null;
  // Several steps on one page would all get the same title, so only the first one keeps it
  let title = String(fields.title || '').slice(0, 300);
  if (title && fields.source !== 'app') { const prev = await db.lastStep(rec.sessionId); if (prev && prev.title === title) title = ''; }
  const cropOn = kind !== 'manual' && kind !== 'fullpage' && !!(await db.getMeta('clickCrop'));
  await db.addStep({
    sessionId: rec.sessionId,
    order,
    text: String(fields.text || '').slice(0, 400),
    kind,
    image: blob || null,
    vw: num(fields.vw),
    vh: num(fields.vh),
    point,
    rect,
    showMarker: true,
    url: String(fields.url || '').slice(0, 2000),
    title,
    ...(fields.source === 'app' ? { source: 'app' } : {}),
    includeUrl: false,
    redactions: [],
    crop: cropOn ? clickCrop({ point, rect, vw: num(fields.vw), vh: num(fields.vh) }) : null,
    created: Date.now(),
  });
  await updateBadge(await getRec());
  await bump();
}

async function handleStep(msg, sender) {
  const rec = await getRec();
  if (!rec.active || rec.paused || !rec.sessionId || !sender.tab) return;
  const tab = sender.tab;
  if (rec.scope === 'tab') {
    if (!(rec.tabs || []).length) { rec.tabs = [tab.id]; await setRec(rec); } // first page clicked becomes the tab
    else if (!trackedTab(rec, tab.id)) return;
  }
  const s = msg.step || {};
  const now = Date.now();

  // Take the screenshot immediately (mousedown, i.e. before the page reacts to the click).
  // A step flagged sameMoment shares the previous step's screenshot (avoids the capture rate limit).
  let p;
  if (s.same && last.promise && last.tabId === tab.id && now - last.time < 1500) {
    p = last.promise;
  } else {
    p = capture(tab.windowId);
    last = { tabId: tab.id, time: now, promise: p };
  }
  p.catch(() => {}); // avoid unhandled rejection noise

  let blob = null;
  try { blob = await p; } catch (e) { flashError(); }

  try { await addStep(rec, { ...s, vw: msg.vw, vh: msg.vh, url: msg.url, title: msg.title }, blob); } catch (e) { flashError(); }
}

// A page loaded while recording (Settings > Recording > "Add a step when a page loads"). Never claims a tab for a
// single-tab recording and never adds two identical page steps in a row.
async function handleNav(msg, sender) {
  if (!sender.tab || !(await db.getMeta('navSteps'))) return;
  const rec = await getRec();
  if (!rec.active || rec.paused || !rec.sessionId) return;
  if (rec.scope === 'tab' && !trackedTab(rec, sender.tab.id)) return;
  const url = String(msg.url || '');
  if (!/^https?:/i.test(url)) return;
  const prev = rec.insert ? (await db.listSteps(rec.sessionId)).filter((x) => x.order > rec.insert.cursor && (rec.insert.limit == null || x.order < rec.insert.limit)).pop() : await db.lastStep(rec.sessionId);
  if (prev && prev.kind === 'nav' && prev.url === url) return;
  const tab = sender.tab;
  let blob = null;
  try { blob = await capture(tab.windowId); } catch (e) { flashError(); }
  let host = '';
  try { host = new URL(url).hostname; } catch (e) { /* ignore */ }
  const name = String(msg.title || '').replace(/[*_`\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 70) || host;
  try { await addStep(rec, { kind: 'nav', text: `Open **${name}**`, vw: msg.vw, vh: msg.vh, url, title: msg.title }, blob); } catch (e) { flashError(); }
}

// Counts down on the toolbar badge so menus and tooltips can be opened before the capture fires.
async function countdown(seconds) {
  const n = Math.min(30, Math.max(0, Math.round(Number(seconds) || 0)));
  if (!n) return;
  await chrome.action.setBadgeBackgroundColor({ color: '#f9ab00' });
  for (let i = n; i > 0; i--) {
    await chrome.action.setBadgeText({ text: String(i) });
    await sleep(1000);
  }
  await updateBadge(await getRec());
}

const recapArmed = async () => { const { recap } = await chrome.storage.local.get('recap'); return !!(recap && recap.until > Date.now()); };
const isOwnPage = (tab) => !!(tab && tab.url && tab.url.startsWith(chrome.runtime.getURL('')));

// Manual and whole-page captures follow the same tab rule as clicks
async function allowTab(rec, tab) {
  if (rec.scope !== 'tab') return true;
  if (!(rec.tabs || []).length && !isOwnPage(tab)) { rec.tabs = [tab.id]; await setRec(rec); return true; }
  if (trackedTab(rec, tab.id)) return true;
  flashError(); // the badge shows "!" so a skipped capture is not silent
  return false;
}

chrome.tabs.onCreated.addListener(async (t) => {
  if (t.openerTabId == null) return;
  const rec = await getRec();
  if (rec.active && rec.scope === 'tab' && (rec.tabs || []).includes(t.openerTabId) && !rec.tabs.includes(t.id)) await setRec({ ...rec, tabs: [...rec.tabs, t.id] });
});

async function manualCapture(delay) {
  const rec = await getRec();
  const recap = await recapArmed();
  if (!(rec.active && rec.sessionId) && !recap) return;
  await countdown(delay);
  const tab = await activeTab();
  if (!tab) return;
  if (recap && isOwnPage(tab)) { flashError(); return; } // switch to the page you want to capture first
  if (!recap && !(await allowTab(rec, tab))) return;
  let blob = null;
  try { blob = await capture(tab.windowId); } catch (e) { flashError(); return; }
  try { await addStep(rec, { text: '', kind: 'manual', url: tab.url, title: tab.title }, blob); } catch (e) { flashError(); }
}


// ---------- full-page (scrolling) capture ----------
// These run inside the page, so each one is self-contained.
function pagePrepare() {
  const doc = document.scrollingElement || document.documentElement;
  const vw = innerWidth, vh = innerHeight;
  let el = null;
  if (doc.scrollHeight > vh + 20) el = doc;
  else {
    let best = vw * vh * 0.2;
    for (const e of document.querySelectorAll('*')) {
      if (e.scrollHeight <= e.clientHeight + 20) continue;
      if (!/(auto|scroll)/.test(getComputedStyle(e).overflowY)) continue;
      const r = e.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      if (area > best) { best = area; el = e; }
    }
  }
  if (!el) return { ok: false, vw, vh };
  const isDoc = el === doc;
  const r = isDoc ? { top: 0 } : el.getBoundingClientRect();
  const srcY = isDoc ? 0 : Math.max(0, Math.round(r.top + el.clientTop));
  const vis = isDoc ? vh : Math.min(el.clientHeight, vh - srcY);
  window.__rrFP = { el, isDoc, hidden: [], startTop: el.scrollTop, behavior: el.style.scrollBehavior };
  el.style.scrollBehavior = 'auto';
  if (isDoc) document.documentElement.style.scrollBehavior = 'auto';
  el.scrollTop = 0;
  return { ok: true, vw, vh, srcY, vis, scrollHeight: el.scrollHeight };
}
function pageScroll(top, hideFixed) {
  const st = window.__rrFP;
  if (hideFixed && !st.hid) {
    st.hid = true;
    for (const e of document.querySelectorAll('*')) {
      const pos = getComputedStyle(e).position;
      if (pos === 'fixed' || pos === 'sticky') { st.hidden.push([e, e.style.visibility, e.style.getPropertyPriority('visibility')]); e.style.setProperty('visibility', 'hidden', 'important'); }
    }
  }
  st.el.scrollTop = top;
  return { top: st.el.scrollTop, scrollHeight: st.el.scrollHeight };
}
function pageRestore() {
  const st = window.__rrFP;
  if (!st) return;
  for (const [e, v, pr] of st.hidden) { if (v) e.style.setProperty('visibility', v, pr); else e.style.removeProperty('visibility'); }
  st.el.style.scrollBehavior = st.behavior;
  if (st.isDoc) document.documentElement.style.scrollBehavior = '';
  st.el.scrollTop = st.startTop;
  delete window.__rrFP;
}

const MAX_FULLPAGE_PX = 16000;
let busyFullPage = false;

async function fullPageCapture(delay) {
  const rec = await getRec();
  const recap = await recapArmed();
  if ((!(rec.active && rec.sessionId) && !recap) || busyFullPage) return;
  busyFullPage = true;
  await countdown(delay);
  busyFullPage = false;
  const tab = await activeTab();
  if (!tab) return;
  if (recap && isOwnPage(tab)) { flashError(); return; }
  if (!recap && !(await allowTab(rec, tab))) return;
  busyFullPage = true;
  await chrome.action.setBadgeBackgroundColor({ color: '#2a5bd7' });
  await chrome.action.setBadgeText({ text: '...' });
  const run = (func, args = []) => chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args }).then((r) => r[0].result);
  let prepared = false, frame0 = null;
  try {
    const info = await run(pagePrepare);
    if (!info || !info.ok) { // nothing scrolls: take a normal screenshot
      const blob = await capture(tab.windowId);
      await addStep(rec, { text: '', kind: 'manual', url: tab.url, title: tab.title }, blob);
      return;
    }
    prepared = true;
    const { srcY, vis, vh } = info;
    let canvas = null, g = null, scale = 1, W = 0;
    let total = info.scrollHeight;
    let top = 0, prevTop = -1;
    for (let i = 0; i < 60; i++) {
      const pos = await run(pageScroll, [top, i > 0]);
      if (i > 0 && pos.top <= prevTop) break; // could not scroll any further
      prevTop = pos.top;
      await sleep(i === 0 ? 150 : 450);
      const bmp = await createImageBitmap(await capture(tab.windowId));
      if (i === 0) {
        frame0 = bmp;
        W = bmp.width;
        scale = bmp.width / info.vw;
        const maxCss = Math.floor(MAX_FULLPAGE_PX / scale);
        total = Math.min(pos.scrollHeight, maxCss - (vh - srcY - vis) - srcY);
        const H = Math.round((srcY + total + (vh - srcY - vis)) * scale);
        canvas = new OffscreenCanvas(W, H);
        g = canvas.getContext('2d');
        const topPx = Math.round(srcY * scale);
        const botPx = bmp.height - Math.round((srcY + vis) * scale);
        if (topPx > 0) g.drawImage(frame0, 0, 0, W, topPx, 0, 0, W, topPx);                                          // above the scroller
        if (botPx > 0) g.drawImage(frame0, 0, bmp.height - botPx, W, botPx, 0, Math.round((srcY + total) * scale), W, botPx); // below it
      }
      g.drawImage(bmp, 0, Math.round(srcY * scale), W, Math.round(vis * scale),
        0, Math.round((srcY + pos.top) * scale), W, Math.round(vis * scale));
      if (bmp !== frame0) bmp.close();
      if (pos.top + vis >= total - 1) break;
      top = pos.top + vis;
    }
    const so = await shotOpts();
    const blob = await canvas.convertToBlob(so.format === 'jpeg' ? { type: 'image/jpeg', quality: so.quality / 100 } : { type: 'image/png' });
    await addStep(rec, { text: '', kind: 'fullpage', url: tab.url, title: tab.title, vw: canvas.width, vh: canvas.height }, blob);
    frame0.close(); frame0 = null;
  } catch (e) {
    flashError();
  } finally {
    if (frame0) { try { frame0.close(); } catch (x) { /* already closed */ } }
    if (prepared) { try { await run(pageRestore); } catch (e) { /* tab closed or navigated */ } }
    busyFullPage = false;
    await updateBadge(await getRec());
  }
}

async function handle(msg, sender) {
  switch (msg && msg.type) {
    case 'step': return handleStep(msg, sender);
    case 'nav': return handleNav(msg, sender);
    case 'start': return { id: await start(msg.name, msg.scope) };
    case 'start-insert': return startInsert(msg.sessionId, msg.afterId, msg.atStart);
    case 'narr-stop': return undefined;
    case 'ext-step': return extStep(msg);
    case 'ext-close': return undefined;
    case 'ext-reopen': { const r = await getRec(); if (!r.active) return { ok: false }; await openExtCap(r.sessionId); return { ok: true }; }
    case 'stop': return stop();
    case 'pause': { const r = await getRec(); return setRec({ ...r, paused: true }); }
    case 'resume': { const r = await getRec(); return setRec({ ...r, paused: false }); }
    case 'manual': return manualCapture(msg.delay);
    case 'fullpage': return fullPageCapture(msg.delay);
    case 'undo': return undoLast();
    case 'ext-mark': return extMark(msg);
    case 'open-editor': return openEditor(msg.id);
    case 'mask-relay': { if (sender.tab) chrome.tabs.sendMessage(sender.tab.id, { type: msg.op === 'clear' ? 'mask-clear' : 'mask-stop' }).catch(() => {}); return undefined; }
    case 'status': { const r = await getRec(); return { ...r, count: r.sessionId ? await recordedCount(r) : 0 }; }
    default: return undefined;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then((r) => sendResponse(r), (e) => sendResponse({ error: String(e && e.message) }));
  return true;
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === 'capture-step') return manualCapture();
  if (cmd === 'capture-fullpage') return fullPageCapture();
  if (cmd === 'undo-step') return undoLast();
  if (cmd === 'toggle-recording') {
    const rec = await getRec();
    return rec.active ? stop() : start();
  }
});

// Don't resume recording unexpectedly after a browser restart.
chrome.runtime.onStartup.addListener(() => setRec({ active: false, paused: false, sessionId: null }));

// Inject into tabs that were already open when the extension was installed or reloaded.
chrome.runtime.onInstalled.addListener(async () => {
  await updateBadge(await getRec());
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const t of tabs) {
    try { await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }); } catch (e) { /* restricted page */ }
  }
});

// The toolbar icon follows the accent colour chosen in Settings. recolorPixels is the same rule as lib/logo.js (a service worker can't import it).
function recolorPixels(data, hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || "")); if (!m) return data;
  const ar = parseInt(m[1].slice(0, 2), 16), ag = parseInt(m[1].slice(2, 4), 16), ab = parseInt(m[1].slice(4, 6), 16);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const t = Math.max(0, Math.min(1, ((g + b) / 2 - r - 30) / 180)); if (!t) continue;
    const k = Math.max(g, b) / 255;
    data[i] = Math.round(r * (1 - t) + ar * k * t); data[i + 1] = Math.round(g * (1 - t) + ag * k * t); data[i + 2] = Math.round(b * (1 - t) + ab * k * t);
  }
  return data;
}
async function paintIcon() {
  try {
    const { accent } = await chrome.storage.local.get("accent");
    if (!accent || typeof OffscreenCanvas === "undefined") { await chrome.action.setIcon({ path: { 16: "icons/icon16.png", 32: "icons/icon32.png", 48: "icons/icon48.png" } }); return; }
    const imageData = {};
    for (const n of [16, 32, 48]) {
      const bmp = await createImageBitmap(await (await fetch(chrome.runtime.getURL(`icons/icon${n}.png`))).blob());
      const c = new OffscreenCanvas(n, n), x = c.getContext("2d"); x.drawImage(bmp, 0, 0, n, n);
      const d = x.getImageData(0, 0, n, n); recolorPixels(d.data, accent); imageData[n] = d;
    }
    await chrome.action.setIcon({ imageData });
  } catch {}
}
chrome.storage.onChanged.addListener((c) => { if (c.accent) paintIcon(); });
paintIcon();

// If the capture window for other apps is closed during a recording, remember it so the pop-up can say so.
chrome.windows.onRemoved.addListener(async (id) => {
  try { const r = await getRec(); if (r.active && r.extWin === id) await setRec({ ...r, extWin: null, extClosed: true }); } catch (e) { /* ignore */ }
});
