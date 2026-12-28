// Finds the control under a click in a plain screenshot, so the highlight box can match a recorded step.
// Works on pixels only (local, no AI): the background colour around the click is flood-filled and the filled
// area's bounding box is the control. Returns null when nothing believable is found (text with no background,
// low-contrast edges, a click on a big photo), and the caller then uses a default box.
//
// px: RGBA pixels (ImageData.data), w/h: size in pixels, cx/cy: the click in the same pixels.
// Result is { x, y, w, h } in the same pixels.

const dist = (px, i, r, g, b) => Math.abs(px[i] - r) + Math.abs(px[i + 1] - g) + Math.abs(px[i + 2] - b);

// The most common colours in a small square around the click, most common first (the control's own background, even if the click
// landed on its text; the second candidate covers white text on a coloured button).
function backgroundsAt(px, w, h, cx, cy, rad) {
  const counts = new Map();
  for (let y = Math.max(0, cy - rad); y <= Math.min(h - 1, cy + rad); y++) {
    for (let x = Math.max(0, cx - rad); x <= Math.min(w - 1, cx + rad); x++) {
      const i = (y * w + x) * 4;
      const key = ((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3);
      const c = counts.get(key);
      if (c) c.n++; else counts.set(key, { n: 1, i });
    }
  }
  const list = [...counts.values()].sort((p, q) => q.n - p.n);
  const out = [];
  for (const c of list) {
    const col = [px[c.i], px[c.i + 1], px[c.i + 2]];
    if (out.some((o) => Math.abs(o[0] - col[0]) + Math.abs(o[1] - col[1]) + Math.abs(o[2] - col[2]) <= 48)) continue;
    out.push(col);
    if (out.length === 3) break;
  }
  return out;
}

function fillFrom(px, w, h, win, seedX, seedY, bg, tol) {
  const { x0, y0, x1, y1 } = win;
  const ww = x1 - x0 + 1, wh = y1 - y0 + 1;
  const seen = new Uint8Array(ww * wh);
  const stack = new Int32Array(ww * wh);
  let sp = 0, count = 0, minX = seedX, maxX = seedX, minY = seedY, maxY = seedY, leaked = false;
  const push = (x, y) => {
    const k = (y - y0) * ww + (x - x0);
    if (seen[k]) return;
    seen[k] = 1;
    if (dist(px, (y * w + x) * 4, bg[0], bg[1], bg[2]) > tol) return;
    stack[sp++] = k;
  };
  push(seedX, seedY);
  while (sp) {
    const k = stack[--sp];
    const x = x0 + (k % ww), y = y0 + ((k / ww) | 0);
    count++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (x === x0 || x === x1 || y === y0 || y === y1) { leaked = true; break; }
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  return { count, minX, maxX, minY, maxY, leaked };
}

export function snapBox(px, w, h, cx, cy) {
  cx = Math.round(cx); cy = Math.round(cy);
  if (!(w > 20 && h > 20) || cx < 0 || cy < 0 || cx >= w || cy >= h) return null;
  const rad = Math.max(6, Math.round(Math.min(w, h) * 0.012));
  const wx = Math.max(24, Math.round(w * 0.35)), wy = Math.max(16, Math.round(h * 0.22));
  const win = { x0: Math.max(0, cx - wx), y0: Math.max(0, cy - wy), x1: Math.min(w - 1, cx + wx), y1: Math.min(h - 1, cy + wy) };
  for (const bg of backgroundsAt(px, w, h, cx, cy, rad)) {
    // Nearest pixel that really is that colour (the click may sit on the label)
    let seedX = -1, seedY = -1;
    search: for (let r = 0; r <= rad * 2; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          if (dist(px, (y * w + x) * 4, bg[0], bg[1], bg[2]) <= 24) { seedX = x; seedY = y; break search; }
        }
      }
    }
    if (seedX < 0) continue;
    for (const tol of [24, 60]) {
      const f = fillFrom(px, w, h, win, seedX, seedY, bg, tol);
      if (f.leaked) continue;
      const bw = f.maxX - f.minX + 1, bh = f.maxY - f.minY + 1;
      if (bw < 8 || bh < 8 || bw > w * 0.6 || bh > h * 0.3) continue;
      if (f.count < 0.45 * bw * bh) continue; // a letter or icon, not a control
      const x = Math.max(0, f.minX - 1), y = Math.max(0, f.minY - 1);
      return { x, y, w: Math.min(w - x, bw + 2), h: Math.min(h - y, bh + 2) };
    }
  }
  return null;
}

// The box used when the control can't be found: about the size of a normal button, centred on the click.
export function defaultBox(w, h, cx, cy) {
  const bw = Math.min(w, Math.max(60, Math.round(w * 0.07)));
  const bh = Math.min(h, Math.max(28, Math.round(h * 0.04)));
  const x = Math.min(Math.max(0, Math.round(cx - bw / 2)), w - bw);
  const y = Math.min(Math.max(0, Math.round(cy - bh / 2)), h - bh);
  return { x, y, w: bw, h: bh };
}
