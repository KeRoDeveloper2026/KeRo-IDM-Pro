// KeRo Chosen Downloader v1.0.0 — Unified HLS & DASH Parser, Segment Builder & VTT->SRT Converter

window.KeRoStream = (() => {
  function resolveUrl(uri, baseUrl) {
    if (!uri) return '';
    try {
      return new URL(uri, baseUrl).href;
    } catch (_) {
      return uri;
    }
  }

  function parseAttributes(attrStr) {
    const attrs = {};
    const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
    let m;
    while ((m = re.exec(attrStr)) !== null) {
      attrs[m[1]] = m[3] !== undefined ? m[3] : (m[4] || '').trim();
    }
    return attrs;
  }

  function qualityBadge(height, width) {
    if (height >= 2160 || width >= 3840) return `${height || 2160}p (4K UHD)`;
    if (height >= 1440 || width >= 2560) return `${height || 1440}p (2K QHD)`;
    if (height >= 1080) return '1080p (Full HD)';
    if (height >= 720) return '720p (HD)';
    if (height > 0) return `${height}p`;
    return 'جودة تلقائية';
  }

  function formatSizeEstimate(bandwidthBps, durationSec) {
    if (!bandwidthBps || !durationSec || durationSec <= 0) return '';
    const bytes = (bandwidthBps * durationSec) / 8;
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return `~${(mb / 1024).toFixed(1)} GB`;
    return `~${Math.max(1, Math.round(mb))} MB`;
  }

  function parseIsoDuration(iso) {
    if (!iso || typeof iso !== 'string') return 0;
    const m = iso.match(/PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?/i);
    if (!m) return 0;
    return (parseFloat(m[1] || '0') * 3600) + (parseFloat(m[2] || '0') * 60) + parseFloat(m[3] || '0');
  }

  function formatDashTemplate(tpl, vars) {
    if (!tpl) return '';
    return tpl.replace(/\$([A-Za-z]+)(%0(\d+)d)?\$/g, (full, key, fmt, widthStr) => {
      if (key === '') return '$';
      const val = vars[key];
      if (val === undefined || val === null) return full;
      if (widthStr) {
        return String(val).padStart(parseInt(widthStr, 10), '0');
      }
      return String(val);
    }).replace(/\$\$/g, '$');
  }

  function detectHlsEncryption(lines) {
    let encrypted = false;
    let drm = false;
    let method = 'NONE';
    for (const line of lines) {
      if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
        const attrs = parseAttributes(line.slice(line.indexOf(':') + 1));
        const m = (attrs.METHOD || 'NONE').toUpperCase();
        if (m !== 'NONE') {
          encrypted = true;
          method = m;
          const kf = (attrs.KEYFORMAT || '').toLowerCase();
          if (
            m.includes('SAMPLE-AES') ||
            kf.includes('widevine') ||
            kf.includes('edef8ba9') ||
            kf.includes('playready') ||
            kf.includes('9a04f079') ||
            kf.includes('fairplay') ||
            kf.includes('streamingkeydelivery')
          ) {
            drm = true;
          }
        }
      }
    }
    return { encrypted, drm, method };
  }

  function parseHlsMaster(text, baseUrl) {
    const lines = (text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:') || l.startsWith('#EXT-X-MEDIA:'));
    const enc = detectHlsEncryption(lines);

    const variants = [];
    const audioTracks = [];
    const subtitleTracks = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
        const type = (attrs.TYPE || '').toUpperCase();
        const url = attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '';
        const item = {
          type,
          protocol: 'hls',
          groupId: attrs['GROUP-ID'] || '',
          name: attrs.NAME || attrs.LANGUAGE || 'غير محدد',
          language: attrs.LANGUAGE || '',
          isDefault: (attrs.DEFAULT || '').toUpperCase() === 'YES',
          autoselect: (attrs.AUTOSELECT || '').toUpperCase() === 'YES',
          channels: attrs.CHANNELS || '',
          url
        };
        if (type === 'AUDIO') audioTracks.push(item);
        else if (type === 'SUBTITLES') subtitleTracks.push(item);
      } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
        let nextUri = '';
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].startsWith('#')) {
            nextUri = lines[j];
            i = j;
            break;
          }
        }
        if (!nextUri) continue;
        let width = 0;
        let height = 0;
        if (attrs.RESOLUTION) {
          const parts = attrs.RESOLUTION.split('x');
          width = parseInt(parts[0], 10) || 0;
          height = parseInt(parts[1], 10) || 0;
        }
        const bandwidth = parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
        variants.push({
          protocol: 'hls',
          width,
          height,
          bandwidth,
          codecs: attrs.CODECS || '',
          audioGroup: attrs.AUDIO || '',
          subtitlesGroup: attrs.SUBTITLES || '',
          label: qualityBadge(height, width),
          url: resolveUrl(nextUri, baseUrl)
        });
      }
    }

    variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

    return {
      protocol: 'hls',
      isMaster,
      masterUrl: baseUrl,
      ...enc,
      variants,
      audioTracks,
      subtitleTracks
    };
  }

  // Parses HLS Media Playlist including per-segment AES-128 key & IV metadata
  function parseHlsMediaPlaylist(text, baseUrl) {
    const lines = (text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const enc = detectHlsEncryption(lines);
    let initSegmentUrl = '';
    let mediaSequence = 0;
    let currentKey = null; // { method, uri, iv }
    const segments = []; // { url, seq, key }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim(), 10) || 0;
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) initSegmentUrl = resolveUrl(attrs.URI, baseUrl);
      } else if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
        const method = (attrs.METHOD || 'NONE').toUpperCase();
        if (method === 'NONE') {
          currentKey = null;
        } else {
          currentKey = {
            method,
            uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
            iv: attrs.IV || ''
          };
        }
      } else if (line.startsWith('#EXTINF:')) {
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].startsWith('#')) {
            const seq = mediaSequence + segments.length;
            segments.push({
              url: resolveUrl(lines[j], baseUrl),
              seq,
              key: currentKey ? { ...currentKey } : null
            });
            i = j;
            break;
          }
        }
      }
    }

    return {
      ...enc,
      initSegmentUrl,
      segments
    };
  }

  function extractDashSegmentsForRep(aset, rep, effectiveBase, mpdDurationSec) {
    const repId = rep.getAttribute('id') || '';
    const bandwidth = rep.getAttribute('bandwidth') || '0';
    const repBase = rep.querySelector(':scope > BaseURL')?.textContent?.trim() || '';
    const base = repBase ? resolveUrl(repBase, effectiveBase) : effectiveBase;

    const segTpl = rep.querySelector(':scope > SegmentTemplate') || aset.querySelector(':scope > SegmentTemplate');
    if (segTpl) {
      const initTpl = segTpl.getAttribute('initialization') || '';
      const mediaTpl = segTpl.getAttribute('media') || '';
      const timescale = parseInt(segTpl.getAttribute('timescale') || '1', 10) || 1;
      const startNumber = parseInt(segTpl.getAttribute('startNumber') || '1', 10) || 1;
      const duration = parseInt(segTpl.getAttribute('duration') || '0', 10) || 0;

      const initUrl = initTpl
        ? resolveUrl(formatDashTemplate(initTpl, { RepresentationID: repId, Bandwidth: bandwidth }), base)
        : '';

      const segments = [];
      const timeline = segTpl.querySelector('SegmentTimeline');
      if (timeline && mediaTpl) {
        const sNodes = [...timeline.querySelectorAll('S')];
        let curTime = 0;
        let segNum = startNumber;
        for (const s of sNodes) {
          const tAttr = s.getAttribute('t');
          if (tAttr !== null) curTime = parseInt(tAttr, 10) || 0;
          const d = parseInt(s.getAttribute('d') || '0', 10) || 0;
          const r = parseInt(s.getAttribute('r') || '0', 10) || 0;
          const count = Math.max(1, r + 1);
          for (let k = 0; k < count; k++) {
            const segPath = formatDashTemplate(mediaTpl, {
              RepresentationID: repId,
              Bandwidth: bandwidth,
              Number: segNum,
              Time: curTime
            });
            segments.push({ url: resolveUrl(segPath, base), seq: segNum, key: null });
            segNum++;
            curTime += d;
          }
        }
        return { initSegmentUrl: initUrl, segments };
      }

      if (duration > 0 && mediaTpl && mpdDurationSec > 0) {
        const segDurSec = duration / timescale;
        const totalSegs = Math.ceil(mpdDurationSec / segDurSec);
        for (let k = 0; k < totalSegs; k++) {
          const segNum = startNumber + k;
          const segPath = formatDashTemplate(mediaTpl, {
            RepresentationID: repId,
            Bandwidth: bandwidth,
            Number: segNum,
            Time: k * duration
          });
          segments.push({ url: resolveUrl(segPath, base), seq: segNum, key: null });
        }
        return { initSegmentUrl: initUrl, segments };
      }
    }

    const segList = rep.querySelector(':scope > SegmentList') || aset.querySelector(':scope > SegmentList');
    if (segList) {
      const initNode = segList.querySelector('Initialization');
      const initUrl = initNode?.getAttribute('sourceURL')
        ? resolveUrl(initNode.getAttribute('sourceURL'), base)
        : '';
      const segments = [...segList.querySelectorAll('SegmentURL')].map((sn, idx) => ({
        url: resolveUrl(sn.getAttribute('media') || '', base),
        seq: idx + 1,
        key: null
      })).filter((x) => Boolean(x.url));
      return { initSegmentUrl: initUrl, segments };
    }

    // Direct single-file BaseURL representation
    if (repBase) {
      return { initSegmentUrl: '', segments: [{ url: base, seq: 1, key: null }] };
    }

    return { initSegmentUrl: '', segments: [] };
  }

  function formatLangDisplay(code) {
    if (!code) return '';
    const c = code.toLowerCase().replace('_', '-');
    const map = {
      'ar-eg': 'العربية (مصر)',
      'arz': 'العربية (مصر)',
      'ar-sy': 'العربية (سوريا)',
      'apc': 'العربية (سوريا)',
      'ar': 'العربية',
      'ara': 'العربية',
      'en': 'English',
      'en-us': 'English',
      'eng': 'English',
      'fr': 'Français',
      'es': 'Español',
      'de': 'Deutsch'
    };
    return map[c] || code;
  }

  function parseDashManifest(xmlText, baseUrl) {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xmlText, 'application/xml');
      if (doc.querySelector('parsererror')) return null;

      const mpd = doc.querySelector('MPD');
      if (!mpd) return null;

      const mpdDurationSec = parseIsoDuration(mpd.getAttribute('mediaPresentationDuration') || '');

      const cpNodes = [...doc.querySelectorAll('ContentProtection')];
      let encrypted = false;
      let drm = false;
      let method = 'NONE';
      for (const cp of cpNodes) {
        const scheme = (cp.getAttribute('schemeIdUri') || '').toLowerCase();
        const val = (cp.getAttribute('value') || '').toLowerCase();
        if (scheme || val) {
          encrypted = true;
          if (
            scheme.includes('edef8ba9') ||
            scheme.includes('9a04f079') ||
            scheme.includes('94ce86fb') ||
            scheme.includes('mp4protection') ||
            val.includes('cenc') ||
            val.includes('cbcs')
          ) {
            drm = true;
            method = scheme.includes('edef8ba9') ? 'Widevine DRM' : (scheme.includes('9a04f079') ? 'PlayReady DRM' : 'CENC DRM');
          }
        }
      }

      const mpdBase = mpd.querySelector(':scope > BaseURL')?.textContent?.trim() || '';
      const rootBase = mpdBase ? resolveUrl(mpdBase, baseUrl) : baseUrl;

      const variants = [];
      const audioTracks = [];
      const subtitleTracks = [];

      const adaptationSets = [...doc.querySelectorAll('AdaptationSet')];
      let videoIdx = 0;
      let audioIdx = 0;

      for (const aset of adaptationSets) {
        const mime = (aset.getAttribute('mimeType') || '').toLowerCase();
        const contentType = (aset.getAttribute('contentType') || '').toLowerCase();
        const lang = aset.getAttribute('lang') || '';
        const labelNode = aset.querySelector('Label');
        const asetLabel = labelNode?.textContent?.trim() || aset.getAttribute('label') || '';
        const asetBase = aset.querySelector(':scope > BaseURL')?.textContent?.trim() || '';
        const effectiveBase = asetBase ? resolveUrl(asetBase, rootBase) : rootBase;

        const reps = [...aset.querySelectorAll('Representation')];
        const firstRepMime = (reps[0]?.getAttribute('mimeType') || '').toLowerCase();
        const typeStr = contentType || mime || firstRepMime;

        if (typeStr.includes('video')) {
          for (const rep of reps) {
            const width = parseInt(rep.getAttribute('width') || aset.getAttribute('width') || '0', 10) || 0;
            const height = parseInt(rep.getAttribute('height') || aset.getAttribute('height') || '0', 10) || 0;
            const bandwidth = parseInt(rep.getAttribute('bandwidth') || '0', 10) || 0;
            const repId = rep.getAttribute('id') || '';
            const segData = extractDashSegmentsForRep(aset, rep, effectiveBase, mpdDurationSec);
            variants.push({
              protocol: 'dash',
              streamIndex: videoIdx++,
              repId,
              width,
              height,
              bandwidth,
              codecs: rep.getAttribute('codecs') || aset.getAttribute('codecs') || '',
              label: qualityBadge(height, width),
              url: baseUrl,
              dashSegments: segData
            });
          }
        } else if (typeStr.includes('audio')) {
          let bestRep = reps[0] || null;
          let bestBw = 0;
          for (const rep of reps) {
            const bw = parseInt(rep.getAttribute('bandwidth') || '0', 10) || 0;
            if (bw >= bestBw) {
              bestBw = bw;
              bestRep = rep;
            }
          }
          const repId = bestRep?.getAttribute('id') || '';
          const segData = bestRep ? extractDashSegmentsForRep(aset, bestRep, effectiveBase, mpdDurationSec) : { initSegmentUrl: '', segments: [] };
          audioTracks.push({
            type: 'AUDIO',
            protocol: 'dash',
            streamIndex: audioIdx++,
            repId,
            name: asetLabel || formatLangDisplay(lang) || `Audio ${audioIdx}`,
            language: lang,
            bandwidth: bestBw,
            url: baseUrl,
            dashSegments: segData
          });
        } else if (typeStr.includes('text') || typeStr.includes('vtt') || typeStr.includes('ttml') || typeStr.includes('subtitle')) {
          const rep = reps[0] || null;
          const repBase = rep?.querySelector(':scope > BaseURL')?.textContent?.trim() || asetBase;
          subtitleTracks.push({
            type: 'SUBTITLES',
            protocol: 'dash',
            repId: rep?.getAttribute('id') || '',
            name: asetLabel || formatLangDisplay(lang) || 'Subtitle',
            language: lang,
            url: repBase ? resolveUrl(repBase, effectiveBase) : ''
          });
        }
      }

      variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

      return {
        protocol: 'dash',
        isMaster: true,
        masterUrl: baseUrl,
        durationSec: mpdDurationSec,
        encrypted,
        drm,
        method,
        variants,
        audioTracks,
        subtitleTracks
      };
    } catch (_) {
      return null;
    }
  }

  function parseVttCues(vttText) {
    const clean = (vttText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = clean.split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trimEnd());
      const timingIdx = lines.findIndex((l) => l.includes('-->'));
      if (timingIdx < 0) continue;
      const timingLine = lines[timingIdx].trim();
      const body = lines.slice(timingIdx + 1).join('\n').trim();
      if (!body) continue;
      cues.push({ timingLine, body });
    }
    return cues;
  }

  function mergeVttSegments(vttTexts) {
    const seen = new Set();
    const merged = [];
    for (const txt of vttTexts) {
      const cues = parseVttCues(txt);
      for (const cue of cues) {
        const sig = `${cue.timingLine}\n${cue.body}`;
        if (!seen.has(sig)) {
          seen.add(sig);
          merged.push(cue);
        }
      }
    }
    const out = ['WEBVTT', ''];
    for (const cue of merged) {
      out.push(cue.timingLine);
      out.push(cue.body);
      out.push('');
    }
    return out.join('\n');
  }

  function normalizeSrtTime(ts) {
    const raw = (ts || '').trim().split(/\s+/)[0].replace(',', '.');
    const parts = raw.split(':');
    let hh = '00', mm = '00', ss = '00.000';
    if (parts.length === 3) {
      [hh, mm, ss] = parts;
    } else if (parts.length === 2) {
      [mm, ss] = parts;
    }
    const [sec, ms = '000'] = ss.split('.');
    return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:${sec.padStart(2, '0')},${ms.padEnd(3, '0').slice(0, 3)}`;
  }

  function vttToSrt(vttText) {
    const cues = parseVttCues(vttText);
    const lines = [];
    let num = 1;
    for (const cue of cues) {
      const parts = cue.timingLine.split('-->');
      if (parts.length < 2) continue;
      const start = normalizeSrtTime(parts[0]);
      const end = normalizeSrtTime(parts[1]);
      const body = cue.body.replace(/<\/?[^>]+>/g, '').trim();
      if (!body) continue;
      lines.push(String(num++));
      lines.push(`${start} --> ${end}`);
      lines.push(body);
      lines.push('');
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  const LANG_SYNONYMS = [
    ['العربية (مصر)', 'arabic (egypt)', 'egyptian', 'ar-eg', 'ar_eg', 'arz'],
    ['العربية (سوريا)', 'arabic (syria)', 'syrian', 'ar-sy', 'ar_sy', 'apc'],
    ['العربية', 'arabic', 'ar', 'ara'],
    ['english (andorra)', 'en-ad'],
    ['english-sdh', 'en-sdh', 'sdh'],
    ['english', 'en', 'en-us', 'eng'],
    ['français (france)', 'french', 'fr', 'fr-fr'],
    ['español (españa)', 'spanish (spain)', 'es-es'],
    ['español (latinoamérica)', 'spanish (latin america)', 'es-419', 'es-la', 'es-mx'],
    ['deutsch (deutschland)', 'german', 'de', 'de-de'],
    ['italiano (italia)', 'italian', 'it', 'it-it'],
    ['português (brasil)', 'portuguese (brazil)', 'pt-br'],
    ['português (portugal)', 'portuguese (portugal)', 'pt-pt'],
    ['türkçe (türkiye)', 'turkish', 'tr', 'tr-tr'],
    ['русский (россия)', 'russian', 'ru', 'ru-ru']
  ];

  function findBestTrackMatch(uiLabel, tracks) {
    if (!uiLabel || !Array.isArray(tracks) || !tracks.length) return -1;
    const norm = uiLabel.trim().toLowerCase();

    let idx = tracks.findIndex((t) => (t.name || '').trim().toLowerCase() === norm);
    if (idx >= 0) return idx;

    const synGroup = LANG_SYNONYMS.find((grp) => grp.some((s) => s === norm || norm.includes(s)));
    if (synGroup) {
      idx = tracks.findIndex((t) => {
        const tn = (t.name || '').trim().toLowerCase();
        const tl = (t.language || '').trim().toLowerCase();
        return synGroup.some((s) => tn === s || tl === s || tn.includes(s));
      });
      if (idx >= 0) return idx;
    }

    idx = tracks.findIndex((t) => {
      const tn = (t.name || '').trim().toLowerCase();
      return tn && (tn.includes(norm) || norm.includes(tn));
    });
    return idx;
  }

  function findPreferredArabicTrack(tracks, preferEgypt = true) {
    if (!Array.isArray(tracks) || !tracks.length) return -1;
    const order = preferEgypt
      ? ['العربية (مصر)', 'العربية', 'العربية (سوريا)']
      : ['العربية', 'العربية (مصر)', 'العربية (سوريا)'];

    for (const target of order) {
      const idx = findBestTrackMatch(target, tracks);
      if (idx >= 0) return idx;
    }
    return tracks.findIndex((t) => {
      const s = `${t.name || ''} ${t.language || ''}`.toLowerCase();
      return s.includes('arab') || s.includes('عرب') || /^ar([-_]|$)/i.test((t.language || '').trim());
    });
  }

  function findPreferredEnglishTrack(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return -1;
    let idx = tracks.findIndex((t) => /^(english|en|en-us|eng)$/i.test((t.name || '').trim()) || /^(en|en-us|eng)$/i.test((t.language || '').trim()));
    if (idx >= 0) return idx;
    return findBestTrackMatch('English', tracks);
  }

  function sanitizeFilename(name) {
    return (name || 'The-Chosen-Episode')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 85);
  }

  function sumHlsPlaylistDuration(text) {
    if (!text) return 0;
    let total = 0;
    const re = /#EXTINF:([0-9]+(?:\.[0-9]+)?)/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      total += parseFloat(m[1]) || 0;
    }
    return total;
  }

  return {
    sumHlsPlaylistDuration,
    parseHlsMaster,
    parseHlsMediaPlaylist,
    parseDashManifest,
    formatSizeEstimate,
    mergeVttSegments,
    vttToSrt,
    findBestTrackMatch,
    findPreferredArabicTrack,
    findPreferredEnglishTrack,
    sanitizeFilename
  };
})();
