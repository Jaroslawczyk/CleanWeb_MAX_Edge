// Встраивается в m.youtube.com внутри приложения: то же, что делает расширение для Edge.
(function () {
  if (window.__cleanweb) return;
  window.__cleanweb = true;
  var wasAd = false;
  var JUNK = 'ytm-promoted-sparkles-web-renderer, ytm-promoted-video-renderer, ytm-companion-ad-renderer, ' +
    'ad-slot-renderer, ytm-ad-slot-renderer, ytm-statement-banner-renderer, ytm-mealbar-promo-renderer, ' +
    '.ytp-ad-overlay-container, ytm-in-feed-ad-layout-renderer, ytm-display-ad-renderer, ytm-paid-content-overlay-renderer';
  function tick() {
    var player = document.querySelector('.html5-video-player');
    var v = document.querySelector('video');
    var skips = document.querySelectorAll('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, [class*="skip-button"] button, button[class*="skip-ad"]');
    for (var i = 0; i < skips.length; i++) { try { skips[i].click(); } catch (e) {} }
    var ad = player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    if (ad && v) {
      wasAd = true;
      v.muted = true;
      try { v.playbackRate = 16; } catch (e) {}
      if (isFinite(v.duration) && v.duration > 0.5 && v.currentTime < v.duration - 0.3) {
        try { v.currentTime = v.duration - 0.1; } catch (e) {}
      }
      if (v.paused) { try { v.play(); } catch (e) {} }
    } else if (v) {
      // плеер YouTube запоминает скорость 16x после рекламы — возвращаем 1x и звук
      if (v.playbackRate === 16) {
        try { v.playbackRate = 1; } catch (e) {}
        try { player && player.setPlaybackRate && player.setPlaybackRate(1); } catch (e) {}
      }
      if (wasAd) {
        wasAd = false;
        v.muted = false;
        try { player && player.unMute && player.unMute(); } catch (e) {}
      }
    }
    var junk = document.querySelectorAll(JUNK);
    for (var j = 0; j < junk.length; j++) junk[j].remove();
  }
  setInterval(tick, 250);
})();
