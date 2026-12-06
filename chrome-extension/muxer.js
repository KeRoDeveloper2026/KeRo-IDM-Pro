// KeRo Chosen Downloader v1.0.0 — Pure-JS Classic Seekable MP4 Builder, Offline MP4 Repairer & MPEG-TS Muxer
// Produces 100% Standard Fast-Start Non-Fragmented MP4 (ftyp + moov[stts/ctts/stss/stsc/stsz/stco|co64] + mdat)
// so every video player (Windows Media Player, Movies & TV, VLC, Phones, Smart TVs) seeks instantaneously!

window.KeRoMuxer = (() => {
  // =========================================================================
  // Shared Byte Helpers
  // =========================================================================
  function concatU8(...arrays) {
    let total = 0;
    for (const a of arrays) if (a) total += a.byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arrays) {
      if (!a || !a.byteLength) continue;
      out.set(a, off);
      off += a.byteLength;
    }
    return out;
  }

  function readU16(u8, off) {
    return ((u8[off] << 8) | u8[off + 1]) >>> 0;
  }

  function writeU16(u8, off, val) {
    u8[off] = (val >>> 8) & 0xff;
    u8[off + 1] = val & 0xff;
  }

  function readU32(u8, off) {
    return (
      ((u8[off] << 24) |
        (u8[off + 1] << 16) |
        (u8[off + 2] << 8) |
        u8[off + 3]) >>>
      0
    );
  }

  function readI32(u8, off) {
    return (
      (u8[off] << 24) |
      (u8[off + 1] << 16) |
      (u8[off + 2] << 8) |
      u8[off + 3]
    );
  }

  function writeU32(u8, off, val) {
    u8[off] = (val >>> 24) & 0xff;
    u8[off + 1] = (val >>> 16) & 0xff;
    u8[off + 2] = (val >>> 8) & 0xff;
    u8[off + 3] = val & 0xff;
  }

  function readU64(u8, off) {
    const hi = readU32(u8, off);
    const lo = readU32(u8, off + 4);
    return hi * 4294967296 + lo;
  }

  function writeU64(u8, off, val) {
    const hi = Math.floor(val / 4294967296) >>> 0;
    const lo = (val >>> 0);
    writeU32(u8, off, hi);
    writeU32(u8, off + 4, lo);
  }

  function readFourCC(u8, off) {
    return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  }

  function writeFourCC(u8, off, str) {
    for (let i = 0; i < 4; i++) {
      u8[off + i] = str.charCodeAt(i) & 0xff;
    }
  }

  function detectContainer(u8) {
    if (!u8 || u8.byteLength < 8) return 'unknown';
    if (u8[0] === 0x47 && (u8.byteLength < 189 || u8[188] === 0x47)) {
      return 'ts';
    }
    const fcc = readFourCC(u8, 4);
    if (['ftyp', 'styp', 'moov', 'moof', 'sidx', 'mdat', 'free', 'emsg'].includes(fcc)) {
      return 'fmp4';
    }
    if ((u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) || (u8[0] === 0xff && (u8[1] & 0xf0) === 0xf0)) {
      return 'aac';
    }
    return 'unknown';
  }

  function parseBoxes(u8, start = 0, end = u8.byteLength) {
    const boxes = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = readU32(u8, pos);
      const type = readFourCC(u8, pos + 4);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        size = readU64(u8, pos + 8);
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;
      boxes.push({
        type,
        start: pos,
        end: pos + size,
        headerSize,
        dataStart: pos + headerSize,
        size
      });
      pos += size;
    }
    return boxes;
  }

  function makeBox(type, ...parts) {
    let payloadLen = 0;
    for (const p of parts) if (p) payloadLen += p.byteLength;
    const out = new Uint8Array(8 + payloadLen);
    writeU32(out, 0, out.byteLength);
    writeFourCC(out, 4, type);
    let off = 8;
    for (const p of parts) {
      if (!p || !p.byteLength) continue;
      out.set(p, off);
      off += p.byteLength;
    }
    return out;
  }

  function makeFullBox(type, version, flags, payload) {
    const out = new Uint8Array(12 + payload.byteLength);
    writeU32(out, 0, out.byteLength);
    writeFourCC(out, 4, type);
    out[8] = version & 0xff;
    out[9] = (flags >>> 16) & 0xff;
    out[10] = (flags >>> 8) & 0xff;
    out[11] = flags & 0xff;
    out.set(payload, 12);
    return out;
  }

  function makeStandardFtyp() {
    // Standard universally compatible MP4 ftyp: isom / iso2 / avc1 / mp41
    const payload = new Uint8Array(20);
    writeFourCC(payload, 0, 'isom');
    writeU32(payload, 4, 0x00000200);
    writeFourCC(payload, 8, 'isom');
    writeFourCC(payload, 12, 'iso2');
    writeFourCC(payload, 16, 'mp41');
    return makeBox('ftyp', payload);
  }

  // =========================================================================
  // PART 1: Pure-JS Classic Seekable MP4 Builder (fMP4 -> Standard MP4)
  // =========================================================================
  function parseTrexMap(u8, moovBox) {
    const map = new Map();
    const children = parseBoxes(u8, moovBox.dataStart, moovBox.end);
    const mvex = children.find((b) => b.type === 'mvex');
    if (!mvex) return map;
    for (const b of parseBoxes(u8, mvex.dataStart, mvex.end)) {
      if (b.type === 'trex' && b.dataStart + 24 <= b.end) {
        const trackId = readU32(u8, b.dataStart + 4);
        map.set(trackId, {
          descIdx: readU32(u8, b.dataStart + 8) || 1,
          dur: readU32(u8, b.dataStart + 12) || 0,
          size: readU32(u8, b.dataStart + 16) || 0,
          flags: readU32(u8, b.dataStart + 20) || 0
        });
      }
    }
    return map;
  }

  function extractTrakTemplate(u8, trakBox, trexMap) {
    const children = parseBoxes(u8, trakBox.dataStart, trakBox.end);
    const tkhdBox = children.find((b) => b.type === 'tkhd');
    const mdiaBox = children.find((b) => b.type === 'mdia');
    if (!tkhdBox || !mdiaBox) return null;

    const tkhdVer = u8[tkhdBox.dataStart];
    const origTrackId = readU32(u8, tkhdBox.dataStart + (tkhdVer === 1 ? 20 : 12));

    const mdiaChildren = parseBoxes(u8, mdiaBox.dataStart, mdiaBox.end);
    const mdhdBox = mdiaChildren.find((b) => b.type === 'mdhd');
    const hdlrBox = mdiaChildren.find((b) => b.type === 'hdlr');
    const minfBox = mdiaChildren.find((b) => b.type === 'minf');
    if (!mdhdBox || !hdlrBox || !minfBox) return null;

    const handlerType = hdlrBox.dataStart + 12 <= hdlrBox.end
      ? readFourCC(u8, hdlrBox.dataStart + 8)
      : '';
    if (handlerType !== 'vide' && handlerType !== 'soun') return null;

    const mdhdVer = u8[mdhdBox.dataStart];
    const timescale = readU32(u8, mdhdBox.dataStart + (mdhdVer === 1 ? 20 : 12)) || (handlerType === 'vide' ? 90000 : 48000);

    const minfChildren = parseBoxes(u8, minfBox.dataStart, minfBox.end);
    const stblBox = minfChildren.find((b) => b.type === 'stbl');
    if (!stblBox) return null;

    const stblChildren = parseBoxes(u8, stblBox.dataStart, stblBox.end);
    const stsdBox = stblChildren.find((b) => b.type === 'stsd');
    if (!stsdBox) return null;

    // Preserve vmhd/smhd and dinf verbatim from minf
    const minfHeaderBoxes = minfChildren
      .filter((b) => b.type !== 'stbl')
      .map((b) => u8.slice(b.start, b.end));

    // Check optional edts -> elst for media_time (e.g. H.264 B-frame presentation shift)
    let elstMediaTime = 0;
    const edtsBox = children.find((b) => b.type === 'edts');
    if (edtsBox) {
      const elstBox = parseBoxes(u8, edtsBox.dataStart, edtsBox.end).find((b) => b.type === 'elst');
      if (elstBox && elstBox.dataStart + 8 <= elstBox.end) {
        const elstVer = u8[elstBox.dataStart];
        const cnt = readU32(u8, elstBox.dataStart + 4);
        let p = elstBox.dataStart + 8;
        for (let i = 0; i < cnt; i++) {
          if (elstVer === 1 && p + 20 <= elstBox.end) {
            const mtHi = readI32(u8, p + 8);
            const mtLo = readU32(u8, p + 12);
            const mt = mtHi * 4294967296 + mtLo;
            if (mt > 0) { elstMediaTime = mt; break; }
            p += 20;
          } else if (elstVer === 0 && p + 12 <= elstBox.end) {
            const mt = readI32(u8, p + 4);
            if (mt > 0) { elstMediaTime = mt; break; }
            p += 12;
          }
        }
      }
    }

    const trex = trexMap.get(origTrackId) || { descIdx: 1, dur: 0, size: 0, flags: 0 };

    return {
      origTrackId,
      handlerType,
      timescale,
      trex,
      elstMediaTime,
      tkhd: u8.slice(tkhdBox.start, tkhdBox.end),
      mdhd: u8.slice(mdhdBox.start, mdhdBox.end),
      hdlr: u8.slice(hdlrBox.start, hdlrBox.end),
      minfHeaderBoxes,
      stsd: u8.slice(stsdBox.start, stsdBox.end)
    };
  }

  function createEmptyTrackCollector(template, newTrackId, lang3 = '') {
    return {
      newTrackId,
      origTrackId: template.origTrackId,
      handlerType: template.handlerType,
      timescale: template.timescale,
      trex: { ...template.trex },
      elstMediaTime: template.elstMediaTime || 0,
      lang3,
      tkhd: template.tkhd,
      mdhd: template.mdhd,
      hdlr: template.hdlr,
      minfHeaderBoxes: template.minfHeaderBoxes,
      stsd: template.stsd,
      sttsRuns: [], // [count, delta, count, delta, ...]
      cttsRuns: [], // [count, offset, count, offset, ...]
      hasNonZeroCts: false,
      hasNegativeCts: false,
      stss: [], // 1-based sync sample indices (video only)
      stsz: [], // per-sample byte sizes
      chunks: [], // [sampleCount, relativeOffset, ...]
      totalSamples: 0,
      totalDuration: 0,
      firstTfdt: null,
      sawExplicitSyncFlag: false,
      fragFirstSamples: [] // fallback keyframes (1-based) if encoder omitted sync flags
    };
  }

  function pushRle(runs, val) {
    const n = runs.length;
    if (n >= 2 && runs[n - 1] === val) {
      runs[n - 2]++;
    } else {
      runs.push(1, val);
    }
  }

  function parseMoofMetadata(moofU8, moofStartAbs, mdatDataStartAbs, mdatEndAbs, trackResolver) {
    const moofTop = parseBoxes(moofU8, 0, moofU8.byteLength)[0];
    if (!moofTop || moofTop.type !== 'moof') return [];

    const moofChildren = parseBoxes(moofU8, moofTop.dataStart, moofTop.end);
    const trafs = moofChildren.filter((b) => b.type === 'traf');
    const extractedRuns = [];
    let mdatCursorAbs = mdatDataStartAbs;

    for (const traf of trafs) {
      const trafChildren = parseBoxes(moofU8, traf.dataStart, traf.end);
      const tfhd = trafChildren.find((b) => b.type === 'tfhd');
      if (!tfhd || tfhd.dataStart + 8 > tfhd.end) continue;

      const tfhdFlags =
        (moofU8[tfhd.dataStart + 1] << 16) |
        (moofU8[tfhd.dataStart + 2] << 8) |
        moofU8[tfhd.dataStart + 3];
      const trafTrackId = readU32(moofU8, tfhd.dataStart + 4);
      const track = trackResolver(trafTrackId);
      if (!track) continue;

      let p = tfhd.dataStart + 8;
      let hasBaseOffset = false;
      let baseOffset = 0;
      if (tfhdFlags & 0x000001) {
        hasBaseOffset = true;
        baseOffset = readU64(moofU8, p);
        p += 8;
      }
      if (tfhdFlags & 0x000002) p += 4; // sample_description_index
      const defDur = (tfhdFlags & 0x000008) ? readU32(moofU8, p) : track.trex.dur;
      if (tfhdFlags & 0x000008) p += 4;
      const defSize = (tfhdFlags & 0x000010) ? readU32(moofU8, p) : track.trex.size;
      if (tfhdFlags & 0x000010) p += 4;
      const defFlags = (tfhdFlags & 0x000020) ? readU32(moofU8, p) : track.trex.flags;

      // Optional tfdt (baseMediaDecodeTime)
      const tfdt = trafChildren.find((b) => b.type === 'tfdt');
      if (tfdt && track.firstTfdt === null && tfdt.dataStart + 8 <= tfdt.end) {
        const tfdtVer = moofU8[tfdt.dataStart];
        if (tfdtVer === 1 && tfdt.dataStart + 12 <= tfdt.end) {
          track.firstTfdt = readU64(moofU8, tfdt.dataStart + 4);
        } else {
          track.firstTfdt = readU32(moofU8, tfdt.dataStart + 4);
        }
      }

      const fallbackDur = track.handlerType === 'vide'
        ? Math.max(1, Math.round(track.timescale / 30))
        : 1024;

      const truns = trafChildren.filter((b) => b.type === 'trun');
      let isFirstTrunInTraf = true;

      for (const trun of truns) {
        if (trun.dataStart + 8 > trun.end) continue;
        const trunVer = moofU8[trun.dataStart];
        const trunFlags =
          (moofU8[trun.dataStart + 1] << 16) |
          (moofU8[trun.dataStart + 2] << 8) |
          moofU8[trun.dataStart + 3];
        const sampleCount = readU32(moofU8, trun.dataStart + 4);
        if (sampleCount === 0) continue;

        let q = trun.dataStart + 8;
        const hasDataOffset = (trunFlags & 0x000001) !== 0;
        const dataOffset = hasDataOffset ? readI32(moofU8, q) : 0;
        if (hasDataOffset) q += 4;

        const hasFirstFlags = (trunFlags & 0x000004) !== 0;
        const firstFlags = hasFirstFlags ? readU32(moofU8, q) : 0;
        if (hasFirstFlags) q += 4;

        const hasDur = (trunFlags & 0x000100) !== 0;
        const hasSize = (trunFlags & 0x000200) !== 0;
        const hasFlags = (trunFlags & 0x000400) !== 0;
        const hasCts = (trunFlags & 0x000800) !== 0;

        const sampleDurs = new Array(sampleCount);
        const sampleSizes = new Array(sampleCount);
        const sampleCts = new Array(sampleCount);
        const sampleSyncs = new Array(sampleCount);
        let trunTotalBytes = 0;

        for (let s = 0; s < sampleCount; s++) {
          let dur = hasDur ? readU32(moofU8, q) : defDur;
          if (hasDur) q += 4;
          if (!dur) dur = fallbackDur;

          const size = hasSize ? readU32(moofU8, q) : defSize;
          if (hasSize) q += 4;

          const sFlags = hasFlags ? readU32(moofU8, q) : (s === 0 && hasFirstFlags ? firstFlags : defFlags);
          if (hasFlags) q += 4;

          let cts = 0;
          if (hasCts) {
            cts = trunVer === 1 ? readI32(moofU8, q) : readU32(moofU8, q);
            q += 4;
          }

          let isSync = false;
          if (track.handlerType === 'vide') {
            const isNonSync = (sFlags & 0x00010000) !== 0;
            const dependsOn = (sFlags >>> 24) & 0x03;
            if (isNonSync) {
              isSync = false;
              track.sawExplicitSyncFlag = true;
            } else if (dependsOn === 2) {
              isSync = true;
              track.sawExplicitSyncFlag = true;
            } else if (dependsOn === 1) {
              isSync = false;
              track.sawExplicitSyncFlag = true;
            } else if (sFlags !== 0) {
              isSync = false;
            } else {
              // sFlags === 0 -> mark first sample of fragment as sync
              isSync = (isFirstTrunInTraf && s === 0);
            }
          }

          sampleDurs[s] = dur;
          sampleSizes[s] = size;
          sampleCts[s] = cts;
          sampleSyncs[s] = isSync;
          trunTotalBytes += size;
        }

        // Compute exact byte range inside the paired mdat
        let sliceStartAbs = mdatCursorAbs;
        if (hasDataOffset) {
          const candMoof = moofStartAbs + dataOffset;
          if (candMoof >= mdatDataStartAbs && candMoof + trunTotalBytes <= mdatEndAbs) {
            sliceStartAbs = candMoof;
          } else if (hasBaseOffset) {
            const candBase = baseOffset + dataOffset;
            if (candBase >= mdatDataStartAbs && candBase + trunTotalBytes <= mdatEndAbs) {
              sliceStartAbs = candBase;
            }
          }
        }
        if (sliceStartAbs < mdatDataStartAbs || sliceStartAbs + trunTotalBytes > mdatEndAbs) {
          sliceStartAbs = mdatDataStartAbs;
        }
        const safeLen = Math.min(trunTotalBytes, Math.max(0, mdatEndAbs - sliceStartAbs));
        mdatCursorAbs = sliceStartAbs + safeLen;

        extractedRuns.push({
          track,
          sampleCount,
          sampleDurs,
          sampleSizes,
          sampleCts,
          sampleSyncs,
          isFirstTrunInTraf,
          sliceStartAbs,
          sliceLen: safeLen
        });

        isFirstTrunInTraf = false;
      }
    }

    return extractedRuns;
  }

  function commitExtractedRun(run, relativeMdatOffset) {
    const t = run.track;
    if (run.isFirstTrunInTraf && t.handlerType === 'vide') {
      t.fragFirstSamples.push(t.totalSamples + 1);
    }

    t.chunks.push(run.sampleCount, relativeMdatOffset);

    for (let s = 0; s < run.sampleCount; s++) {
      const sampleNum = t.totalSamples + 1;
      const dur = run.sampleDurs[s];
      const size = run.sampleSizes[s];
      const cts = run.sampleCts[s];

      pushRle(t.sttsRuns, dur);
      pushRle(t.cttsRuns, cts);
      if (cts !== 0) t.hasNonZeroCts = true;
      if (cts < 0) t.hasNegativeCts = true;

      if (t.handlerType === 'vide' && run.sampleSyncs[s]) {
        t.stss.push(sampleNum);
      }

      t.stsz.push(size);
      t.totalDuration += dur;
      t.totalSamples = sampleNum;
    }
  }

  function buildSttsBox(runs) {
    const count = runs.length >>> 1;
    const payload = new Uint8Array(4 + count * 8);
    writeU32(payload, 0, count);
    let p = 4;
    for (let i = 0; i < runs.length; i += 2) {
      writeU32(payload, p, runs[i]);
      writeU32(payload, p + 4, runs[i + 1]);
      p += 8;
    }
    return makeFullBox('stts', 0, 0, payload);
  }

  function buildCttsBox(runs, isSigned) {
    const count = runs.length >>> 1;
    const payload = new Uint8Array(4 + count * 8);
    writeU32(payload, 0, count);
    let p = 4;
    for (let i = 0; i < runs.length; i += 2) {
      writeU32(payload, p, runs[i]);
      writeU32(payload, p + 4, runs[i + 1] >>> 0);
      p += 8;
    }
    return makeFullBox('ctts', isSigned ? 1 : 0, 0, payload);
  }

  function buildStssBox(syncSamples) {
    const payload = new Uint8Array(4 + syncSamples.length * 4);
    writeU32(payload, 0, syncSamples.length);
    let p = 4;
    for (let i = 0; i < syncSamples.length; i++) {
      writeU32(payload, p, syncSamples[i]);
      p += 4;
    }
    return makeFullBox('stss', 0, 0, payload);
  }

  function buildStscBox(chunks) {
    // RLE compress chunks with identical samples_per_chunk
    const entries = [];
    let prevSpc = -1;
    const numChunks = chunks.length >>> 1;
    for (let c = 0; c < numChunks; c++) {
      const spc = chunks[c * 2];
      if (spc !== prevSpc) {
        entries.push(c + 1, spc, 1); // first_chunk (1-based), samples_per_chunk, sample_desc_index
        prevSpc = spc;
      }
    }
    const entryCount = entries.length / 3;
    const payload = new Uint8Array(4 + entryCount * 12);
    writeU32(payload, 0, entryCount);
    let p = 4;
    for (let i = 0; i < entries.length; i += 3) {
      writeU32(payload, p, entries[i]);
      writeU32(payload, p + 4, entries[i + 1]);
      writeU32(payload, p + 8, entries[i + 2]);
      p += 12;
    }
    return makeFullBox('stsc', 0, 0, payload);
  }

  function buildStszBox(sizes) {
    const payload = new Uint8Array(8 + sizes.length * 4);
    writeU32(payload, 0, 0); // variable sample sizes
    writeU32(payload, 4, sizes.length);
    let p = 8;
    for (let i = 0; i < sizes.length; i++) {
      writeU32(payload, p, sizes[i]);
      p += 4;
    }
    return makeFullBox('stsz', 0, 0, payload);
  }

  function buildChunkOffsetBox(chunks, mdatDataStart, use64) {
    const numChunks = chunks.length >>> 1;
    if (use64) {
      const payload = new Uint8Array(4 + numChunks * 8);
      writeU32(payload, 0, numChunks);
      let p = 4;
      for (let c = 0; c < numChunks; c++) {
        writeU64(payload, p, mdatDataStart + chunks[c * 2 + 1]);
        p += 8;
      }
      return makeFullBox('co64', 0, 0, payload);
    } else {
      const payload = new Uint8Array(4 + numChunks * 4);
      writeU32(payload, 0, numChunks);
      let p = 4;
      for (let c = 0; c < numChunks; c++) {
        writeU32(payload, p, (mdatDataStart + chunks[c * 2 + 1]) >>> 0);
        p += 4;
      }
      return makeFullBox('stco', 0, 0, payload);
    }
  }

  function buildMvhdBox(movieTimescale, movieDuration, nextTrackId) {
    // Standard v0 mvhd (108 bytes total) with timescale=1000 ms (fits > 49 days in uint32!)
    const payload = new Uint8Array(96);
    writeU32(payload, 0, 0); // creation_time
    writeU32(payload, 4, 0); // modification_time
    writeU32(payload, 8, movieTimescale);
    writeU32(payload, 12, Math.min(0xffffffff, Math.round(movieDuration)));
    writeU32(payload, 16, 0x00010000); // rate = 1.0
    writeU16(payload, 20, 0x0100); // volume = 1.0
    // 10 reserved bytes (22..31) = 0
    // Unity matrix (36 bytes at 32..67)
    writeU32(payload, 32, 0x00010000);
    writeU32(payload, 48, 0x00010000);
    writeU32(payload, 64, 0x40000000);
    // pre_defined (24 bytes at 68..91) = 0
    writeU32(payload, 92, nextTrackId);
    return makeFullBox('mvhd', 0, 0, payload);
  }

  function patchTkhdBox(origTkhd, trackId, movieDuration, isAudio) {
    const copy = new Uint8Array(origTkhd);
    const ver = copy[8];
    // Set flags = 0x000003 (track_enabled | track_in_movie)
    copy[9] = 0;
    copy[10] = 0;
    copy[11] = 0x03;

    if (ver === 1) {
      writeU32(copy, 8 + 20, trackId);
      writeU64(copy, 8 + 28, Math.round(movieDuration));
      if (isAudio && copy.byteLength >= 8 + 50 && readU16(copy, 8 + 48) === 0) {
        writeU16(copy, 8 + 48, 0x0100);
      }
    } else {
      writeU32(copy, 8 + 12, trackId);
      writeU32(copy, 8 + 20, Math.min(0xffffffff, Math.round(movieDuration)));
      if (isAudio && copy.byteLength >= 8 + 38 && readU16(copy, 8 + 36) === 0) {
        writeU16(copy, 8 + 36, 0x0100);
      }
    }
    return copy;
  }

  function patchMdhdBox(origMdhd, timescale, trackDuration, lang3) {
    // Extract original language code if no override given
    const origVer = origMdhd[8];
    let packedLang = origVer === 1 ? readU16(origMdhd, 8 + 32) : readU16(origMdhd, 8 + 20);
    if (lang3 && lang3.length === 3) {
      const c0 = lang3.charCodeAt(0) - 0x60;
      const c1 = lang3.charCodeAt(1) - 0x60;
      const c2 = lang3.charCodeAt(2) - 0x60;
      if (c0 > 0 && c0 < 32 && c1 > 0 && c1 < 32 && c2 > 0 && c2 < 32) {
        packedLang = ((c0 & 0x1f) << 10) | ((c1 & 0x1f) << 5) | (c2 & 0x1f);
      }
    }

    if (trackDuration > 0xffffffff) {
      const payload = new Uint8Array(32);
      writeU64(payload, 0, 0);
      writeU64(payload, 8, 0);
      writeU32(payload, 16, timescale);
      writeU64(payload, 20, Math.round(trackDuration));
      writeU16(payload, 28, packedLang);
      return makeFullBox('mdhd', 1, 0, payload);
    }

    const payload = new Uint8Array(20);
    writeU32(payload, 0, 0);
    writeU32(payload, 4, 0);
    writeU32(payload, 8, timescale);
    writeU32(payload, 12, Math.round(trackDuration));
    writeU16(payload, 16, packedLang);
    return makeFullBox('mdhd', 0, 0, payload);
  }

  function buildEdtsBox(movieDuration, mediaTime) {
    const payload = new Uint8Array(16);
    writeU32(payload, 0, 1); // entry_count = 1
    writeU32(payload, 4, Math.min(0xffffffff, Math.round(movieDuration)));
    writeU32(payload, 8, mediaTime >>> 0);
    writeU16(payload, 12, 1); // media_rate_integer = 1
    writeU16(payload, 14, 0);
    const elst = makeFullBox('elst', 0, 0, payload);
    return makeBox('edts', elst);
  }

  function buildMdatHeader(payloadSize) {
    if (payloadSize + 8 <= 0xffffffff) {
      const h = new Uint8Array(8);
      writeU32(h, 0, (payloadSize + 8) >>> 0);
      writeFourCC(h, 4, 'mdat');
      return h;
    }
    const h = new Uint8Array(16);
    writeU32(h, 0, 1);
    writeFourCC(h, 4, 'mdat');
    writeU64(h, 8, payloadSize + 16);
    return h;
  }

  function createClassicMp4Builder(videoInitU8, audioInitU8 = null, audioLang3 = 'ara', restoredState = null) {
    let tracks = []; // TrackCollector[]
    let runningMdatOffset = 0;

    if (restoredState) {
      runningMdatOffset = restoredState.runningMdatOffset || 0;
      tracks = (restoredState.tracks || []).map((st) => ({
        ...st,
        tkhd: new Uint8Array(st.tkhd),
        mdhd: new Uint8Array(st.mdhd),
        hdlr: new Uint8Array(st.hdlr),
        minfHeaderBoxes: (st.minfHeaderBoxes || []).map((b) => new Uint8Array(b)),
        stsd: new Uint8Array(st.stsd),
        sttsRuns: Array.from(st.sttsRuns || []),
        cttsRuns: Array.from(st.cttsRuns || []),
        stss: Array.from(st.stss || []),
        stsz: Array.from(st.stsz || []),
        chunks: Array.from(st.chunks || []),
        fragFirstSamples: Array.from(st.fragFirstSamples || [])
      }));
    } else {
      const vBoxes = parseBoxes(videoInitU8);
      const vMoov = vBoxes.find((b) => b.type === 'moov');
      if (!vMoov) throw new Error('تعذر قراءة ترويسة الفيديو (moov).');
      const vTrexMap = parseTrexMap(videoInitU8, vMoov);
      const vMoovChildren = parseBoxes(videoInitU8, vMoov.dataStart, vMoov.end);
      const vTraks = vMoovChildren
        .filter((b) => b.type === 'trak')
        .map((tb) => extractTrakTemplate(videoInitU8, tb, vTrexMap))
        .filter(Boolean);

      if (audioInitU8) {
        const vTpl = vTraks.find((t) => t.handlerType === 'vide') || vTraks[0];
        if (!vTpl) throw new Error('لم يتم العثور على مسار الفيديو.');
        tracks.push(createEmptyTrackCollector(vTpl, 1, ''));

        const aBoxes = parseBoxes(audioInitU8);
        const aMoov = aBoxes.find((b) => b.type === 'moov');
        if (!aMoov) throw new Error('تعذر قراءة ترويسة الصوت (moov).');
        const aTrexMap = parseTrexMap(audioInitU8, aMoov);
        const aMoovChildren = parseBoxes(audioInitU8, aMoov.dataStart, aMoov.end);
        const aTraks = aMoovChildren
          .filter((b) => b.type === 'trak')
          .map((tb) => extractTrakTemplate(audioInitU8, tb, aTrexMap))
          .filter(Boolean);
        const aTpl = aTraks.find((t) => t.handlerType === 'soun') || aTraks[0];
        if (!aTpl) throw new Error('لم يتم العثور على مسار الصوت.');
        tracks.push(createEmptyTrackCollector(aTpl, 2, audioLang3));
      } else {
        // Single init segment (contains 1 or 2 tracks)
        let nextId = 1;
        for (const tpl of vTraks) {
          tracks.push(createEmptyTrackCollector(tpl, nextId++, tpl.handlerType === 'soun' ? audioLang3 : ''));
        }
      }
    }

    const videoTrack = tracks.find((t) => t.handlerType === 'vide') || tracks[0] || null;
    const audioTrack = tracks.find((t) => t.handlerType === 'soun') || null;

    function resolveTrack(roleHint, trafTrackId) {
      if (roleHint === 'video' && videoTrack) return videoTrack;
      if (roleHint === 'audio' && audioTrack) return audioTrack;
      return tracks.find((t) => t.origTrackId === trafTrackId) || tracks.find((t) => t.newTrackId === trafTrackId) || tracks[0] || null;
    }

    function appendSegment(segU8, roleHint = 'auto') {
      if (!segU8 || segU8.byteLength < 8) return new Uint8Array(0);
      const topBoxes = parseBoxes(segU8);
      const payloadParts = [];

      for (let i = 0; i < topBoxes.length; i++) {
        if (topBoxes[i].type !== 'moof') continue;
        const moofBox = topBoxes[i];
        // Pair with the next mdat box
        let mdatBox = null;
        for (let j = i + 1; j < topBoxes.length; j++) {
          if (topBoxes[j].type === 'mdat') {
            mdatBox = topBoxes[j];
            i = j;
            break;
          }
          if (topBoxes[j].type === 'moof') break;
        }
        if (!mdatBox) continue;

        const moofU8 = segU8.subarray(moofBox.start, moofBox.end);
        const runs = parseMoofMetadata(
          moofU8,
          moofBox.start,
          mdatBox.dataStart,
          mdatBox.end,
          (tid) => resolveTrack(roleHint, tid)
        );

        for (const run of runs) {
          if (run.sliceLen <= 0) continue;
          const bytes = segU8.slice(run.sliceStartAbs, run.sliceStartAbs + run.sliceLen);
          commitExtractedRun(run, runningMdatOffset);
          runningMdatOffset += bytes.byteLength;
          payloadParts.push(bytes);
        }
      }

      return payloadParts.length ? concatU8(...payloadParts) : new Uint8Array(0);
    }

    function buildMoov(mdatDataStart, use64) {
      const MOVIE_TIMESCALE = 1000;
      const activeTracks = tracks.filter((t) => t.totalSamples > 0);
      let maxDurSec = 0;
      for (const t of activeTracks) {
        const sec = t.totalDuration / Math.max(1, t.timescale);
        if (sec > maxDurSec) maxDurSec = sec;
      }
      const movieDuration = Math.max(1, Math.round(maxDurSec * MOVIE_TIMESCALE));
      const mvhd = buildMvhdBox(MOVIE_TIMESCALE, movieDuration, activeTracks.length + 1);

      const builtTraks = [];
      for (const t of activeTracks) {
        const trackDurMs = Math.max(1, Math.round((t.totalDuration / Math.max(1, t.timescale)) * MOVIE_TIMESCALE));
        const tkhd = patchTkhdBox(t.tkhd, t.newTrackId, trackDurMs, t.handlerType === 'soun');
        const mdhd = patchMdhdBox(t.mdhd, t.timescale, t.totalDuration, t.lang3);

        const stblParts = [
          t.stsd,
          buildSttsBox(t.sttsRuns)
        ];

        if (t.hasNonZeroCts) {
          stblParts.push(buildCttsBox(t.cttsRuns, t.hasNegativeCts));
        }

        if (t.handlerType === 'vide') {
          const syncList = t.stss.length > 0 ? t.stss : t.fragFirstSamples;
          if (syncList.length > 0 && syncList.length < t.totalSamples) {
            stblParts.push(buildStssBox(syncList));
          }
        }

        stblParts.push(
          buildStscBox(t.chunks),
          buildStszBox(t.stsz),
          buildChunkOffsetBox(t.chunks, mdatDataStart, use64)
        );

        const stbl = makeBox('stbl', ...stblParts);
        const minf = makeBox('minf', ...t.minfHeaderBoxes, stbl);
        const mdia = makeBox('mdia', mdhd, t.hdlr, minf);

        const trakParts = [tkhd];
        if (t.elstMediaTime > 0) {
          trakParts.push(buildEdtsBox(trackDurMs, t.elstMediaTime));
        }
        trakParts.push(mdia);
        builtTraks.push(makeBox('trak', ...trakParts));
      }

      return makeBox('moov', mvhd, ...builtTraks);
    }

    function buildFinalPrefix() {
      const ftyp = makeStandardFtyp();
      const mdatHeader = buildMdatHeader(runningMdatOffset);
      // Determine whether 64-bit co64 is needed (if final file could approach 4 GB)
      const use64 = (runningMdatOffset + 32 * 1024 * 1024) > 0xffffffff;

      // Pass 1: measure exact moov byte length (fixed size regardless of offset values!)
      const dummyMoov = buildMoov(0, use64);
      const mdatDataStart = ftyp.byteLength + dummyMoov.byteLength + mdatHeader.byteLength;

      // Pass 2: write exact final chunk offsets
      const finalMoov = buildMoov(mdatDataStart, use64);
      return {
        ftyp,
        moov: finalMoov,
        mdatHeader,
        mdatDataStart,
        totalMdatPayload: runningMdatOffset,
        totalSize: mdatDataStart + runningMdatOffset
      };
    }

    function exportState() {
      return {
        runningMdatOffset,
        tracks: tracks.map((t) => ({
          newTrackId: t.newTrackId,
          origTrackId: t.origTrackId,
          handlerType: t.handlerType,
          timescale: t.timescale,
          trex: { ...t.trex },
          elstMediaTime: t.elstMediaTime,
          lang3: t.lang3,
          tkhd: t.tkhd,
          mdhd: t.mdhd,
          hdlr: t.hdlr,
          minfHeaderBoxes: t.minfHeaderBoxes,
          stsd: t.stsd,
          sttsRuns: t.sttsRuns,
          cttsRuns: t.cttsRuns,
          hasNonZeroCts: t.hasNonZeroCts,
          hasNegativeCts: t.hasNegativeCts,
          stss: t.stss,
          stsz: new Uint32Array(t.stsz),
          chunks: t.chunks,
          totalSamples: t.totalSamples,
          totalDuration: t.totalDuration,
          firstTfdt: t.firstTfdt,
          sawExplicitSyncFlag: t.sawExplicitSyncFlag,
          fragFirstSamples: t.fragFirstSamples
        }))
      };
    }

    return {
      appendSegment,
      buildFinalPrefix,
      exportState,
      getTracks: () => tracks,
      getRunningMdatOffset: () => runningMdatOffset,
      _commitExternalSlice(run, byteLen) {
        commitExtractedRun(run, runningMdatOffset);
        runningMdatOffset += byteLen;
      },
      _parseMoofMeta: (moofU8, moofStartAbs, mdatDataStartAbs, mdatEndAbs) =>
        parseMoofMetadata(moofU8, moofStartAbs, mdatDataStartAbs, mdatEndAbs, (tid) => resolveTrack('auto', tid))
    };
  }

  // =========================================================================
  // PART 1B: Zero-Copy Offline Repair for Already-Downloaded fMP4 Files!
  // =========================================================================
  async function repairFragmentedMp4File(file, onProgress = null) {
    const fileSize = file.size;
    if (fileSize < 64) throw new Error('الملف غير صالح أو فارغ.');

    async function readSliceU8(start, end) {
      return new Uint8Array(await file.slice(start, end).arrayBuffer());
    }

    // Step 1: Scan top-level boxes to locate moov + collect all (moof, mdat) positions
    let pos = 0;
    let moovBytes = null;
    const fragments = []; // { moofStart, moofEnd, mdatDataStart, mdatEnd }
    let pendingMoof = null;

    while (pos + 8 <= fileSize) {
      const hdr = await readSliceU8(pos, Math.min(fileSize, pos + 16));
      let size = readU32(hdr, 0);
      const type = readFourCC(hdr, 4);
      let headerSize = 8;
      if (size === 1) {
        if (hdr.byteLength < 16) break;
        size = readU64(hdr, 8);
        headerSize = 16;
      } else if (size === 0) {
        size = fileSize - pos;
      }
      if (size < headerSize || pos + size > fileSize) break;

      if (type === 'moov' && !moovBytes) {
        moovBytes = await readSliceU8(pos, pos + size);
      } else if (type === 'moof') {
        pendingMoof = { start: pos, end: pos + size };
      } else if (type === 'mdat' && pendingMoof) {
        fragments.push({
          moofStart: pendingMoof.start,
          moofEnd: pendingMoof.end,
          mdatDataStart: pos + headerSize,
          mdatEnd: pos + size
        });
        pendingMoof = null;
      }

      pos += size;
    }

    if (!moovBytes) {
      throw new Error('لم يتم العثور على ترويسة الفيديو (moov) داخل الملف.');
    }
    if (!fragments.length) {
      throw new Error('هذا الفيديو قياسي بالفعل ولا يحتوي على أجزاء متقطعة تحتاج إصلاحاً.');
    }

    // Wrap moov in a minimal buffer for createClassicMp4Builder
    const builder = createClassicMp4Builder(moovBytes, null, '', null);
    const mdatBlobSlices = [];

    for (let i = 0; i < fragments.length; i++) {
      const frag = fragments[i];
      const moofU8 = await readSliceU8(frag.moofStart, frag.moofEnd);
      const runs = builder._parseMoofMeta(moofU8, frag.moofStart, frag.mdatDataStart, frag.mdatEnd);

      for (const run of runs) {
        if (run.sliceLen <= 0) continue;
        // ZERO-COPY disk-backed Blob slice! Never loads mdat into RAM!
        mdatBlobSlices.push(file.slice(run.sliceStartAbs, run.sliceStartAbs + run.sliceLen));
        builder._commitExternalSlice(run, run.sliceLen);
      }

      if (onProgress && (i % 40 === 0 || i === fragments.length - 1)) {
        onProgress(Math.round(((i + 1) / fragments.length) * 95));
      }
    }

    const prefix = builder.buildFinalPrefix();
    if (onProgress) onProgress(100);

    return new Blob([prefix.ftyp, prefix.moov, prefix.mdatHeader, ...mdatBlobSlices], { type: 'video/mp4' });
  }

  // =========================================================================
  // PART 2: Pure-JS MPEG-TS (.ts + .ts / .aac ADTS) Muxer
  // =========================================================================
  const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = (i << 24) >>> 0;
      for (let j = 0; j < 8; j++) {
        c = (c & 0x80000000) ? (((c << 1) ^ 0x04c11db7) >>> 0) : ((c << 1) >>> 0);
      }
      tbl[i] = c;
    }
    return tbl;
  })();

  function mpegCrc32(u8, start, end) {
    let crc = 0xffffffff;
    for (let i = start; i < end; i++) {
      crc = ((crc << 8) ^ CRC32_TABLE[((crc >>> 24) ^ u8[i]) & 0xff]) >>> 0;
    }
    return crc >>> 0;
  }

  function parseTsProgramInfo(tsU8) {
    const info = { pmtPid: -1, videoPid: -1, videoType: 0x1b, audioPid: -1, audioType: 0x0f };
    if (!tsU8 || tsU8.byteLength < 188) return info;

    for (let off = 0; off + 188 <= tsU8.byteLength; off += 188) {
      if (tsU8[off] !== 0x47) continue;
      const pid = ((tsU8[off + 1] & 0x1f) << 8) | tsU8[off + 2];
      const pusi = (tsU8[off + 1] & 0x40) !== 0;
      if (pid !== 0 || !pusi) continue;

      const afc = (tsU8[off + 3] >>> 4) & 0x03;
      let p = off + 4;
      if (afc === 2 || afc === 0) continue;
      if (afc === 3) p += 1 + tsU8[p];
      if (p >= off + 188) continue;
      const pointer = tsU8[p];
      p += 1 + pointer;
      if (p + 12 >= off + 188 || tsU8[p] !== 0x00) continue;

      const secLen = ((tsU8[p + 1] & 0x0f) << 8) | tsU8[p + 2];
      const secEnd = Math.min(off + 188, p + 3 + secLen - 4);
      for (let q = p + 8; q + 4 <= secEnd; q += 4) {
        const progNum = (tsU8[q] << 8) | tsU8[q + 1];
        const progPid = ((tsU8[q + 2] & 0x1f) << 8) | tsU8[q + 3];
        if (progNum !== 0) {
          info.pmtPid = progPid;
          break;
        }
      }
      if (info.pmtPid >= 0) break;
    }

    if (info.pmtPid < 0) return info;

    for (let off = 0; off + 188 <= tsU8.byteLength; off += 188) {
      if (tsU8[off] !== 0x47) continue;
      const pid = ((tsU8[off + 1] & 0x1f) << 8) | tsU8[off + 2];
      const pusi = (tsU8[off + 1] & 0x40) !== 0;
      if (pid !== info.pmtPid || !pusi) continue;

      const afc = (tsU8[off + 3] >>> 4) & 0x03;
      let p = off + 4;
      if (afc === 2 || afc === 0) continue;
      if (afc === 3) p += 1 + tsU8[p];
      if (p >= off + 188) continue;
      const pointer = tsU8[p];
      p += 1 + pointer;
      if (p + 12 >= off + 188 || tsU8[p] !== 0x02) continue;

      const secLen = ((tsU8[p + 1] & 0x0f) << 8) | tsU8[p + 2];
      const progInfoLen = ((tsU8[p + 10] & 0x0f) << 8) | tsU8[p + 11];
      const secEnd = Math.min(off + 188, p + 3 + secLen - 4);
      let q = p + 12 + progInfoLen;
      while (q + 5 <= secEnd) {
        const stype = tsU8[q];
        const epid = ((tsU8[q + 1] & 0x1f) << 8) | tsU8[q + 2];
        const esInfoLen = ((tsU8[q + 3] & 0x0f) << 8) | tsU8[q + 4];
        if (stype === 0x1b || stype === 0x24 || stype === 0x02) {
          info.videoPid = epid;
          info.videoType = stype;
        } else if (stype === 0x0f || stype === 0x03 || stype === 0x04 || stype === 0x81 || stype === 0x87 || stype === 0x11) {
          info.audioPid = epid;
          info.audioType = stype;
        }
        q += 5 + esInfoLen;
      }
      break;
    }

    return info;
  }

  function buildPatPacket(pmtPid, cc) {
    const pkt = new Uint8Array(188);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = 0x40;
    pkt[2] = 0x00;
    pkt[3] = 0x10 | (cc & 0x0f);
    pkt[4] = 0x00;

    const s = 5;
    pkt[s] = 0x00;
    pkt[s + 1] = 0xb0;
    pkt[s + 2] = 0x0d;
    pkt[s + 3] = 0x00;
    pkt[s + 4] = 0x01;
    pkt[s + 5] = 0xc1;
    pkt[s + 6] = 0x00;
    pkt[s + 7] = 0x00;
    pkt[s + 8] = 0x00;
    pkt[s + 9] = 0x01;
    pkt[s + 10] = 0xe0 | ((pmtPid >>> 8) & 0x1f);
    pkt[s + 11] = pmtPid & 0xff;
    writeU32(pkt, s + 12, mpegCrc32(pkt, s, s + 12));
    return pkt;
  }

  function buildPmtPacket(pmtPid, videoPid, videoType, audioPid, audioType, cc) {
    const pkt = new Uint8Array(188);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = 0x40 | ((pmtPid >>> 8) & 0x1f);
    pkt[2] = pmtPid & 0xff;
    pkt[3] = 0x10 | (cc & 0x0f);
    pkt[4] = 0x00;

    const s = 5;
    const streams = [];
    if (videoPid >= 0) streams.push({ pid: videoPid, type: videoType });
    if (audioPid >= 0) streams.push({ pid: audioPid, type: audioType });

    const secLen = 9 + streams.length * 5 + 4;
    pkt[s] = 0x02;
    pkt[s + 1] = 0xb0 | ((secLen >>> 8) & 0x0f);
    pkt[s + 2] = secLen & 0xff;
    pkt[s + 3] = 0x00;
    pkt[s + 4] = 0x01;
    pkt[s + 5] = 0xc1;
    pkt[s + 6] = 0x00;
    pkt[s + 7] = 0x00;
    const pcrPid = videoPid >= 0 ? videoPid : audioPid;
    pkt[s + 8] = 0xe0 | ((pcrPid >>> 8) & 0x1f);
    pkt[s + 9] = pcrPid & 0xff;
    pkt[s + 10] = 0xf0;
    pkt[s + 11] = 0x00;

    let q = s + 12;
    for (const st of streams) {
      pkt[q] = st.type & 0xff;
      pkt[q + 1] = 0xe0 | ((st.pid >>> 8) & 0x1f);
      pkt[q + 2] = st.pid & 0xff;
      pkt[q + 3] = 0xf0;
      pkt[q + 4] = 0x00;
      q += 5;
    }

    writeU32(pkt, q, mpegCrc32(pkt, s, q));
    return pkt;
  }

  const ADTS_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

  function extractId3PtsAndOffset(u8) {
    let off = 0;
    let pts = null;
    while (off + 10 <= u8.byteLength && u8[off] === 0x49 && u8[off + 1] === 0x44 && u8[off + 2] === 0x33) {
      const size =
        ((u8[off + 6] & 0x7f) << 21) |
        ((u8[off + 7] & 0x7f) << 14) |
        ((u8[off + 8] & 0x7f) << 7) |
        (u8[off + 9] & 0x7f);
      const tagEnd = Math.min(u8.byteLength, off + 10 + size);
      const tagText = new TextDecoder('latin1').decode(u8.subarray(off + 10, tagEnd));
      const marker = 'com.apple.streaming.transportStreamTimestamp\0';
      const idx = tagText.indexOf(marker);
      if (idx >= 0) {
        const tsOff = off + 10 + idx + marker.length;
        if (tsOff + 8 <= tagEnd) {
          const hi = readU32(u8, tsOff);
          const lo = readU32(u8, tsOff + 4);
          pts = (hi & 0x01) * 4294967296 + lo;
        }
      }
      off = tagEnd;
    }
    return { pts, offset: off };
  }

  function encodePts(ptsVal) {
    const p = Math.floor(ptsVal) % 8589934592;
    const b0 = 0x21 | (((Math.floor(p / 1073741824)) & 0x07) << 1);
    const b1 = (Math.floor(p / 4194304)) & 0xff;
    const b2 = 0x01 | (((Math.floor(p / 32768)) & 0x7f) << 1);
    const b3 = (Math.floor(p / 128)) & 0xff;
    const b4 = 0x01 | ((p & 0x7f) << 1);
    return new Uint8Array([b0, b1, b2, b3, b4]);
  }

  function adtsSegmentToTsPackets(aacU8, audioPid, ccObj, fallbackPtsRef) {
    const { pts, offset } = extractId3PtsAndOffset(aacU8);
    let curPts = pts !== null ? pts : fallbackPtsRef.val;

    const frames = [];
    let pos = offset;
    while (pos + 7 <= aacU8.byteLength) {
      if (aacU8[pos] !== 0xff || (aacU8[pos + 1] & 0xf0) !== 0xf0) {
        pos++;
        continue;
      }
      const srIdx = (aacU8[pos + 2] >>> 2) & 0x0f;
      const sampleRate = ADTS_SAMPLE_RATES[srIdx] || 48000;
      const frameLen =
        ((aacU8[pos + 3] & 0x03) << 11) |
        (aacU8[pos + 4] << 3) |
        ((aacU8[pos + 5] >>> 5) & 0x07);
      if (frameLen < 7 || pos + frameLen > aacU8.byteLength) break;
      frames.push({
        bytes: aacU8.subarray(pos, pos + frameLen),
        durPts: (1024 * 90000) / sampleRate
      });
      pos += frameLen;
    }

    const packets = [];
    const FRAMES_PER_PES = 5;

    for (let i = 0; i < frames.length; i += FRAMES_PER_PES) {
      const group = frames.slice(i, i + FRAMES_PER_PES);
      const payload = concatU8(...group.map((g) => g.bytes));
      const pesLen = payload.byteLength + 8;
      const pesHeader = new Uint8Array(14);
      pesHeader[0] = 0x00;
      pesHeader[1] = 0x00;
      pesHeader[2] = 0x01;
      pesHeader[3] = 0xc0;
      pesHeader[4] = pesLen <= 0xffff ? (pesLen >>> 8) & 0xff : 0;
      pesHeader[5] = pesLen <= 0xffff ? pesLen & 0xff : 0;
      pesHeader[6] = 0x80;
      pesHeader[7] = 0x80;
      pesHeader[8] = 0x05;
      pesHeader.set(encodePts(curPts), 9);

      const pes = concatU8(pesHeader, payload);
      for (const g of group) curPts += g.durPts;

      let pOff = 0;
      let first = true;
      while (pOff < pes.byteLength) {
        const pkt = new Uint8Array(188);
        const remaining = pes.byteLength - pOff;
        pkt[0] = 0x47;
        pkt[1] = (first ? 0x40 : 0x00) | ((audioPid >>> 8) & 0x1f);
        pkt[2] = audioPid & 0xff;
        const cc = ccObj.audio++ & 0x0f;

        if (remaining >= 184) {
          pkt[3] = 0x10 | cc;
          pkt.set(pes.subarray(pOff, pOff + 184), 4);
          pOff += 184;
        } else {
          const stuffTotal = 184 - remaining;
          pkt[3] = 0x30 | cc;
          pkt[4] = stuffTotal - 1;
          if (stuffTotal > 1) {
            pkt[5] = 0x00;
            pkt.fill(0xff, 6, 4 + stuffTotal);
          }
          pkt.set(pes.subarray(pOff), 4 + stuffTotal);
          pOff = pes.byteLength;
        }
        packets.push(pkt);
        first = false;
      }
    }

    fallbackPtsRef.val = curPts;
    return concatU8(...packets);
  }

  function createTsMuxerSession(firstVideoSeg, firstAudioSeg, restoredState = null) {
    let videoPid, videoType, audioContainer, origAudioPid, audioType, targetAudioPid, pmtPid, cc, fallbackPtsRef;

    if (restoredState) {
      videoPid = restoredState.videoPid;
      videoType = restoredState.videoType;
      audioContainer = restoredState.audioContainer;
      origAudioPid = restoredState.origAudioPid;
      audioType = restoredState.audioType;
      targetAudioPid = restoredState.targetAudioPid;
      pmtPid = restoredState.pmtPid;
      cc = { ...restoredState.cc };
      fallbackPtsRef = { val: restoredState.fallbackPts || 0 };
    } else {
      const vInfo = parseTsProgramInfo(firstVideoSeg);
      videoPid = vInfo.videoPid >= 0 ? vInfo.videoPid : 0x0100;
      videoType = vInfo.videoType || 0x1b;

      audioContainer = firstAudioSeg ? detectContainer(firstAudioSeg) : 'none';
      origAudioPid = -1;
      audioType = 0x0f;
      targetAudioPid = -1;

      if (audioContainer === 'ts') {
        const aInfo = parseTsProgramInfo(firstAudioSeg);
        origAudioPid = aInfo.audioPid >= 0 ? aInfo.audioPid : 0x0101;
        audioType = aInfo.audioType || 0x0f;
        targetAudioPid = origAudioPid === videoPid ? (videoPid === 0x0101 ? 0x0102 : 0x0101) : origAudioPid;
      } else if (audioContainer === 'aac') {
        targetAudioPid = videoPid === 0x0101 ? 0x0102 : 0x0101;
        audioType = 0x0f;
      }

      pmtPid = (videoPid === 0x1000 || targetAudioPid === 0x1000) ? 0x1001 : 0x1000;
      cc = { pat: 0, pmt: 0, video: 0, audio: 0 };
      fallbackPtsRef = { val: 0 };
    }

    function filterAndRemapTs(segU8, keepPid, targetPid, ccKey) {
      if (!segU8 || segU8.byteLength < 188) return new Uint8Array(0);
      const out = [];
      for (let off = 0; off + 188 <= segU8.byteLength; off += 188) {
        if (segU8[off] !== 0x47) continue;
        const pid = ((segU8[off + 1] & 0x1f) << 8) | segU8[off + 2];
        if (pid !== keepPid) continue;
        const pkt = segU8.slice(off, off + 188);
        if (targetPid !== keepPid) {
          pkt[1] = (pkt[1] & 0xe0) | ((targetPid >>> 8) & 0x1f);
          pkt[2] = targetPid & 0xff;
        }
        const afc = (pkt[3] >>> 4) & 0x03;
        if (afc === 1 || afc === 3) {
          pkt[3] = (pkt[3] & 0xf0) | (cc[ccKey]++ & 0x0f);
        }
        out.push(pkt);
      }
      return concatU8(...out);
    }

    return {
      muxPair(vSeg, aSeg) {
        const parts = [];
        parts.push(buildPatPacket(pmtPid, cc.pat++));
        parts.push(buildPmtPacket(pmtPid, videoPid, videoType, targetAudioPid, audioType, cc.pmt++));

        if (vSeg && vSeg.byteLength) {
          if (targetAudioPid >= 0) {
            parts.push(filterAndRemapTs(vSeg, videoPid, videoPid, 'video'));
          } else {
            parts.push(vSeg);
          }
        }

        if (aSeg && aSeg.byteLength && targetAudioPid >= 0) {
          if (audioContainer === 'ts') {
            parts.push(filterAndRemapTs(aSeg, origAudioPid, targetAudioPid, 'audio'));
          } else if (audioContainer === 'aac') {
            parts.push(adtsSegmentToTsPackets(aSeg, targetAudioPid, cc, fallbackPtsRef));
          }
        }

        return concatU8(...parts);
      },
      exportState() {
        return {
          videoPid,
          videoType,
          audioContainer,
          origAudioPid,
          audioType,
          targetAudioPid,
          pmtPid,
          cc: { ...cc },
          fallbackPts: fallbackPtsRef.val
        };
      }
    };
  }

  return {
    detectContainer,
    createClassicMp4Builder,
    repairFragmentedMp4File,
    createTsMuxerSession,
    parseBoxes
  };
})();
