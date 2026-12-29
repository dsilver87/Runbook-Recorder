// Video export: turns a guide into a slideshow video (screenshots, step captions, narration) using the
// browser's own encoder (MediaRecorder). It runs in real time, so a 3 minute video takes about 3 minutes.
const BG = '#14171c', CYAN = '#00e5ff', INK = '#ffffff', MUTED = '#aab2c0';

export function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  return ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

const plain = (t) => String(t || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/~~/g, '').replace(/[*_`#>]+/g, '').replace(/^\s*[-+]\s+/gm, '').replace(/\s+/g, ' ').trim();

function wrapLines(g, text, maxW, maxLines) {
  const words = String(text).split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (g.measureText(t).width <= maxW) { cur = t; continue; }
    if (cur) lines.push(cur);
    cur = w;
    if (lines.length === maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length + 1) lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…';
  return lines;
}

function frameCanvas(W, H) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = BG; g.fillRect(0, 0, W, H);
  return { c, g };
}

export function introFrame(W, H, title, subtitle, look) {
  const acc = (look && look.accent) || CYAN;
  const { c, g } = frameCanvas(W, H);
  const gr = g.createLinearGradient(0, 0, W, H);
  gr.addColorStop(0, '#2b2f36'); gr.addColorStop(1, '#14171c');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic';
  g.fillStyle = INK; g.font = `700 ${Math.round(H * 0.075)}px system-ui, Helvetica, Arial, sans-serif`;
  const tl = wrapLines(g, title, W * 0.8, 3);
  let y = H * 0.43 - (tl.length - 1) * H * 0.09;
  g.fillStyle = acc; g.fillRect(W * 0.1, y - H * 0.075 - H * 0.04, W * 0.8 * 0.4, 6);
  if (look && look.logoImg && look.logoImg.naturalWidth) {
    const li = look.logoImg, k = Math.min(W * 0.22 / li.naturalWidth, H * 0.12 / li.naturalHeight);
    g.fillStyle = '#fff'; const lw = li.naturalWidth * k, lh = li.naturalHeight * k, px = H * 0.015;
    g.fillRect(W * 0.1 - px, H * 0.08 - px, lw + 2 * px, lh + 2 * px); g.drawImage(li, W * 0.1, H * 0.08, lw, lh);
  }
  g.fillStyle = INK;
  tl.forEach((l, i) => g.fillText(l, W * 0.1, y + i * H * 0.09));
  if (subtitle) {
    g.fillStyle = MUTED; g.font = `${Math.round(H * 0.035)}px system-ui, Helvetica, Arial, sans-serif`;
    wrapLines(g, subtitle, W * 0.8, 3).forEach((l, i) => g.fillText(l, W * 0.1, H * 0.43 + H * 0.1 + i * H * 0.05));
  }
  return c;
}


// One layout for the strip under a screenshot and for the own-slide count: each line of the note keeps its break
const FONT = 'system-ui, Helvetica, Arial, sans-serif';
function noteLayout(g, W, H, pad, co, maxLines, oneLine) {
  const coBase = Math.round(H * 0.075), cf = Math.round(coBase * 0.4), lineH = Math.round(cf * 1.4);
  g.font = `700 ${cf}px ${FONT}`;
  const coLw = g.measureText(co.label.toUpperCase()).width;
  g.font = `${cf}px ${FONT}`;
  const textW = W - (pad + 8) - coLw - pad * 2 - 14;
  const src = String(co.text || '').split(/\r?\n/).map(plain).filter(Boolean);
  const lines = [];
  let cut = false;
  if (oneLine) {
    let l = wrapLines(g, src[0] || '', textW, 1)[0] || '';
    if (src.length > 1 && !l.endsWith('…')) { while (l && g.measureText(l + ' …').width > textW) l = l.replace(/\s*\S*$/, ''); l += ' …'; }
    lines.push(l);
  } else {
    for (const t of (src.length ? src : [''])) {
      const room = maxLines - lines.length;
      if (room <= 0) { cut = true; break; }
      const w = wrapLines(g, t, textW, Math.min(2, room));
      lines.push(...(w.length ? w : ['']));
    }
    if (cut && lines.length) { const i = lines.length - 1; if (!lines[i].endsWith('…')) lines[i] = lines[i].replace(/\s*\S*$/, '') + '…'; }
  }
  return { lines, cf, lineH, coBase, coLw, coH: Math.max(coBase, lines.length * lineH + Math.round(cf * 0.9)) };
}

// How many lines a callout needs in the strip (measured at 1280x720; the layout scales with the height)
let measureCtx = null;
export function noteLineCount(co) {
  if (!co || !String(co.text || '').trim()) return 0;
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return noteLayout(measureCtx, 1280, 720, 22, co, 99, false).lines.length;
}
export const STRIP_LINES = 5, OWN_SLIDE_FROM = 3, OWN_SLIDE_LINES = 11;
export const needsNoteSlide = (slide) => !!slide.callout && noteLineCount(slide.callout) >= OWN_SLIDE_FROM;
// Reading time for a callout slide: base seconds + per word, kept between a minimum and a cap
const NOTE_SPEEDS = { fast: [1.5, 0.18, 2.5, 7], normal: [2, 0.25, 3, 10], slow: [3, 0.33, 4, 14] };
export function noteDur(co, speed) {
  const [base, per, min, max] = NOTE_SPEEDS[speed] || NOTE_SPEEDS.normal;
  const words = String(co.text || '').split(/\s+/).filter(Boolean).length;
  return Math.min(max, Math.max(min, base + words * per));
}

// The callout on a slide of its own, shown before its step
export function noteFrame(W, H, slide) {
  const { c, g } = frameCanvas(W, H);
  const co = slide.callout;
  const gr = g.createLinearGradient(0, 0, W, H);
  gr.addColorStop(0, '#2b2f36'); gr.addColorStop(1, '#14171c');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const x0 = Math.round(W * 0.08), cw = W - x0 * 2, bar = Math.round(H * 0.012), px = Math.round(H * 0.05);
  const fs = Math.round(H * 0.052), lh = Math.round(fs * 1.45), lf = Math.round(H * 0.036);
  g.font = `${fs}px ${FONT}`;
  const src = String(co.text || '').split(/\r?\n/).map(plain).filter(Boolean);
  const lines = [];
  let cut = false;
  for (const t of (src.length ? src : [''])) {
    const room = OWN_SLIDE_LINES - lines.length;
    if (room <= 0) { cut = true; break; }
    const w = wrapLines(g, t, cw - bar - px * 2, Math.min(4, room));
    lines.push(...(w.length ? w : ['']));
  }
  if (cut && lines.length) { const i = lines.length - 1; if (!lines[i].endsWith('…')) lines[i] = lines[i].replace(/\s*\S*$/, '') + '…'; }
  const ch = Math.round(px * 2 + lf * 1.9 + lines.length * lh);
  const y0 = Math.round((H - ch) / 2) + Math.round(H * 0.02);
  g.textBaseline = 'alphabetic';
  g.fillStyle = MUTED; g.font = `${Math.round(H * 0.033)}px ${FONT}`;
  g.fillText(`Step ${slide.n}${slide.title ? ': ' + (wrapLines(g, plain(slide.title), cw, 1)[0] || '') : ''}`, x0, y0 - Math.round(H * 0.035));
  g.fillStyle = co.bg; g.fillRect(x0, y0, cw, ch);
  g.fillStyle = co.color; g.fillRect(x0, y0, bar, ch);
  g.font = `700 ${lf}px ${FONT}`; g.fillStyle = co.color;
  g.fillText(co.label.toUpperCase(), x0 + bar + px, y0 + px + lf);
  g.font = `${fs}px ${FONT}`; g.fillStyle = '#1d2433';
  lines.forEach((l, i) => g.fillText(l, x0 + bar + px, y0 + px + lf * 1.9 + fs + i * lh - Math.round(fs * 0.15)));
  return c;
}

export async function stepFrame(W, H, slide, mode) {
  const { c, g } = frameCanvas(W, H);
  const barH = mode === 'none' ? 0 : Math.round(H * (mode === 'full' ? 0.2 : 0.12));
  const pad = Math.round(H * 0.03);
  const co = slide.callout || null;
  // The note keeps its line breaks: up to 5 lines, or just its first line when it has a slide of its own
  const NL = co ? noteLayout(g, W, H, pad, co, STRIP_LINES, !!slide.noteOwn) : null;
  const coLines = NL ? NL.lines : [], cf = NL ? NL.cf : 0, lineH = NL ? NL.lineH : 0, coLw = NL ? NL.coLw : 0, coH = NL ? NL.coH : 0;
  const img = await slide.getCanvas();
  if (img) {
    const boxW = W - pad * 2, boxH = H - barH - coH - pad * 2;
    const k = Math.min(boxW / img.width, boxH / img.height);
    const w = Math.round(img.width * k), h = Math.round(img.height * k);
    const x = Math.round((W - w) / 2), y = pad + Math.round((boxH - h) / 2);
    g.imageSmoothingQuality = 'high';
    g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 24; g.shadowOffsetY = 6;
    g.fillStyle = '#fff'; g.fillRect(x, y, w, h);
    g.shadowColor = 'transparent';
    g.drawImage(img, x, y, w, h);
  }
  if (co) {
    const y0 = H - barH - coH;
    g.fillStyle = co.bg; g.fillRect(0, y0, W, coH);
    g.fillStyle = co.color; g.fillRect(0, y0, Math.round(H * 0.008) + 3, coH);
    const f = cf;
    g.font = `700 ${f}px system-ui, Helvetica, Arial, sans-serif`;
    g.textBaseline = 'middle';
    const label = co.label.toUpperCase();
    const lx = pad + 8, top = y0 + Math.round((coH - coLines.length * lineH) / 2) + Math.round(lineH / 2);
    g.fillStyle = co.color; g.fillText(label, lx, top);
    g.fillStyle = '#1d2433'; g.font = `${f}px system-ui, Helvetica, Arial, sans-serif`;
    coLines.forEach((l, i) => g.fillText(l, lx + coLw + 14, top + i * lineH));
    g.textBaseline = 'alphabetic';
  }
  if (barH) {
    g.fillStyle = 'rgba(10,12,16,.92)';
    g.fillRect(0, H - barH, W, barH);
    g.fillStyle = CYAN; g.fillRect(0, H - barH, W, 3);
    const r = Math.round(barH * 0.28), cx = pad + r + 6, cy = H - barH / 2;
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#0b0d10'; g.font = `700 ${Math.round(r * 1.1)}px system-ui, Helvetica, Arial, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(slide.n), cx, cy + 1);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    const tx = cx + r + pad, maxW = W - tx - pad;
    const fs = Math.round(barH * (mode === 'full' ? 0.24 : 0.36));
    g.fillStyle = INK; g.font = `700 ${fs}px system-ui, Helvetica, Arial, sans-serif`;
    const title = plain(slide.title) || `Step ${slide.n}`;
    if (mode === 'full') {
      g.fillText(wrapLines(g, title, maxW, 1)[0] || '', tx, H - barH + Math.round(barH * 0.36));
      g.fillStyle = '#d4d9e2'; g.font = `${Math.round(fs * 0.8)}px system-ui, Helvetica, Arial, sans-serif`;
      wrapLines(g, plain(slide.text), maxW, 2).forEach((l, i) => g.fillText(l, tx, H - barH + Math.round(barH * 0.62) + i * Math.round(fs * 0.95)));
    } else {
      g.textBaseline = 'middle';
      g.fillText(wrapLines(g, title, maxW, 1)[0] || '', tx, cy);
    }
  }
  return c;
}

/**
 * cfg: { title, subtitle, slides: [{ n, title, text, audio: Blob|null, getCanvas(): Promise<canvas> }],
 *        width, height, secondsPerStep, captions: 'title'|'full'|'none', intro, withAudio, onProgress(frac, label), signal }
 * Resolves { blob, ext, seconds } or rejects with an Error (message 'cancelled' if aborted).
 */
export async function exportVideo(cfg) {
  const mime = pickVideoMime();
  if (!mime) throw new Error('This browser cannot record video.');
  const W = cfg.width || 1280, H = cfg.height || 720;
  const per = Math.max(1, Number(cfg.secondsPerStep) || 4);
  const mode = cfg.captions || 'title';
  const actx = new AudioContext();
  const dest = actx.createMediaStreamDestination();

  // timeline
  const items = [];
  if (cfg.intro) items.push({ kind: 'intro', dur: 2.5 });
  for (const s of cfg.slides) {
    let buffer = null;
    if (cfg.withAudio && s.audio) {
      try { buffer = await actx.decodeAudioData(await s.audio.arrayBuffer()); } catch { buffer = null; }
    }
    const own = cfg.noteSlides && needsNoteSlide(s);
    if (own) items.push({ kind: 'note', slide: s, dur: noteDur(s.callout, cfg.noteSpeed) });
    items.push({ kind: 'step', slide: own ? { ...s, noteOwn: true } : s, buffer, dur: buffer ? Math.max(2, buffer.duration + 0.6) : per });
  }
  let t = 0;
  for (const it of items) { it.start = t; t += it.dur; it.end = t; }
  const total = t;
  const hasAudio = items.some((i) => i.buffer);

  const cache = new Map(); // index -> Promise<canvas>
  const frame = (i) => {
    if (i < 0 || i >= items.length) return null;
    if (!cache.has(i)) {
      const it = items[i];
      cache.set(i, it.kind === 'intro' ? Promise.resolve(introFrame(W, H, cfg.title, cfg.subtitle, cfg.look)) : it.kind === 'note' ? Promise.resolve(noteFrame(W, H, it.slide)) : stepFrame(W, H, it.slide, mode));
    }
    return cache.get(i);
  };

  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const g = out.getContext('2d');
  g.fillStyle = BG; g.fillRect(0, 0, W, H);
  const tracks = [...out.captureStream(30).getVideoTracks(), ...(hasAudio ? dest.stream.getAudioTracks() : [])];
  const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: W >= 1900 ? 6e6 : 3.5e6 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

  let cur = 0, timer = null, finished = false;
  const done = new Promise((resolve, reject) => {
    const cleanup = () => { clearInterval(timer); actx.close().catch(() => {}); tracks.forEach((tr) => tr.stop()); };
    const fail = (err) => { if (finished) return; finished = true; cleanup(); try { rec.state !== 'inactive' && rec.stop(); } catch { /* ignore */ } reject(err); };
    if (cfg.signal) cfg.signal.addEventListener('abort', () => fail(new Error('cancelled')));
    rec.onerror = (e) => fail(new Error((e.error && e.error.message) || 'recording error'));
    rec.onstop = () => {
      if (finished) return;
      finished = true; cleanup();
      resolve({ blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm', seconds: total });
    };
    (async () => {
      try {
        await frame(0);
        if (items.length > 1) await frame(1);
        await actx.resume();
        const base = actx.currentTime + 0.4;
        for (const it of items) {
          if (!it.buffer) continue;
          const src = actx.createBufferSource();
          src.buffer = it.buffer;
          src.connect(dest);
          src.start(base + it.start + 0.15);
        }
        const first = await frame(0);
        g.drawImage(first, 0, 0);
        rec.start(1000);
        const FADE = 0.3;
        timer = setInterval(async () => {
          if (finished) return;
          const now = actx.currentTime - base;
          if (now >= total + 0.2) { clearInterval(timer); setTimeout(() => { try { rec.stop(); } catch { /* ignore */ } }, 250); return; }
          const tt = Math.max(0, now);
          while (cur < items.length - 1 && tt >= items[cur].end) { cache.delete(cur - 1); cur++; frame(cur + 1); }
          const curP = frame(cur);
          const curF = await Promise.race([curP, Promise.resolve(null)]);
          if (curF) {
            g.globalAlpha = 1;
            g.drawImage(curF, 0, 0);
            const nextP = frame(cur + 1);
            const until = items[cur].end - tt;
            if (nextP && until < FADE) {
              const nf = await Promise.race([nextP, Promise.resolve(null)]);
              if (nf) { g.globalAlpha = 1 - until / FADE; g.drawImage(nf, 0, 0); g.globalAlpha = 1; }
            }
          }
          if (cfg.onProgress) cfg.onProgress(Math.min(1, tt / total), items[cur].kind === 'intro' ? 'Title' : items[cur].kind === 'note' ? `Note for step ${items[cur].slide.n}` : `Step ${items[cur].slide.n}`);
        }, 33);
      } catch (e) { fail(e); }
    })();
  });
  return done;
}

// ---------- Animated GIF (silent): our own small encoder, nothing is uploaded ----------
// Median-cut palette per frame (so every screenshot keeps its own colours) + LZW, written as GIF89a.
function medianCut(img, maxColors) {
  const d = img.data, hist = new Uint32Array(32768);
  for (let i = 0; i < d.length; i += 4) hist[((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)]++;
  const cols = [];
  for (let k = 0; k < 32768; k++) if (hist[k]) cols.push({ k, r: k >> 10, g: (k >> 5) & 31, b: k & 31, n: hist[k] });
  let boxes = [cols];
  while (boxes.length < maxColors) {
    let bi = -1, best = 1;
    boxes.forEach((b, i) => { if (b.length > best) { best = b.length; bi = i; } });
    if (bi < 0) break;
    const b = boxes[bi];
    const rng = (ch) => { let lo = 31, hi = 0; for (const c of b) { if (c[ch] < lo) lo = c[ch]; if (c[ch] > hi) hi = c[ch]; } return hi - lo; };
    const rr = rng('r'), rg = rng('g'), rb = rng('b');
    const ch = rr >= rg && rr >= rb ? 'r' : rg >= rb ? 'g' : 'b';
    b.sort((x, y) => x[ch] - y[ch]);
    let tot = 0; for (const c of b) tot += c.n;
    let acc = 0, cut = 1;
    for (let i = 0; i < b.length - 1; i++) { acc += b[i].n; cut = i + 1; if (acc >= tot / 2) break; }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  const pal = new Uint8Array(256 * 3);
  boxes.forEach((b, i) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const c of b) { r += c.r * c.n; g += c.g * c.n; bl += c.b * c.n; n += c.n; }
    const q = (v) => { const x = Math.round(v / n); return (x << 3) | (x >> 2); };
    pal[i * 3] = q(r); pal[i * 3 + 1] = q(g); pal[i * 3 + 2] = q(bl);
  });
  return { pal, count: boxes.length };
}
function indexFrame(img, pal, count) {
  const d = img.data, out = new Uint8Array(img.width * img.height), lut = new Int16Array(32768).fill(-1);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    let v = lut[k];
    if (v < 0) {
      const r = (d[i] >> 3 << 3) | 4, g = (d[i + 1] >> 3 << 3) | 4, b = (d[i + 2] >> 3 << 3) | 4;
      let bd = 1e9; v = 0;
      for (let j = 0; j < count; j++) {
        const dr = pal[j * 3] - r, dg = pal[j * 3 + 1] - g, db = pal[j * 3 + 2] - b, dd = dr * dr + dg * dg + db * db;
        if (dd < bd) { bd = dd; v = j; }
      }
      lut[k] = v;
    }
    out[p] = v;
  }
  return out;
}
function lzwEncode(idx) {
  const out = [], CLEAR = 256, EOI = 257;
  let cur = 0, shift = 0, size = 9, next = 258, table = new Map();
  let block = [];
  const putByte = (b) => { block.push(b); if (block.length === 255) { out.push(255, ...block); block = []; } };
  const emit = (code) => { cur |= code << shift; shift += size; while (shift >= 8) { putByte(cur & 255); cur >>= 8; shift -= 8; } };
  emit(CLEAR);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i], key = (prefix << 8) | k, hit = table.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) { emit(CLEAR); table = new Map(); next = 258; size = 9; }
    else { if (next >= (1 << size)) size++; table.set(key, next++); }
    prefix = k;
  }
  emit(prefix);
  if (next < 4096 && next >= (1 << size)) size++;
  emit(EOI);
  if (shift > 0) putByte(cur & 255);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
  return new Uint8Array(out);
}

/** cfg: as exportVideo, plus width (height follows 16:9). Resolves { blob, ext: 'gif', seconds }. */
export async function exportGif(cfg) {
  const W = Math.max(320, Math.round(cfg.width || 800)), H = Math.round(W * 9 / 16);
  const per = Math.max(1, Number(cfg.secondsPerStep) || 4);
  const mode = cfg.captions || 'title';
  const items = [];
  if (cfg.intro) items.push({ kind: 'intro', dur: 2.5 });
  for (const s of cfg.slides) {
    const own = cfg.noteSlides && needsNoteSlide(s);
    if (own) items.push({ kind: 'note', slide: s, dur: noteDur(s.callout, cfg.noteSpeed) });
    items.push({ kind: 'step', slide: own ? { ...s, noteOwn: true } : s, dur: per });
  }
  const parts = [];
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  parts.push(new Uint8Array([71, 73, 70, 56, 57, 97, ...u16(W), ...u16(H), 0x70, 0, 0]));
  parts.push(new Uint8Array([0x21, 0xFF, 11, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, 0, 0, 0])); // loop forever
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    if (cfg.signal && cfg.signal.aborted) throw new Error('cancelled');
    if (cfg.onProgress) cfg.onProgress(i / items.length, `frame ${i + 1} of ${items.length}`);
    await new Promise((r) => setTimeout(r, 0)); // let the page breathe and the progress bar move
    const it = items[i];
    const f = it.kind === 'intro' ? introFrame(W, H, cfg.title, cfg.subtitle, cfg.look) : it.kind === 'note' ? noteFrame(W, H, it.slide) : await stepFrame(W, H, it.slide, mode);
    g.fillStyle = BG; g.fillRect(0, 0, W, H); g.drawImage(f, 0, 0, W, H);
    const img = g.getImageData(0, 0, W, H);
    const { pal, count } = medianCut(img, 256);
    const idx = indexFrame(img, pal, count);
    const delay = Math.min(65535, Math.round(it.dur * 100));
    parts.push(new Uint8Array([0x21, 0xF9, 4, 0x00, ...u16(delay), 0, 0]));
    parts.push(new Uint8Array([0x2C, 0, 0, 0, 0, ...u16(W), ...u16(H), 0x87]));
    parts.push(pal);
    parts.push(new Uint8Array([8]));
    parts.push(lzwEncode(idx));
    total += it.dur;
  }
  parts.push(new Uint8Array([0x3B]));
  if (cfg.onProgress) cfg.onProgress(1, 'done');
  return { blob: new Blob(parts, { type: 'image/gif' }), ext: 'gif', seconds: total };
}
