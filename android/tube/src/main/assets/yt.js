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
    // в Shorts рекламные блоки НЕ удаляем: в них подпись «Реклама», по ней рекламный шорт пролистывается.
    // Раньше удаление оставляло рекламу без интерфейса, и распознать её было уже нечем.
    if (location.pathname.indexOf('/shorts') !== 0) {
      var junk = document.querySelectorAll(JUNK);
      for (var j = 0; j < junk.length; j++) junk[j].remove();
    }
  }
  // SponsorBlock: спонсорские вставки внутри самого видео (не реклама YouTube) — как в расширении.
  // В сервис уходят только первые 4 символа SHA-256 от id видео, а не сам id.
  var sbId = '', sbSegs = [];
  function videoId() {
    try {
      var u = new URL(location.href);
      if (u.pathname === '/watch') return u.searchParams.get('v') || '';
      var m = u.pathname.match(/^\/shorts\/([\w-]{6,20})/); return m ? m[1] : '';
    } catch (e) { return ''; }
  }
  function loadSegments(id) {
    sbId = id; sbSegs = [];
    if (!id || !crypto.subtle) return;
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)).then(function (buf) {
      var hex = Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      var cats = encodeURIComponent(JSON.stringify(['sponsor', 'selfpromo', 'interaction']));
      return fetch('https://sponsor.ajay.app/api/skipSegments/' + hex.slice(0, 4) + '?categories=' + cats);
    }).then(function (r) { return r && r.ok ? r.json() : []; }).then(function (list) {
      if (sbId !== id) return;
      var hit = (list || []).filter(function (x) { return x.videoID === id; })[0];
      sbSegs = hit ? hit.segments.map(function (s) { return s.segment; }) : [];
    }).catch(function () {});
  }
  function skipSponsor() {
    var id = videoId();
    if (id !== sbId) loadSegments(id);
    var player = document.querySelector('.html5-video-player');
    if (player && player.classList.contains('ad-showing')) return;
    var v = document.querySelector('video');
    if (!v || !sbSegs.length) return;
    for (var i = 0; i < sbSegs.length; i++) {
      var a = sbSegs[i][0], b = sbSegs[i][1];
      if (b - a < 900 && v.currentTime >= a && v.currentTime < b - 0.1 && b <= v.duration + 2) { v.currentTime = b + 0.05; break; }
    }
  }
  // Shorts: рекламный ролик в ленте помечен «Реклама»/«Sponsored» (или рекламным элементом YouTube) —
  // глушим его и листаем дальше той же стрелкой вниз, что и пользователь.
  var AD_LABEL = /^(Реклама|Sponsored|Reklama|Sponsorowane|Anzeige|Ad|Спонсор\w*)$/i;
  var AD_NODES = 'ad-badge-view-model, ytm-ad-slot-renderer, ad-slot-renderer, [class*="AdBadge" i], [class*="ad-badge" i], ' +
    '[class*="shortsAd" i], [class*="reels-ad" i], [class*="ReelsAd" i], ytm-promoted-sparkles-web-renderer';
  var shortsLast = 0;
  function visibleInView(e) {
    var r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  }
  // В мобильных Shorts ролики ленты — пустые заглушки, а видео и его интерфейс (канал, лайк, название)
  // живут в одном общем блоке плеера #carousel-player-slot. Ищем рекламу там.
  var noUiSince = 0, noUiUrl = '';
  function shortsAd() {
    if (location.pathname.indexOf('/shorts') !== 0) return;
    var page = document.querySelector('shorts-page') || document.body;
    var item = document.querySelector('#carousel-player-slot') || page;
    if (item.querySelector(AD_NODES)) return true;
    // рекламный шорт идёт без обычного интерфейса: нет кнопки лайка, хотя видео уже играет
    var v = item.querySelector('video');
    var ui = item.querySelector('like-button-view-model, reel-action-bar-view-model');
    var hasUi = ui && ui.getClientRects().length > 0;
    if (noUiUrl !== location.href) { noUiUrl = location.href; noUiSince = 0; }
    if (v && !v.paused && v.currentTime > 1 && !hasUi) {
      if (!noUiSince) noUiSince = Date.now();
      if (Date.now() - noUiSince > 2500) { noUiSince = 0; return true; }
    } else noUiSince = 0;
    var leaves = item.querySelectorAll('span, div, p, a');
    for (var j = 0, n = 0; j < leaves.length && n < 3000; j++, n++) {
      var e = leaves[j];
      if (e.children.length) continue;
      var t = (e.textContent || '').trim();
      if (t.length < 2 || t.length > 14 || !AD_LABEL.test(t)) continue;
      if (visibleInView(e)) return true;
    }
    return false;
  }
  function skipShortsAd() {
    var now = Date.now();
    if (now - shortsLast < 1200 || !shortsAd()) return;
    shortsLast = now;
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) { try { vids[i].muted = true; vids[i].pause(); } catch (e) {} }
    var ev = { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true };
    document.dispatchEvent(new KeyboardEvent('keydown', ev));
    document.dispatchEvent(new KeyboardEvent('keyup', ev));
    // следующий обычный шорт снова со звуком
    setTimeout(function () {
      var v = document.querySelector('shorts-video video, video');
      if (v && !shortsAd()) { try { v.muted = false; v.play(); } catch (e) {} }
    }, 900);
  }
  // Кнопка поверх Shorts «Авто»: когда включена, после конца шорта листаем на следующий.
  // Шорты зациклены (ended не приходит), поэтому ловим и ended, и перескок времени с конца на начало.
  var AUTO_KEY = 'cleanweb_shorts_auto';
  var autoOn = false;
  try { autoOn = localStorage.getItem(AUTO_KEY) === '1'; } catch (e) {}
  var autoBtn = null, autoLastT = 0, autoLastUrl = '', autoNextAt = 0;
  function paintAuto() {
    autoBtn.textContent = autoOn ? '⏬ Авто' : '⏬ Авто: выкл';
    autoBtn.style.background = autoOn ? 'rgba(0,137,123,.92)' : 'rgba(0,0,0,.55)';
  }
  function ensureAutoBtn(onShorts) {
    if (!autoBtn) {
      autoBtn = document.createElement('button');
      autoBtn.style.cssText = 'position:fixed;right:10px;top:58px;z-index:2147483647;padding:4px 9px;border:0;' +
        'border-radius:12px;color:#fff;font:600 11px/14px Roboto,Arial,sans-serif;opacity:.9;box-shadow:0 1px 4px rgba(0,0,0,.4)';
      autoBtn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        autoOn = !autoOn;
        try { localStorage.setItem(AUTO_KEY, autoOn ? '1' : '0'); } catch (x) {}
        paintAuto();
      }, true);
      paintAuto();
    }
    if (onShorts && !autoBtn.isConnected) document.documentElement.appendChild(autoBtn);
    autoBtn.style.display = onShorts ? '' : 'none';
  }
  function activeShortVideo() {
    var vids = document.querySelectorAll('shorts-video video, video');
    for (var i = 0; i < vids.length; i++) if (!vids[i].paused && visibleInView(vids[i])) return vids[i];
    for (var j = 0; j < vids.length; j++) if (visibleInView(vids[j])) return vids[j];
    return null;
  }
  function nextShort() {
    var ev = { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true };
    document.dispatchEvent(new KeyboardEvent('keydown', ev));
    document.dispatchEvent(new KeyboardEvent('keyup', ev));
  }
  function autoScroll() {
    var onShorts = location.pathname.indexOf('/shorts') === 0;
    ensureAutoBtn(onShorts);
    if (location.href !== autoLastUrl) { autoLastUrl = location.href; autoLastT = 0; }
    if (!onShorts || !autoOn || Date.now() < autoNextAt) return;
    var v = activeShortVideo();
    if (!v || !isFinite(v.duration) || v.duration < 1) return;
    var t = v.currentTime;
    var looped = autoLastT > v.duration - 1 && t < 0.6;
    if (v.ended || looped || t >= v.duration - 0.15) {
      autoNextAt = Date.now() + 1500;
      autoLastT = 0;
      nextShort();
      return;
    }
    autoLastT = t;
  }
  // держим экран включённым, пока видео играет (сообщаем приложению только при смене состояния)
  var wasPlaying = null;
  function keepAwake() {
    var vids = document.querySelectorAll('video'), playing = false;
    for (var i = 0; i < vids.length; i++) if (!vids[i].paused && !vids[i].ended && vids[i].readyState > 2) { playing = true; break; }
    if (playing === wasPlaying || !window.CleanWebAndroid) return;
    wasPlaying = playing;
    try { window.CleanWebAndroid.setPlaying(playing); } catch (e) {}
  }
  setInterval(keepAwake, 1000);
  // маленькая кнопка «⬇» на странице видео и в Shorts: выбор MP3 / MP4 и качества — в приложении
  var dlBtn = null;
  function downloadButton() {
    var p = location.pathname;
    var show = (p === '/watch' || p.indexOf('/shorts/') === 0) && !!window.CleanWebAndroid && !document.fullscreenElement;
    if (!dlBtn) {
      dlBtn = document.createElement('button');
      dlBtn.textContent = '⬇';
      dlBtn.title = 'Скачать';
      dlBtn.style.cssText = 'position:fixed;right:10px;z-index:2147483647;width:28px;height:28px;border:0;border-radius:14px;' +
        'background:rgba(0,0,0,.55);color:#fff;font:700 14px/28px Roboto,Arial,sans-serif;opacity:.9;box-shadow:0 1px 4px rgba(0,0,0,.4);padding:0';
      dlBtn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        try { window.CleanWebAndroid.download(location.href); } catch (x) {}
      }, true);
    }
    // в Shorts — под кнопкой «Авто», на странице видео — у верхнего края плеера
    dlBtn.style.top = p.indexOf('/shorts/') === 0 ? '86px' : '58px';
    if (show && !dlBtn.isConnected) document.documentElement.appendChild(dlBtn);
    dlBtn.style.display = show ? '' : 'none';
  }
  setInterval(downloadButton, 500);
  setInterval(tick, 250);
  setInterval(skipSponsor, 500);
  setInterval(skipShortsAd, 400);
  setInterval(autoScroll, 200);
})();
