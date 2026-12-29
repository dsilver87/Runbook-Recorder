// Runs in every frame. Watches clicks / typing while a recording is active and reports steps
// to the service worker. Frames forward their steps up the parent chain with coordinate offsets,
// so the top frame always reports positions relative to the visible tab viewport.
(() => {
  if (window.__srLoaded) return;
  window.__srLoaded = true;

  const KEY = '__step_recorder_v1__';
  const isTop = window.top === window;
  let recording = false;

  const apply = (rec) => {
    recording = !!(rec && rec.active && !rec.paused);
    if (!(rec && rec.active)) maskReset(); // masks last until the recording ends
  };
  try {
    chrome.storage.local.get('rec').then((r) => {
      apply(r.rec);
      // A page that finishes loading while a recording is running can be logged as a step (off unless turned on in Settings).
      // Pages that were already open when recording started never get here, because this runs only once, at load.
      if (recording && isTop) {
        const report = () => setTimeout(() => {
          if (!recording || document.visibilityState !== 'visible') return;
          try { chrome.runtime.sendMessage({ type: 'nav', vw: window.innerWidth, vh: window.innerHeight, url: location.href, title: document.title }); } catch (e) { /* extension reloaded */ }
        }, 700);
        if (document.readyState === 'complete') report(); else window.addEventListener('load', report, { once: true });
      }
    });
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
      // a big container is not a label: skip reading its text (cheaper, and avoids pulling in a whole page of words)
      const own = (t.textContent || '').length > 2000 ? '' : clean(t.innerText || t.textContent);
      label = label || own || clean(t.getAttribute('title')) ||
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
    if (!recording || picking || e.button !== 0) return;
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
    if (!d.step.point || !d.step.rect || typeof d.step.text !== 'string') return;
    // keep only the expected fields, as plain numbers and capped text (a frame is page content and can send anything)
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const s = { text: d.step.text.slice(0, 400), kind: String(d.step.kind || 'click').slice(0, 20), same: !!d.step.same,
      point: { x: n(d.step.point.x), y: n(d.step.point.y) }, rect: { x: n(d.step.rect.x), y: n(d.step.rect.y), w: n(d.step.rect.w), h: n(d.step.rect.h) } };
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

  // ----- Mask areas: the person clicks page elements to cover them with black before screenshots are taken -----
  // Entirely manual. A covered value never reaches a screenshot, so there is nothing to miss afterwards.
  let picking = false;
  const masks = []; // { el, box }
  let hoverBox = null, pickBar = null, rafId = 0;
  const UI = 'data-rr-ui';
  const isUi = (n) => !!(n && n.closest && n.closest('[' + UI + ']'));
  const styleOf = (el, css) => { el.setAttribute(UI, ''); el.style.cssText = css; return el; };

  function layoutMask(m) {
    if (!m.el.isConnected) return false;
    const r = m.el.getBoundingClientRect();
    m.box.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;background:#000;z-index:2147483646;pointer-events:none;border-radius:2px;`;
    return true;
  }
  function layoutAll() {
    for (let i = masks.length - 1; i >= 0; i--) if (!layoutMask(masks[i])) { masks[i].box.remove(); masks.splice(i, 1); }
    rafId = masks.length ? requestAnimationFrame(layoutAll) : 0;
  }
  function addMask(el) {
    const box = document.createElement('div');
    box.setAttribute(UI, '');
    (document.body || document.documentElement).append(box);
    const m = { el, box };
    masks.push(m);
    layoutMask(m);
    if (!rafId) rafId = requestAnimationFrame(layoutAll);
  }
  function toggleMask(el) {
    const i = masks.findIndex((m) => m.el === el);
    if (i >= 0) { masks[i].box.remove(); masks.splice(i, 1); } else addMask(el);
  }
  function maskClear() { masks.splice(0).forEach((m) => m.box.remove()); }
  window.addEventListener('scroll', () => { masks.forEach(layoutMask); }, { capture: true, passive: true });
  window.addEventListener('resize', () => { masks.forEach(layoutMask); }, { passive: true });

  const pickEl = (e) => {
    const t = e.composedPath()[0];
    const el = t && t.nodeType === 1 ? t : t && t.parentElement;
    return el && el !== document.documentElement && el !== document.body && !isUi(el) ? el : null;
  };
  const block = (e) => { if (isUi(e.composedPath()[0])) return; e.preventDefault(); e.stopImmediatePropagation(); };
  const onMove = (e) => {
    const el = pickEl(e);
    if (!hoverBox) { hoverBox = styleOf(document.createElement('div'), ''); (document.body || document.documentElement).append(hoverBox); }
    if (!el) { hoverBox.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    hoverBox.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;outline:2px solid #00e5ff;background:rgba(0,229,255,.18);z-index:2147483645;pointer-events:none;`;
  };
  const onPick = (e) => {
    if (isUi(e.composedPath()[0])) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const el = pickEl(e);
    if (el) toggleMask(el);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); relay('stop'); } };
  const BLOCKED = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu', 'auxclick'];

  function relay(op) { try { chrome.runtime.sendMessage({ type: 'mask-relay', op }); } catch (e) { maskStop(); } }

  function maskStart() {
    if (picking) return;
    picking = true;
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onPick, true);
    window.addEventListener('keydown', onKey, true);
    BLOCKED.forEach((n) => window.addEventListener(n, block, true));
    if (isTop) {
      pickBar = styleOf(document.createElement('div'), 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;gap:10px;align-items:center;padding:8px 12px;background:#111;color:#fff;font:13px system-ui,sans-serif;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.45);');
      const label = document.createElement('span');
      label.textContent = 'Click anything to cover it. Click it again to uncover.';
      const mk = (text, op, primary) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.style.cssText = `font:inherit;padding:4px 10px;border-radius:6px;border:1px solid #555;cursor:pointer;background:${primary ? '#00e5ff' : '#2a2a2a'};color:${primary ? '#000' : '#fff'};`;
        b.addEventListener('click', (ev) => { ev.stopPropagation(); relay(op); });
        return b;
      };
      pickBar.append(label, mk('Clear all', 'clear'), mk('Done', 'stop', true));
      (document.body || document.documentElement).append(pickBar);
    }
  }
  function maskStop() {
    if (!picking) return;
    picking = false;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onPick, true);
    window.removeEventListener('keydown', onKey, true);
    BLOCKED.forEach((n) => window.removeEventListener(n, block, true));
    if (hoverBox) { hoverBox.remove(); hoverBox = null; }
    if (pickBar) { pickBar.remove(); pickBar = null; }
  }
  function maskReset() { maskStop(); maskClear(); }

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'mask-start') maskStart();
      else if (msg.type === 'mask-stop') maskStop();
      else if (msg.type === 'mask-clear') maskClear();
    });
  } catch (e) { /* extension context gone */ }
})();
