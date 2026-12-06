// KeRo Chosen IDM v1.0.0 — MAIN World Network, Manifest, Live Segment & SPA Route Hook
(() => {
  if (window.__keroChosenHookV6) return;
  window.__keroChosenHookV6 = true;

  const CHANNEL = 'KERO_CHOSEN_HOOK_V6';
  const MAX_TEXT_SIZE = 2 * 1024 * 1024;
  let lastRouteKey = (window.location.href || '').split('#')[0];

  function emit(payload) {
    try {
      window.postMessage({
        channel: CHANNEL,
        pageUrl: window.location.href,
        ts: Date.now(),
        perfTime: performance.now(),
        ...payload
      }, window.location.origin);
    } catch (_) {}
  }

  function notifyRouteIfChanged() {
    const nextKey = (window.location.href || '').split('#')[0];
    if (nextKey && nextKey !== lastRouteKey) {
      lastRouteKey = nextKey;
      emit({ kind: 'route-change', url: window.location.href });
    }
  }

  // Hook SPA navigation (Next.js / React Router pushState / replaceState / popstate)
  try {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const r = origPush.apply(this, args);
      notifyRouteIfChanged();
      return r;
    };
    history.replaceState = function (...args) {
      const r = origReplace.apply(this, args);
      notifyRouteIfChanged();
      return r;
    };
    window.addEventListener('popstate', notifyRouteIfChanged);
  } catch (_) {}

  function isManifestOrSubUrl(url, ct = '') {
    if (!url || typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    const c = (ct || '').toLowerCase();
    if (/\.(m3u8|mpd|vtt|webvtt|srt|ttml|dfxp)($|\?)/i.test(lower)) return true;
    if (c.includes('mpegurl') || c.includes('dash+xml') || c.includes('text/vtt') || c.includes('ttml')) return true;
    return false;
  }

  function isMediaSegmentUrl(url, ct = '') {
    if (!url || typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    const c = (ct || '').toLowerCase();
    if (/\.(ts|m4s|cmfv|cmfa|cmft|m4f)($|\?)/i.test(lower)) return true;
    if (/\.(mp4|m4a|aac)($|\?)/i.test(lower) && /(seg|chunk|frag|part|init|\d{3,})/i.test(lower)) return true;
    if (c.includes('video/mp2t') || c.includes('video/iso.segment') || c.includes('audio/iso.segment')) return true;
    return false;
  }

  function isDirectMediaUrl(url, ct = '') {
    if (!url || typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    const c = (ct || '').toLowerCase();
    if (/\.(mp4|m4v|webm)($|\?)/i.test(lower) && !/(init|seg[-_]?\d+|chunk[-_]?\d+|frag[-_]?\d+)/i.test(lower)) return true;
    if (c.startsWith('video/mp4') || c.startsWith('video/webm')) return true;
    return false;
  }

  function isDrmUrl(url) {
    return /widevine|playready|fairplay|drm\/license|\/license(\?|$|\/)|clearkey/i.test(url || '');
  }

  // Detect EME / DRM
  try {
    if (navigator.requestMediaKeySystemAccess) {
      const origRequest = navigator.requestMediaKeySystemAccess.bind(navigator);
      navigator.requestMediaKeySystemAccess = function (keySystem, configs) {
        notifyRouteIfChanged();
        emit({ kind: 'drm-eme', keySystem: String(keySystem || '') });
        return origRequest(keySystem, configs);
      };
    }
  } catch (_) {}

  // Hook window.fetch
  try {
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      notifyRouteIfChanged();
      const reqPageUrl = window.location.href;
      const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
      if (isDrmUrl(reqUrl)) emit({ kind: 'drm-url', url: reqUrl, pageUrl: reqPageUrl });

      const promise = origFetch.apply(this, args);
      promise.then((resp) => {
        try {
          const finalUrl = resp.url || reqUrl;
          const ct = resp.headers?.get?.('content-type') || '';
          if (isDrmUrl(finalUrl)) emit({ kind: 'drm-url', url: finalUrl, pageUrl: reqPageUrl });

          if (isManifestOrSubUrl(finalUrl, ct)) {
            const clone = resp.clone();
            clone.text().then((text) => {
              emit({
                kind: 'resource',
                url: finalUrl,
                contentType: ct,
                text: (text && text.length <= MAX_TEXT_SIZE) ? text : '',
                pageUrl: reqPageUrl
              });
            }).catch(() => {
              emit({ kind: 'resource', url: finalUrl, contentType: ct, text: '', pageUrl: reqPageUrl });
            });
          } else if (isMediaSegmentUrl(finalUrl, ct)) {
            emit({ kind: 'segment', url: finalUrl, contentType: ct, pageUrl: reqPageUrl });
          } else if (isDirectMediaUrl(finalUrl, ct)) {
            emit({ kind: 'resource', url: finalUrl, contentType: ct, text: '', pageUrl: reqPageUrl });
          }
        } catch (_) {}
      }).catch(() => {});
      return promise;
    };
  } catch (_) {}

  // Hook XMLHttpRequest
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__keroUrl = typeof url === 'string' ? url : String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      try {
        notifyRouteIfChanged();
        const reqPageUrl = window.location.href;
        const startUrl = this.__keroUrl || '';
        if (isDrmUrl(startUrl)) emit({ kind: 'drm-url', url: startUrl, pageUrl: reqPageUrl });

        this.addEventListener('load', function () {
          try {
            const finalUrl = this.responseURL || startUrl;
            const ct = this.getResponseHeader('content-type') || '';
            if (isDrmUrl(finalUrl)) emit({ kind: 'drm-url', url: finalUrl, pageUrl: reqPageUrl });

            if (isManifestOrSubUrl(finalUrl, ct)) {
              let text = '';
              if (!this.responseType || this.responseType === 'text') {
                text = typeof this.responseText === 'string' ? this.responseText : '';
              } else if (this.responseType === 'arraybuffer' && this.response && this.response.byteLength <= MAX_TEXT_SIZE) {
                text = new TextDecoder('utf-8').decode(this.response);
              }
              emit({
                kind: 'resource',
                url: finalUrl,
                contentType: ct,
                text: text.length <= MAX_TEXT_SIZE ? text : '',
                pageUrl: reqPageUrl
              });
            } else if (isMediaSegmentUrl(finalUrl, ct)) {
              emit({ kind: 'segment', url: finalUrl, contentType: ct, pageUrl: reqPageUrl });
            } else if (isDirectMediaUrl(finalUrl, ct)) {
              emit({ kind: 'resource', url: finalUrl, contentType: ct, text: '', pageUrl: reqPageUrl });
            }
          } catch (_) {}
        });
      } catch (_) {}
      return origSend.apply(this, args);
    };
  } catch (_) {}
})();
