// Styles, templates and options in the sync folder, one small file per item under _settings/.
//   styles/<name> [id].json     the same file format as an exported style
//   templates/<name> [id].json  one guide template
//   options.json                export, video and other options, colours, saved views, library folders
//   _deleted/styles, _deleted/templates   where a deleted item's file goes, so other computers can remove it too
// Automatic sync compares three things for every item: this computer, the folder, and what both looked like the last
// time they agreed. Whichever side changed wins; if both changed, both are kept (the folder's version comes in as a copy).
import * as db from './db.js';
import * as L from './libsync.js';
import { cleanTheme, themeToFile, uniqueName, newThemeId } from './gtheme.js';

const ROOT = '_settings';
const APP = 'runbook-recorder';
export const OPT_KEYS = ['exp', 'vid', 'cop', 'snow', 'clickCrop', 'navSteps', 'annIcons'];
const WATCH = new Set(['gthemes', 'gtpl', 'colors', 'accents', 'libViews', 'folders', ...OPT_KEYS]);
let deps = {}, timer = null, busy = false, applying = false;

export const init = (d) => { deps = d; };
export const isOn = () => L.getSet().on;
export async function setOn(on) { L.getSet().on = !!on; await L.saveSet(); if (on) schedule(800); }
export function touchMeta(key) { if (applying || !WATCH.has(key) || !L.isConnected() || !isOn()) return; schedule(20000); }
function schedule(ms) { clearTimeout(timer); timer = setTimeout(() => syncNow(false), ms); }
const say = (t) => { if (deps.onStatus) deps.onStatus(t); };

const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return `${(h >>> 0).toString(36)}:${s.length}`; };
const sigStyle = (t) => hash(stable({ ...cleanTheme(t), id: '', builtin: false }));
const sigTpl = (t) => hash(stable({ ...t, id: '' }));
const sigOpt = (o) => hash(stable([o.options, o.defaultStyle]));
const slugId = (id) => String(id).replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'x';
const fileName = (name, id) => `${L.safeName(name, 60)} [${slugId(id)}].json`;
const parse = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };
const newTplId = () => `tpl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function local() {
  const g = (await db.getMeta('gthemes')) || {};
  const styles = new Map();
  for (const t of Array.isArray(g.list) ? g.list : []) { if (t && t.id) { const c = { ...cleanTheme(t), id: String(t.id), builtin: false }; styles.set(c.id, c); } }
  const templates = new Map();
  for (const t of (await db.getMeta('gtpl')) || []) { const c = deps.cleanTpl(t); templates.set(c.id, c); }
  const options = {};
  for (const k of OPT_KEYS) { const v = await db.getMeta(k); if (v !== undefined) options[k] = v; }
  const o = { options, defaultStyle: g.def || 'default', colors: (await db.getMeta('colors')) || [], pairs: (await db.getMeta('accents')) || [], views: (await db.getMeta('libViews')) || [], folders: (await db.getMeta('folders')) || [] };
  return { styles, templates, o };
}

async function remote() {
  const r = { styles: new Map(), templates: new Map(), o: null, tomb: { styles: new Map(), templates: new Map() } };
  for (const f of await L.listFiles(`${ROOT}/styles`)) {
    const d = parse(await f.text());
    if (d && d.app === APP && d.kind === 'guide-theme' && d.theme && d.theme.id) { const c = { ...cleanTheme(d.theme), id: String(d.theme.id), builtin: false }; r.styles.set(c.id, { file: f.name, item: c }); }
  }
  for (const f of await L.listFiles(`${ROOT}/templates`)) {
    const d = parse(await f.text());
    if (d && d.app === APP && d.kind === 'rr-template' && d.template && d.template.id) { const c = deps.cleanTpl(d.template); r.templates.set(c.id, { file: f.name, item: c }); }
  }
  for (const [dir, key] of [['styles', 'styles'], ['templates', 'templates']]) {
    for (const f of await L.listFiles(`${ROOT}/_deleted/${dir}`)) {
      const d = parse(await f.text()); const id = d && (d.theme ? d.theme.id : d.template ? d.template.id : '');
      if (id) r.tomb[key].set(String(id), { file: f.name });
    }
  }
  const text = await L.readText(`${ROOT}/options.json`);
  if (text) { const d = parse(text); if (d && d.app === APP && d.kind === 'rr-options') r.o = { options: d.options && typeof d.options === 'object' ? d.options : {}, defaultStyle: String(d.defaultStyle || 'default'), colors: Array.isArray(d.colors) ? d.colors : [], pairs: Array.isArray(d.pairs) ? d.pairs : [], views: Array.isArray(d.views) ? d.views : [], folders: Array.isArray(d.folders) ? d.folders : [] }; }
  return r;
}

const wStyle = (t) => L.writeText(`${ROOT}/styles/${fileName(t.name, t.id)}`, themeToFile(t));
const wTpl = (t) => L.writeText(`${ROOT}/templates/${fileName(t.name, t.id)}`, JSON.stringify({ app: APP, kind: 'rr-template', version: 1, template: t }, null, 1));
const wOpt = (o) => L.writeText(`${ROOT}/options.json`, JSON.stringify({ app: APP, kind: 'rr-options', version: 1, ...o }, null, 1));

// Three-way merge of one kind of item. Returns what the local list becomes and what to do in the folder.
function mergeKind(kind, loc, rem, tomb, sig, base, names, mkId) {
  const fin = new Map(loc), writes = [], toTomb = [], ch = { in: 0, out: 0, del: 0, copy: 0 };
  for (const id of new Set([...loc.keys(), ...rem.keys(), ...tomb.keys()])) {
    const k = `${kind}:${id}`, b = base[k], Lc = loc.get(id), R = rem.get(id), T = tomb.get(id);
    const ls = Lc ? sig(Lc) : null, rs = R ? sig(R.item) : null;
    if (Lc && R) {
      if (ls === rs) { base[k] = ls; continue; }
      if (b !== undefined && ls === b) { fin.set(id, R.item); base[k] = rs; ch.in++; continue; }
      if (b !== undefined && rs === b) { writes.push({ item: Lc, old: R.file }); base[k] = ls; ch.out++; continue; }
      const copy = { ...R.item, id: mkId(), name: uniqueName(R.item.name, names, 60) };
      names.push(copy.name); fin.set(copy.id, copy); base[`${kind}:${copy.id}`] = sig(copy);
      writes.push({ item: copy }, { item: Lc, old: R.file }); base[k] = ls; ch.copy++; continue;
    }
    if (Lc) {
      if (T && b !== undefined && ls === b) { fin.delete(id); delete base[k]; ch.del++; continue; }
      writes.push({ item: Lc, tomb: T && T.file }); base[k] = ls; ch.out++; continue;
    }
    if (R) {
      if (b !== undefined && rs === b) { toTomb.push(R.file); delete base[k]; ch.del++; continue; }
      fin.set(id, R.item); base[k] = rs; ch.in++; continue;
    }
    delete base[k];
  }
  return { fin, writes, toTomb, ch };
}

const lowerSet = (a) => new Set(a.map((x) => String(x).toLowerCase()));
function mergeOpts(Lo, Ro, base) {
  const ls = sigOpt(Lo), b = base.options;
  let scalarFromRemote = false, writeRemote = false;
  if (!Ro) writeRemote = true;
  else {
    const rs = sigOpt(Ro);
    if (ls !== rs) { if (b === undefined || ls === b) scalarFromRemote = true; else writeRemote = true; }
  }
  const src = scalarFromRemote ? Ro : Lo;
  const colors = [...Lo.colors]; for (const c of (Ro ? Ro.colors : [])) if (/^#[0-9a-f]{6}$/i.test(c) && !lowerSet(colors).has(c.toLowerCase())) colors.push(c);
  const pairs = [...Lo.pairs]; for (const q of (Ro ? Ro.pairs : [])) if (q && typeof q.name === 'string' && pairs.length < 8 && !pairs.some((m) => m.name.toLowerCase() === q.name.toLowerCase())) pairs.push(q);
  const views = [...Lo.views]; for (const v of (Ro ? Ro.views : [])) if (v && typeof v.name === 'string' && !views.some((m) => m.name === v.name)) views.push(v);
  const folders = [...new Set([...Lo.folders, ...(Ro ? Ro.folders.filter((f) => typeof f === 'string') : [])])];
  const fin = { options: src.options, defaultStyle: src.defaultStyle, colors, pairs, views, folders };
  if (Ro && stable([colors, pairs, views, folders]) !== stable([Ro.colors, Ro.pairs, Ro.views, Ro.folders])) writeRemote = true;
  if (Ro && !scalarFromRemote && ls !== sigOpt(Ro)) writeRemote = true;
  base.options = sigOpt(fin);
  return { fin, writeRemote, localChanged: scalarFromRemote || stable([colors, pairs, views, folders]) !== stable([Lo.colors, Lo.pairs, Lo.views, Lo.folders]) };
}

export async function syncNow(interactive) {
  if (busy || !L.isConnected()) return null;
  busy = true;
  try {
    if (!(await L.canAccess(interactive))) { say(interactive ? 'No access to the folder.' : 'Click Sync now to allow access to the folder again.'); return null; }
    const loc = await local(), rem = await remote(), set = L.getSet(), base = set.base;
    const sNames = [...new Set([...[...loc.styles.values()].map((t) => t.name), ...[...rem.styles.values()].map((x) => x.item.name)])];
    const tNames = [...new Set([...[...loc.templates.values()].map((t) => t.name), ...[...rem.templates.values()].map((x) => x.item.name)])];
    const ms = mergeKind('style', loc.styles, rem.styles, rem.tomb.styles, sigStyle, base, sNames, newThemeId);
    const mt = mergeKind('tpl', loc.templates, rem.templates, rem.tomb.templates, sigTpl, base, tNames, newTplId);
    const mo = mergeOpts(loc.o, rem.o, base);
    for (const [m, dir, write] of [[ms, 'styles', wStyle], [mt, 'templates', wTpl]]) {
      for (const w of m.writes) {
        await write(w.item);
        if (w.old && w.old !== fileName(w.item.name, w.item.id)) await L.removeFile(`${ROOT}/${dir}/${w.old}`);
        if (w.tomb) await L.removeFile(`${ROOT}/_deleted/${dir}/${w.tomb}`);
      }
      for (const f of m.toTomb) await L.moveFile(`${ROOT}/${dir}/${f}`, `${ROOT}/_deleted/${dir}`);
    }
    if (mo.writeRemote) await wOpt(mo.fin);
    const styleChanged = ms.ch.in + ms.ch.copy + ms.ch.del > 0, tplChanged = mt.ch.in + mt.ch.copy + mt.ch.del > 0;
    if (styleChanged || tplChanged || mo.localChanged) {
      applying = true;
      try {
        if (styleChanged || mo.localChanged) {
          const def = ms.fin.has(mo.fin.defaultStyle) || mo.fin.defaultStyle === 'default' ? mo.fin.defaultStyle : 'default';
          await db.setMeta('gthemes', { list: [...ms.fin.values()], def });
        }
        if (tplChanged) await db.setMeta('gtpl', [...mt.fin.values()]);
        if (mo.localChanged) {
          for (const k of OPT_KEYS) if (mo.fin.options[k] !== undefined) await db.setMeta(k, mo.fin.options[k]);
          await db.setMeta('colors', mo.fin.colors); await db.setMeta('accents', mo.fin.pairs); await db.setMeta('libViews', mo.fin.views); await db.setMeta('folders', mo.fin.folders);
        }
      } finally { applying = false; }
      if (deps.refresh) await deps.refresh();
    }
    await L.saveSet();
    const bits = [];
    const n = (c, w) => (c ? `${c} ${w}${c === 1 ? '' : 's'}` : '');
    const inn = [n(ms.ch.in + ms.ch.copy, 'style'), n(mt.ch.in + mt.ch.copy, 'template'), mo.localChanged ? 'options' : ''].filter(Boolean);
    if (inn.length) bits.push(`updated from the folder: ${inn.join(', ')}`);
    const out = [n(ms.ch.out, 'style'), n(mt.ch.out, 'template'), mo.writeRemote ? 'options' : ''].filter(Boolean);
    if (out.length) bits.push(`saved to the folder: ${out.join(', ')}`);
    if (ms.ch.copy + mt.ch.copy) bits.push('changed on both computers, so both versions were kept');
    say(`Settings up to date at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${bits.length ? ` (${bits.join('; ')})` : ''}.`);
    return true;
  } catch (e) { say(`Settings sync stopped: ${e.message}`); return null; } finally { busy = false; }
}

// ----- manual Save / Load -----
export async function saveAll() {
  if (!(await L.canAccess(true))) return null;
  const loc = await local(), rem = await remote(), base = L.getSet().base;
  let n = 0;
  for (const t of loc.styles.values()) { const R = rem.styles.get(t.id); if (!R || sigStyle(R.item) !== sigStyle(t)) { await wStyle(t); if (R && R.file !== fileName(t.name, t.id)) await L.removeFile(`${ROOT}/styles/${R.file}`); n++; } base[`style:${t.id}`] = sigStyle(t); }
  for (const t of loc.templates.values()) { const R = rem.templates.get(t.id); if (!R || sigTpl(R.item) !== sigTpl(t)) { await wTpl(t); if (R && R.file !== fileName(t.name, t.id)) await L.removeFile(`${ROOT}/templates/${R.file}`); n++; } base[`tpl:${t.id}`] = sigTpl(t); }
  await wOpt(loc.o); base.options = sigOpt(loc.o);
  await L.saveSet();
  return { styles: loc.styles.size, templates: loc.templates.size, written: n };
}
// What the folder holds, in the shape the Load dialog works with
export async function readAll() {
  if (!(await L.canAccess(true))) return null;
  const rem = await remote();
  if (!rem.styles.size && !rem.templates.size && !rem.o) return undefined;
  const o = rem.o || { options: {}, defaultStyle: 'default', colors: [], pairs: [], views: [], folders: [] };
  return { styles: [...rem.styles.values()].map((x) => x.item), templates: [...rem.templates.values()].map((x) => x.item), colors: o.colors, pairs: o.pairs, views: o.views, folders: o.folders, options: o.options, defaultStyle: o.defaultStyle };
}
