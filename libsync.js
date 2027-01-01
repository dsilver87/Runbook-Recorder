// Synced library folder (Chrome and Edge): mirrors the guide library into a folder the user picks, such as a
// OneDrive folder or a network share. Each guide is one .runbook file; library folders are sub-folders.
// Nothing is sent anywhere by the extension: the file system (or OneDrive's own client) does the syncing.
import * as db from './db.js';

export const supported = typeof globalThis.showDirectoryPicker === 'function';
const MAP_KEY = 'libsync';
const DIR_KEY = 'libdir';
const DELETED = '_deleted';
// Guides are written under this folder, so the top of the sync folder holds only Library, _settings and _deleted.
export const LIB = 'Library';

// id -> { uid, sig, at, path }: uid travels inside the file, sig is a fingerprint of the guide when it was last
// written or read, at is when, path is the file inside the folder.
let st = { auto: true, map: {}, set: { on: false, base: {} } };
let root = null, deps = {}, timer = null, busy = false;
const pending = new Set();
let lastText = '';

const persist = () => db.setMeta(MAP_KEY, st);
export const uidOf = (id) => (st.map[id] && st.map[id].uid) || '';
export const forget = (id) => { delete st.map[id]; persist(); };
export const isConnected = () => !!root;
export const folderName = () => (root ? root.name : '');
export const isAuto = () => st.auto;
export const statusText = () => lastText;
function say(t) { lastText = t; if (deps.onStatus) deps.onStatus(t); }

export function init(d) { deps = d; }
export async function load() {
  if (!supported) return;
  const v = await db.getMeta(MAP_KEY);
  if (v && typeof v === 'object') st = { auto: v.auto !== false, map: v.map && typeof v.map === 'object' ? v.map : {}, set: { on: !!(v.set && v.set.on), base: (v.set && v.set.base && typeof v.set.base === 'object') ? v.set.base : {} } };
  root = (await db.getMeta(DIR_KEY)) || null;
  globalThis.addEventListener('rr-dbchange', (e) => { const d = e.detail || {}; if (d.meta) { if (deps.onMeta) deps.onMeta(d.meta); } else touch(d.id); });
}
export async function setAuto(on) { st.auto = !!on; await persist(); if (on) schedule(); }

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function safeName(s, max = 80) {
  let n = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').replace(/^\.+/, '').slice(0, max).trim();
  if (!n) n = 'Untitled';
  if (RESERVED.test(n) || n.toLowerCase() === DELETED) n += '_';
  return n;
}
export const folderParts = (f) => String(f || '').split('/').map((p) => p.trim()).filter(Boolean).map((p) => safeName(p, 60));
const fileFor = (sess, uid) => `${safeName(sess.name)} [${uid.slice(0, 8)}].runbook`;
const shortOf = (name) => ((name.match(/\[([0-9a-f]{8})\]\.runbook$/i) || [])[1] || '').toLowerCase();
export const titleOf = (name) => name.replace(/ \[[0-9a-f]{8}\]\.runbook$/i, '').replace(/\.runbook$/i, '');

const hashStr = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return `${(h >>> 0).toString(36)}:${s.length}`; };
async function sigOf(sess) {
  const { id, ...rest } = sess;
  const steps = await db.listSteps(id);
  return hashStr(JSON.stringify([rest, steps.map((x) => ({ ...x, image: x.image ? x.image.size : 0, audio: x.audio ? x.audio.size : 0 }))]));
}

async function access(interactive) {
  if (!root) return false;
  try {
    const o = { mode: 'readwrite' };
    if ((await root.queryPermission(o)) === 'granted') return true;
    if (interactive) return (await root.requestPermission(o)) === 'granted';
  } catch (e) { /* folder gone */ }
  return false;
}
async function dirAt(parts, create) { let d = root; for (const p of parts) d = await d.getDirectoryHandle(p, { create }); return d; }
async function removeAt(path) {
  const parts = path.split('/'); const name = parts.pop();
  try { await (await dirAt(parts, false)).removeEntry(name); } catch (e) { return; /* already gone */ }
  // tidy up folders the guide leaves empty (never the root or Library itself)
  for (let i = parts.length; i > 0; i--) {
    if (i === 1 && parts[0] === LIB) break;
    try {
      const d = await dirAt(parts.slice(0, i), false);
      for await (const x of d.entries()) { void x; return; }
      await (await dirAt(parts.slice(0, i - 1), false)).removeEntry(parts[i - 1]);
    } catch (e) { return; }
  }
}
// A guide that goes to the Trash leaves the folder too, but into _deleted, never into thin air.
async function retire(path) {
  try {
    const parts = path.split('/'); const name = parts.pop();
    const d = await dirAt(parts, false);
    const f = await (await d.getFileHandle(name)).getFile();
    const del = await root.getDirectoryHandle(DELETED, { create: true });
    const nm = `${name.replace(/\.runbook$/i, '')} ${new Date().toISOString().slice(0, 10)}.runbook`;
    const w = await (await del.getFileHandle(nm, { create: true })).createWritable();
    try { await w.write(f); } finally { await w.close(); }
    await d.removeEntry(name);
  } catch (e) { /* nothing to retire */ }
}

// The three top-level folders exist from the start, and are put back if someone removes one.
export const TOP = [LIB, '_settings', DELETED];
async function ensureFolders() {
  if (!root) return;
  for (const n of TOP) { try { await root.getDirectoryHandle(n, { create: true }); } catch (e) { /* made when first needed */ } }
}

async function pushOne(sess) {
  let m = st.map[sess.id];
  if (sess.trashed) { if (m && m.path) { await retire(m.path); m.path = ''; m.sig = ''; } return 'trashed'; }
  if (deps.flush) await deps.flush();
  const sig = await sigOf(sess);
  if (!m) m = st.map[sess.id] = { uid: globalThis.crypto.randomUUID(), sig: '', at: 0, path: '' };
  const want = [LIB, ...folderParts(sess.folder), fileFor(sess, m.uid)].join('/');
  if (m.sig === sig && m.path === want) return 'same';
  const { blob } = await deps.buildBackup(sess.id);
  const parts = want.split('/'); const name = parts.pop();
  const d = await dirAt(parts, true);
  const w = await (await d.getFileHandle(name, { create: true })).createWritable();
  try { await w.write(blob); } finally { await w.close(); }
  if (m.path && m.path !== want) await removeAt(m.path);
  m.sig = sig; m.path = want; m.at = Date.now();
  return 'wrote';
}

export async function pushAll(interactive) {
  if (!root) return null;
  if (!(await access(interactive))) { say(interactive ? 'No access to the folder.' : 'Click Sync now to allow access to the folder again.'); return null; }
  if (busy) return null;
  busy = true;
  let wrote = 0, failed = 0;
  try {
    await ensureFolders();
    const all = await db.listSessions();
    for (let i = 0; i < all.length; i++) {
      say(`Saving guide ${i + 1} of ${all.length}\u2026`);
      try { if ((await pushOne(all[i])) === 'wrote') wrote++; } catch (e) { failed++; }
    }
    for (const id of Object.keys(st.map)) if (!all.some((x) => String(x.id) === id)) { if (st.map[id].path) await retire(st.map[id].path); delete st.map[id]; }
    await persist();
    say(failed ? `Saved ${wrote}, ${failed} could not be saved.` : `Up to date. ${wrote ? `Saved ${wrote} changed guide${wrote === 1 ? '' : 's'}` : 'Nothing had changed'} at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
  } finally { busy = false; }
  return { wrote, failed };
}

export function touch(id) {
  if (!root || !st.auto) return;
  if (id != null) pending.add(Number(id));
  schedule();
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (busy || !root || !st.auto || !(await access(false))) { if (root && st.auto && !busy) say('Click Sync now to allow access to the folder again.'); return; }
    busy = true;
    try {
      const ids = [...pending]; pending.clear();
      const all = await db.listSessions();
      for (const id of ids) {
        const s = all.find((x) => x.id === id);
        try {
          if (s) await pushOne(s);
          else if (st.map[id]) { if (st.map[id].path) await retire(st.map[id].path); delete st.map[id]; }
        } catch (e) { pending.add(id); }
      }
      await persist();
      say(`Up to date at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
    } finally { busy = false; }
  }, 20000);
}

export async function connect() {
  try {
    const h = await globalThis.showDirectoryPicker({ mode: 'readwrite', id: 'rr-library' });
    root = h;
    await db.setMeta(DIR_KEY, h);
    for (const m of Object.values(st.map)) { m.sig = ''; m.path = ''; } // a new folder gets every guide written again
    st.set.base = {};
    await ensureFolders();
    await persist();
    return h.name;
  } catch (e) { if (e.name !== 'AbortError') say(`Could not choose the folder: ${e.message}`); return null; }
}
export async function disconnect() {
  root = null; clearTimeout(timer); pending.clear();
  await db.setMeta(DIR_KEY, null);
  say('');
}

// ----- reading the folder -----
export async function list() {
  if (!(await access(true))) return null;
  const out = [];
  async function walk(dir, parts, depth) {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') { if (depth < 5 && name !== DELETED && !name.startsWith('.')) await walk(h, [...parts, name], depth + 1); }
      else if (/\.runbook$/i.test(name)) {
        const f = await h.getFile();
        const rel = parts[0] === LIB ? parts.slice(1) : parts; // guides inside Library are shown relative to it
        out.push({ name, parts, legacy: parts[0] !== LIB, folder: rel.join('/'), path: [...parts, name].join('/'), short: shortOf(name), mtime: f.lastModified, size: f.size, handle: h });
      }
    }
  }
  await walk(root, [], 0);
  const all = await db.listSessions();
  for (const e of out) {
    const local = all.find((s) => { const m = st.map[s.id]; return m && ((e.short && m.uid.slice(0, 8).toLowerCase() === e.short) || (m.path && m.path === e.path)); });
    e.local = local || null;
    if (!local) { e.status = 'new'; continue; }
    const m = st.map[local.id];
    if (e.mtime <= m.at + 2000) { e.status = 'same'; continue; }
    e.status = (await sigOf(local)) === m.sig ? 'update' : 'conflict';
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// A guide that was just read from (or matched to) a file: remember what it looked like so it isn't written straight back.
export async function adopt(id, uid, path) {
  const rec = (await db.listSessions()).find((x) => x.id === id);
  if (!rec) return;
  st.map[id] = { uid: uid || globalThis.crypto.randomUUID(), sig: await sigOf(rec), at: Date.now(), path: path || '' };
  await persist();
}

// ----- small text files in the folder (used for the shared settings file) -----
export async function writeText(path, text) {
  if (!(await access(true))) return false;
  const parts = path.split('/'); const name = parts.pop();
  const d = await dirAt(parts, true);
  const w = await (await d.getFileHandle(name, { create: true })).createWritable();
  try { await w.write(text); } finally { await w.close(); }
  return true;
}
// null = no access, undefined = the file is not there
export async function readText(path) {
  if (!(await access(true))) return null;
  try {
    const parts = path.split('/'); const name = parts.pop();
    const f = await (await (await dirAt(parts, false)).getFileHandle(name)).getFile();
    if (f.size > 20 * 1024 * 1024) return undefined;
    return await f.text();
  } catch (e) { return undefined; }
}

// ----- generic helpers for the settings files -----
export const canAccess = (interactive) => access(interactive);
export const getSet = () => st.set;
export const saveSet = () => persist();
// Files directly inside a folder (not sub-folders). A missing folder is an empty list.
export async function listFiles(path) {
  if (!root) return [];
  try {
    const d = await dirAt(path.split('/').filter(Boolean), false);
    const out = [];
    for await (const [name, h] of d.entries()) if (h.kind === 'file') out.push({ name, text: async () => { const f = await h.getFile(); return f.size > 20 * 1024 * 1024 ? '' : f.text(); } });
    return out;
  } catch (e) { return []; }
}
export async function removeFile(path) { await removeAt(path); }
// Writes a copy into another folder, then removes the original.
export async function moveFile(path, destDir) {
  try {
    const parts = path.split('/'); const name = parts.pop();
    const d = await dirAt(parts, false);
    const f = await (await d.getFileHandle(name)).getFile();
    const dd = await dirAt(destDir.split('/').filter(Boolean), true);
    const w = await (await dd.getFileHandle(name, { create: true })).createWritable();
    try { await w.write(f); } finally { await w.close(); }
    await d.removeEntry(name);
  } catch (e) { /* already gone */ }
}
