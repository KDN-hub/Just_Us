export interface ViewportMetrics {
  isIOS: boolean;
  isStandalone: boolean;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
}

/**
 * Detects the iOS standalone PWA (`black-translucent` + `viewport-fit=cover`)
 * WebClip bug where WebKit reports `100vh` / `100dvh` / `innerHeight` minus
 * the top status-bar inset, leaving a dead strip at the bottom of the screen.
 * Returns the true full-screen CSS height in px when affected, or `null` when
 * standard CSS viewport units (`100dvh` / `100%`) should be used unchanged.
 */
export function computeIosStandaloneHeight(m: ViewportMetrics): number | null {
  if (!m.isIOS || !m.isStandalone) return null;
  if (m.innerWidth <= 0 || m.innerHeight <= 0 || m.screenWidth <= 0 || m.screenHeight <= 0) {
    return null;
  }

  const landscape = m.innerWidth > m.innerHeight;
  const targetW = landscape ? Math.max(m.screenWidth, m.screenHeight) : Math.min(m.screenWidth, m.screenHeight);
  const targetH = landscape ? Math.min(m.screenWidth, m.screenHeight) : Math.max(m.screenWidth, m.screenHeight);

  // Skip iPad Split View / Slide Over / Stage Manager where window width != screen width.
  if (Math.abs(m.innerWidth - targetW) > 4) return null;

  // Only compensate for a status-bar / safe-area sized shortfall (4..120 px),
  // never when an on-screen keyboard shrinks the viewport.
  const gap = targetH - m.innerHeight;
  if (gap > 4 && gap <= 120) return targetH;

  return null;
}

/**
 * Blocking pre-paint inline script that applies `ios-standalone-gap` and
 * `--app-height` to `<html>` before first paint when iOS standalone PWA hits
 * the WebClip viewport height shortfall. Kept in sync with
 * `computeIosStandaloneHeight`.
 */
export const IOS_VIEWPORT_FIX_SCRIPT = `(function(){
  var root = document.documentElement;
  function update() {
    var ua = navigator.userAgent || "";
    var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var isStandalone = navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
    if (!isIOS || !isStandalone) {
      root.style.removeProperty("--app-height");
      root.classList.remove("ios-standalone-gap");
      return;
    }
    var iw = window.innerWidth, ih = window.innerHeight;
    var sw = window.screen.width, sh = window.screen.height;
    if (!iw || !ih || !sw || !sh) return;
    var landscape = iw > ih;
    var targetW = landscape ? Math.max(sw, sh) : Math.min(sw, sh);
    var targetH = landscape ? Math.min(sw, sh) : Math.max(sw, sh);
    var gap = targetH - ih;
    if (Math.abs(iw - targetW) <= 4 && gap > 4 && gap <= 120) {
      root.style.setProperty("--app-height", targetH + "px");
      root.classList.add("ios-standalone-gap");
    } else {
      root.style.removeProperty("--app-height");
      root.classList.remove("ios-standalone-gap");
    }
  }
  update();
  if (window.requestAnimationFrame) window.requestAnimationFrame(update);
  window.addEventListener("resize", update);
  window.addEventListener("orientationchange", function () { setTimeout(update, 100); });
  window.addEventListener("pageshow", update);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) update(); });
})();`;
