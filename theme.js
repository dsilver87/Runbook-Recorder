// Applies the saved colour theme before the page paints. "system" (the default) follows the operating system.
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
})();
