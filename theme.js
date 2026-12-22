// Applies the saved colour theme and accent colour before the page paints. "system" (the default) follows the operating system.
// The accent is the colour used for buttons, highlights and the logo.
(function () {
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { return localStorage.getItem('rrTheme') || 'system'; } catch (e) { return 'system'; } }
  function apply() {
    var t = saved();
    var dark = t === 'dark' || (t !== 'light' && !!mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  window.rrSetTheme = function (t) { try { localStorage.setItem('rrTheme', t); } catch (e) {} apply(); };
  if (mq) mq.addEventListener('change', apply);
  apply();

  var root = document.documentElement;
  // Presets: [name, hex]. Cyan (null) is the original colour set in shared.css.
  var PRESETS = [['Cyan', null], ['Blue', '#3b82f6'], ['Violet', '#8b5cf6'], ['Pink', '#ec4899'], ['Red', '#ef4444'], ['Orange', '#f59e0b'], ['Green', '#22c55e']];
  function cleanAccent(v) { var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v == null ? '' : v).trim()); if (!m) return null; var h = m[1].toLowerCase(); if (h.length === 3) h = h.replace(/./g, '$&$&'); return '#' + h; }
  // Dark text on a light accent, white text on a dark one.
  function onAccent(hex) {
    var h = cleanAccent(hex); if (!h) return '#00181f';
    var c = [1, 3, 5].map(function (i) { var v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.35 ? '#0b1220' : '#ffffff';
  }
  function accentCss(hex) {
    var h = cleanAccent(hex); if (!h) return '';
    var light = '--accent:' + h + ';--on-accent:' + onAccent(h) + ';--accent-text:color-mix(in srgb,' + h + ' 62%,#000);--accent-line:color-mix(in srgb,' + h + ' 80%,#000);--accent-soft:color-mix(in srgb,' + h + ' 16%,transparent);--accent-tint:color-mix(in srgb,' + h + ' 10%,#fff);',
      dark = '--accent-text:color-mix(in srgb,' + h + ' 70%,#fff);--accent-line:' + h + ';--accent-soft:color-mix(in srgb,' + h + ' 20%,transparent);--accent-tint:color-mix(in srgb,' + h + ' 16%,#14171c);';
    return ':root:root{' + light + '}:root:root[data-theme=dark]{' + dark + '}';
  }
  function applyAccent(hex) {
    var el = document.getElementById('rr-accent'), css = accentCss(hex);
    if (!css) { if (el) el.remove(); } else { if (!el) { el = document.createElement('style'); el.id = 'rr-accent'; (document.head || root).appendChild(el); } el.textContent = css; }
    root.setAttribute('data-accent', cleanAccent(hex) || '');
    paintLogos(cleanAccent(hex));
  }
  function stored() { try { return cleanAccent(localStorage.getItem('rrAccent')); } catch (e) { return null; } }
  // Recolour the logo images (the toolbar icon is done by the background page). Loaded on demand so the first paint isn't held up.
  function paintLogos(hex) {
    var run = function () { try { import(chrome.runtime.getURL('lib/logo.js')).then(function (m) { m.paintImages(hex); }).catch(function () {}); } catch (e) {} };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
  }
  function setAccent(hex) {
    var h = cleanAccent(hex);
    try { if (h) localStorage.setItem('rrAccent', h); else localStorage.removeItem('rrAccent'); } catch (e) {}
    try { chrome.storage.local.set({ accent: h || null }); } catch (e) {}
    applyAccent(h);
  }
  window.RRTheme = { PRESETS: PRESETS, cleanAccent: cleanAccent, onAccent: onAccent, accentCss: accentCss, applyAccent: applyAccent, setAccent: setAccent, stored: stored };
  var s = stored(); if (s) applyAccent(s);
  addEventListener('storage', function (e) { if (e.key === 'rrTheme') apply(); else if (e.key === 'rrAccent') applyAccent(cleanAccent(e.newValue)); });
})();
