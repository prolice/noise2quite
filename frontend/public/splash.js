(function () {
  'use strict';

  var splash = document.getElementById('n2q-splash');
  var img    = document.getElementById('n2q-splash-img');

  /* ── 1. The image comes with the site, not from the API: the API may be
   * asleep, and the splash is there to cover its start.
   */

  /* ── 2. Set splash image src + natural-size CSS vars ───────────────────
   * Once the image loads we read naturalWidth/naturalHeight and set two
   * CSS variables on the splash element.  Combined with the CSS rule:
   *   max-width: min(100vw, var(--splash-w))
   *   max-height: min(100vh, var(--splash-h))
   * the image displays at exactly 1:1 pixel size on screens large enough,
   * and shrinks (maintaining aspect ratio) on smaller viewports.
   * We account for devicePixelRatio so a 1920px image on a 2× Retina
   * display is treated as 960 CSS pixels wide.
   */
  if (img) {
    img.onload = function () {
      var dpr    = window.devicePixelRatio || 1;
      var cssW   = Math.round(this.naturalWidth  / dpr);
      var cssH   = Math.round(this.naturalHeight / dpr);
      if (splash && cssW > 0 && cssH > 0) {
        splash.style.setProperty('--splash-w', cssW + 'px');
        splash.style.setProperty('--splash-h', cssH + 'px');
      }
    };
    img.onerror = function () { this.style.display = 'none'; };
    img.src = 'splash.webp';
  }

  /* ── 3. Hide helper ─────────────────────────────────────────────────────
   * Called by MapComponent (Angular) once 2 traffic polls complete.
   * Guarded against double-invocation.
   */
  var _hidden = false;
  function hideSplash() {
    if (_hidden) return;
    _hidden = true;
    // Restore body scrolling (the map itself has overflow:hidden but
    // the body class must be removed so other routes can scroll)
    document.body.classList.remove('n2q-splashing');
    if (!splash) return;
    splash.classList.add('n2q-splash--hidden');
    // Remove DOM node after fade-out (0.5s + buffer)
    setTimeout(function () {
      if (splash && splash.parentNode) splash.parentNode.removeChild(splash);
    }, 600);
  }

  /* ── 4. Safety timeout: 12 seconds ──────────────────────────────────────
   * Guarantees the splash disappears even if Angular fails to boot or
   * traffic polls error out without the Angular code calling hideSplash.
   */
  setTimeout(function () {
    if (!_hidden) {
      console.warn('[Splash] Safety timeout (12 s) — hiding splash.');
      hideSplash();
    }
  }, 12000);

  /* ── 5. Global API for Angular ───────────────────────────────────────────
   * window.n2qHideSplash() is called by MapComponent after poll count ≥ 2.
   */
  window['n2qHideSplash'] = hideSplash;
})();
