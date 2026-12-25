// Light / dark theme. Loaded as a classic (blocking) script in <head> so the theme is set before
// first paint. Uses the saved choice, otherwise the OS setting (and follows OS changes until the
// user picks one). Any element with [data-theme-toggle] switches it.
(function () {
  var KEY = 'theme';
  var root = document.documentElement;
  var media = window.matchMedia('(prefers-color-scheme: light)');

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : null;
    } catch (e) {
      return null;
    }
  }
  function apply(theme) {
    root.dataset.theme = theme;
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) {
      var label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      btns[i].title = label;
      btns[i].setAttribute('aria-label', label);
    }
  }

  apply(saved() || (media.matches ? 'light' : 'dark'));

  media.addEventListener('change', function (e) {
    if (!saved()) apply(e.matches ? 'light' : 'dark');
  });

  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!btn) return;
    var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(KEY, next);
    } catch (err) {
      /* private mode: still switch for this page */
    }
    apply(next);
  });

  document.addEventListener('DOMContentLoaded', function () {
    apply(root.dataset.theme);
  });
})();
