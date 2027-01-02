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
    $('#extWarn').hidden = !st.extClosed;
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
const extNote = () => {
  const v = $('#extApps').value;
  $('#extNote').textContent = v === 'window' ? 'A floating Capture button adds other apps, one window at a time.' : v === 'screen' ? 'Share your screen once; Capture adds what is on it.' : 'Only pages in the browser are recorded.';
};
{
  let blocked = false; try { blocked = localStorage.getItem('rrCapBlocked') === '1'; } catch (e) { /* storage unavailable */ }
  const ok = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !blocked;
  if (!ok) { for (const o of $('#extApps').options) if (o.value !== 'off') o.disabled = true; $('#extApps').disabled = true; }
  chrome.storage.local.get('extApps').then(({ extApps }) => { $('#extApps').value = ok && (extApps === 'window' || extApps === 'screen') ? extApps : 'off'; extNote(); if (!ok) $('#extNote').textContent = 'Not available: this browser or organisation blocks screen capture.'; });
  $('#extApps').onchange = () => { chrome.storage.local.set({ extApps: $('#extApps').value }); extNote(); };
}
// Pages where a browser does not let extensions run: nothing would be recorded there, so say so before starting.
async function startProblem() {
  if ($('#scope').value === 'all') return '';
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = (t && t.url) || '';
  if (!url || url.startsWith(chrome.runtime.getURL(''))) return ''; // our own pages: the first page you click in becomes the tab
  const web = /^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons|addons\.mozilla\.org)\b/i.test(url);
  if (web || !/^(https?|file):/i.test(url)) return 'This page is one the browser does not let extensions record (for example a new tab, a settings page or a web store page). Open the page where your process starts, then press Start recording.';
  if (/^file:/i.test(url) && chrome.extension && chrome.extension.isAllowedFileSchemeAccess) {
    const ok = await new Promise((res) => chrome.extension.isAllowedFileSchemeAccess(res));
    if (!ok) return 'To record a page opened from a file, turn on "Allow access to file URLs" for this extension in the browser\'s extension settings.';
  }
  return '';
}
let startWarned = '';
$('#start').onclick = async () => {
  const problem = await startProblem();
  if (problem && problem !== startWarned) { startWarned = problem; $('#startMsg').textContent = problem; $('#startMsg').hidden = false; $('#start').lastChild.textContent = ' Start anyway'; return; }
  await ask({ type: 'start', name: $('#name').value, scope: $('#scope').value });
  window.close();
};
$('#scope').addEventListener('change', () => { startWarned = ''; $('#startMsg').hidden = true; $('#start').lastChild.textContent = ' Start recording'; });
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

document.querySelectorAll('.segmented').forEach((g) => { const t = [...g.querySelectorAll('button')].map((b) => b.textContent.trim()); if (t.length === 2 && t[0] === 'On' && t[1] === 'Off') g.classList.add('onoff'); });

$('#extReopen').addEventListener('click', async () => { await ask({ type: 'ext-reopen' }); refresh(); });
