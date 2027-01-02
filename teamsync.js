// A read-only shared folder for styles and templates (Chrome and Edge). Someone publishes to it, everyone else points
// the extension at it once. The extension only ever reads it (except when you use Publish).
// Layout matches the personal sync folder: [_settings/]styles/<name> [id].json and [_settings/]templates/...
// Items are kept in a cache, so they still show when the browser has not yet allowed access to the folder.
import * as db from './db.js';
import { cleanTheme, themeToFile } from './gtheme.js';

export const supported = typeof globalThis.showDirectoryPicker === 'function';
const DIR_KEY = 'teamdir';
const CACHE_KEY = 'teamcache';
const APP = 'runbook-recorder';
export const PREFIX = 'team:';

let root = null, deps = { cleanTpl: (t) => t }, cache = { styles: [], templates: [], at: 0, name: '' };
let last = { ok: false, text: '' };
export const styles = [];
export const templates = [];

export const isConnected = () => !!root;
export const folderName = () => (root ? root.name : cache.name || '');
export const statusText = () => last.text;
export const updatedAt = () => cache.at;
export const isTeamId = (id) => String(id || '').startsWith(PREFIX);
export const init = (d) => { deps = { ...deps, ...d }; };

function fill() {
  const sids = new Set(cache.styles.map((s) => String(s.id)));
  styles.splice(0, styles.length, ...cache.styles.map((s) => ({ ...cleanTheme(s), id: PREFIX + s.id, builtin: true, team: true })));
  templates.splice(0, templates.length, ...cache.templates.map((t) => {
    const c = deps.cleanTpl(t);
    return { ...c, id: PREFIX + t.id, team: true, themeId: c.themeId && sids.has(c.themeId) ? PREFIX + c.themeId : (c.themeId && !isTeamId(c.themeId) ? c.themeId : '') };
  }));
}

export async function load() {
  if (!supported) return;
  const c = await db.getMeta(CACHE_KEY);
  if (c && typeof c === 'object') cache = { styles: Array.isArray(c.styles) ? c.styles : [], templates: Array.isArray(c.templates) ? c.templates : [], at: Number(c.at) || 0, name: String(c.name || '') };
  root = (await db.getMeta(DIR_KEY)) || null;
  fill();
}

async function canRead(interactive) {
  if (!root) return false;
  try {
    const o = { mode: 'read' };
    if ((await root.queryPermission(o)) === 'granted') return true;
    if (interactive) return (await root.requestPermission(o)) === 'granted';
  } catch (e) { /* folder gone */ }
  return false;
}
export const hasAccess = () => canRead(false);

// The folder picked may be the one that holds styles/ and templates/, or the one that holds _settings/
async function settingsDir(h, create) {
  const has = async (d, n) => { try { await d.getDirectoryHandle(n); return true; } catch (e) { return false; } };
  if ((await has(h, 'styles')) || (await has(h, 'templates'))) return h;
  try { return await h.getDirectoryHandle('_settings', { create: !!create }); } catch (e) { return null; }
}
async function filesIn(dir, name) {
  const out = [];
  let d; try { d = await dir.getDirectoryHandle(name); } catch (e) { return out; }
  for await (const [n, h] of d.entries()) if (h.kind === 'file' && /\.json$/i.test(n)) { const f = await h.getFile(); if (f.size <= 5 * 1024 * 1024) out.push(await f.text()); }
  return out;
}
const parse = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };

// Read the folder now (needs permission) and update the cache. Returns true when it read the folder.
export async function refresh(interactive) {
  if (!root) { last = { ok: false, text: '' }; return false; }
  if (!(await canRead(interactive))) { last = { ok: false, text: cache.at ? 'Showing the last copy. Click Refresh to allow access to the folder again.' : 'Click Refresh to allow access to the folder.' }; return false; }
  try {
    const dir = await settingsDir(root, false);
    if (!dir) { last = { ok: false, text: 'No styles or templates found in that folder.' }; return false; }
    const ss = [], tt = [];
    for (const t of await filesIn(dir, 'styles')) { const d = parse(t); if (d && d.app === APP && d.kind === 'guide-theme' && d.theme && d.theme.id) ss.push({ ...cleanTheme(d.theme), id: String(d.theme.id) }); }
    for (const t of await filesIn(dir, 'templates')) { const d = parse(t); if (d && d.app === APP && d.kind === 'rr-template' && d.template && d.template.id) tt.push({ ...deps.cleanTpl(d.template), id: String(d.template.id) }); }
    ss.sort((a, b) => a.name.localeCompare(b.name)); tt.sort((a, b) => a.name.localeCompare(b.name));
    cache = { styles: ss, templates: tt, at: Date.now(), name: root.name };
    await db.setMeta(CACHE_KEY, cache);
    fill();
    last = { ok: true, text: `${ss.length} style${ss.length === 1 ? '' : 's'} and ${tt.length} template${tt.length === 1 ? '' : 's'} from the shared folder.` };
    return true;
  } catch (e) { last = { ok: false, text: `Could not read the shared folder: ${e.message}` }; return false; }
}

export async function connect() {
  try {
    const h = await globalThis.showDirectoryPicker({ mode: 'read', id: 'rr-team' });
    const dir = await settingsDir(h, false);
    if (!dir) { last = { ok: false, text: 'That folder has no styles or templates. Choose the folder that contains _settings, or the _settings folder itself.' }; return null; }
    root = h;
    await db.setMeta(DIR_KEY, h);
    await refresh(false);
    return h.name;
  } catch (e) { if (e.name !== 'AbortError') last = { ok: false, text: `Could not choose the folder: ${e.message}` }; return null; }
}
export async function disconnect() {
  root = null; cache = { styles: [], templates: [], at: 0, name: '' };
  await db.setMeta(DIR_KEY, null); await db.setMeta(CACHE_KEY, null);
  fill(); last = { ok: false, text: '' };
}

const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().slice(0, 60) || 'item';
const slug = (id) => String(id).replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'x';
async function writeFile(dir, name, text, stale) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try { await w.write(text); } finally { await w.close(); }
  if (stale && stale !== name) { try { await dir.removeEntry(stale); } catch (e) { /* already gone */ } }
}
async function oldFile(dir, id) {
  const tag = ` [${slug(id)}].json`;
  for await (const [n, h] of dir.entries()) if (h.kind === 'file' && n.endsWith(tag)) return n;
  return '';
}
// ----- publishing -----
// Each published file records who published it (a random id kept in this browser, and the name typed in Export settings)
// and when. Publishing over a file that another computer or profile published is never silent: it is shown in the preview,
// unticked, with who and when, and the person can choose to replace it. This is a safety net, not security: real
// protection is giving only publishers write access to the folder.
export async function publisherId() {
  const { pubId } = await chrome.storage.local.get('pubId');
  if (pubId) return pubId;
  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await chrome.storage.local.set({ pubId: id });
  return id;
}
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
const fileBody = (kind, item) => (kind === 'style' ? parse(themeToFile({ ...item, id: String(item.id) })) : { app: APP, kind: 'rr-template', version: 1, template: item });
const sameBody = (a, b) => { const x = { ...a }, y = { ...b }; delete x.published; delete y.published; return stable(x) === stable(y); };
const nameKey = (n) => String(n || '').replace(/ \[[^\]]*\]\.json$/i, '').trim().toLowerCase();

export async function pickTarget() {
  if (!supported) return null;
  try {
    const h = await globalThis.showDirectoryPicker({ mode: 'readwrite', id: 'rr-team-publish' });
    const sd = await settingsDir(h, true);
    return { folder: h.name, styleDir: await sd.getDirectoryHandle('styles', { create: true }), tplDir: await sd.getDirectoryHandle('templates', { create: true }) };
  } catch (e) { return e.name === 'AbortError' ? null : { error: e.message }; }
}
async function readDir(dir) {
  const out = [];
  for await (const [n, h] of dir.entries()) if (h.kind === 'file' && /\.json$/i.test(n)) { try { const f = await h.getFile(); out.push({ name: n, body: parse(await f.text()) }); } catch (e) { /* unreadable */ } }
  return out;
}
// What publishing each item would do: new, update, unchanged, other (published elsewhere) or samename
export async function planPublish(target, stylesIn, templatesIn, me) {
  const items = [];
  for (const [kind, dir, list] of [['style', target.styleDir, stylesIn], ['tpl', target.tplDir, templatesIn]]) {
    const files = await readDir(dir);
    for (const t of list) {
      const body = fileBody(kind, t), id = String(t.id), tag = ` [${slug(id)}].json`;
      const ex = files.find((f) => f.name.endsWith(tag));
      const it = { kind, item: t, dir, file: ex ? ex.name : '', status: 'new', note: '' };
      if (ex) {
        const pub = ex.body && ex.body.published;
        if (ex.body && sameBody(ex.body, body)) it.status = 'unchanged';
        else if (pub && pub.id === me.id) it.status = 'update';
        else { it.status = 'other'; it.note = pub ? `Published by ${pub.name || 'someone'}${pub.at ? ` on ${new Date(pub.at).toLocaleDateString()}` : ''} from another computer or profile.` : 'This file was not published from this browser.'; }
      } else {
        const same = files.find((f) => nameKey(f.name) === String(t.name || '').trim().toLowerCase());
        if (same) { it.status = 'samename'; it.note = `A different ${kind === 'style' ? 'style' : 'template'} called \u201c${t.name}\u201d is already in the folder.`; }
      }
      items.push(it);
    }
  }
  return items;
}
export async function writePublish(items, me) {
  let n = 0;
  for (const it of items) {
    const body = fileBody(it.kind, it.item);
    body.published = { id: me.id, name: me.name || '', at: Date.now() };
    const name = `${safe(it.item.name)} [${slug(it.item.id)}].json`;
    await writeFile(it.dir, name, JSON.stringify(body, null, 1), it.file);
    n++;
  }
  return n;
}
