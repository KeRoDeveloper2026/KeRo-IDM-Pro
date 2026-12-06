// KeRo IDM Pro v1.0.0 — Universal Floating IDM Video Bar
// 1) On watch.thechosen.tv: 4-Layer Exact Active-Video Lock + Quality + Arabic Dub/Sub picker
// 2) On YouTube, Facebook, TikTok, Instagram, X, Vimeo & ANY <video> site: Instant Quality/MP3 download via KeRo IDM Pro (Rust)

if (!window.__keroIdmProContentV1Loaded) {
  window.__keroIdmProContentV1Loaded = true;

  const IS_CHOSEN = location.hostname === 'watch.thechosen.tv';
  const HOOK_CHANNEL = 'KERO_CHOSEN_HOOK_V6';
  const normalizeRoute = (u) => String(u || '').split('#')[0];

  const hookedResources = new Map();
  const recentSegments = [];
  let currentRouteKey = normalizeRoute(window.location.href);
  let routePerfCutoff = 0;
  let lastVideoSrc = '';
  let lastAppState = { connected: false, ffmpeg: false, nm3u8: false, ytdlp: false, activeJob: null };

  let overlayHost = null;
  let overlayShadow = null;
  let panelOpen = false;
  let overlayHiddenForVideo = false;
  let overlayState = {
    mode: 'ar_dub',
    parsed: null,
    matchInfo: null,
    directMp4: '',
    title: '',
    videoDuration: 0
  };

  function resetIfRouteChanged(targetUrl = window.location.href, perfTime = null) {
    const nextKey = normalizeRoute(targetUrl);
    if (nextKey && nextKey !== currentRouteKey) {
      currentRouteKey = nextKey;
      hookedResources.clear();
      recentSegments.length = 0;
      routePerfCutoff = typeof perfTime === 'number' ? perfTime : performance.now();
      overlayState.parsed = null;
      overlayState.matchInfo = null;
      overlayState.directMp4 = '';
      overlayHiddenForVideo = false;
      if (IS_CHOSEN) {
        chrome.runtime.sendMessage({ type: 'RESET_TAB_MEDIA', pageUrl: targetUrl }).catch(() => {});
      }
      if (panelOpen) {
        panelOpen = false;
        syncOverlayVisibility();
      }
    }
  }

  window.addEventListener('popstate', () => resetIfRouteChanged(window.location.href));

  document.addEventListener('loadstart', (e) => {
    if (e.target && e.target.tagName === 'VIDEO') {
      const src = e.target.currentSrc || e.target.src || '';
      if (src && src !== lastVideoSrc) {
        lastVideoSrc = src;
        recentSegments.length = 0;
        overlayState.parsed = null;
        overlayState.matchInfo = null;
      }
    }
  }, true);

  if (IS_CHOSEN) {
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || msg.channel !== HOOK_CHANNEL) return;

      if (msg.kind === 'route-change') {
        resetIfRouteChanged(msg.url || window.location.href, msg.perfTime);
        return;
      }
      resetIfRouteChanged(window.location.href);
      if (msg.pageUrl && normalizeRoute(msg.pageUrl) !== currentRouteKey) return;

      if (msg.kind === 'segment' && msg.url) {
        recentSegments.push({ url: msg.url, ts: msg.ts || Date.now() });
        if (recentSegments.length > 35) recentSegments.shift();
        return;
      }
      if (msg.kind === 'resource' && msg.url) {
        hookedResources.set(msg.url, { url: msg.url, contentType: msg.contentType || '', text: msg.text || '', ts: msg.ts || Date.now() });
        if (hookedResources.size > 80) {
          const fk = hookedResources.keys().next().value;
          if (fk) hookedResources.delete(fk);
        }
      }
    });
  }

  function isLargeVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 260 && r.height >= 150;
  }

  function getActiveVideo() {
    const vids = [...document.querySelectorAll('video')].filter(isLargeVisible);
    if (!vids.length) return null;
    // Prefer actively playing largest video
    vids.sort((a, b) => {
      const aPlay = !a.paused && !a.ended ? 1 : 0;
      const bPlay = !b.paused && !b.ended ? 1 : 0;
      if (aPlay !== bPlay) return bPlay - aPlay;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    return vids[0];
  }

  function extractPageTitle() {
    if (IS_CHOSEN) {
      const h = document.querySelector('h1, [data-testid="episode-title"], [class*="episode-title"]');
      const ht = h ? (h.textContent || '').replace(/\s+/g, ' ').trim() : '';
      const dt = (document.title || '').replace(/\s*\|\s*The Chosen.*$/i, '').trim();
      return ht || dt || 'The Chosen Episode';
    }
    return (document.title || 'Video').replace(/\s*[-|]\s*(YouTube|Facebook|Vimeo|TikTok|Instagram).*$/i, '').trim() || 'KeRo Video';
  }

  function formatDur(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  // =========================================================================
  // 4-Layer Exact Active-Video Matcher for watch.thechosen.tv
  // =========================================================================
  function getUrlPathPrefix(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const segs = u.pathname.split('/').filter(Boolean);
      return `${u.origin}/${segs.slice(0, Math.max(1, segs.length - 2)).join('/')}`;
    } catch (_) { return ''; }
  }

  function getUrlBasename(rawUrl) {
    try { return new URL(rawUrl).pathname.split('/').pop() || ''; }
    catch (_) { return ''; }
  }

  function collectPageResources() {
    resetIfRouteChanged(window.location.href);
    const map = new Map();
    for (const [url, item] of hookedResources.entries()) map.set(url, item);
    try {
      const originTs = performance.timeOrigin || (Date.now() - performance.now());
      for (const e of (performance.getEntriesByType('resource') || [])) {
        if (!e?.name) continue;
        if (routePerfCutoff > 0 && (e.startTime || 0) < routePerfCutoff) continue;
        if (/\.(m3u8|mpd|vtt|webvtt|srt|ttml|mp4|m4a|webm)($|\?)/i.test(e.name)) {
          if (!map.has(e.name)) map.set(e.name, { url: e.name, contentType: '', text: '', ts: Math.round(originTs + (e.startTime || 0)) });
        }
      }
    } catch (_) {}
    return [...map.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }

  function collectRecentSegments() {
    const out = recentSegments.map((s) => s.url);
    try {
      const entries = (performance.getEntriesByType('resource') || [])
        .filter((e) => e?.name && (routePerfCutoff === 0 || (e.startTime || 0) >= routePerfCutoff))
        .filter((e) => /\.(ts|m4s|cmfv|cmfa|m4f)($|\?)/i.test(e.name))
        .slice(-20)
        .map((e) => e.name);
      for (const u of entries) if (!out.includes(u)) out.push(u);
    } catch (_) {}
    return out.slice(-30);
  }

  async function fetchTextSmart(url) {
    const cached = hookedResources.get(url);
    if (cached?.text) return { ok: true, text: cached.text, finalUrl: url };
    try {
      const r = await fetch(url, { credentials: 'include' });
      if (r.ok) return { ok: true, text: await r.text(), finalUrl: r.url || url };
    } catch (_) {}
    const bgRes = await chrome.runtime.sendMessage({ type: 'FETCH_TEXT', url });
    if (bgRes?.ok && bgRes.text) return bgRes;
    throw new Error('تعذر تحميل قائمة البث.');
  }

  async function findExactChosenStream() {
    resetIfRouteChanged(window.location.href);
    const vid = getActiveVideo();
    const videoDur = (vid && Number.isFinite(vid.duration) && vid.duration > 10) ? vid.duration : 0;

    const pageRes = collectPageResources();
    const bgRes = await chrome.runtime.sendMessage({
      type: 'MERGE_PAGE_RESOURCES',
      pageUrl: window.location.href,
      items: pageRes.map((x) => ({ url: x.url, contentType: x.contentType || '', ts: x.ts || 0 }))
    }).catch(() => null);
    const captured = bgRes?.data || { hls: [], dash: [], mp4: [], audio: [], subtitles: [], drm: [] };

    const liveSegs = collectRecentSegments();
    const livePrefixes = new Set(liveSegs.map(getUrlPathPrefix).filter(Boolean));
    const liveNames = new Set(liveSegs.map(getUrlBasename).filter((x) => x.length >= 6));

    const candidates = [];
    const seen = new Set();
    const addCand = (url, proto, kind, ts) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      candidates.push({ url, proto, kind, ts: ts || 0 });
    };

    const hlsSorted = [...(captured.hls || [])].sort((a, b) => (b.ts || 0) - (a.ts || 0));
    for (const x of hlsSorted.filter((i) => i.kind === 'hls-master')) addCand(x.url, 'hls', x.kind, x.ts);
    for (const x of hlsSorted.filter((i) => i.kind === 'hls')) addCand(x.url, 'hls', x.kind, x.ts);
    for (const x of [...(captured.dash || [])].sort((a, b) => (b.ts || 0) - (a.ts || 0))) addCand(x.url, 'dash', 'dash', x.ts);

    let best = null;
    const maxTs = candidates.reduce((m, c) => Math.max(m, c.ts || 0), 1);

    for (let idx = 0; idx < Math.min(6, candidates.length); idx++) {
      const cand = candidates[idx];
      try {
        const res = await fetchTextSmart(cand.url);
        if (!res?.text) continue;
        let parsed = null;
        if (cand.proto === 'hls' && res.text.includes('#EXTM3U')) {
          parsed = window.KeRoStream.parseHlsMaster(res.text, res.finalUrl || cand.url);
          if (!parsed.isMaster || (!parsed.variants.length && !parsed.audioTracks.length)) continue;
        } else if (cand.proto === 'dash' && res.text.includes('<MPD')) {
          parsed = window.KeRoStream.parseDashManifest(res.text, res.finalUrl || cand.url);
          if (!parsed || !parsed.variants.length) continue;
        } else continue;

        let score = 0;
        let segMatch = false;
        let durMatch = false;
        let playlistDur = parsed.durationSec || 0;

        const mPref = getUrlPathPrefix(parsed.masterUrl);
        const vPrefs = parsed.variants.map((v) => getUrlPathPrefix(v.url)).filter(Boolean);
        if ((mPref && livePrefixes.has(mPref)) || vPrefs.some((vp) => livePrefixes.has(vp)) || liveSegs.some((s) => mPref && s.startsWith(mPref))) {
          segMatch = true;
          score += 2000;
        }

        if (parsed.protocol === 'hls' && parsed.variants.length > 0) {
          try {
            const vRes = await fetchTextSmart(parsed.variants[0].url);
            if (vRes?.text && vRes.text.includes('#EXTINF')) {
              playlistDur = window.KeRoStream.sumHlsPlaylistDuration(vRes.text);
              if (!segMatch && liveNames.size > 0) {
                for (const name of liveNames) {
                  if (vRes.text.includes(name)) { segMatch = true; score += 2200; break; }
                }
              }
            }
          } catch (_) {}
        }

        if (videoDur > 30 && playlistDur > 30) {
          const diff = Math.abs(playlistDur - videoDur);
          if (diff <= 5) { durMatch = true; score += 1200; }
          else if (diff <= 15) { durMatch = true; score += 500; }
          else if (diff > 25) { score -= 1200; }
        }

        if (cand.ts > 0 && maxTs > 0) score += Math.round((cand.ts / maxTs) * 100) - idx * 5;

        parsed.durationSec = playlistDur || videoDur || parsed.durationSec || 0;
        const entry = { parsed, score, matchInfo: { verified: segMatch || durMatch, durationSec: playlistDur || videoDur } };
        if (!best || entry.score > best.score) best = entry;
        if (segMatch && durMatch) break;
      } catch (_) {}
    }

    const directMp4 = (vid?.currentSrc && /^https?:\/\/.*\.mp4($|\?)/i.test(vid.currentSrc)) ? vid.currentSrc : (captured.mp4?.[0]?.url || '');
    return { parsed: best?.parsed || null, matchInfo: best?.matchInfo || null, directMp4, title: extractPageTitle(), videoDuration: videoDur };
  }

  async function fetchSubtitleSrt(subTrack) {
    const res = await fetchTextSmart(subTrack.url);
    let finalVtt = res.text;
    if (res.text.includes('#EXTM3U')) {
      const pl = window.KeRoStream.parseHlsMediaPlaylist(res.text, res.finalUrl || subTrack.url);
      const segs = [];
      for (let i = 0; i < pl.segments.length; i += 6) {
        const batch = pl.segments.slice(i, i + 6);
        segs.push(...(await Promise.all(batch.map((s) => fetchTextSmart(s.url).then((r) => r.text)))));
      }
      finalVtt = window.KeRoStream.mergeVttSegments(segs);
    }
    return window.KeRoStream.vttToSrt(finalVtt);
  }

  // =========================================================================
  // Floating Shadow-DOM IDM Video Bar
  // =========================================================================
  function $s(id) { return overlayShadow ? overlayShadow.getElementById(id) : null; }

  function createOverlayIfNeeded() {
    if (overlayHost && overlayHost.isConnected) return;
    overlayHost = document.createElement('div');
    overlayHost.id = 'kero-idm-pro-overlay';
    overlayHost.style.cssText = 'position:fixed;z-index:2147483640;top:14px;right:18px;pointer-events:none;font-family:Tahoma,Segoe UI,Arial,sans-serif;';
    overlayShadow = overlayHost.attachShadow({ mode: 'open' });
    const logoUrl = chrome.runtime.getURL('icons/icon128.png');

    overlayShadow.innerHTML = `
<style>
  *{box-sizing:border-box;margin:0;padding:0;font-family:Tahoma,'Segoe UI',Arial,sans-serif}
  .wrap{direction:rtl;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none}
  .pill{pointer-events:auto;display:inline-flex;align-items:center;gap:7px;padding:6px 12px 6px 9px;border-radius:999px;cursor:pointer;background:rgba(9,17,34,.9);backdrop-filter:blur(10px);border:1.5px solid rgba(33,212,253,.55);color:#eef6ff;box-shadow:0 6px 24px rgba(0,0,0,.55);transition:all .16s;opacity:.86;user-select:none}
  .pill:hover,.pill.is-open{opacity:1;border-color:#23d48f;transform:translateY(-1px)}
  .pill img{width:22px;height:22px;border-radius:6px;display:block}
  .pill-txt{font-size:11.5px;font-weight:700;white-space:nowrap}
  .pill-sub{font-size:10px;color:#5ef2b8;font-weight:700;background:rgba(31,109,84,.45);padding:2px 7px;border-radius:999px;display:none}
  .pill-sub.show{display:inline-block}
  .pill-hide{border:0;background:transparent;color:#8fa6c9;font-size:13px;cursor:pointer;padding:0 2px}
  .pill-hide:hover{color:#ff8f9c}
  .panel{pointer-events:auto;width:348px;max-width:92vw;background:rgba(11,19,37,.97);backdrop-filter:blur(14px);border:1px solid #2b4d78;border-radius:16px;padding:13px;color:#edf4ff;box-shadow:0 20px 54px rgba(0,0,0,.78);display:none;flex-direction:column;gap:9px}
  .panel.open{display:flex}
  .p-head{display:flex;align-items:center;gap:9px;padding-bottom:8px;border-bottom:1px solid #1e3354}
  .p-head img{width:32px;height:32px;border-radius:9px;flex-shrink:0}
  .p-tw{min-width:0;flex:1}
  .p-title{font-size:12.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .p-match{font-size:10px;margin-top:2px;color:#93aecf}
  .m-ok{color:#5ef2b8;font-weight:700}
  .m-warn{color:#ffd073;font-weight:700}
  .p-btn{width:28px;height:28px;border-radius:8px;border:1px solid #2a476e;background:#142642;color:#7de3ff;cursor:pointer;font-size:13px;font-weight:700}
  .app-strip{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:9px;background:#0d1c33;border:1px solid #233c60;font-size:10.5px}
  .app-strip.ok{border-color:#1f7a5a;background:#0c2623;color:#66f2ba}
  .app-strip.off{border-color:#785522;background:#241c12;color:#ffd073}
  .mini-link{border:1px solid #2f5885;background:#162d4d;color:#d6f0ff;border-radius:7px;padding:3px 8px;font-size:10px;font-weight:700;cursor:pointer}
  .modes{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
  .m-btn{border:1px solid #263f64;background:#091224;color:#a9c0df;border-radius:9px;padding:7px 4px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:2px}
  .m-btn b{font-size:11px;color:#e8f3ff}
  .m-btn small{font-size:9px;color:#7f98bc}
  .m-btn.active{border-color:#23c98a;background:#0e2e2a}
  .m-btn.active b{color:#5ef2b8}
  .lbl{font-size:10px;color:#9ab1cf;margin-bottom:3px;display:block}
  .sel{width:100%;padding:7px 9px;border-radius:8px;border:1px solid #2b456d;background:#081020;color:#eef6ff;font-size:11.5px;outline:none}
  .grid2{display:grid;grid-template-columns:1.15fr .85fr;gap:6px}
  .hidden{display:none!important}
  .cta{width:100%;border:0;border-radius:10px;padding:10px 12px;background:linear-gradient(90deg,#1fd48f,#18b8d5);color:#041812;font-size:12.5px;font-weight:800;cursor:pointer;box-shadow:0 4px 18px rgba(31,212,143,.3)}
  .cta:disabled{opacity:.45;cursor:not-allowed}
  .msg{font-size:10.5px;color:#b8d0ee;line-height:1.5;min-height:16px}
  .msg.err{color:#ff9ea9}
  .msg.ok{color:#5ef2b8}
</style>
<div class="wrap">
  <div id="pill" class="pill" title="KeRo IDM Pro — تحميل هذا الفيديو">
    <img src="${logoUrl}" alt="KeRo">
    <span class="pill-txt">⬇ تحميل عبر KeRo IDM ▾</span>
    <span id="pillSub" class="pill-sub">0%</span>
    <button id="pillHide" class="pill-hide" type="button" title="إخفاء مؤقتاً">×</button>
  </div>
  <div id="panel" class="panel">
    <div class="p-head">
      <img src="${logoUrl}" alt="KeRo">
      <div class="p-tw">
        <div id="pTitle" class="p-title">جارٍ الفحص...</div>
        <div id="pMatch" class="p-match">KeRo IDM Pro</div>
      </div>
      <button id="pRescan" class="p-btn" type="button" title="إعادة فحص">↻</button>
      <button id="pClose" class="p-btn" type="button" title="إغلاق">✕</button>
    </div>

    <div id="appStrip" class="app-strip">
      <span id="appTxt">جارٍ فحص KeRo IDM Pro...</span>
      <button id="openAppBtn" class="mini-link" type="button">🖥 فتح البرنامج</button>
    </div>

    <!-- Mode A: watch.thechosen.tv Rich Dub/Sub Picker -->
    <div id="chosenBox" class="hidden">
      <div class="modes">
        <button type="button" class="m-btn active" data-mode="ar_dub"><b>🎙️ مدبلج عربي</b><small>فيديو + دبلجة</small></button>
        <button type="button" class="m-btn" data-mode="ar_sub"><b>📝 مترجم عربي</b><small>أصلي + SRT</small></button>
        <button type="button" class="m-btn" data-mode="ar_both"><b>🎬 الاثنين معاً</b><small>دبلجة + ترجمة</small></button>
      </div>
      <div style="margin-top:7px"><label class="lbl">جودة الفيديو</label><select id="qSel" class="sel"></select></div>
      <div style="margin-top:6px"><label class="lbl">لغة الصوت (الدبلجة)</label><select id="aSel" class="sel"></select></div>
      <div id="sWrap" style="margin-top:6px" class="hidden"><label class="lbl">ملف الترجمة (.SRT)</label><select id="sSel" class="sel"></select></div>
      <div class="grid2" style="margin-top:6px">
        <div>
          <label class="lbl">المحرك</label>
          <select id="eSel" class="sel">
            <option value="nm3u8">🚀 N_m3u8DL-RE</option>
            <option value="ffmpeg">🎬 FFmpeg مباشر</option>
          </select>
        </div>
        <div>
          <label class="lbl">الاتصالات</label>
          <select id="tSel" class="sel">
            <option value="8">8 اتصالات</option>
            <option value="16" selected>16 اتصال</option>
            <option value="24">24 اتصال</option>
            <option value="32">32 (أقصى سرعة)</option>
          </select>
        </div>
      </div>
    </div>

    <!-- Mode B: Universal Site Video Picker (YouTube, Facebook, TikTok, etc.) -->
    <div id="universalBox" class="hidden">
      <label class="lbl">جودة التحميل</label>
      <select id="uQualSel" class="sel">
        <option value="best" selected>أعلى جودة متاحة (MP4)</option>
        <option value="2160p">4K UHD (2160p)</option>
        <option value="1080p">Full HD (1080p)</option>
        <option value="720p">HD (720p)</option>
        <option value="480p">480p</option>
        <option value="audio_mp3">🎵 صوت فقط (MP3)</option>
      </select>
    </div>

    <button id="goBtn" class="cta" type="button">🚀 تحميل الآن عبر KeRo IDM Pro</button>
    <div id="pMsg" class="msg"></div>
  </div>
</div>
`;
    (document.fullscreenElement || document.body).appendChild(overlayHost);

    $s('pill').addEventListener('click', (e) => {
      if (e.target.id === 'pillHide') return;
      panelOpen = !panelOpen;
      syncOverlayVisibility();
      if (panelOpen) refreshOverlayPanel();
    });
    $s('pillHide').addEventListener('click', (e) => { e.stopPropagation(); overlayHiddenForVideo = true; panelOpen = false; syncOverlayVisibility(); });
    $s('pClose').addEventListener('click', () => { panelOpen = false; syncOverlayVisibility(); });
    $s('pRescan').addEventListener('click', refreshOverlayPanel);
    $s('openAppBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'IDM_CONTROL', action: 'show' }).catch(() => {}));
    overlayShadow.querySelectorAll('.m-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        overlayShadow.querySelectorAll('.m-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        overlayState.mode = btn.dataset.mode;
        applyChosenModeDefaults();
      });
    });
    $s('goBtn').addEventListener('click', handleDownloadClick);
    repositionOverlay();
  }

  function syncOverlayVisibility() {
    if (!overlayHost || !overlayShadow) return;
    const vid = getActiveVideo();
    if (!vid || overlayHiddenForVideo) { overlayHost.style.display = 'none'; return; }
    overlayHost.style.display = 'block';
    $s('panel').classList.toggle('open', panelOpen);
    $s('pill').classList.toggle('is-open', panelOpen);
  }

  function repositionOverlay() {
    if (!overlayHost) return;
    const targetParent = document.fullscreenElement || document.body;
    if (overlayHost.parentElement !== targetParent) targetParent.appendChild(overlayHost);
    const vid = getActiveVideo();
    if (!vid || overlayHiddenForVideo) { overlayHost.style.display = 'none'; return; }
    const r = vid.getBoundingClientRect();
    if (r.width < 260 || r.height < 150 || r.bottom < 0 || r.top > window.innerHeight) { overlayHost.style.display = 'none'; return; }
    overlayHost.style.display = 'block';
    overlayHost.style.top = `${Math.max(10, Math.round(r.top + 12))}px`;
    overlayHost.style.right = `${Math.max(12, Math.round(window.innerWidth - r.right + 14))}px`;
  }

  function renderAppBanner(app) {
    lastAppState = app || { connected: false };
    if (!overlayShadow) return;
    const strip = $s('appStrip');
    strip.classList.remove('ok', 'off');
    if (lastAppState.connected) {
      strip.classList.add('ok');
      $s('appTxt').textContent = '● KeRo IDM Pro (Rust) متصل ✓';
    } else {
      strip.classList.add('off');
      $s('appTxt').textContent = '● افتح KeRo IDM Pro من سطح المكتب';
    }
    const job = lastAppState.activeJob;
    const pSub = $s('pillSub');
    if (job && (job.status === 'running' || job.status === 'paused')) {
      pSub.textContent = job.status === 'paused' ? `⏸ ${job.percent}%` : `${job.percent}% · ${job.speed_mbs || 0} MB/s`;
      pSub.classList.add('show');
    } else if (job?.status === 'done') {
      pSub.textContent = '✓ اكتمل';
      pSub.classList.add('show');
    } else {
      pSub.classList.remove('show');
    }
  }

  function applyChosenModeDefaults() {
    const ps = overlayState.parsed;
    if (!ps || !overlayShadow) return;
    $s('sWrap').classList.toggle('hidden', overlayState.mode === 'ar_dub');
    if (ps.audioTracks?.length) {
      const idx = (overlayState.mode === 'ar_sub')
        ? window.KeRoStream.findPreferredEnglishTrack(ps.audioTracks)
        : window.KeRoStream.findPreferredArabicTrack(ps.audioTracks, true);
      if (idx >= 0) $s('aSel').value = String(idx);
    }
    if ((overlayState.mode === 'ar_sub' || overlayState.mode === 'ar_both') && ps.subtitleTracks?.length) {
      const sIdx = window.KeRoStream.findPreferredArabicTrack(ps.subtitleTracks, false);
      if (sIdx >= 0) $s('sSel').value = String(sIdx);
    }
  }

  async function refreshOverlayPanel() {
    if (!overlayShadow) return;
    chrome.runtime.sendMessage({ type: 'PING_IDM_APP' }).then((r) => { if (r?.app) renderAppBanner(r.app); }).catch(() => {});

    if (!IS_CHOSEN) {
      $s('chosenBox').classList.add('hidden');
      $s('universalBox').classList.remove('hidden');
      const vid = getActiveVideo();
      overlayState.title = extractPageTitle();
      overlayState.directMp4 = (vid?.currentSrc && /^https?:\/\/.*\.(mp4|webm)($|\?)/i.test(vid.currentSrc)) ? vid.currentSrc : '';
      $s('pTitle').textContent = overlayState.title;
      $s('pMatch').innerHTML = overlayState.directMp4
        ? '<span class="m-ok">✓ فيديو مباشر جاهز للتحميل متعدد الاتصالات</span>'
        : '<span class="m-ok">✓ جاهز للتحميل عبر yt-dlp + FFmpeg</span>';
      $s('goBtn').disabled = false;
      $s('pMsg').textContent = 'اختر الجودة واضغط تحميل لإرساله مباشرةً إلى برنامج KeRo IDM Pro.';
      return;
    }

    $s('universalBox').classList.add('hidden');
    $s('chosenBox').classList.remove('hidden');
    $s('pMsg').className = 'msg';
    $s('pMsg').textContent = 'جارٍ مطابقة الفيديو المشغّل حالياً...';
    $s('goBtn').disabled = true;

    const found = await findExactChosenStream();
    overlayState.parsed = found.parsed;
    overlayState.matchInfo = found.matchInfo;
    overlayState.directMp4 = found.directMp4;
    overlayState.title = found.title;
    overlayState.videoDuration = found.videoDuration;
    $s('pTitle').textContent = found.title;

    const ps = found.parsed;
    if (ps) {
      const dur = formatDur(found.matchInfo?.durationSec || found.videoDuration);
      $s('pMatch').innerHTML = found.matchInfo?.verified
        ? `<span class="m-ok">✓ متطابق 100% مع الفيديو المشغّل${dur ? ' (' + dur + ')' : ''}</span>`
        : `<span class="m-warn">⚠ شغّل الفيديو ثانية ثم اضغط ↻ للتأكيد${dur ? ' (' + dur + ')' : ''}</span>`;

      const qSel = $s('qSel');
      qSel.replaceChildren();
      ps.variants.forEach((v, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        const est = window.KeRoStream.formatSizeEstimate((v.bandwidth || 0) + 128000, ps.durationSec || found.videoDuration);
        opt.textContent = `${v.label}${est ? '  (' + est + ')' : ''}`;
        qSel.append(opt);
      });
      const idx1080 = ps.variants.findIndex((v) => v.height === 1080);
      if (idx1080 >= 0) qSel.value = String(idx1080);

      const aSel = $s('aSel');
      aSel.replaceChildren();
      if (ps.audioTracks.length) {
        const indexed = ps.audioTracks.map((a, i) => ({ a, i })).sort((x, y) => {
          const xAr = /عرب|arab|^ar([-_]|$)/i.test(`${x.a.name} ${x.a.language}`) ? 0 : 1;
          const yAr = /عرب|arab|^ar([-_]|$)/i.test(`${y.a.name} ${y.a.language}`) ? 0 : 1;
          return xAr !== yAr ? xAr - yAr : x.i - y.i;
        });
        for (const { a, i } of indexed) {
          const opt = document.createElement('option');
          opt.value = String(i);
          opt.textContent = `${/عرب|arab|^ar/i.test(`${a.name} ${a.language}`) ? '★ ' : ''}${a.name}${a.language ? ' (' + a.language + ')' : ''}`;
          aSel.append(opt);
        }
      } else {
        const opt = document.createElement('option');
        opt.value = ''; opt.textContent = 'الصوت مدمج مع الفيديو';
        aSel.append(opt);
      }

      const sSel = $s('sSel');
      sSel.replaceChildren();
      if (ps.subtitleTracks.length) {
        const indexed = ps.subtitleTracks.map((s, i) => ({ s, i })).sort((x, y) => {
          const xAr = /عرب|arab|^ar([-_]|$)/i.test(`${x.s.name} ${x.s.language}`) ? 0 : 1;
          const yAr = /عرب|arab|^ar([-_]|$)/i.test(`${y.s.name} ${y.s.language}`) ? 0 : 1;
          return xAr !== yAr ? xAr - yAr : x.i - y.i;
        });
        for (const { s, i } of indexed) {
          const opt = document.createElement('option');
          opt.value = String(i);
          opt.textContent = `${/عرب|arab|^ar/i.test(`${s.name} ${s.language}`) ? '★ ' : ''}${s.name}${s.language ? ' (' + s.language + ')' : ''}`;
          sSel.append(opt);
        }
      } else {
        const opt = document.createElement('option');
        opt.value = ''; opt.textContent = 'لا توجد ترجمة مرصودة';
        sSel.append(opt);
      }

      applyChosenModeDefaults();
      $s('goBtn').disabled = Boolean(ps.drm);
      $s('pMsg').textContent = ps.drm ? '⚠ هذا الفيديو محمي بتشفير DRM.' : 'اختر الجودة واللغة واضغط تحميل لإرساله لبرنامج KeRo IDM Pro.';
    } else if (found.directMp4) {
      $s('pMatch').innerHTML = '<span class="m-ok">✓ فيديو MP4 مباشر جاهز للتحميل</span>';
      $s('goBtn').disabled = false;
      $s('pMsg').textContent = 'اضغط تحميل لإرسال ملف MP4 مباشرةً إلى KeRo IDM Pro.';
    } else {
      $s('pMatch').innerHTML = '<span class="m-warn">لم يُرصد البث بعد</span>';
      $s('pMsg').textContent = 'شغّل الفيديو لثانية (أو اضغط F5) ثم اضغط ↻ بالأعلى.';
    }
  }

  async function handleDownloadClick() {
    const goBtn = $s('goBtn');
    const msgEl = $s('pMsg');
    goBtn.disabled = true;

    try {
      const vid = getActiveVideo();
      if (vid && !vid.paused) try { vid.pause(); } catch (_) {}

      const safeTitle = window.KeRoStream.sanitizeFilename(overlayState.title || 'KeRo-Video');

      if (!IS_CHOSEN) {
        const q = $s('uQualSel').value;
        const payload = overlayState.directMp4
          ? { direct_url: overlayState.directMp4, url: overlayState.directMp4, title: overlayState.title, filename_base: safeTitle, category: 'video', engine: 'http_multi', referer: location.href }
          : { url: location.href, title: overlayState.title, filename_base: safeTitle, category: q === 'audio_mp3' ? 'audio' : 'video', engine: 'ytdlp', ytdlp_format: q, quality_label: q === 'best' ? 'أعلى جودة' : q, referer: location.href };
        const res = await chrome.runtime.sendMessage({ type: 'START_IDM_DOWNLOAD', payload });
        if (!res?.ok) throw new Error(res?.error || 'تأكد من فتح KeRo IDM Pro.');
        msgEl.className = 'msg ok';
        msgEl.textContent = 'تم الإرسال إلى KeRo IDM Pro وبدأ التحميل ✓';
        return;
      }

      const ps = overlayState.parsed;
      if (!ps && overlayState.directMp4) {
        const res = await chrome.runtime.sendMessage({
          type: 'START_IDM_DOWNLOAD',
          payload: { direct_url: overlayState.directMp4, url: overlayState.directMp4, title: overlayState.title, filename_base: safeTitle, category: 'thechosen', engine: 'http_multi', referer: 'https://watch.thechosen.tv/' }
        });
        if (!res?.ok) throw new Error(res?.error || 'تأكد من فتح KeRo IDM Pro.');
        msgEl.className = 'msg ok';
        msgEl.textContent = 'تم الإرسال إلى KeRo IDM Pro ✓';
        return;
      }

      if (!ps) return;
      const variant = ps.variants[Number($s('qSel').value) || 0] || ps.variants[0];
      const aVal = $s('aSel').value;
      const audio = aVal !== '' ? ps.audioTracks[Number(aVal)] : null;
      const sVal = $s('sSel').value;
      const sub = sVal !== '' ? ps.subtitleTracks[Number(sVal)] : null;
      const includeSub = (overlayState.mode === 'ar_sub' || overlayState.mode === 'ar_both') && Boolean(sub?.url);

      let srtContent = '';
      if (includeSub) {
        msgEl.className = 'msg';
        msgEl.textContent = 'جارٍ تجهيز الترجمة العربية (.SRT)...';
        try { srtContent = await fetchSubtitleSrt(sub); } catch (_) {}
      }

      const modeTag = overlayState.mode === 'ar_dub' ? 'مدبلج-عربي' : (overlayState.mode === 'ar_both' ? 'مدبلج-مترجم' : 'مترجم-عربي');
      const modeLabel = overlayState.mode === 'ar_dub' ? 'مدبلج عربي' : (overlayState.mode === 'ar_both' ? 'مدبلج + مترجم' : 'مترجم عربي');
      const qTag = (variant?.label || '').match(/\d{3,4}p/i)?.[0] || '';
      const filenameBase = `${safeTitle}_${modeTag}${qTag ? '_' + qTag : ''}`;
      const isArAudio = /عرب|arab|^ar([-_]|$)/i.test(`${audio?.name || ''} ${audio?.language || ''}`);

      const res = await chrome.runtime.sendMessage({
        type: 'START_IDM_DOWNLOAD',
        payload: {
          url: variant ? variant.url : ps.masterUrl,
          title: overlayState.title,
          filename_base: filenameBase,
          category: 'thechosen',
          mode_label: modeLabel,
          quality_label: variant?.label || '',
          engine: $s('eSel').value,
          threads: Number($s('tSel').value) || 16,
          audio_lang3: isArAudio ? 'ara' : 'eng',
          duration_sec: ps.durationSec || overlayState.videoDuration || 0,
          srt_content: srtContent,
          referer: 'https://watch.thechosen.tv/',
          video_spec: { protocol: variant?.protocol || ps.protocol, url: variant ? variant.url : ps.masterUrl },
          audio_spec: audio ? { protocol: audio.protocol, url: audio.url } : null
        }
      });

      if (!res?.ok) throw new Error(res?.error || 'تأكد من فتح KeRo IDM Pro من سطح المكتب.');
      msgEl.className = 'msg ok';
      msgEl.textContent = 'بدأ التحميل الآن داخل KeRo IDM Pro ✓';
    } catch (err) {
      msgEl.className = 'msg err';
      msgEl.textContent = err?.message || String(err);
    } finally {
      goBtn.disabled = false;
    }
  }

  function tickOverlay() {
    resetIfRouteChanged(window.location.href);
    const vid = getActiveVideo();
    if (vid) { createOverlayIfNeeded(); repositionOverlay(); }
    else if (overlayHost) overlayHost.style.display = 'none';
  }

  setInterval(tickOverlay, 1000);
  window.addEventListener('resize', repositionOverlay, { passive: true });
  window.addEventListener('scroll', repositionOverlay, { passive: true });
  document.addEventListener('fullscreenchange', () => setTimeout(repositionOverlay, 120));

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'IDM_STATE_UPDATE') { renderAppBanner(msg.app); sendResponse({ ok: true }); return true; }
    if (msg?.type === 'OPEN_FLOATING_PANEL') {
      overlayHiddenForVideo = false;
      createOverlayIfNeeded();
      panelOpen = true;
      syncOverlayVisibility();
      repositionOverlay();
      refreshOverlayPanel();
      sendResponse({ ok: true });
      return true;
    }
  });
}
