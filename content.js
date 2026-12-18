// Runs in every frame. Watches clicks / typing while a recording is active and reports steps
// to the service worker. Frames forward their steps up the parent chain with coordinate offsets,
// so the top frame always reports positions relative to the visible tab viewport.
(() => {
  if (window.__srLoaded) return;
  window.__srLoaded = true;

  const KEY = '__step_recorder_v1__';
  const isTop = window.top === window;
  let recording = false;

  const apply = (rec) => { recording = !!(rec && rec.active && !rec.paused); };
  try {
    chrome.storage.local.get('rec').then((r) => apply(r.rec));
    chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.rec) apply(c.rec.newValue); });
  } catch (e) { /* extension context gone */ }

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const clip = (s, n = 70) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  const CLICKABLE = 'button,a,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=tab],[role=link],' +
    '[role=option],[role=treeitem],[role=checkbox],[role=radio],[role=switch],input,select,textarea,summary,label,' +
    '[onclick],[contenteditable=""],[contenteditable="true"]';
  const NON_TEXT_INPUT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden'];

  function isTextField(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') return !NON_TEXT_INPUT.includes((el.getAttribute('type') || 'text').toLowerCase());
    return !!el.isContentEditable;
  }

  function labelledBy(el) {
    const ids = el.getAttribute('aria-labelledby');
    if (!ids) return '';
    return clean(ids.split(/\s+/).map((i) => { const n = el.ownerDocument.getElementById(i); return n ? n.textContent : ''; }).join(' '));
  }

  function fieldLabel(el) {
    const l = el.labels && el.labels[0] ? clean(el.labels[0].textContent) : '';
    return l || clean(el.getAttribute('aria-label')) || labelledBy(el) || clean(el.getAttribute('placeholder')) ||
      clean(el.getAttribute('title')) || clean(el.getAttribute('name')) || '';
  }

  // Never reads field values (except button captions), so typed secrets are not recorded.
  function describe(raw) {
    const base = raw.nodeType === 1 ? raw : raw.parentElement;
    if (!base) return { el: document.body, kind: 'click', label: '' };
    const t = base.closest(CLICKABLE) || base;
    const tag = t.tagName.toLowerCase();
    const type = (t.getAttribute('type') || '').toLowerCase();
    const role = t.getAttribute('role') || '';
    let label = clean(t.getAttribute('aria-label')) || labelledBy(t);
    if (tag === 'input') {
      label = label || (['button', 'submit', 'reset'].includes(type) ? clean(t.value) : fieldLabel(t));
    } else if (tag === 'select' || tag === 'textarea' || isTextField(t)) {
      label = label || fieldLabel(t);
    } else {
      const img = t.querySelector('img[alt]');
      const al = t.querySelector('[aria-label]');
      label = label || clean(t.innerText || t.textContent) || clean(t.getAttribute('title')) ||
        clean(img && img.getAttribute('alt')) || clean(al && al.getAttribute('aria-label'));
    }
    label = clip(label);

    let kind = 'click';
    if ((tag === 'input' && type === 'checkbox') || role === 'checkbox' || role === 'switch') kind = 'toggle';
    else if ((tag === 'input' && type === 'radio') || role === 'radio') kind = 'radio';
    else if (tag === 'select') kind = 'select';
    else if (isTextField(t)) kind = 'field';
    else if (tag === 'button' || role === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type))) kind = 'button';
    else if (tag === 'a' || role === 'link') kind = 'link';
    else if (role === 'tab') kind = 'tab';
    return { el: t, kind, label };
  }

  const bold = (label) => (label ? ` **${label.replace(/\*/g, '\\*')}**` : '');
  function stepText(kind, label) {
    const q = bold(label);
    switch (kind) {
      case 'button': return label ? `Click the${q} button` : 'Click the button';
      case 'link': return label ? `Click the${q} link` : 'Click the link';
      case 'tab': return label ? `Open the${q} tab` : 'Open the tab';
      case 'toggle': return `Toggle${q}`.trim();
      case 'radio': return `Select${q}`.trim();
      case 'field': return label ? `Enter text in${q}` : 'Enter text';
      default: return label ? `Click${q}` : 'Click here';
    }
  }

  function send(step) {
    if (isTop) forward(step);
    else window.parent.postMessage({ [KEY]: true, step }, '*');
  }

  function forward(step) {
    try {
      chrome.runtime.sendMessage({
        type: 'step', step, vw: window.innerWidth, vh: window.innerHeight,
        url: location.href, title: document.title,
      });
    } catch (e) { /* extension reloaded */ }
  }

  function emit(d, point, same, text) {
    const r = d.el.getBoundingClientRect();
    send({
      text: text || stepText(d.kind, d.label), kind: d.kind, same: !!same,
      point: { x: point.x, y: point.y },
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    });
  }

  const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };

  // Typing is recorded as one step per field (when focus leaves it / Enter is pressed).
  let pending = null;
  function flush(same) {
    const el = pending;
    pending = null;
    if (!el || !el.isConnected) return;
    const d = describe(el);
    emit({ ...d, kind: 'field' }, centre(el), same, stepText('field', d.label));
  }

  function emitSelect(el) {
    const d = describe(el);
    const opt = clean(el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].text : '');
    const text = opt ? `Select${bold(clip(opt))}${d.label ? ' in' + bold(d.label) : ''}` : `Choose an option${d.label ? ' in' + bold(d.label) : ''}`;
    emit(d, centre(el), false, text);
  }

  document.addEventListener('input', (e) => {
    if (!recording) return;
    const t = e.composedPath()[0];
    if (t && isTextField(t)) pending = t;
  }, true);

  document.addEventListener('change', (e) => {
    if (!recording) return;
    const t = e.composedPath()[0];
    if (!t || t.nodeType !== 1) return;
    if (t.tagName === 'SELECT') emitSelect(t);
    else if (pending === t) flush(false);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (recording && e.key === 'Enter' && pending) flush(false);
  }, true);

  let lastClick = { t: 0, x: 0, y: 0 };

  // mousedown fires before the page handles the click, so the screenshot shows the pre-click state.
  document.addEventListener('mousedown', (e) => {
    if (!recording || e.button !== 0) return;
    const raw = e.composedPath()[0];
    if (!raw || (raw.nodeType !== 1 && !raw.parentElement)) return;
    const d = describe(raw);
    let same = false;
    if (pending && pending !== d.el && !pending.contains(raw)) { flush(false); same = true; }
    if (d.kind === 'field' || d.kind === 'select') return; // recorded when edited
    // A double click, or another click a moment later right next to the last one, is one step
    const now = Date.now();
    const repeat = e.detail > 1 || (now - lastClick.t < 400 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 30);
    lastClick = { t: now, x: e.clientX, y: e.clientY };
    if (repeat) return;
    emit(d, { x: e.clientX, y: e.clientY }, same);
  }, true);

  // Frames forward steps up to the top frame, adding each iframe's offset on the way.
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!recording || !d || d[KEY] !== true || !d.step || ev.source === window) return;
    const s = d.step;
    if (!s.point || !s.rect || typeof s.text !== 'string') return;
    let ox = 0, oy = 0;
    for (const f of document.querySelectorAll('iframe,frame')) {
      if (f.contentWindow === ev.source) {
        const r = f.getBoundingClientRect();
        ox = r.left + f.clientLeft;
        oy = r.top + f.clientTop;
        break;
      }
    }
    s.point = { x: Number(s.point.x) + ox, y: Number(s.point.y) + oy };
    s.rect = { x: Number(s.rect.x) + ox, y: Number(s.rect.y) + oy, w: Number(s.rect.w), h: Number(s.rect.h) };
    send(s);
  });
})();
