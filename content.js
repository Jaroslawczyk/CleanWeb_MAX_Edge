(() => {
  const API = globalThis.chrome;
  if (!API?.storage?.local) return;

  let enabled = true;
  let sponsorEnabled = true;
  let styleNode = null;
  let scheduled = false;
  let youtubeAdState = null;
  let sponsorVideoId = '';
  let sponsorSegments = [];
  let lastSponsorRequest = 0;

  const STYLE = `
  [data-cleanweb-hidden="1"],
  [data-role="auto-generated-banner-container"], [class*="Fk-Iua" i], [aria-label="Контент третьих сторон"], [aria-label="Third-party content" i],
  [class*="containerBottomSpot"], [class*="pauseSpotContainer"], [class*="BottomSpot"]:not(:has(video)),
  div:has(> [data-role="auto-generated-banner-container"]):not(:has(video)),
  [id^="google_ads_"], [id^="div-gpt-ad"], [id*="google-ad" i], [id*="google_ad" i],
  [class~="adsbygoogle"], [class*="ad-slot" i], [class*="ad_slot" i], [class*="ad-container" i], [class*="ad_container" i],
  [class*="advertisement" i], [class*="advert-container" i], [class*="advertising" i],
  [data-ad], [data-ad-slot], [data-ad-unit], [data-adunit], [data-ad-client], [data-testid*="ad-slot" i],
  iframe[src*="doubleclick.net"], iframe[src*="googlesyndication.com"], iframe[src*="googleadservices.com"], iframe[src*="adnxs.com"],
  amp-ad, amp-embed[type="taboola"], amp-embed[type="outbrain"],
  .taboola, [id^="taboola-"], [class*="taboola" i], .OUTBRAIN, [class*="outbrain" i],
  ytd-display-ad-renderer, ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer,
  ytd-promoted-video-renderer, ytd-search-pyv-renderer, ytd-banner-promo-renderer, ytd-statement-banner-renderer,
  ytd-player-legacy-desktop-watch-ads-renderer, ytd-engagement-panel-section-list-renderer[target-id*="ads" i],
  #player-ads, #masthead-ad, .ytp-ad-module, .ytp-ad-overlay-container, .ytp-ad-player-overlay, .ytp-ad-image-overlay,
  .ytp-ad-text-overlay, .ytp-ad-progress-list, .video-ads, .ytp-ad-survey, .ytp-ad-action-interstitial,
  shreddit-ad-post, [data-promoted="true"], [data-testid="ad"], [data-testid="promoted-post"],
  [aria-label="Sponsored"], [aria-label="Реклама"], [aria-label="Sponsorowane"] {
    display: none !important; visibility: hidden !important; opacity: 0 !important;
    width: 0 !important; height: 0 !important; min-width: 0 !important; min-height: 0 !important;
    margin: 0 !important; padding: 0 !important; border: 0 !important; pointer-events: none !important;
  }
  html.cleanweb-unlocked, html.cleanweb-unlocked body { overflow: auto !important; }
  `;

  const TRACK_PARAMS = new Set(['gclid','dclid','fbclid','msclkid','yclid','_ga','_gl','mc_cid','mc_eid','igshid','vero_id','wickedid','s_cid','rb_clickid','ttclid','twclid','gbraid','wbraid']);
  const AD_TEXT = new Set(['ad','ads','advertisement','advertising','sponsored','promoted','paid partnership','реклама','рекламный','спонсор','спонсируемое','промо','sponsorowane','reklama','promowane']);
  const antiAdblockRe = /(disable|turn off|remove|whitelist).{0,35}(ad.?block|ad blocker)|(ad.?block|ad blocker).{0,35}(detected|enabled|wyłącz|отключ|обнаруж)|(wyłącz|wyłacz).{0,25}(adblock|blokad)|(отключите|выключите).{0,30}(adblock|блокировщик)/i;

  // YouTube: прячем ТОЛЬКО рекламу в ленте/на странице. Рекламу внутри плеера не трогаем и не ускоряем —
  // иначе сервер видит «непросмотренную» рекламу и отдаёт 403 на видеопоток / показывает стену.
  const IS_YT = location.hostname.endsWith('youtube.com');
  const YT_STYLE = `ytd-display-ad-renderer, ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer,
  ytd-promoted-video-renderer, ytd-search-pyv-renderer, ytd-banner-promo-renderer, #masthead-ad { display: none !important; }`;
  function enableStyle() {
    if (styleNode || !document.documentElement) return;
    styleNode = document.createElement('style'); styleNode.id = 'cleanweb-max-style'; styleNode.textContent = IS_YT ? YT_STYLE : STYLE;
    document.documentElement.appendChild(styleNode);
  }
  function disableStyle() { styleNode?.remove(); styleNode = null; document.documentElement?.classList.remove('cleanweb-unlocked'); }
  function markHidden(el, reason='ad') {
    if (!enabled || !el || el.nodeType !== 1 || el === document.documentElement || el === document.body) return;
    el.setAttribute('data-cleanweb-hidden','1'); el.setAttribute('data-cleanweb-reason', reason);
  }

  function cleanUrl(raw) {
    try {
      const u = new URL(raw, location.href); let changed = false;
      for (const key of [...u.searchParams.keys()]) {
        if (key.toLowerCase().startsWith('utm_') || TRACK_PARAMS.has(key.toLowerCase())) { u.searchParams.delete(key); changed = true; }
      }
      return changed ? u.href : raw;
    } catch (_) { return raw; }
  }
  function sanitizeCurrentUrl() {
    try { const cleaned = cleanUrl(location.href); if (cleaned !== location.href) history.replaceState(history.state, '', cleaned); } catch (_) {}
  }
  document.addEventListener('click', e => {
    if (!enabled) return;
    const a = e.target?.closest?.('a[href]'); if (!a) return;
    const cleaned = cleanUrl(a.href); if (cleaned !== a.href) a.href = cleaned;
  }, true);

  function siteSpecific(root=document) {
    const host = location.hostname.replace(/^www\./,'');
    const selectors = [];
    if (host.endsWith('reddit.com')) selectors.push('shreddit-ad-post','[data-promoted="true"]','[data-testid="promoted-post"]');
    if (host.endsWith('linkedin.com')) selectors.push('[data-view-name="feed-ad"]','.ad-banner-container','.feed-shared-update-v2:has(span[aria-label*="Promoted" i])');
    if (host.endsWith('instagram.com')) selectors.push('article:has(span[aria-label="Sponsored"])');
    if (host.endsWith('facebook.com')) selectors.push('[role="article"]:has(a[href*="/ads/"])');
    if (host.endsWith('x.com') || host.endsWith('twitter.com')) selectors.push('article:has([data-testid="placementTracking"]):has(span)');
    if (host.endsWith('twitch.tv')) selectors.push('[data-a-target="video-ad-label"]','[data-test-selector="sad-overlay"]');
    for (const s of selectors) { try { root.querySelectorAll?.(s).forEach(el => markHidden(el,'site-ad')); } catch (_) {} }
  }

  function textAdHeuristics(root=document) {
    const host = location.hostname;
    if (!/(facebook|instagram|linkedin|reddit|twitter|x\.com|google\.|bing\.|yahoo\.)/i.test(host)) return;
    let nodes = [];
    try { nodes = root.querySelectorAll?.('span,small,label') || []; } catch (_) { return; }
    let checked = 0;
    for (const el of nodes) {
      if (++checked > 350) break;
      const t = (el.textContent || '').trim().toLowerCase();
      if (!t || t.length > 30 || !AD_TEXT.has(t)) continue;
      const box = el.closest('article,[role="article"],li,[data-testid="cellInnerDiv"],div[data-text-ad],div[data-content-feature]');
      if (box && box.textContent.length < 12000) markHidden(box,'label-ad');
    }
  }

  // виджеты вебкам-рекламы: обфусцированный класс (msB3FB0e...A9) или призыв «смотреть вебкам девушек» / сетка «Live»-превью
  const OBF_CLASS_RE = /^[A-Za-z]{1,4}[0-9A-Fa-f]{20,}$/;
  const CAM_RE = /(вебкам|веб-кам|webcam|live ?cams?|cam ?girls|чтобы увидеть .{0,30}девуш|смотреть .{0,20}(девуш|голых)|live sex|sex ?chat|секс[- ]?чат|free cams|kamerki)/i;
  let camLast = 0;
  function camAdHeuristics() {
    const now = Date.now(); if (now - camLast < 3000 || !document.body) return; camLast = now;
    skipPlayerAds();
    let n = 0;
    for (const el of document.querySelectorAll('div[class], aside[class], section[class]')) {
      if (++n > 2500) break;
      const cl = el.classList; let obf = false;
      for (let i = 0; i < cl.length; i++) if (cl[i].length >= 20 && OBF_CLASS_RE.test(cl[i])) { obf = true; break; }
      if (!obf || el.hasAttribute('data-cleanweb-hidden')) continue;
      const txt = (el.textContent || '').slice(0, 3000);
      const lives = (txt.match(/\bLive\b/g) || []).length;
      if (CAM_RE.test(txt) || lives >= 3) markHidden(el, 'cam-ad');
    }
    // баннер-призыв без обфусцированного класса: прячем ближайший блок-ссылку
    // баннеры-ссылки на трекеры кликов (pxl-eu.xxx.com/do2/click?c=...) — прячем сам баннер-блок
    for (const a of document.querySelectorAll('a[target="_blank"][href*="/click?"], a[href*="/do2/click"], a[href*="/go/click"]')) {
      let h = ''; try { h = new URL(a.href).hostname; } catch (_) { continue; }
      if (h.endsWith(location.hostname.replace(/^www\./, ''))) continue;
      const box = a.closest('[class]') || a;
      if (!box.hasAttribute('data-cleanweb-hidden') && !box.querySelector('video') && (box.textContent || '').length < 400) markHidden(box, 'click-banner');
    }
    // самопальные баннеры: ссылка на свой же домен вида /3d9e030ebeaba0776...a00 (40+ hex) — это редирект рекламы
    for (const a of document.querySelectorAll('a[target="_blank"][rel*="nofollow"]')) {
      let path = ''; try { path = new URL(a.href).pathname; } catch (_) { continue; }
      if (!/^\/[0-9a-f]{40,}$/i.test(path)) continue;
      let box = a.closest('[class]') || a;
      for (let i = 0; i < 4 && box.parentElement && !box.parentElement.querySelector('video') && (box.parentElement.textContent || '').length < 300 && box.parentElement !== document.body; i++) box = box.parentElement;
      if (!box.querySelector('video') && !box.hasAttribute('data-cleanweb-hidden')) markHidden(box, 'hex-banner');
    }
    for (const el of document.querySelectorAll('a[target="_blank"][href^="http"]')) {
      if (++n > 3500) break;
      const t = (el.textContent || '').slice(0, 300);
      if (!CAM_RE.test(t)) continue;
      try { if (new URL(el.href).hostname.endsWith(location.hostname.replace(/^www\./, ''))) continue; } catch (_) { continue; }
      markHidden(el.closest('[class]') || el, 'cam-ad');
    }
  }

  // видеореклама внутри плеера (xHamster xplayer и похожие): прячем рекламный слой, ролик рекламы проматываем
  function skipPlayerAds() {
    // только сам рекламный слой: широкие селекторы (preroll/player-ads) цепляли корень плеера с классом-состоянием и прятали всё видео
    // xHamster: реклама играет в том же <video id="xplayer__video">, пока у корня плеера есть класс xplayer-ads
    for (const root of document.querySelectorAll('.xplayer.xplayer-ads')) {
      const v = root.querySelector('video');
      if (!v) continue;
      try { v.muted = true; v.playbackRate = 16; } catch (_) {}
      const d = v.duration;
      if (Number.isFinite(d) && d > 0.5 && v.currentTime < d - 0.3) { try { v.currentTime = d - 0.1; } catch (_) {} }
      if (v.paused && !root.classList.contains('xplayer-ads-loading')) { try { v.play()?.catch(() => {}); } catch (_) {} }
      for (const b of root.querySelectorAll('[class*="skip" i]')) { try { b.click(); } catch (_) {} }
    }
    // после рекламы возвращаем звук и скорость основному видео
    for (const root of document.querySelectorAll('.xplayer:not(.xplayer-ads)')) {
      const v = root.querySelector('video');
      if (v && v.playbackRate === 16) { try { v.playbackRate = 1; v.muted = false; } catch (_) {} }
    }
    const blocks = [...document.querySelectorAll('.xplayer-ads-block, [class*="ads-block" i]')].filter(b => !b.querySelector('video') && !b.matches('[class*="xplayer" i]:not([class*="ads" i])'));
    if (!blocks.length) return;
    for (const blk of blocks) {
      for (const a of blk.querySelectorAll('[class*="skip" i], button')) { if (/(skip|пропуст|pomiń)/i.test(a.textContent || '')) { try { a.click(); } catch (_) {} } }
      const player = blk.closest('[class*="xplayer" i], [class*="player" i]') || blk.parentElement;
      for (const v of (player ? player.querySelectorAll('video') : [])) {
        const d = v.duration;
        // рекламный ролик короткий и играет, пока виден рекламный слой
        if (!v.paused && Number.isFinite(d) && d > 0 && d <= 120) {
          try { v.muted = true; v.playbackRate = 16; if (v.currentTime < d - 0.3) v.currentTime = d - 0.1; } catch (_) {}
        }
      }
      if (blk.getClientRects().length) blk.style.setProperty('display', 'none', 'important');
    }
  }

  function antiAdblock() {
    if (!enabled || !document.body) return;
    const candidates = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal, .popup, [class*="overlay" i], [id*="overlay" i]')].slice(0,120);
    let hid = false;
    for (const el of candidates) {
      const txt = (el.innerText || el.textContent || '').replace(/\s+/g,' ').slice(0,1200);
      if (!antiAdblockRe.test(txt)) continue;
      let cs; try { cs = getComputedStyle(el); } catch (_) { continue; }
      const r = el.getBoundingClientRect();
      const overlayLike = ['fixed','sticky','absolute'].includes(cs.position) || (r.width > innerWidth*.45 && r.height > innerHeight*.25);
      if (overlayLike) { markHidden(el,'anti-adblock'); hid = true; }
    }
    if (hid) document.documentElement.classList.add('cleanweb-unlocked');
  }

  function getVideoId() {
    try {
      const u = new URL(location.href);
      if (u.pathname === '/watch') return u.searchParams.get('v') || '';
      const m = u.pathname.match(/^\/(?:shorts|live)\/([A-Za-z0-9_-]{6,20})/); return m ? m[1] : '';
    } catch (_) { return ''; }
  }
  function loadSponsorSegments() {
    if (!enabled || !sponsorEnabled || !location.hostname.endsWith('youtube.com')) return;
    const id = getVideoId(); if (!id || id === sponsorVideoId || Date.now()-lastSponsorRequest < 1000) return;
    sponsorVideoId = id; sponsorSegments = []; lastSponsorRequest = Date.now();
    try { API.runtime.sendMessage({type:'getSponsorSegments',videoID:id}, res => { if (sponsorVideoId === id && res && Array.isArray(res.segments)) sponsorSegments = res.segments; }); } catch (_) {}
  }
  function skipSponsor(video) {
    if (!enabled || !sponsorEnabled || !video || !sponsorSegments.length) return;
    const t = video.currentTime;
    for (const s of sponsorSegments) {
      const a = Number(s.segment?.[0]), b = Number(s.segment?.[1]);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || b-a > 900) continue;
      if (t >= a && t < b - 0.08 && (!Number.isFinite(video.duration) || b <= video.duration + 2)) {
        try { video.currentTime = b + 0.03; } catch (_) {}
        break;
      }
    }
  }

  function restoreYoutubeVideo(video) {
    if (!youtubeAdState || !video) return;
    try { video.playbackRate = youtubeAdState.rate; } catch (_) {}
    try { video.muted = youtubeAdState.muted; } catch (_) {}
    try { video.volume = youtubeAdState.volume; } catch (_) {}
    youtubeAdState = null;
  }

  let ytFallbackFor = '';
  let ytMainDuration = 0;
  let ytLastKill = 0;
  let ytLastSkipClick = 0;
  let ytWatch = {t: -1, since: 0};
  let ytMainTime = 0;
  // перезагрузка с сохранением позиции: без t= видео после рекламы начиналось с нуля
  let ytPosId = '', ytPosSince = 0;
  function ytReloadAtPosition() {
    let t = getVideoId() === ytPosId ? Math.floor(ytMainTime) : 0;
    if (!t) { try { t = +(sessionStorage.getItem('cw_pos_' + getVideoId()) || 0); } catch (_) {} }
    try {
      const u = new URL(location.href);
      if (t > 1 && (!ytMainDuration || t < ytMainDuration - 5)) u.searchParams.set('t', t + 's');
      location.replace(u.href);
    } catch (_) { location.reload(); }
  }
  // костыль: реклама/видео «залипли» (узел googlevideo не резолвится) — перезагружаем страницу, YouTube выберет другой узел
  function ytStallWatchdog(video, adShowing) {
    if (!video) return;
    const now = Date.now();
    // чёрный экран после рекламы: видео на паузе и вообще без данных (readyState 0/1) — тоже считаем зависанием
    const empty = !adShowing && video.readyState < 2 && !video.ended;
    const stalled = (!video.paused && video.readyState < 3) || empty;
    if (!stalled || Math.abs(video.currentTime - ytWatch.t) > 0.05) { ytWatch = {t: video.currentTime, since: now}; return; }
    if (empty && video.paused && now - ytWatch.since > 1500) { try { video.play()?.catch(() => {}); } catch (_) {} }
    const limit = adShowing ? 7000 : (empty ? 5000 : 12000);
    if (now - ytWatch.since < limit) return;
    let n = 0; const key = 'cw_reload_' + getVideoId();
    try { n = +(sessionStorage.getItem(key) || 0); } catch (_) {}
    if (n >= 2) return;
    try { sessionStorage.setItem(key, String(n + 1)); } catch (_) {}
    ytReloadAtPosition();
  }
  addEventListener('yt-navigate-start', () => { ytMainDuration = 0; ytMainTime = 0; youtubeAdState = null; }, true);
  addEventListener('yt-navigate-finish', () => { ytMainDuration = 0; }, true);
  let ytBlockedSince = 0;
  const WALL_RE = /(блокировщик\w* рекламы нарушают|ad blockers? violate|Ad blockers? are not allowed|Условия использования YouTube)/i;
  function ytFindWall() {
    const known = document.querySelector('ytd-enforcement-message-view-model, yt-playability-error-supported-renderers, #error-screen');
    if (known && WALL_RE.test(known.innerText || known.textContent || '')) return known;
    if (known && known.tagName === 'YTD-ENFORCEMENT-MESSAGE-VIEW-MODEL') return known;
    for (const d of document.querySelectorAll('tp-yt-paper-dialog, ytd-popup-container tp-yt-paper-dialog, #player, #player-container-outer, ytd-player')) {
      const t = (d.innerText || '').slice(0, 800);
      if (WALL_RE.test(t) && /(рекл|ads?)/i.test(t)) return d;
    }
    return null;
  }
  function ytEmbedFallback(video) {
    const id = getVideoId();
    if (!id || ytFallbackFor === id) return;
    ytFallbackFor = id;
    const host = document.querySelector('#player-container-outer, #player-container, #player, ytd-player') || document.querySelector('#movie_player')?.parentElement;
    if (!host) return;
    let t = 0; try { t = Math.floor(+(new URL(location.href).searchParams.get('t') || '0').replace(/s$/, '') || 0); } catch (_) {}
    const f = document.createElement('iframe');
    f.id = 'cleanweb-embed';
    f.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0&start=' + t;
    f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    f.allowFullscreen = true;
    f.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;z-index:2147483000;background:#000';
    try { if (getComputedStyle(host).position === 'static') host.style.position = 'relative'; } catch (_) {}
    host.appendChild(f);
    try { video && video.pause(); } catch (_) {}
  }
  function ytKillEnforcement(video) {
    if (!enabled) return;
    const now = Date.now(); if (now - ytLastKill < 500) return; ytLastKill = now;
    const wall = ytFindWall();
    if (!wall) { ytBlockedSince = 0; return; }
    if (!ytBlockedSince) ytBlockedSince = Date.now();
    const isHost = wall.id === 'player' || wall.id === 'player-container-outer' || wall.tagName === 'YTD-PLAYER';
    if (!isHost) { try { wall.querySelectorAll('[aria-label*="Close" i],[aria-label*="Закры" i]').forEach(b => b.click()); } catch (_) {} }
    if (!isHost) { try { wall.remove(); } catch (_) {} }
    document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach(n => { try { n.remove(); } catch (_) {} });
    try { document.documentElement.style.overflow = ''; document.body.style.overflow = ''; document.body.removeAttribute('aria-hidden'); } catch (_) {}
    if (video && video.paused) { try { video.play(); } catch (_) {} }
    if (Date.now() - ytBlockedSince > 700 && (!video || video.paused || video.readyState < 2 || video.currentTime < 0.5)) ytEmbedFallback(video);
  }
  addEventListener('yt-navigate-start', () => { ytFallbackFor = ''; document.getElementById('cleanweb-embed')?.remove(); }, true);
  // Shorts: рекламный ролик в ленте — сразу листаем на следующий
  let ytShortsSkipAt = 0;
  function ytSkipShortsAd() {
    if (!enabled || !location.pathname.startsWith('/shorts')) return;
    const now = Date.now(); if (now - ytShortsSkipAt < 800) return;
    const reel = document.querySelector('ytd-reel-video-renderer[is-active], ytd-reel-video-renderer[active]');
    if (!reel) return;
    const isAd = reel.querySelector('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ad-badge-view-model, [class*="ReelsAd"], [class*="reels-ad"]')
      || /^(Реклама|Sponsored|Reklama|Ad)$/m.test((reel.innerText || '').slice(0, 1500));
    if (!isAd) return;
    ytShortsSkipAt = now;
    try { reel.querySelector('video')?.pause(); } catch (_) {}
    const down = document.querySelector('#navigation-button-down button, #navigation-button-down [role="button"]');
    if (down) { try { down.click(); return; } catch (_) {} }
    const ev = {key:'ArrowDown', code:'ArrowDown', keyCode:40, which:40, bubbles:true, cancelable:true};
    try { document.dispatchEvent(new KeyboardEvent('keydown', ev)); document.dispatchEvent(new KeyboardEvent('keyup', ev)); } catch (_) {}
  }
  function handleYouTube() {
    if (!location.hostname.endsWith('youtube.com')) return;
    loadSponsorSegments();
    ytSkipShortsAd();
    // на странице бывает несколько плееров (Shorts, трейлер канала, превью) — берём тот, где идёт реклама, иначе основной
    const player = document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting') ||
      document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
    const video = player?.querySelector('video.html5-main-video, video') || document.querySelector('video.html5-main-video, video');
    ytKillEnforcement(video);
    if (!enabled) { restoreYoutubeVideo(video); return; }

    // только класс плеера: остаточные .ytp-ad-* узлы в DOM остаются и без рекламы -> раньше это перематывало обычные видео в конец
    const adShowing = !!(player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')));

    const skipSelectors = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, button.ytp-ad-skip-button-modern, [id^="skip-button"] button, .ytp-ad-overlay-close-button';
    document.querySelectorAll(skipSelectors).forEach(btn => { try { btn.click(); } catch (_) {} });
    if (adShowing && player && Date.now() - ytLastSkipClick > 400) {
      // новый интерфейс: кнопка «Пропустить»/«Skip» без стабильного класса — ищем по тексту внутри плеера
      const cand = player.querySelectorAll('button, [role="button"]');
      for (const b of cand) {
        const t = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
        if (!/^(пропустить|skip|pomiń)/i.test(t)) continue;
        if (!(b.offsetParent !== null || b.getClientRects().length)) continue;
        ytLastSkipClick = Date.now();
        // настоящий (isTrusted) клик через chrome.debugger в фоне — синтетические события YouTube игнорирует
        try { const rr = b.getBoundingClientRect(); API.runtime.sendMessage({type:'trustedClick', x:rr.left+rr.width/2, y:rr.top+rr.height/2}); } catch (_) {}
        // новый UI игнорирует голый .click(): шлём полную цепочку pointer/mouse событий с координатами
        const r = b.getBoundingClientRect();
        const o = {bubbles:true, cancelable:true, composed:true, view:window, clientX:r.left+r.width/2, clientY:r.top+r.height/2, button:0};
        for (const el of [b, b.firstElementChild].filter(Boolean)) {
          try {
            el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o));
            el.dispatchEvent(new PointerEvent('pointerup', o)); el.dispatchEvent(new MouseEvent('mouseup', o));
            el.click();
          } catch (_) {}
        }
        break;
      }
    }

    ytStallWatchdog(video, adShowing);
    if (adShowing && video) {
      if (!youtubeAdState) youtubeAdState = {rate:video.playbackRate||1, muted:video.muted, volume:video.volume};
      try { video.muted = true; } catch (_) {}
      // проматываем рекламу ускорением x16 (15 с ≈ 1 с). Без прыжка в конец: при прыжке YouTube не получает
      // пинги просмотра четвертей рекламы и через раз показывает стену «блокировщик рекламы».
      // Прыгаем в конец только если реклама не идёт (зависла) дольше 2 с.
      try { if (video.playbackRate < 16) video.playbackRate = 16; } catch (_) {}
      const d = video.duration;
      if (!youtubeAdState.since) youtubeAdState.since = Date.now();
      if (video.paused && !video.ended) { try { video.play()?.catch(() => {}); } catch (_) {} }
      if (Number.isFinite(d) && d > 0.5 && video.currentTime < d - 0.3 && Date.now() - youtubeAdState.since > 2000 && video.currentTime === youtubeAdState.lastT) {
        try { video.currentTime = d - 0.1; } catch (_) {}
      }
      youtubeAdState.lastT = video.currentTime;
      // реклама доиграла (0:06/0:06), а плеер не переключился на видео — белый экран.
      // Сначала повторно шлём 'ended', через 4 с — перезагрузка (не больше 2 раз на видео).
      const atEnd = video.ended || (Number.isFinite(d) && d > 0.5 && video.currentTime >= d - 0.3);
      if (!atEnd) youtubeAdState.endSince = 0;
      else {
        if (!youtubeAdState.endSince) youtubeAdState.endSince = Date.now();
        const stuck = Date.now() - youtubeAdState.endSince;
        if (stuck > 1500 && stuck < 1800) { try { video.dispatchEvent(new Event('ended')); } catch (_) {} }
        if (stuck > 4000) {
          let n = 0; const key = 'cw_reload_' + getVideoId();
          try { n = +(sessionStorage.getItem(key) || 0); } catch (_) {}
          if (n < 2) { try { sessionStorage.setItem(key, String(n + 1)); } catch (_) {} youtubeAdState.endSince = Date.now() + 1e9; ytReloadAtPosition(); }
        }
      }
      if (Number.isFinite(d) && d > 0.5 && video.paused && !video.ended) {
        // реклама встала на паузу у самого конца — запускаем, чтобы пришло событие ended
        try { video.play()?.catch(() => {}); } catch (_) {}
      }
    } else {
      if (video && Number.isFinite(video.duration) && video.duration > 0) ytMainDuration = video.duration;
      // позиция привязана к id видео: при автопереходе на следующее <video> ещё пару секунд держит время
      // прошлого ролика (988 с) — раньше оно записывалось новому видео и его проматывало в конец
      const vid = getVideoId();
      if (vid !== ytPosId) { ytPosId = vid; ytPosSince = Date.now(); ytMainTime = 0; }
      const durOk = Number.isFinite(video?.duration) && video.duration > 0;
      if (video && !youtubeAdState && Date.now() - ytPosSince > 4000 && durOk && video.currentTime > 1 && video.currentTime < video.duration - 2) {
        ytMainTime = video.currentTime; try { sessionStorage.setItem('cw_pos_' + vid, String(Math.floor(ytMainTime))); } catch (_) {}
      }
      if (youtubeAdState && video) {
        // только что закончилась реклама: если видео откатилось в начало — возвращаем на сохранённое место
        let saved = ytMainTime;
        if (!saved) { try { saved = +(sessionStorage.getItem('cw_pos_' + getVideoId()) || 0); } catch (_) {} }
        if (saved > 5 && video.currentTime < 3 && durOk && saved < video.duration - 5) { try { video.currentTime = saved; } catch (_) {} }
      }
      restoreYoutubeVideo(video);
      skipSponsor(video);
      skipAdChapter(player, video);
    }
  }

  // встроенная реклама в самом видео: глава «Реклама»/«Sponsor» или метка YouTube «Реклама» в панели плеера.
  // Границы глав берём из ширины сегментов полосы прокрутки (ширина пропорциональна длительности).
  const AD_CHAPTER_RE = /^\s*(реклама|рекламная интеграция|спонсор\w*|интеграция|sponsor\w*|ad|ads|advertisement|paid promotion|reklama)(?![a-zа-яё0-9])/i;
  let ytChapterSkipAt = 0;
  function skipAdChapter(player, video) {
    if (!sponsorEnabled || !player || !video || !(video.duration > 0) || Date.now() - ytChapterSkipAt < 1500) return;
    const title = (player.querySelector('.ytp-chapter-title-content')?.textContent || '').trim();
    if (!AD_CHAPTER_RE.test(title)) return;
    const parts = [...player.querySelectorAll('.ytp-chapters-container .ytp-chapter-hover-container')];
    const widths = parts.map(p => p.getBoundingClientRect().width || parseFloat(p.style.width) || 0);
    const total = widths.reduce((a, b) => a + b, 0);
    if (parts.length < 2 || total <= 0) return;
    const t = video.currentTime; let acc = 0;
    for (const w of widths) {
      const end = (acc + w) / total * video.duration; acc += w;
      if (t < end - 0.3) {
        if (end - t > 900) return; // не прыгаем на огромные куски — вероятно ошибка разметки
        ytChapterSkipAt = Date.now();
        try { video.currentTime = Math.min(end + 0.2, video.duration - 0.1); } catch (_) {}
        return;
      }
    }
  }

  // окна «Только для взрослых»: автоматически жмём «Мне есть 18»
  const AGE_PAGE_RE = /(18 ?(лет|years|\+)|только для взрослых|для совершеннолетних|adults? only|age verification|verify (your )?age|подтверд\w* (свой |ваш )?возраст|over 18|pełnoletn|18 lat)/i;
  const AGE_YES_RE = /(мне (уже )?(есть|больше|исполнилось) 18|мне 18|я старше 18|i('| a)?m (over |at least )?18|i am (over |at least )?18|i am an adult|i('| a)?m an adult|(yes|да),? (i am|мне|я)|i am of legal age|mam (ukończone )?18|jestem pełnoletni|enter (the )?site|войти на сайт|открыть сайт|^\s*(enter|войти|да|yes|wejdź)\s*$)/i;
  const AGE_NO_RE = /(нет 18|еще нет|ещё нет|покинуть|выйти|leave|exit|under 18|not 18|i('| a)?m not|младше|nie mam)/i;
  let ageClicks = 0, ageLast = 0;
  function autoAgeGate() {
    if (ageClicks >= 4 || !document.body) return;
    const now = Date.now(); if (now - ageLast < 1500 || now - PAGE_T0 > 30000) return; ageLast = now;
    // textContent не вызывает пересчёт раскладки (innerText вызывал — отсюда задержки 200 мс)
    for (const b of document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')) {
      const t = ((b.textContent || b.value || '') + ' ' + (b.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!t || !AGE_YES_RE.test(t) || AGE_NO_RE.test(t)) continue;
      // текст про возраст ищем только рядом с кнопкой, а не по всей странице (это было медленно)
      const box = b.closest('dialog, [role="dialog"], [class*="modal" i], [class*="disclaimer" i], [class*="age" i], form, section') || b.parentElement?.parentElement?.parentElement;
      if (!box || !AGE_PAGE_RE.test((box.textContent || '').slice(0, 4000))) continue;
      if (!b.getClientRects().length) continue;
      ageClicks++;
      try { b.click(); } catch (_) {}
      return;
    }
  }
  // окна согласия на cookie: жмём «Отклонить все» / «Только необходимые», никогда не «Принять»
  const PAGE_T0 = Date.now();
  const CK_PAGE_RE = /(cookie|куки|ciasteczk|файл\w* cookie)/i;
  const CK_NO_RE = /^\s*(отклонить( все)?( cookie| куки| файлы cookie)?|отказаться|отклонить необязательные|только (необходимые|обязательные)( cookie)?|использовать только необходимые|reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse( all)?|necessary (cookies )?only|only (necessary|essential)( cookies)?|use necessary cookies only|odrzuć( wszystkie)?|odrzucam|tylko (niezbędne|wymagane))\s*$/i;
  const CK_YES_RE = /(принять|accept|allow|agree|zaakceptuj|akceptuj|согласен|разрешить)/i;
  let ckClicks = 0, ckLast = 0;
  function autoCookieReject() {
    if (ckClicks >= 3 || !document.body) return;
    const now = Date.now(); if (now - ckLast < 1500 || now - PAGE_T0 > 30000) return; ckLast = now;
    for (const b of document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')) {
      const t = ((b.textContent || b.value || b.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!t || !CK_NO_RE.test(t) || CK_YES_RE.test(t)) continue;
      const box = b.closest('dialog, [role="dialog"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="modal" i], section, form') || b.parentElement?.parentElement?.parentElement;
      if (!box || !CK_PAGE_RE.test((box.textContent || '').slice(0, 4000))) continue;
      if (!b.getClientRects().length) continue;
      ckClicks++;
      try { b.click(); } catch (_) {}
      return;
    }
  }
  function scan(root=document) {
    if (!enabled) return;
    enableStyle(); siteSpecific(root); if (!IS_YT) { textAdHeuristics(root); autoAgeGate(); autoCookieReject(); camAdHeuristics(); skipPlayerAds(); } handleYouTube();
  }
  function scheduleScan(root=document) {
    if (scheduled) return; scheduled = true;
    queueMicrotask(() => { scheduled = false; scan(root); });
  }
  function start() {
    if (!document.documentElement) return setTimeout(start, 0);
    if (enabled) { enableStyle(); sanitizeCurrentUrl(); scan(document); }
    const observer = new MutationObserver(muts => {
      if (!enabled) return;
      let root = document;
      for (const m of muts) { for (const n of m.addedNodes) { if (n.nodeType === 1) { root = n; break; } } }
      scheduleScan(root);
    });
    observer.observe(document.documentElement,{childList:true,subtree:true});
    setInterval(() => { if (enabled) { handleYouTube(); antiAdblock(); } }, location.hostname.endsWith('youtube.com') ? 250 : 1400);
  }

  API.storage.local.get({enabled:true,sponsorBlock:true}, data => { enabled=data.enabled!==false; sponsorEnabled=data.sponsorBlock!==false; start(); });
  API.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.enabled) { enabled=changes.enabled.newValue!==false; if (enabled) { enableStyle(); scan(document); } else disableStyle(); }
    if (changes.sponsorBlock) sponsorEnabled=changes.sponsorBlock.newValue!==false;
  });
})();
