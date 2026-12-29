// Pop-up colour picker: saturation/brightness square, hue slider, and synced HEX / RGB / HSL fields.
// Master state is HSV with floats, so typing in one set of fields never makes another drift.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
const toHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);

function hsvToRgb(h, s, v) {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  const i = Math.floor(hh);
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][i] || [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function rgbToHsv(r, g, b, hPrev) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = hPrev; // greys keep their previous hue
  if (d > 1e-9) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToHsl(h, s, v) {
  const l = v * (1 - s / 2);
  return { h, s: l === 0 || l === 1 ? 0 : (v - l) / Math.min(l, 1 - l), l };
}

function hslToHsv(h, s, l) {
  const v = l + s * Math.min(l, 1 - l);
  return { h, s: v === 0 ? 0 : 2 * (1 - l / v), v };
}

// Accepts #hex (3/6 digits, '#' optional), rgb()/hsl(), "r g b", "h s% l%", or a CSS colour name.
// Returns '#rrggbb' (alpha ignored) or null. The canvas does the real CSS parsing.
const colorCtx = document.createElement('canvas').getContext('2d');
export function parseColor(input) {
  const t = String(input || '').trim();
  if (!t) return null;
  const cands = [t];
  if (/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(t)) cands.push('#' + t);
  if (/^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}$/.test(t)) cands.push(`rgb(${t.replace(/[\s,]+/g, ',')})`);
  if (/^\d{1,3}(\.\d+)?[\s,]+\d{1,3}(\.\d+)?%[\s,]+\d{1,3}(\.\d+)?%$/.test(t)) cands.push(`hsl(${t.replace(/[\s,]+/g, ',')})`);
  for (const c of cands) {
    const read = (sentinel) => { colorCtx.fillStyle = sentinel; colorCtx.fillStyle = c; return colorCtx.fillStyle; };
    const a = read('#010203');
    if (a !== read('#fdfcfb')) continue; // invalid: the sentinel survived
    if (/^#[0-9a-f]{6}$/i.test(a)) return a.toLowerCase();
    const m = a.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    if (m) return toHex(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  return null;
}

// Strict HEX for the HEX box: #rgb or #rrggbb, '#' optional.
function parseHex(input) {
  const t = String(input || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(t)) return '#' + t.split('').map((c) => c + c).join('').toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(t)) return '#' + t.toLowerCase();
  return null;
}

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}

let picker = null;
let lastHue = 0;

function build() {
  const st = { h: 0, s: 1, v: 1 };
  let cb = null;
  let anchor = null;
  let dirty = false;

  const cur = el('div', { class: 'pk-cur' });
  const sv = el('div', { class: 'pk-sv' }, cur);
  const thumb = el('div', { class: 'pk-thumb' });
  const hue = el('div', { class: 'pk-hue' }, thumb);
  const prev = el('div', { class: 'pk-prev' });

  const num = (max, title) => el('input', { type: 'number', min: 0, max, step: 1, title, inputmode: 'numeric' });
  const f = {
    hex: el('input', { type: 'text', class: 'pk-hex', spellcheck: 'false', title: 'Hex code (you can also paste rgb(…) or hsl(…) here)' }),
    r: num(255, 'Red 0–255'), g: num(255, 'Green 0–255'), b: num(255, 'Blue 0–255'),
    H: num(360, 'Hue 0–360°'), S: num(100, 'Saturation 0–100%'), L: num(100, 'Lightness 0–100%'),
  };

  const rgbNow = () => hsvToRgb(st.h, st.s, st.v).map(Math.round);
  const hexNow = () => toHex(...rgbNow());

  const paint = (except) => {
    const [r, g, b] = rgbNow();
    const hex = toHex(r, g, b);
    sv.style.background = `linear-gradient(to top,#000,rgba(0,0,0,0)),linear-gradient(to right,#fff,hsl(${st.h},100%,50%))`;
    cur.style.left = st.s * 100 + '%';
    cur.style.top = (1 - st.v) * 100 + '%';
    cur.style.background = hex;
    thumb.style.left = (st.h / 360) * 100 + '%';
    prev.style.background = hex;
    const hsl = hsvToHsl(st.h, st.s, st.v);
    const vals = { hex, r, g, b, H: Math.round(hsl.h), S: Math.round(hsl.s * 100), L: Math.round(hsl.l * 100) };
    for (const k of Object.keys(f)) if (f[k] !== except) f[k].value = vals[k];
    lastHue = st.h;
  };

  const emit = (final) => {
    if (!cb) return;
    dirty = !final;
    cb.change(hexNow(), final);
  };

  const setRgb = (r, g, b) => { Object.assign(st, rgbToHsv(r, g, b, st.h)); };

  // ---- drag helpers (square + hue slider)
  const dragOn = (node, onMove) => {
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      const at = (ev) => {
        const r = node.getBoundingClientRect();
        onMove(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1));
        paint();
        emit(false);
      };
      const up = () => { node.removeEventListener('pointermove', at); node.removeEventListener('pointerup', up); emit(true); };
      node.addEventListener('pointermove', at);
      node.addEventListener('pointerup', up);
      at(e);
    });
  };
  dragOn(sv, (x, y) => { st.s = x; st.v = 1 - y; });
  dragOn(hue, (x) => { st.h = x * 360; });

  // ---- fields
  const readInts = (keys, max) => {
    const out = keys.map((k) => Number(f[k].value));
    if (keys.some((k) => f[k].value === '') || out.some((v, i) => !Number.isFinite(v))) return null;
    return out.map((v, i) => clamp(Math.round(v), 0, max[i]));
  };
  const wire = (input, apply) => {
    input.addEventListener('input', () => { if (apply()) { paint(input); emit(false); } });
    input.addEventListener('change', () => { if (apply()) emit(true); paint(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (apply()) emit(true); paint(); } });
  };
  wire(f.hex, () => {
    const hex = parseHex(f.hex.value);
    f.hex.classList.toggle('bad', !hex);
    if (!hex) return false;
    setRgb(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
    return true;
  });
  const rgbApply = () => { const v = readInts(['r', 'g', 'b'], [255, 255, 255]); if (!v) return false; setRgb(...v); return true; };
  ['r', 'g', 'b'].forEach((k) => wire(f[k], rgbApply));
  const hslApply = () => {
    const v = readInts(['H', 'S', 'L'], [360, 100, 100]);
    if (!v) return false;
    Object.assign(st, hslToHsv(v[0], v[1] / 100, v[2] / 100));
    return true;
  };
  ['H', 'S', 'L'].forEach((k) => wire(f[k], hslApply));

  const close = () => {
    if (root.hidden) return;
    if (dirty) emit(true);
    root.hidden = true;
    if (anchor) anchor.classList.remove('pkopen');
    cb = null;
    anchor = null;
  };

  const eye = window.EyeDropper
    ? el('button', {
      title: 'Pick a colour from anywhere on screen',
      onclick: async () => {
        try {
          const res = await new window.EyeDropper().open();
          const hex = parseColor(res.sRGBHex);
          if (hex) { setRgb(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)); paint(); emit(true); }
        } catch (e) { /* cancelled */ }
      },
    }, 'Eyedropper')
    : null;

  const row = (label, ...inputs) => el('div', { class: 'pk-row' }, el('span', { class: 'pk-lab' }, label), ...inputs);
  const unit = (t) => el('span', { class: 'pk-unit' }, t);

  const root = el('div', { class: 'pk compact', hidden: true },
    sv, hue,
    el('div', { class: 'pk-top' }, prev, eye),
    row('HEX', f.hex),
    row('RGB', el('label', {}, 'R', f.r), el('label', {}, 'G', f.g), el('label', {}, 'B', f.b)),
    row('HSL', el('label', {}, 'H', f.H, unit('°')), el('label', {}, 'S', f.S, unit('%')), el('label', {}, 'L', f.L, unit('%'))),
    el('div', { class: 'pk-actions' },
      el('button', { onclick: () => { if (cb && cb.add) cb.add(hexNow()); } }, 'Add to palette'),
      el('button', { class: 'primary', onclick: close }, 'Done')),
  );
  document.body.append(root);

  document.addEventListener('pointerdown', (e) => {
    if (!root.hidden && !root.contains(e.target) && !(anchor && anchor.contains(e.target))) close();
  }, true);
  document.addEventListener('keydown', (e) => { if (!root.hidden && e.key === 'Escape') close(); });

  return {
    open(anchorEl, startHex, callbacks) {
      if (!root.hidden && anchor === anchorEl) { close(); return; }
      if (!root.hidden) close();
      cb = callbacks;
      anchor = anchorEl;
      anchor.classList.add('pkopen');
      dirty = false;
      const hex = parseColor(startHex) || '#ff3d00';
      setRgb(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
      if (!Number.isFinite(st.h)) st.h = lastHue;
      Object.values(f).forEach((i) => i.classList.remove('bad'));
      root.hidden = false;
      paint();
      const a = anchorEl.getBoundingClientRect();
      const w = root.offsetWidth;
      const h = root.offsetHeight;
      let top = a.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 6);
      root.style.left = clamp(a.left, 8, window.innerWidth - w - 8) + 'px';
      root.style.top = top + 'px';
    },
    close,
  };
}

// Opens the picker next to `anchor`. callbacks: { change(hex, final), add(hex) }
export function openPicker(anchor, startHex, callbacks) {
  if (!picker) picker = build();
  picker.open(anchor, startHex, callbacks);
}
