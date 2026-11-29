// Opt-in dictation (speech to text) for text fields, using the browser's built-in speech recognition.
// NOTE: Chrome and Edge send the audio to their speech service (Google / Microsoft) to transcribe it.
const getSR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
export const dictationSupported = !!getSR();

const state = { enabled: false, lang: 'en-AU' };
let active = null; // { stop(): void }

export function setDictation(opts) { Object.assign(state, opts); if (!state.enabled) stopDictation(); refreshButtons(); }
export function getDictation() { return { ...state }; }
export function stopDictation() { if (active) active.stop(); }

const buttons = new Set();
function refreshButtons() {
  for (const b of buttons) {
    if (!b.isConnected) { buttons.delete(b); continue; }
    b.hidden = !(state.enabled && dictationSupported);
  }
}

// Spoken commands that are handy when writing Markdown.
function tidy(text, multiline) {
  let t = text.replace(/\b(new paragraph)\b/gi, '\n\n').replace(/\b(new line|newline)\b/gi, '\n');
  if (!multiline) t = t.replace(/\s*\n+\s*/g, ' ');
  return t.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/[ \t]{2,}/g, ' ');
}

function micError(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed': return 'Microphone access was blocked. Allow the microphone for this extension (padlock in the address bar), then try again.';
    case 'no-speech': return 'No speech heard.';
    case 'audio-capture': return 'No microphone found.';
    case 'network': return 'Speech service unreachable (needs an internet connection).';
    case 'language-not-supported': return 'That language is not supported.';
    default: return `Dictation stopped (${code}).`;
  }
}

// Returns a mic button that dictates into `el` (an <input> or <textarea>). `onStatus(msg)` reports problems.
export function micButton(el, onStatus = () => {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mic';
  btn.textContent = '🎤';
  btn.title = 'Dictate (click to start, click again to stop)';
  btn.hidden = !(state.enabled && dictationSupported);
  buttons.add(btn);

  const multiline = el.tagName === 'TEXTAREA';
  let rec = null, wanted = false;

  const stop = () => {
    wanted = false;
    btn.classList.remove('on');
    btn.textContent = '🎤';
    if (rec) { try { rec.stop(); } catch { /* already stopped */ } }
    if (active && active.btn === btn) active = null;
  };

  function start() {
    if (active) active.stop();
    el.focus();
    const from = el.selectionStart ?? el.value.length;
    const to = el.selectionEnd ?? from;
    const before = el.value.slice(0, from);
    const after = el.value.slice(to);
    let committed = '';
    wanted = true;
    btn.classList.add('on');
    btn.textContent = '⏹';
    active = { stop, btn };

    const write = (interim) => {
      let ins = tidy(committed + interim, multiline);
      if (ins && before && !/\s$/.test(before) && !/^\s/.test(ins)) ins = ' ' + ins;
      const tail = after && ins && !/^\s/.test(after) && !/\s$/.test(ins) ? ' ' : '';
      el.value = before + ins + tail + after;
      const pos = (before + ins).length;
      try { el.setSelectionRange(pos, pos); } catch { /* not selectable */ }
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const run = () => {
      rec = new (getSR())();
      rec.lang = state.lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) committed += (committed && !/\s$/.test(committed) ? ' ' : '') + r[0].transcript.trim();
          else interim += r[0].transcript;
        }
        write(interim ? (committed ? ' ' : '') + interim : '');
      };
      rec.onerror = (e) => {
        if (e.error === 'aborted') return;
        if (e.error !== 'no-speech') { onStatus(micError(e.error)); wanted = false; }
      };
      rec.onend = () => {
        if (wanted) { try { run(); } catch { stop(); } } else stop();
      };
      rec.start();
    };
    try { run(); } catch (err) { onStatus(`Dictation could not start: ${err.message}`); stop(); }
  }

  btn.addEventListener('click', (e) => { e.preventDefault(); if (wanted) stop(); else start(); });
  return btn;
}
