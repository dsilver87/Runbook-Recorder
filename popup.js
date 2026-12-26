const $ = (s) => document.querySelector(s);
const ask = (msg) => chrome.runtime.sendMessage(msg);

async function refresh() {
  const st = await ask({ type: 'status' });
  const active = !!(st && st.active);
  const { recap } = await chrome.storage.local.get('recap');
  const recapping = !active && !!(recap && recap.until > Date.now());
  $('#idle').hidden = active || recapping;
  $('#active').hidden = !active;
  $('#recap').hidden = !recapping;
  if (recapping) $('#recapStatus').textContent = `Re-capturing the screenshot for step ${recap.num}`;
  if (active) {
    $('#status').textContent = `${st.paused ? 'Paused' : 'Recording'}${st.insert ? ' into guide' : ''} · ${st.count} ${st.insert ? 'new ' : ''}step${st.count === 1 ? '' : 's'}`;
    $('#pause').textContent = st.paused ? 'Resume' : 'Pause';
    $('#liveDot').classList.toggle('paused', !!st.paused);
    let hint = '';
    if (st.scope === 'tab') {
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const here = !!(t && (st.tabs || []).includes(t.id));
      hint = here || !(st.tabs || []).length ? 'Recording this tab only.' : 'Not recording here: only the tab you started in (and tabs it opened) is recorded. Switch back to it, or stop and start again with All tabs and windows.';
    }
    $('#scopeState').textContent = hint;
    $('#scopeState').hidden = !hint;
  }
}

// Narration is on or off here; whether it is transcribed is a setting in the editor
const narrNote = (narr) => {
  $('#narrState').textContent = narr && narr.transcribe
    ? "Transcribed by your browser's speech service."
    : 'Optional. Your voice is saved with the step, not turned into text.';
};
const syncSeg = () => document.querySelectorAll('.segmented[data-for]').forEach((g) => {
  const on = $('#' + g.dataset.for).checked;
  g.querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === on));
});
document.querySelectorAll('.segmented[data-for]').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const cb = $('#' + g.dataset.for); cb.checked = b.dataset.v === '1'; cb.dispatchEvent(new Event('change')); syncSeg();
}));
chrome.storage.local.get('narr').then(({ narr }) => {
  $('#narrOn').checked = !!(narr && narr.on);
  narrNote(narr); syncSeg();
});
$('#narrOn').onchange = async () => {
  const { narr } = await chrome.storage.local.get('narr');
  await chrome.storage.local.set({ narr: { lead: 2, ...(narr || {}), on: $('#narrOn').checked } });
};
$('#gear').onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL('editor.html#settings=general') }); window.close(); };
$('#keysBtn').onclick = () => { const t = $('#keysTip'); t.hidden = !t.hidden; $('#keysBtn').setAttribute('aria-expanded', String(!t.hidden)); };
const scopeNote = () => {
  $('#scopeNote').textContent = $('#scope').value === 'tab'
    ? 'Just this tab, plus any tab it opens.'
    : 'Every tab and window, so close anything private first.';
};
chrome.storage.local.get('scope').then(({ scope }) => { $('#scope').value = scope === 'all' ? 'all' : 'tab'; scopeNote(); });
$('#scope').onchange = () => { chrome.storage.local.set({ scope: $('#scope').value }); scopeNote(); };
$('#start').onclick = async () => { await ask({ type: 'start', name: $('#name').value, scope: $('#scope').value }); window.close(); };
$('#stop').onclick = async () => { await ask({ type: 'stop' }); window.close(); };
$('#pause').onclick = async () => {
  const st = await ask({ type: 'status' });
  await ask({ type: st.paused ? 'resume' : 'pause' });
  refresh();
};
$('#maskBtn').onclick = async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab || !/^(https?|file):/.test(tab.url || '')) throw new Error('no page');
    await chrome.tabs.sendMessage(tab.id, { type: 'mask-start' });
    window.close();
  } catch (e) {
    $('#maskMsg').hidden = false;
    $('#maskMsg').textContent = 'Switch to the page you are recording first, then open this again. Masks cover things only on that page, until you stop recording.';
  }
};
$('#undo').onclick = async () => { await ask({ type: 'undo' }); refresh(); };
const delay = () => Number($('#delay').value) || 0;
chrome.storage.local.get('delay').then(({ delay: d }) => { if (d !== undefined) $('#delay').value = String(d); });
$('#delay').onchange = () => chrome.storage.local.set({ delay: delay() });
$('#manual').onclick = () => { ask({ type: 'manual', delay: delay() }); window.close(); };
$('#fullpage').onclick = () => { ask({ type: 'fullpage', delay: delay() }); window.close(); };
const rdelay = () => Number($('#recapDelay').value) || 0;
$('#recapShot').onclick = () => { ask({ type: 'manual', delay: rdelay() }); window.close(); };
$('#recapFull').onclick = () => { ask({ type: 'fullpage', delay: rdelay() }); window.close(); };
$('#recapCancel').onclick = async () => { await chrome.storage.local.remove('recap'); refresh(); };
$('#guide').onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL('guide.html') }); window.close(); };
$('#editor').onclick = async () => { await ask({ type: 'open-editor' }); window.close(); };

chrome.storage.onChanged.addListener(refresh);
refresh();

$('#shortcuts').onclick = () => {
  const scheme = /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome';
  chrome.tabs.create({ url: `${scheme}://extensions/shortcuts` });
  window.close();
};

// shortcut to the guide worked on most recently
import('./db.js').then(async (db) => {
  const list = (await db.listSessions()).filter((s) => !s.trashed).sort((a, b) => (b.created || 0) - (a.created || 0));
  if (!list.length) return;
  const b = $('#recent'); b.hidden = false; b.textContent = `Continue: ${String(list[0].name || 'Untitled guide').slice(0, 28)}`;
  b.onclick = async () => { await ask({ type: 'open-editor', id: list[0].id }); window.close(); };
}).catch(() => {});
