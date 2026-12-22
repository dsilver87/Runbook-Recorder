// Shows keyboard shortcuts the way this computer writes them. The text in the pages says "Ctrl/Cmd" and "Alt";
// on a Mac it becomes "Cmd" and "Option" (and symbols inside key caps). Add data-noos to skip a part of a page.
(function () {
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent || '');
  const t = (s) => {
    if (typeof s !== 'string') return s;
    s = s.replace(/Ctrl\/Cmd|Cmd\/Ctrl/g, mac ? 'Cmd' : 'Ctrl');
    if (mac) s = s.replace(/\bCtrl\b/g, 'Cmd').replace(/\bAlt\b/g, 'Option');
    return s;
  };
  const sym = (s) => s.replace(/Ctrl/g, '⌘').replace(/Alt/g, '⌥').replace(/Shift/g, '⇧').replace(/\+/g, '');
  const skip = (el) => el && el.closest('[data-noos], script, style');
  function fix(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    for (const n of nodes) {
      const p = n.parentElement;
      if (skip(p)) continue;
      const v = n.nodeValue;
      const caps = mac && p.tagName === 'KBD' && /^[A-Za-z+↑↓ ]+$/.test(v) && /Ctrl|Alt|Shift/.test(v);
      const nv = caps ? sym(v) : t(v);
      if (nv !== v) n.nodeValue = nv;
    }
    for (const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) {
      if (skip(el)) continue;
      for (const a of ['title', 'placeholder', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v) { const nv = t(v); if (nv !== v) el.setAttribute(a, nv); }
      }
    }
  }
  window.RRKeys = { mac, t, fix };
  document.addEventListener('DOMContentLoaded', () => fix(document.body));
})();
