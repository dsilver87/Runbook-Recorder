// Narration window: records the microphone for the whole recording, optionally transcribes it, and on stop
// cuts the audio into one clip per step (by when each step was captured).
import * as db from './db.js';

const $ = (s) => document.querySelector(s);
const sid = Number(new URLSearchParams(location.search).get('s'));
const prevWin = Number(new URLSearchParams(location.search).get('prev')) || 0;
const since = Number(new URLSearchParams(location.search).get('since')) || 0; // set when recording into an existing guide
const OUT_RATE = 22050;

let recorder = null, stream = null, chunks = [], t0 = 0;
let stopping = false;
let opts = { transcribe: false, lead: 2 };
const segs = []; // { t: epoch ms when the phrase began, text }
let sr = null, srWanted = false, srGen = 0;

const say = (text, err) => { $('#msg').textContent = text; $('#msg').className = err ? 'err' : ''; };

function wavBlob(samples, rate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

// Drops leading and trailing silence (keeping a little padding). Returns null if the clip is silent.
function trim(samples, rate) {
  const frame = Math.round(rate * 0.02);
  const loud = [];
  for (let i = 0; i + frame <= samples.length; i += frame) {
    let e = 0;
    for (let j = i; j < i + frame; j++) e += samples[j] * samples[j];
    loud.push(Math.sqrt(e / frame) > 0.012);
  }
  const a = loud.indexOf(true);
  if (a < 0) return null;
  const b = loud.lastIndexOf(true);
  const pad = Math.round(rate * 0.25);
  const from = Math.max(0, a * frame - pad), to = Math.min(samples.length, (b + 1) * frame + pad);
  return samples.subarray(from, to);
}

async function sliceAndSave(blob, steps) {
  const ac = new AudioContext({ sampleRate: OUT_RATE });
  const buf = await ac.decodeAudioData(await blob.arrayBuffer());
  await ac.close();
  const rate = buf.sampleRate;
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  const sorted = [...steps].sort((a, b) => a.created - b.created || a.order - b.order);
  const lead = Math.max(0, Number(opts.lead) || 0) * 1000;
  let prev = 0;
  const starts = sorted.map((s, i) => {
    prev = i === 0 ? 0 : Math.max(prev, (s.created - lead - t0) / 1000);
    return prev;
  });
  const total = buf.length / rate;
  for (let i = 0; i < sorted.length; i++) {
    const from = starts[i], to = i + 1 < sorted.length ? starts[i + 1] : total;
    const a = Math.min(buf.length, Math.round(from * rate)), b = Math.min(buf.length, Math.round(Math.max(from, to) * rate));
    const clip = b > a ? trim(mono.subarray(a, b), rate) : null;
    const text = segs.filter((g) => {
      const rel = (g.t - t0) / 1000;
      return rel >= from && (i + 1 >= sorted.length || rel < to);
    }).map((g) => g.text).join(' ').replace(/\s+/g, ' ').trim();
    const fields = { narration: text };
    if (clip && clip.length > rate * 0.3) { fields.audio = wavBlob(clip, rate); fields.audioMs = Math.round((clip.length / rate) * 1000); }
    else { fields.audio = null; fields.audioMs = 0; }
    await db.patchStep(sorted[i].id, fields);
  }
}

async function finish() {
  if (stopping) return;
  stopping = true;
  $('#stop').disabled = true;
  $('#dot').classList.remove('live');
  srWanted = false;
  if (sr) { try { sr.stop(); } catch { /* already stopped */ } }
  say('Saving narration…');
  try {
    if (recorder && recorder.state !== 'inactive') await new Promise((r) => { recorder.onstop = r; recorder.stop(); });
    if (stream) stream.getTracks().forEach((t) => t.stop());
    const steps = (await db.listSteps(sid)).filter((x) => !since || x.created >= since);
    if (steps.length && chunks.length) await sliceAndSave(new Blob(chunks, { type: recorder.mimeType }), steps);
    await chrome.storage.local.set({ tick: Date.now() });
  } catch (e) {
    say(`Could not save narration: ${e.message}`, true);
    return;
  }
  window.close();
}

function startTranscript() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  $('#live').hidden = false;
  const seen = new Map();
  const run = async () => {
    const dict = (await db.getMeta('dict')) || {};
    sr = new SR();
    const gen = ++srGen;
    sr.lang = dict.lang || 'en-AU';
    sr.continuous = true;
    sr.interimResults = true;
    sr.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const key = `${gen}:${i}`;
        if (!seen.has(key)) seen.set(key, Date.now());
        if (r.isFinal) { segs.push({ t: seen.get(key), text: r[0].transcript.trim() }); seen.delete(key); }
        else interim += r[0].transcript;
      }
      $('#txt').textContent = segs.slice(-4).map((g) => g.text).join(' ') + (interim ? ' ' + interim : '');
      $('#txt').scrollTop = 1e6;
    };
    sr.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'network') { srWanted = false; say('Live transcript stopped (' + e.error + '). Audio is still being recorded.', true); } };
    sr.onend = () => { if (srWanted) { try { run(); } catch { /* ignore */ } } };
    sr.start();
  };
  srWanted = true;
  run();
}

async function init() {
  const { narr } = await chrome.storage.local.get('narr');
  opts = { ...opts, ...(narr || {}) };
  const sess = (await db.listSessions()).find((s) => s.id === sid);
  $('#guide').textContent = sess ? sess.name : '';
  // The window opens in the background so it doesn't steal focus, but a permission prompt inside it would go unseen.
  let perm = 'granted';
  try { perm = (await navigator.permissions.query({ name: 'microphone' })).state; } catch (e) { /* not supported: just try */ }
  const front = async () => { try { const w = await chrome.windows.getCurrent(); await chrome.windows.update(w.id, { focused: true, drawAttention: true }); } catch (e) { /* ignore */ } };
  const back = async () => { if (prevWin) { try { await chrome.windows.update(prevWin, { focused: true }); } catch (e) { /* window closed */ } } };
  if (perm === 'prompt') { say('Click Allow when your browser asks to use the microphone.'); await front(); }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (perm === 'prompt') await back();
  } catch (e) {
    await front();
    const blocked = e.name === 'NotAllowedError' || perm === 'denied';
    say(blocked
      ? 'Microphone access is blocked for this extension, so nothing is being recorded. Open your browser\'s microphone site settings (edge://settings/content/microphone in Edge, chrome://settings/content/microphone in Chrome), remove this extension from the Block list (or set it to Allow), then start a new recording.'
      : `Microphone not available, so nothing is being recorded: ${e.message}`, true);
    $('#stop').textContent = 'Close';
    $('#stop').onclick = () => window.close();
    return;
  }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onstart = () => { t0 = Date.now(); };
  recorder.start(2000);
  $('#dot').classList.add('live');
  say('Recording your voice…');
  if (opts.transcribe) startTranscript();

  // level meter
  const ac = new AudioContext();
  const an = ac.createAnalyser();
  an.fftSize = 512;
  ac.createMediaStreamSource(stream).connect(an);
  const data = new Uint8Array(an.fftSize);
  setInterval(() => {
    an.getByteTimeDomainData(data);
    let peak = 0;
    for (const d of data) peak = Math.max(peak, Math.abs(d - 128));
    $('#bar').style.width = Math.min(100, (peak / 128) * 160) + '%';
  }, 80);
}

$('#stop').onclick = finish;
chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === 'narr-stop' && msg.sessionId === sid) finish(); });
window.addEventListener('beforeunload', (e) => { if (!stopping && recorder && recorder.state === 'recording') { e.preventDefault(); e.returnValue = ''; } });
init();
