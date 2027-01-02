// Command palette (Ctrl/Cmd K): one list of guides, steps, actions and every section of the app.
// editor.js supplies the items; this file only draws the dialog, filters and remembers what you picked.
const RECENT_KEY = 'rrPaletteRecent';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').slice(0, 6); } catch (e) { return []; } };
const remember = (key) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...recent().filter((k) => k !== key)].slice(0, 6))); } catch (e) { /* storage unavailable */ } };

export function initPalette({ dlg, input, list, items }) {
  let shown = [], sel = 0;
  const li = (t, i) => {
    const row = document.createElement('li');
    row.setAttribute('role', 'option');
    if (i === sel) row.className = 'on';
    const k = document.createElement('span'); k.className = 'psec'; k.textContent = t.kind;
    const n = document.createElement('span'); n.className = 'plab'; n.textContent = t.label;
    const d = document.createElement('span'); d.className = 'pdesc'; d.textContent = t.sub || '';
    row.append(k, n, d);
    row.addEventListener('click', () => pick(t));
    row.addEventListener('mousemove', () => { sel = i; [...list.children].forEach((x, j) => x.classList.toggle('on', j === i)); });
    return row;
  };
  function draw() {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let all = items();
    shown = all.filter((t) => { const hay = `${t.label} ${t.kind} ${t.sub || ''} ${t.more || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
    if (!words.length) {
      const rec = recent();
      const rank = (t) => { const k = rec.indexOf(t.key); return k < 0 ? 99 : k; };
      shown = shown.filter((t) => t.kind !== 'Step').map((t, i) => [t, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]).map((t) => (rank(t) < 99 ? { ...t, kind: 'Recent' } : t));
    }
    shown = shown.slice(0, 80);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    const none = document.createElement('li'); none.className = 'pdesc'; none.textContent = 'Nothing matches';
    list.replaceChildren(...(shown.length ? shown.map(li) : [none]));
    input.setAttribute('aria-activedescendant', '');
  }
  function pick(t) { dlg.close(); if (t.key) remember(t.key); setTimeout(() => t.run(), 0); }
  function open() { input.value = ''; sel = 0; draw(); if (!dlg.open) dlg.showModal(); input.focus(); }
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length); draw();
      list.children[sel] && list.children[sel].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); pick(shown[sel]); }
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  return { open, close: () => dlg.close(), isOpen: () => dlg.open };
}
