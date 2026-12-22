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

export function introFrame(W, H, title, subtitle) {
  const { c, g } = frameCanvas(W, H);
  const gr = g.createLinearGradient(0, 0, W, H);
  gr.addColorStop(0, '#2b2f36'); gr.addColorStop(1, '#14171c');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic';
  g.fillStyle = INK; g.font = `700 ${Math.round(H * 0.075)}px system-ui, Helvetica, Arial, sans-serif`;
  const tl = wrapLines(g, title, W * 0.8, 3);
  let y = H * 0.43 - (tl.length - 1) * H * 0.09;
  g.fillStyle = CYAN; g.fillRect(W * 0.1, y - H * 0.075 - H * 0.04, W * 0.06, 6);
  g.fillStyle = INK;
  tl.forEach((l, i) => g.fillText(l, W * 0.1, y + i * H * 0.09));
  if (subtitle) {
    g.fillStyle = MUTED; g.font = `${Math.round(H * 0.035)}px system-ui, Helvetica, Arial, sans-serif`;
    wrapLines(g, subtitle, W * 0.8, 3).forEach((l, i) => g.fillText(l, W * 0.1, H * 0.43 + H * 0.1 + i * H * 0.05));
  }
  return c;
}

export async function stepFrame(W, H, slide, mode) {
  const { c, g } = frameCanvas(W, H);
  const barH = mode === 'none' ? 0 : Math.round(H * (mode === 'full' ? 0.2 : 0.12));
  const pad = Math.round(H * 0.03);
  const co = slide.callout || null;
  const coH = co ? Math.round(H * 0.075) : 0;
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
    const f = Math.round(coH * 0.4);
    g.font = `700 ${f}px system-ui, Helvetica, Arial, sans-serif`;
    g.textBaseline = 'middle';
    const label = co.label.toUpperCase();
    const lx = pad + 8;
    g.fillStyle = co.color; g.fillText(label, lx, y0 + coH / 2);
    const lw = g.measureText(label).width;
    g.fillStyle = '#1d2433'; g.font = `${f}px system-ui, Helvetica, Arial, sans-serif`;
    g.fillText(wrapLines(g, plain(co.text), W - lx - lw - pad * 2 - 14, 1)[0] || '', lx + lw + 14, y0 + coH / 2);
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
    items.push({ kind: 'step', slide: s, buffer, dur: buffer ? Math.max(2, buffer.duration + 0.6) : per });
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
      cache.set(i, it.kind === 'intro' ? Promise.resolve(introFrame(W, H, cfg.title, cfg.subtitle)) : stepFrame(W, H, it.slide, mode));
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
          if (cfg.onProgress) cfg.onProgress(Math.min(1, tt / total), items[cur].kind === 'intro' ? 'Title' : `Step ${items[cur].slide.n}`);
        }, 33);
      } catch (e) { fail(e); }
    })();
  });
  return done;
}
