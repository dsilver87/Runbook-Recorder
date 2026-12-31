// Renders a step's screenshot: click highlight, annotations, then redactions on top (so redactions always win).
// All redaction / crop coordinates are fractions (0..1) of the source image, so the same data
// renders correctly on a downscaled editor preview and on the full-resolution export.

export async function loadBitmap(blob, maxWidth) {
  const full = await createImageBitmap(blob);
  if (!maxWidth || full.width <= maxWidth) return full;
  const h = Math.round(full.height * (maxWidth / full.width));
  const small = await createImageBitmap(full, { resizeWidth: maxWidth, resizeHeight: h, resizeQuality: 'high' });
  full.close();
  return small;
}

function pixelate(g, x, y, w, h, W, strength) {
  const block = Math.max(14, Math.round(W / 70)) * (strength === 'light' ? 0.5 : strength === 'strong' ? 2 : 1);
  const tw = Math.max(1, Math.ceil(w / block));
  const th = Math.max(1, Math.ceil(h / block));
  const t = document.createElement('canvas');
  t.width = tw;
  t.height = th;
  t.getContext('2d').drawImage(g.canvas, x, y, w, h, 0, 0, tw, th);
  g.save();
  g.imageSmoothingEnabled = false;
  g.drawImage(t, 0, 0, tw, th, x, y, w, h);
  g.restore();
}

function roundedRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawMarker(g, s, W, H) {
  if (!s.vw || !s.vh) return;
  const sx = W / s.vw;
  const sy = H / s.vh;
  g.save();
  g.lineWidth = Math.max(3, Math.round(W / 400));
  g.strokeStyle = '#ff3d00';
  g.fillStyle = 'rgba(255,61,0,0.12)';
  const r = s.rect;
  const small = r && r.w > 2 && r.h > 2 && r.w * r.h < 0.35 * s.vw * s.vh;
  if (small) {
    const pad = 4 * sx;
    roundedRect(g, r.x * sx - pad, r.y * sy - pad, r.w * sx + 2 * pad, r.h * sy + 2 * pad, 6 * sx);
    g.fill();
    g.stroke();
  } else if (s.point) {
    g.beginPath();
    g.arc(s.point.x * sx, s.point.y * sy, 22 * sx, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }
  g.restore();
}

const SIZES = { marker: [0.010, 0.016, 0.026], stroke: [0.0022, 0.0035, 0.006], font: [0.016, 0.022, 0.031], badge: [0.013, 0.018, 0.025] };
const mctx = document.createElement('canvas').getContext('2d');
const sz = (arr, a) => arr[Math.min(2, Math.max(0, (a.size || 2) - 1))];
const fontPx = (a, W) => Math.max(10, sz(SIZES.font, a) * W);
const setFont = (g, px) => { g.font = `600 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`; };
// A Number marker is a circle for one or two characters and stretches into a pill for longer labels (letters work too).
function badgeBox(a, W) {
  const r = sz(SIZES.badge, a) * W;
  setFont(mctx, r * 1.15);
  const tw = mctx.measureText(a.text || '0').width;
  return { r, w: Math.max(2 * r, tw + r * 0.9) };
}
const colorOf = (a) => (/^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#ff3d00');

function contrast(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 160 ? '#000000' : '#ffffff';
}

// Bounding box in pixels of an annotation on a W x H image (used for hit-testing and selection).
export function annBounds(a, W, H) {
  const lw = Math.max(2, sz(SIZES.stroke, a) * W);
  switch (a.type) {
    case 'arrow':
    case 'line': {
      const x1 = a.x * W, y1 = a.y * H, x2 = a.x2 * W, y2 = a.y2 * H, pad = lw * 2;
      return { x: Math.min(x1, x2) - pad, y: Math.min(y1, y2) - pad, w: Math.abs(x2 - x1) + 2 * pad, h: Math.abs(y2 - y1) + 2 * pad };
    }
    case 'text': {
      const fs = fontPx(a, W);
      setFont(mctx, fs);
      const tw = mctx.measureText(a.text || ' ').width;
      const p = fs * 0.35;
      return { x: a.x * W, y: a.y * H, w: tw + 2 * p, h: fs * 1.2 + 2 * p };
    }
    case 'badge': {
      const { r, w } = badgeBox(a, W);
      return { x: a.x * W - w / 2, y: a.y * H - r, w, h: 2 * r };
    }
    case 'marker': {
      const w = sz(SIZES.marker, a) * W;
      const xs = a.pts.map((q) => q[0] * W), ys = a.pts.map((q) => q[1] * H);
      const x1 = Math.min(...xs) - w / 2, y1 = Math.min(...ys) - w / 2;
      return { x: x1, y: y1, w: Math.max(...xs) + w / 2 - x1, h: Math.max(...ys) + w / 2 - y1 };
    }
    case 'zoom': {
      if (a.ix === undefined) return { x: a.x * W, y: a.y * H, w: a.w * W, h: a.h * H };
      const r = zoomInset(a);
      const x1 = Math.min(a.x, r.x) * W, y1 = Math.min(a.y, r.y) * H;
      return { x: x1, y: y1, w: Math.max(a.x + a.w, r.x + r.w) * W - x1, h: Math.max(a.y + a.h, r.y + r.h) * H - y1 };
    }
    default:
      return { x: a.x * W, y: a.y * H, w: a.w * W, h: a.h * H };
  }
}

function drawAnn(g, a, W, H) {
  const col = colorOf(a);
  const lw = Math.max(2, sz(SIZES.stroke, a) * W);
  g.save();
  g.strokeStyle = col;
  g.fillStyle = col;
  g.lineWidth = lw;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  if (a.opacity > 0 && a.opacity < 1 && a.type !== 'zoom' && a.type !== 'spotlight') g.globalAlpha = a.opacity;
  if (a.type === 'rect') {
    roundedRect(g, a.x * W, a.y * H, a.w * W, a.h * H, Math.min(6, lw * 1.5));
    g.stroke();
  } else if (a.type === 'frect') {
    roundedRect(g, a.x * W, a.y * H, a.w * W, a.h * H, Math.min(6, lw * 1.5));
    g.fill();
  } else if (a.type === 'marker') {
    if (a.pts && a.pts.length > 1) {
      g.globalAlpha *= 0.4;
      g.lineWidth = sz(SIZES.marker, a) * W;
      g.beginPath();
      a.pts.forEach((q, i) => (i ? g.lineTo(q[0] * W, q[1] * H) : g.moveTo(q[0] * W, q[1] * H)));
      g.stroke();
    }
  } else if (a.type === 'highlight') {
    g.globalAlpha *= 0.35;
    g.fillRect(a.x * W, a.y * H, a.w * W, a.h * H);
  } else if (a.type === 'ellipse') {
    g.beginPath();
    g.ellipse((a.x + a.w / 2) * W, (a.y + a.h / 2) * H, Math.max(1, (a.w * W) / 2), Math.max(1, (a.h * H) / 2), 0, 0, Math.PI * 2);
    g.stroke();
  } else if (a.type === 'line') {
    g.beginPath();
    g.moveTo(a.x * W, a.y * H);
    g.lineTo(a.x2 * W, a.y2 * H);
    g.stroke();
  } else if (a.type === 'arrow') {
    const x1 = a.x * W, y1 = a.y * H, x2 = a.x2 * W, y2 = a.y2 * H;
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len >= 1) {
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const hl = Math.max(lw * 6, 22 * (W / 1400));
      const back = Math.min(hl * 0.8, len);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2 - Math.cos(ang) * back, y2 - Math.sin(ang) * back);
      g.stroke();
      g.beginPath();
      g.moveTo(x2, y2);
      g.lineTo(x2 - hl * Math.cos(ang - 0.42), y2 - hl * Math.sin(ang - 0.42));
      g.lineTo(x2 - hl * Math.cos(ang + 0.42), y2 - hl * Math.sin(ang + 0.42));
      g.closePath();
      g.fill();
    }
  } else if (a.type === 'text') {
    const fs = fontPx(a, W);
    const b = annBounds(a, W, H);
    const pad = fs * 0.35;
    setFont(g, fs);
    g.textBaseline = 'top';
    g.textAlign = 'left';
    if (a.fill !== false) {
      roundedRect(g, b.x, b.y, b.w, b.h, fs * 0.3);
      g.fill();
      g.fillStyle = contrast(col);
      g.fillText(a.text || '', b.x + pad, b.y + pad + fs * 0.1);
    } else {
      g.lineWidth = fs * 0.22;
      g.strokeStyle = contrast(col);
      g.strokeText(a.text || '', b.x + pad, b.y + pad + fs * 0.1);
      g.fillText(a.text || '', b.x + pad, b.y + pad + fs * 0.1);
    }
  } else if (a.type === 'badge') {
    const { r, w } = badgeBox(a, W);
    g.beginPath();
    if (w <= 2 * r + 0.5) g.arc(a.x * W, a.y * H, r, 0, Math.PI * 2);
    else roundedRect(g, a.x * W - w / 2, a.y * H - r, w, 2 * r, r);
    g.fill();
    g.lineWidth = Math.max(2, r * 0.12);
    g.strokeStyle = '#ffffff';
    g.stroke();
    setFont(g, r * 1.15);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = contrast(col);
    g.fillText(a.text || '', a.x * W, a.y * H + r * 0.05);
  }
  g.restore();
}

function drawStepBadge(g, n, ox, oy, width) {
  const r = Math.max(12, width * 0.022);
  const cx = ox + r * 1.5;
  const cy = oy + r * 1.5;
  g.save();
  g.fillStyle = '#2a5bd7';
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = Math.max(2, r * 0.12);
  g.strokeStyle = '#ffffff';
  g.stroke();
  setFont(g, r * (n > 9 ? 0.95 : 1.1));
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#ffffff';
  g.fillText(String(n), cx, cy + r * 0.05);
  g.restore();
}

// Zoom callout: a magnified copy (inset) of the area x,y,w,h, shown at ix,iy. S/M/L size = 2x/3x/4x.
export const ZOOM_K = [2, 3, 4];
export function placeZoom(a, first) {
  const k = Math.max(1.1, Math.min(ZOOM_K[Math.min(2, Math.max(0, (a.size || 2) - 1))], 0.95 / a.w, 0.95 / a.h));
  a.k = k;
  const iw = a.w * k, ih = a.h * k, gap = 0.015;
  if (first || a.ix === undefined) {
    const tries = [[a.x + a.w + gap, a.y], [a.x - iw - gap, a.y], [a.x, a.y + a.h + gap], [a.x, a.y - ih - gap]];
    const ok = tries.find(([x, y]) => x >= 0 && y >= 0 && x + iw <= 1 && y + ih <= 1);
    [a.ix, a.iy] = ok || tries[0];
  }
  a.ix = Math.min(Math.max(0, a.ix), 1 - iw);
  a.iy = Math.min(Math.max(0, a.iy), 1 - ih);
}
export const zoomInset = (a) => ({ x: a.ix, y: a.iy, w: a.w * (a.k || 2), h: a.h * (a.k || 2) });

// Drawn last, from a copy of the already-redacted picture, so redactions are never revealed by an inset.
function drawZooms(g, zooms, W, H) {
  const snap = document.createElement('canvas');
  snap.width = W;
  snap.height = H;
  snap.getContext('2d').drawImage(g.canvas, 0, 0);
  for (const a of zooms) {
    const col = colorOf(a);
    const lw = Math.max(2, sz(SIZES.stroke, a) * W);
    g.save();
    g.strokeStyle = col;
    g.lineWidth = lw;
    g.lineJoin = 'round';
    g.strokeRect(a.x * W, a.y * H, a.w * W, a.h * H);
    if (a.ix !== undefined) {
      const r = zoomInset(a);
      g.shadowColor = 'rgba(0,0,0,0.35)';
      g.shadowBlur = lw * 3;
      g.fillStyle = '#fff';
      g.fillRect(r.x * W, r.y * H, r.w * W, r.h * H);
      g.shadowColor = 'transparent';
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(snap, a.x * W, a.y * H, a.w * W, a.h * H, r.x * W, r.y * H, r.w * W, r.h * H);
      g.strokeRect(r.x * W, r.y * H, r.w * W, r.h * H);
    }
    g.restore();
  }
}

// hide: optional Set of annotation / redaction objects to leave out. The editor's Layers eye uses it for the on-screen view only; exports never pass it.
export function renderStep(step, bmp, { marker = true, applyCrop = false, badge = 0, hide = null } = {}) {
  const shown = (list) => (hide && hide.size ? (list || []).filter((x) => !hide.has(x)) : (list || []));
  const W = bmp.width;
  const H = bmp.height;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);

  // Spotlight: dim everything except the spotlighted areas (drawn under all other marks).
  const spots = shown(step.annotations).filter((a) => a.type === 'spotlight');
  if (spots.length) {
    g.save();
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(0, 0, W, H);
    g.beginPath();
    for (const a of spots) g.rect(a.x * W, a.y * H, a.w * W, a.h * H);
    g.clip();
    g.drawImage(bmp, 0, 0);
    g.restore();
  }

  if (marker) drawMarker(g, step, W, H);
  for (const a of shown(step.annotations)) drawAnn(g, a, W, H);

  for (const r of shown(step.redactions)) {
    const x = Math.round(r.x * W);
    const y = Math.round(r.y * H);
    const w = Math.max(1, Math.round(r.w * W));
    const h = Math.max(1, Math.round(r.h * H));
    if (r.mode === 'blur') pixelate(g, x, y, w, h, W, r.strength);
    else { g.fillStyle = '#000'; g.fillRect(x, y, w, h); }
  }

  const zooms = shown(step.annotations).filter((a) => a.type === 'zoom');
  if (zooms.length) drawZooms(g, zooms, W, H);


  if (applyCrop && step.crop) {
    const x = Math.round(step.crop.x * W);
    const y = Math.round(step.crop.y * H);
    const w = Math.max(1, Math.round(step.crop.w * W));
    const h = Math.max(1, Math.round(step.crop.h * H));
    const o = document.createElement('canvas');
    o.width = w;
    o.height = h;
    const og = o.getContext('2d');
    og.drawImage(c, x, y, w, h, 0, 0, w, h);
    if (badge) drawStepBadge(og, badge, 0, 0, w);
    return o;
  }
  if (badge) {
    const cr = step.crop; // preview: show the badge where it will land after cropping
    drawStepBadge(g, badge, cr ? cr.x * W : 0, cr ? cr.y * H : 0, cr ? cr.w * W : W);
  }
  return c;
}

// Export finishing: optional downscale to a maximum width, 1px border, soft drop shadow (adds transparent padding).
export function finishImage(src, { maxWidth = 0, border = false, shadow = false } = {}) {
  let c = src;
  if (maxWidth > 0 && c.width > maxWidth) {
    const w = Math.round(maxWidth);
    const h = Math.max(1, Math.round((c.height * w) / c.width));
    const o = document.createElement('canvas');
    o.width = w;
    o.height = h;
    const g = o.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(c, 0, 0, w, h);
    c = o;
  }
  if (border) {
    const g = c.getContext('2d');
    g.save();
    g.strokeStyle = 'rgba(60,70,90,0.55)';
    g.lineWidth = 1;
    g.strokeRect(0.5, 0.5, c.width - 1, c.height - 1);
    g.restore();
  }
  if (shadow) {
    const pad = 24;
    const o = document.createElement('canvas');
    o.width = c.width + pad * 2;
    o.height = c.height + pad * 2;
    const g = o.getContext('2d');
    g.shadowColor = 'rgba(0,0,0,0.35)';
    g.shadowBlur = 14;
    g.shadowOffsetY = 4;
    g.drawImage(c, pad, pad);
    c = o;
  }
  return c;
}

// For sharing an editable copy: burns the black boxes, blur and crop into the picture so they cannot be undone by whoever opens it.
// Marks (annotations, the click marker) stay editable: their positions are re-mapped onto the cropped picture.
export async function flattenStep(step, blob) {
  const redactions = step.redactions || [], crop = step.crop;
  if (!blob || (!redactions.length && !crop)) return null;
  const bmp = await createImageBitmap(blob);
  const W = bmp.width, H = bmp.height;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  bmp.close();
  for (const q of redactions) {
    const x = Math.round(q.x * W), y = Math.round(q.y * H), w = Math.max(1, Math.round(q.w * W)), h = Math.max(1, Math.round(q.h * H));
    if (q.mode === 'blur') pixelate(g, x, y, w, h, W, q.strength); else { g.fillStyle = '#000'; g.fillRect(x, y, w, h); }
  }
  let out = c;
  const patch = { redactions: [] };
  if (crop && crop.w > 0 && crop.h > 0) {
    const cx = Math.round(crop.x * W), cy = Math.round(crop.y * H), cw = Math.max(1, Math.round(crop.w * W)), ch = Math.max(1, Math.round(crop.h * H));
    out = document.createElement('canvas');
    out.width = cw; out.height = ch;
    out.getContext('2d').drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
    const fx = cx / W, fy = cy / H, fw = cw / W, fh = ch / H; // the kept area as fractions of the original
    const mx = (v) => (v - fx) / fw, my = (v) => (v - fy) / fh;
    patch.crop = null;
    patch.annotations = (step.annotations || []).map((a) => {
      const n = { ...a };
      for (const k of ['x', 'ix']) if (typeof n[k] === 'number') n[k] = mx(n[k]);
      for (const k of ['y', 'iy']) if (typeof n[k] === 'number') n[k] = my(n[k]);
      if (typeof n.x2 === 'number') n.x2 = mx(a.x2);
      if (typeof n.y2 === 'number') n.y2 = my(a.y2);
      if (typeof n.w === 'number') n.w = a.w / fw;
      if (typeof n.h === 'number') n.h = a.h / fh;
      if (Array.isArray(n.pts)) n.pts = n.pts.map((p) => [mx(p[0]), my(p[1])]);
      return n;
    });
    const vw = step.vw || W, vh = step.vh || H;
    if (step.point) patch.point = { x: step.point.x - fx * vw, y: step.point.y - fy * vh };
    if (step.rect) patch.rect = { x: step.rect.x - fx * vw, y: step.rect.y - fy * vh, w: step.rect.w, h: step.rect.h };
    patch.vw = fw * vw; patch.vh = fh * vh;
  }
  patch.image = await new Promise((res) => out.toBlob(res, 'image/png'));
  return patch;
}
