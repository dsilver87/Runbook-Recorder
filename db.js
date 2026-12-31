// IndexedDB helpers shared by the service worker and the editor page.
const DB_NAME = 'step-recorder';
const DB_VER = 3;
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('steps')) {
        const s = db.createObjectStore('steps', { keyPath: 'id', autoIncrement: true });
        s.createIndex('session', 'sessionId');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      // 2.0: shared steps, saved versions of a guide, and run records
      if (!db.objectStoreNames.contains('shared')) db.createObjectStore('shared', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('versions')) db.createObjectStore('versions', { keyPath: 'id', autoIncrement: true }).createIndex('session', 'sessionId');
      if (!db.objectStoreNames.contains('runs')) db.createObjectStore('runs', { keyPath: 'id', autoIncrement: true }).createIndex('session', 'sessionId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

async function store(name, mode = 'readonly') {
  const db = await open();
  const tx = db.transaction(name, mode);
  return { tx, s: tx.objectStore(name) };
}

export async function addSession(name) {
  const { tx, s } = await store('sessions', 'readwrite');
  const id = await req(s.add({ name, created: Date.now() }));
  await done(tx);
  return id;
}

export async function listSessions() {
  const { s } = await store('sessions');
  const all = await req(s.getAll());
  return all.sort((a, b) => b.created - a.created);
}

export async function renameSession(id, name) {
  const { tx, s } = await store('sessions', 'readwrite');
  const cur = await req(s.get(id));
  if (cur) { cur.name = name; s.put(cur); }
  await done(tx);
  try { globalThis.dispatchEvent(new CustomEvent('rr-dbchange', { detail: { id: id } })); } catch (e) { /* no listeners */ }
}

export async function deleteSession(id) {
  const db = await open();
  const tx = db.transaction(['sessions', 'steps', 'versions', 'runs'], 'readwrite');
  tx.objectStore('sessions').delete(id);
  for (const n of ['versions', 'runs']) {
    const os = tx.objectStore(n);
    const ks = await req(os.index('session').getAllKeys(IDBKeyRange.only(id)));
    ks.forEach((k) => os.delete(k));
  }
  const steps = tx.objectStore('steps');
  const keys = await req(steps.index('session').getAllKeys(IDBKeyRange.only(id)));
  keys.forEach((k) => steps.delete(k));
  await done(tx);
  try { globalThis.dispatchEvent(new CustomEvent('rr-dbchange', { detail: { id: id } })); } catch (e) { /* no listeners */ }
}

export async function addStep(step) {
  const { tx, s } = await store('steps', 'readwrite');
  const id = await req(s.add(step));
  await done(tx);
  return id;
}

// The narration window adds `audio`, `audioMs` and `narration` to steps while the editor may hold older copies.
// A step object that doesn't mention those keys keeps whatever is stored.
export async function putStep(step) {
  const { tx, s } = await store('steps', 'readwrite');
  const cur = await req(s.get(step.id));
  if (cur) for (const k of ['audio', 'audioMs', 'narration']) if (!(k in step) && k in cur) step = { ...step, [k]: cur[k] };
  s.put(step);
  await done(tx);
}

// Read-modify-write of one step inside a single transaction (fields only; never replaces the screenshot).
export async function patchStep(id, fields) {
  const { tx, s } = await store('steps', 'readwrite');
  const cur = await req(s.get(id));
  if (cur) s.put({ ...cur, ...fields });
  await done(tx);
  return !!cur;
}

// Sets the `order` of several steps in one transaction: pairs = [[id, order], ...]
export async function setOrders(pairs) {
  const { tx, s } = await store('steps', 'readwrite');
  for (const [id, order] of pairs) {
    const cur = await req(s.get(id));
    if (cur) s.put({ ...cur, order });
  }
  await done(tx);
}

export async function putSteps(steps) {
  const { tx, s } = await store('steps', 'readwrite');
  steps.forEach((st) => s.put(st));
  await done(tx);
}

export async function deleteStep(id) {
  const { tx, s } = await store('steps', 'readwrite');
  s.delete(id);
  await done(tx);
}

export async function listSteps(sessionId) {
  const { s } = await store('steps');
  const all = await req(s.index('session').getAll(IDBKeyRange.only(sessionId)));
  return all.sort((a, b) => a.order - b.order);
}

// The step recorded most recently in a session (highest id), without loading the others.
export async function lastStep(sessionId) {
  const { s } = await store('steps');
  return new Promise((res, rej) => {
    const r = s.index('session').openCursor(IDBKeyRange.only(sessionId), 'prev');
    r.onsuccess = () => res(r.result ? r.result.value : null);
    r.onerror = () => rej(r.error);
  });
}

export async function countSteps(sessionId) {
  const { s } = await store('steps');
  return req(s.index('session').count(IDBKeyRange.only(sessionId)));
}

export async function getMeta(key) {
  const { s } = await store('meta');
  return req(s.get(key));
}

export async function setMeta(key, value) {
  const { tx, s } = await store('meta', 'readwrite');
  s.put(value, key);
  await done(tx);
  try { globalThis.dispatchEvent(new CustomEvent('rr-dbchange', { detail: { meta: key } })); } catch (e) { /* no listeners */ }
}

// Deletes the most recently captured step (highest order) of a session.
export async function deleteLastStep(sessionId) {
  const db = await open();
  const tx = db.transaction('steps', 'readwrite');
  const store = tx.objectStore('steps');
  let best = null;
  await new Promise((res, rej) => {
    const r = store.index('session').openCursor(IDBKeyRange.only(sessionId));
    r.onsuccess = () => {
      const c = r.result;
      if (!c) { res(); return; }
      if (!best || c.value.order > best.order) best = { order: c.value.order, id: c.primaryKey };
      c.continue();
    };
    r.onerror = () => rej(r.error);
  });
  if (best) store.delete(best.id);
  await done(tx);
  return !!best;
}

// Moves all steps of the source sessions (in the order given) to the end of the target session,
// then deletes the source sessions. One transaction, so it is all-or-nothing.
export async function mergeSessions(targetId, sourceIds) {
  const db = await open();
  const tx = db.transaction(['sessions', 'steps'], 'readwrite');
  const steps = tx.objectStore('steps');
  const idx = steps.index('session');
  const targetSteps = await req(idx.getAll(IDBKeyRange.only(targetId)));
  let order = targetSteps.reduce((m, s) => Math.max(m, s.order), 0);
  for (const sid of sourceIds) {
    const list = (await req(idx.getAll(IDBKeyRange.only(sid)))).sort((a, b) => a.order - b.order);
    for (const st of list) {
      order += 1;
      st.sessionId = targetId;
      st.order = order;
      steps.put(st);
    }
    tx.objectStore('sessions').delete(sid);
  }
  await done(tx);
}

export async function putSession(session) {
  const { tx, s } = await store('sessions', 'readwrite');
  s.put(session);
  await done(tx);
  try { globalThis.dispatchEvent(new CustomEvent('rr-dbchange', { detail: { id: session.id } })); } catch (e) { /* no listeners */ }
}

// Adds a session record as-is (used by backup restore); returns the new id.
export async function addSessionRecord(rec) {
  const { tx, s } = await store('sessions', 'readwrite');
  const id = await req(s.add(rec));
  await done(tx);
  return id;
}

// ---- 2.0 stores: generic helpers ----
export async function allOf(name) { const { s } = await store(name); return req(s.getAll()); }
export async function getOne(name, key) { const { s } = await store(name); return req(s.get(key)); }
export async function putOne(name, rec) {
  const { tx, s } = await store(name, 'readwrite');
  const key = await req(s.put(rec));
  await done(tx);
  return key;
}
export async function deleteOne(name, key) { const { tx, s } = await store(name, 'readwrite'); s.delete(key); await done(tx); }
export async function bySession(name, sessionId) { const { s } = await store(name); return req(s.index('session').getAll(IDBKeyRange.only(sessionId))); }
