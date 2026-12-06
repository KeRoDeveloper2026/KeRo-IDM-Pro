// KeRo IDM Pro v1.0.0 — Background Service Worker
// Bridges Chrome/Edge/Brave to the Rust Desktop App (http://127.0.0.1:47821)
// Includes: Auto-Catch browser downloads (like IDM) + watch.thechosen.tv media sniffer

const IDM_API = 'http://127.0.0.1:47821';
const CHOSEN_ORIGIN = 'https://watch.thechosen.tv/';
const CATCH_EXTS = /\.(mp4|mkv|webm|avi|mov|mp3|m4a|flac|zip|rar|7z|tar|gz|iso|exe|msi|apk|pdf|docx?|xlsx?|pptx?)($|\?)/i;
const SESSION_MEDIA_KEY = 'kero_idm_media_v1';

const chosenTabs = new Map();
const mediaByTab = new Map();
let autoCatchEnabled = true;
let appConnected = false;
let pollTimer = null;

function emptyBucket(url = '') {
  return { pageUrl: url, updatedAt: Date.now(), hls: [], dash: [], mp4: [], audio: [], subtitles: [], drm: [] };
}

function normalizeRouteKey(u) {
  return String(u || '').split('#')[0];
}

function updateBadge(text, bgColor = '#18b8d5') {
  try {
    chrome.action.setBadgeText({ text: String(text || '') });
    if (text) {
      chrome.action.setBadgeBackgroundColor({ color: bgColor });
      if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ color: '#04121f' });
    }
  } catch (_) {}
}

chrome.storage.local.get('kero_auto_catch').then((d) => {
  if (typeof d?.kero_auto_catch === 'boolean') autoCatchEnabled = d.kero_auto_catch;
}).catch(() => {});

async function callApi(path, method = 'GET', bodyObj = null, timeoutMs = 2000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const opts = { method, signal: ctrl.signal, headers: { 'Content-Type': 'application/json' } };
    if (bodyObj !== null && method === 'POST') opts.body = JSON.stringify(bodyObj);
    const resp = await fetch(`${IDM_API}${path}`, opts);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    appConnected = true;
    return { ok: true, data };
  } catch (err) {
    appConnected = false;
    return { ok: false, error: err?.message || 'برنامج KeRo IDM Pro غير مفتوح حالياً.' };
  } finally {
    clearTimeout(timer);
  }
}

function broadcastStatus(info) {
  const job = info?.activeJob || null;
  if (job?.status === 'running') updateBadge(`${job.percent || 0}%`, '#18b8d5');
  else if (job?.status === 'paused') updateBadge('⏸', '#f5a623');
  else if (job?.status === 'done') updateBadge('✓', '#23c98a');
  else updateBadge('');

  chrome.runtime.sendMessage({ type: 'IDM_STATE_UPDATE', app: info }).catch(() => {});
  for (const tid of chosenTabs.keys()) {
    chrome.tabs.sendMessage(tid, { type: 'IDM_STATE_UPDATE', app: info }).catch(() => {});
  }
}

function ensurePoller() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    const res = await callApi('/api/status', 'GET', null, 1800);
    if (!res.ok) {
      broadcastStatus({ connected: false, activeJob: null, jobs: [] });
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }
    const info = { connected: true, ...res.data };
    broadcastStatus(info);
    const active = info.activeJob;
    const busy = info.toolInstall?.running || (active && (active.status === 'running' || active.status === 'paused'));
    if (!busy) {
      clearInterval(pollTimer);
      pollTimer = null;
      if (active?.status === 'done') setTimeout(() => updateBadge(''), 8000);
    }
  }, 1100);
}

// =========================================================================
// IDM-Style Automatic Browser Download Interceptor
// =========================================================================
chrome.downloads.onCreated.addListener(async (item) => {
  if (!autoCatchEnabled) return;
  const url = item.finalUrl || item.url || '';
  if (!/^https?:\/\//i.test(url)) return;
  if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return;
  const fname = item.filename || '';
  if (!CATCH_EXTS.test(url) && !CATCH_EXTS.test(fname)) return;
  if (item.fileSize > 0 && item.fileSize < 512 * 1024) return; // Let tiny files (<512 KB) download in Chrome

  // Verify KeRo IDM Pro is running before intercepting
  const ping = await callApi('/api/status', 'GET', null, 900);
  if (!ping.ok || ping.data?.settings?.auto_catch_browser === false) return;

  try {
    chrome.downloads.cancel(item.id, () => {
      chrome.downloads.erase({ id: item.id }, () => {});
    });
    const cleanName = fname ? fname.split(/[\\/]/).pop() : '';
    await callApi('/api/download', 'POST', {
      direct_url: url,
      url,
      title: cleanName || null,
      filename_base: cleanName || null,
      referer: item.referrer || '',
      engine: 'http_multi',
      bring_to_front: false
    }, 2500);
    ensurePoller();
  } catch (_) {}
});

// =========================================================================
// Media Sniffer for watch.thechosen.tv
// =========================================================================
function normalizeUrlForDedup(rawUrl) {
  try { const u = new URL(rawUrl); return `${u.origin}${u.pathname}`; }
  catch (_) { return rawUrl; }
}

function classifyMediaUrl(rawUrl, contentType = '') {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  const lower = rawUrl.toLowerCase();
  const ct = (contentType || '').toLowerCase();
  if (/\.(js|css|png|jpg|jpeg|webp|gif|svg|woff2?|ttf|ico|json)($|\?)/i.test(lower) && !ct.includes('mpegurl') && !ct.includes('dash')) return null;
  if (/\.(ts|m4s|cmfv|cmfa|cmft)($|\?)/i.test(lower)) return null;
  if (/widevine|playready|fairplay|drm\/license|\/license(\?|$|\/)|clearkey/i.test(lower)) return { bucket: 'drm', kind: 'drm' };
  if (/\.m3u8($|\?)/i.test(lower) || ct.includes('mpegurl')) {
    const looksMaster = /master|index|manifest|playlist/i.test(lower) && !/(audio|sub|caption|video|720|1080|1440|2160|480|360)/i.test(lower);
    const looksSub = /(sub|caption|vtt|ttml|text|cc)/i.test(lower);
    const looksAudio = /(audio|dub|aac|mp4a)/i.test(lower);
    return { bucket: 'hls', kind: looksSub ? 'hls-subtitle' : (looksAudio ? 'hls-audio' : (looksMaster ? 'hls-master' : 'hls')) };
  }
  if (/\.mpd($|\?)/i.test(lower) || ct.includes('dash+xml')) return { bucket: 'dash', kind: 'dash' };
  if (/\.(vtt|webvtt|srt|ttml|dfxp)($|\?)/i.test(lower) || ct.includes('text/vtt')) return { bucket: 'subtitles', kind: lower.includes('.srt') ? 'srt' : 'vtt' };
  if (/\.(mp4|m4v|webm)($|\?)/i.test(lower) || ct.startsWith('video/mp4')) {
    if (/(init|seg[-_]?\d+|chunk[-_]?\d+|frag[-_]?\d+)/i.test(lower)) return null;
    return { bucket: 'mp4', kind: 'mp4' };
  }
  return null;
}

function recordMedia(tabId, rawUrl, contentType = '', pageUrl = '', customTs = null) {
  const info = classifyMediaUrl(rawUrl, contentType);
  if (!info) return;
  let bucket = mediaByTab.get(tabId);
  if (!bucket) {
    bucket = emptyBucket(pageUrl || chosenTabs.get(tabId)?.url || '');
    mediaByTab.set(tabId, bucket);
  }
  const arr = bucket[info.bucket];
  if (!Array.isArray(arr)) return;
  const ts = (typeof customTs === 'number' && customTs > 0) ? customTs : Date.now();
  const key = normalizeUrlForDedup(rawUrl);
  const idx = arr.findIndex((x) => x.url === rawUrl || normalizeUrlForDedup(x.url) === key);
  if (idx >= 0) arr[idx] = { url: rawUrl, kind: info.kind, contentType: contentType || arr[idx].contentType || '', ts: Math.max(arr[idx].ts || 0, ts) };
  else arr.push({ url: rawUrl, kind: info.kind, contentType: contentType || '', ts });
  arr.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  if (arr.length > 50) arr.length = 50;
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab?.url || '';
  if (url.startsWith(CHOSEN_ORIGIN)) {
    const prev = chosenTabs.get(tabId);
    chosenTabs.set(tabId, { url, updatedAt: Date.now() });
    if (prev?.url && normalizeRouteKey(prev.url) !== normalizeRouteKey(url)) {
      mediaByTab.set(tabId, emptyBucket(url));
    } else if (!mediaByTab.has(tabId)) {
      mediaByTab.set(tabId, emptyBucket(url));
    }
  } else if (changeInfo.url && chosenTabs.has(tabId)) {
    chosenTabs.delete(tabId);
    mediaByTab.delete(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chosenTabs.delete(tabId);
  mediaByTab.delete(tabId);
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId >= 0 && (chosenTabs.has(details.tabId) || (details.initiator || '').startsWith(CHOSEN_ORIGIN))) {
      recordMedia(details.tabId, details.url, '');
    }
  },
  { urls: ['https://*/*'] }
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId >= 0 && (chosenTabs.has(details.tabId) || (details.initiator || '').startsWith(CHOSEN_ORIGIN))) {
      const h = (details.responseHeaders || []).find((x) => x.name && x.name.toLowerCase() === 'content-type');
      recordMedia(details.tabId, details.url, h?.value || '');
    }
  },
  { urls: ['https://*/*'] },
  ['responseHeaders']
);

// =========================================================================
// Unified Message Router
// =========================================================================
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const tid = msg?.tabId ?? sender?.tab?.id;

    if (msg?.type === 'PING_IDM_APP') {
      const res = await callApi('/api/status', 'GET', null, 1800);
      const info = res.ok ? { connected: true, ...res.data } : { connected: false, activeJob: null, jobs: [], error: res.error };
      if (info.connected && (info.toolInstall?.running || info.activeJob?.status === 'running' || info.activeJob?.status === 'paused')) {
        ensurePoller();
      }
      sendResponse({ ok: true, app: info, autoCatch: autoCatchEnabled });
      return;
    }

    if (msg?.type === 'SET_AUTO_CATCH') {
      autoCatchEnabled = Boolean(msg.enabled);
      await chrome.storage.local.set({ kero_auto_catch: autoCatchEnabled });
      sendResponse({ ok: true, autoCatch: autoCatchEnabled });
      return;
    }

    if (msg?.type === 'START_IDM_DOWNLOAD') {
      const res = await callApi('/api/download', 'POST', msg.payload || {}, 2800);
      if (!res.ok) {
        sendResponse({ ok: false, error: 'افتح برنامج KeRo IDM Pro من سطح المكتب أولاً ثم أعد المحاولة.' });
        return;
      }
      ensurePoller();
      const st = await callApi('/api/status', 'GET', null, 1500);
      if (st.ok) broadcastStatus({ connected: true, ...st.data });
      sendResponse({ ok: true, job: res.data?.job || null });
      return;
    }

    if (msg?.type === 'IDM_CONTROL') {
      const map = {
        pause: '/api/pause',
        resume: '/api/resume',
        cancel: '/api/cancel',
        show: '/api/show',
        open_folder: '/api/open-folder',
        open_bin: '/api/open-bin',
        install_tools: '/api/install-tools'
      };
      const ep = map[msg.action];
      if (!ep) { sendResponse({ ok: false }); return; }
      const res = await callApi(ep, 'POST', msg.body || {}, 2200);
      if (res.ok && (msg.action === 'resume' || msg.action === 'install_tools')) ensurePoller();
      const st = await callApi('/api/status', 'GET', null, 1500);
      if (st.ok) broadcastStatus({ connected: true, ...st.data });
      sendResponse({ ok: res.ok, data: res.data, error: res.error });
      return;
    }

    if (msg?.type === 'RESET_TAB_MEDIA') {
      if (tid != null) {
        mediaByTab.set(tid, emptyBucket(msg.pageUrl || ''));
        if (msg.pageUrl) chosenTabs.set(tid, { url: msg.pageUrl, updatedAt: Date.now() });
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === 'MERGE_PAGE_RESOURCES') {
      const pageUrl = msg.pageUrl || sender?.tab?.url || '';
      if (tid != null) {
        const cur = mediaByTab.get(tid);
        if (pageUrl && cur?.pageUrl && normalizeRouteKey(cur.pageUrl) !== normalizeRouteKey(pageUrl)) {
          mediaByTab.set(tid, emptyBucket(pageUrl));
        }
        for (const it of (msg.items || [])) {
          if (typeof it === 'string') recordMedia(tid, it, '', pageUrl);
          else if (it?.url) recordMedia(tid, it.url, it.contentType || '', pageUrl, it.ts || null);
        }
        sendResponse({ ok: true, data: mediaByTab.get(tid) || emptyBucket(pageUrl) });
      } else {
        sendResponse({ ok: true, data: emptyBucket(pageUrl) });
      }
      return;
    }

    if (msg?.type === 'FETCH_TEXT') {
      try {
        const r = await fetch(msg.url, { credentials: 'omit' });
        if (!r.ok) { sendResponse({ ok: false, error: `HTTP ${r.status}` }); return; }
        sendResponse({ ok: true, text: await r.text(), finalUrl: r.url || msg.url });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
      return;
    }

    sendResponse({ ok: false });
  })();
  return true;
});
