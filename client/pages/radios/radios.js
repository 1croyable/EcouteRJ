const { API_BASE } = require('../../config');
const activity = require('../../utils/activity');
const bgAudio = require('../../utils/bgAudio');
const LAST_STATION_KEY = 'last_radio_station';
const MIN_DELAY_SEC = 5;
const SEGMENT_SEC = 2;
const MAX_CACHE_SEC = 180;
const MAX_CACHE_SEGMENTS = Math.ceil(MAX_CACHE_SEC / SEGMENT_SEC);
const SUB_RETURN_MS = 2000;
const GROUP_ENTRY_DELAY_MS = 50;
const SUBTITLE_FONT_RPX = 28;
const SUBTITLE_LINE_RPX = 48;

const LEXICAL_ELISIONS = new Set([
  "aujourd'hui", "d'accord", "d'abord", "d'ailleurs",
  "quelqu'un", "quelqu'une", "presqu'île", "entr'aide"
]);

const normalizeFr = (text) => String(text || '').replace(/[’‘]/g, "'");

const cleanSurface = (text) => normalizeFr(text)
  .trim()
  .replace(/^[.,!?;:«»()"""'']+|[.,!?;:«»()"""'']+$/g, '');

const buildLookupTerm = (surface, isPhrase) => {
  const normalized = surface.replace(/[’‘]/g, "'");
  if (isPhrase) return normalized;
  if (LEXICAL_ELISIONS.has(normalized.toLowerCase())) return normalized;
  return normalized.replace(/^(?:l|d|s|n|c|j|m|t|qu)'/i, '');
};

const getHeader = (headers, key) => {
  if (!headers) return undefined;
  const k = Object.keys(headers).find((x) => x.toLowerCase() === key.toLowerCase());
  return k ? headers[k] : undefined;
};

const estimateWordPx = (word, fontPx) => {
  let units = 0;
  for (const ch of String(word || '')) {
    if (/[iljtI1.,;:'’!|]/.test(ch)) units += 0.34;
    else if (/[mwMW@%#]/.test(ch)) units += 0.84;
    else if (/[A-ZÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŒ]/.test(ch)) units += 0.68;
    else if (ch === ' ') units += 0.28;
    else units += 0.54;
  }
  return units * fontPx;
};

const estimateGroupPx = (group, fontPx, padPx) => {
  let w = padPx;
  for (let i = 0; i < group.length; i++) {
    w += estimateWordPx(group[i].word, fontPx);
    if (i < group.length - 1) w += 0.3 * fontPx;
  }
  return w;
};

const splitSegmentToLines = (seg, maxLinePx, fontPx, rpxToPx) => {
  const words = Array.isArray(seg.words) ? seg.words : [];
  const rawTokens = (Array.isArray(seg.tokens) && seg.tokens.length)
    ? seg.tokens
    : words.map((_w, i) => [i]);

  const tokenPadPx = 6 * rpxToPx;
  const tokenGapPx = 6 * rpxToPx;
  let sourceWordIdx = 0;
  const groups = rawTokens.map((g) => g.map((w) => {
    const src = (typeof w === 'number' ? words[w] : (typeof w.streamStart === 'number' ? w : words[w.wIdx] || w)) || {};
    return {
      id: `${seg.seq}-W${sourceWordIdx++}`,
      word: normalizeFr(src.word),
      streamStart: typeof src.streamStart === 'number' ? src.streamStart : seg.streamStart,
      streamEnd: typeof src.streamEnd === 'number' ? src.streamEnd : seg.streamEnd
    };
  }));

  const packed = [];
  let curGroups = [];
  let curPx = 0;

  for (const g of groups) {
    const gPx = estimateGroupPx(g, fontPx, tokenPadPx);
    const nextPx = curGroups.length ? (curPx + tokenGapPx + gPx) : gPx;
    if (curGroups.length && nextPx > maxLinePx) {
      packed.push(curGroups);
      curGroups = [g];
      curPx = gPx;
    } else {
      curGroups.push(g);
      curPx = nextPx;
    }
  }
  if (curGroups.length) packed.push(curGroups);

  return packed.map((lineGroups, lineIdx) => {
    const lineWords = [];
    const lineTokens = lineGroups.map((g) => g.map((w) => {
      const localIdx = lineWords.length;
      lineWords.push({ word: w.word, streamStart: w.streamStart, streamEnd: w.streamEnd });
      return { id: w.id, word: w.word, wIdx: localIdx };
    }));
    const firstW = lineWords[0];
    const lastW = lineWords[lineWords.length - 1];
    const text = lineWords.map((w) => w.word).join(' ');
    const fullText = normalizeFr(seg.text || '');
    const streamStart = firstW ? firstW.streamStart : seg.streamStart;
    const streamEnd = lastW ? lastW.streamEnd : seg.streamEnd;
    const layoutKey = JSON.stringify(lineTokens);
    return {
      id: `${seg.id}-L${lineIdx}`,
      seq: `${seg.seq}-${lineIdx}`,
      parentSeq: seg.seq,
      isFinal: seg.isFinal !== false,
      streamStart,
      streamEnd,
      text,
      fullText,
      words: lineWords,
      tokens: lineTokens,
      layoutKey,
      viewKey: JSON.stringify([text, fullText, streamStart, streamEnd, lineTokens])
    };
  });
};

const toViewSubtitle = (line, previous, entrySchedule = { next: 0, groups: new Map() }) => ({
  id: line.id,
  seq: line.seq,
  streamStart: line.streamStart,
  streamEnd: line.streamEnd,
  text: line.text,
  fullText: line.fullText,
  tokens: line.tokens,
  needsLayout: !previous || previous.needsLayout || previous.layoutKey !== line.layoutKey,
  layoutKey: line.layoutKey,
  viewKey: line.viewKey,

  renderWords: line.tokens.reduce((out, group, gIdx) => {
    group.forEach((w, iIdx) => {
      const old = previous && previous.renderWords.find((item) => item.id === w.id);
      let entryDelayMs = old ? old.entryDelayMs || 0 : 0;
      if (!old || !old.ready) {
        const groupKey = group[0].id;
        if (!entrySchedule.groups.has(groupKey)) {
          entrySchedule.groups.set(groupKey, old ? entryDelayMs : entrySchedule.next * GROUP_ENTRY_DELAY_MS);
          entrySchedule.next += 1;
        }
        entryDelayMs = entrySchedule.groups.get(groupKey);
      }
      out.push({
        ...w, gIdx,
        entryDelayMs,
        first: iIdx === 0,
        last: iIdx === group.length - 1,
        phrase: group.length > 1,
        space: iIdx < group.length - 1,
        x: old ? old.x : 0,
        ready: Boolean(old && old.ready),
        move: Boolean(old && old.ready)
      });
    });
    return out;
  }, [])
});

Page({
  data: {
    color: '#FFCA28',
    playingName: 'FRANCEINFO',
    stations: [
      { id: 1, station: 'FRANCEINFO', color: '#FFCA28', shadow_color: '#FFCA28' },
      { id: 2, station: 'FRANCEINTER', color: '#D32F2F', shadow_color: '#B71C1C' },
      { id: 3, station: 'FRANCEMUSIQUE', color: '#D81B60', shadow_color: '#880E4F' },
      { id: 4, station: 'FRANCECULTURE', color: '#8E24AA', shadow_color: '#4A148C' },
      { id: 5, station: 'MOUV', color: '#66BB6A', shadow_color: '#2E7D32' },
      { id: 6, station: 'FIP', color: '#FF5722', shadow_color: '#C41C00' }
    ],
    moveY: '0px',
    pageMounted: false,
    loading: false,
    isBuffering: false,
    activeStation: '',
    isPlaying: false,
    offsetSec: MIN_DELAY_SEC,
    rewindDisplaySec: 0,
    atCacheStart: false,
    instantPanelReset: false,
    blindMode: false,
    playbackRate: 1.0,
    speedOptions: [0.25, 0.5, 0.6, 0.8, 1.0],
    sheetVisible: false,
    sheetMode: '',
    sleepOptions: [10, 20, 25, 30, 60, 120],
    sleepSelectedMin: 30,
    sleepActive: false,
    sleepRemainText: '',
    elapsedText: '00:00',

    subtitleState: 'loading',
    subtitleStatusText: '字幕加载中...',
    subtitleList: [],
    subtitleWaiting: true,
    subtitleHasVisibleWords: false,
    activeSubIdx: -1,
    activeWordIndex: -1,
    subScrollY: 0,
    subAnimate: false,
    subDragging: false,
    snappedIdx: -1,
    showJumpBtn: false,
    canJumpSnapped: true,
    selectedSubIdx: -1,
    selectedTokenIdx: -1,

    dictVisible: false,
    dictLoading: false,
    dictWord: '',
    dictLookup: '',
    dictIsPhrase: false,
    dictContext: '',
    dictIpa: '',
    dictPos: '',
    dictGender: '',
    dictLemma: '',
    dictDefs: [],
    dictZh: '',
    dictContextZh: '',
    dictHint: ''
  },

  noop() { },

  formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
  },

  _recordStats(flush = false) {
    if (flush) {
      this._statsClock = null;
      activity.persist();
      activity.flush().catch(() => {});
      return;
    }
    const clock = this._audioCtx && this._audioCtx.currentTime;
    const previous = this._statsClock;
    this._statsClock = clock;
    if (previous != null && Number.isFinite(clock) && clock > previous && clock - previous < 5) activity.add('radio', clock - previous, this.data.activeStation);
  },

  _destroyAudioCtx() {
    this._statsClock = null;
    this._clearAudioNodes();
    if (this._audioCtx) {
      const oldCtx = this._audioCtx;
      this._audioCtx = null;
      try { oldCtx.close(); } catch (_) { }
    }
  },

  _createFreshAudioCtx() {
    this._destroyAudioCtx();
    if (typeof wx.createWebAudioContext !== 'function') return null;
    const ctx = wx.createWebAudioContext();
    this._audioCtx = ctx;
    if (typeof ctx.resume === 'function') try { ctx.resume(); } catch (_) { }
    return ctx;
  },

  _ensureAudioCtx() {
    if (typeof wx.createWebAudioContext !== 'function') return null;
    if (!this._audioCtx || this._audioCtx.state === 'closed') {
      this._audioCtx = wx.createWebAudioContext();
    }
    if (!this._isPaused && typeof this._audioCtx.resume === 'function') {
      try { this._audioCtx.resume(); } catch (_) { }
    }
    return this._audioCtx;
  },

  _clearAudioNodes() {
    clearTimeout(this._pumpTimer);
    this._pumpTimer = null;
    if (this._reqTask) { try { this._reqTask.abort(); } catch (_) { } this._reqTask = null; }
    this._fetching = false;
    (this._sources || []).forEach((s) => {
      try { s.onended = null; } catch (_) { }
      try { s.stop(); } catch (_) { }
      try { s.disconnect(); } catch (_) { }
    });
    this._sources = [];
  },

  _decodeAudio(ctx, arrayBuffer) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ok = (buf) => {
        if (settled) return;
        settled = true;
        if (!buf || buf.duration <= 0) return reject(new Error('empty buffer'));
        resolve(buf);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err || new Error('decode failed'));
      };
      try {
        const ret = ctx.decodeAudioData(arrayBuffer, ok, fail);
        if (ret && typeof ret.then === 'function') ret.then(ok, fail);
      } catch (err) { fail(err); }
    });
  },

  _cacheAudioSegment(seg) {
    if (!seg || !seg.rawBuffer || !seg.rawBuffer.byteLength) return;
    if (seg.endSec > this._latestLiveStreamSec) this._latestLiveStreamSec = seg.endSec;

    const list = this._audioCache;
    if (seg.lastFrameId > 0 && list.some((x) => x.lastFrameId === seg.lastFrameId)) return;

    const entry = {
      startSec: seg.startSec,
      endSec: seg.endSec,
      lastFrameId: seg.lastFrameId,
      arrayBuffer: seg.rawBuffer
    };

    if (!list.length || entry.startSec >= list[list.length - 1].startSec) {
      list.push(entry);
    } else {
      const pos = list.findIndex((x) => x.startSec > entry.startSec);
      if (pos === -1) list.push(entry);
      else list.splice(pos, 0, entry);
    }

    while (list.length > MAX_CACHE_SEGMENTS) {
      list.shift();
      if (this._cachePlayIdx !== null && this._cachePlayIdx > 0) this._cachePlayIdx -= 1;
    }
  },

  _findCachedSegmentIndex(targetStreamSec) {
    const list = this._audioCache || [];
    if (!list.length) return -1;
    for (let i = 0; i < list.length; i++) {
      if (targetStreamSec >= list[i].startSec - 0.05 && targetStreamSec < list[i].endSec - 0.05) {
        return i;
      }
    }
    if (targetStreamSec >= list[0].startSec - 0.6 && targetStreamSec < list[0].startSec) return 0;
    const last = list.length - 1;
    if (targetStreamSec >= list[last].startSec && targetStreamSec <= list[last].endSec) return last;
    return -1;
  },

  _getCacheWindowStartSec() {
    const liveHead = this._getLiveHeadSec();
    if (liveHead <= 0) return 0;
    const windowStart = Math.max(0, liveHead - MAX_CACHE_SEC);
    if (this._initialStreamSec !== null) return Math.max(this._initialStreamSec, windowStart);
    return windowStart;
  },

  _isStreamSecPlayable(targetStreamSec) {
    if (typeof targetStreamSec !== 'number' || Number.isNaN(targetStreamSec)) return false;
    const liveHead = this._getLiveHeadSec();
    const maxAlignedSec = liveHead > 0 ? (liveHead - MIN_DELAY_SEC + 0.15) : Infinity;
    if (targetStreamSec > maxAlignedSec) return false;
    const minPlayableSec = this._getCacheWindowStartSec();
    if (targetStreamSec < minPlayableSec - 0.5) return false;
    if (this._findCachedSegmentIndex(targetStreamSec) !== -1) return true;
    return liveHead > 0 && targetStreamSec >= minPlayableSec && targetStreamSec <= maxAlignedSec;
  },

  _isPreviewSubtitleLine(idx) {
    const seg = this._segments[idx];
    if (!seg) return false;
    const sentence = this._subtitlePool.get(seg.parentSeq);
    const start = sentence ? sentence.streamStart : seg.streamStart;
    return start > this._getFrontendStreamSec();
  },

  _getCurrentStreamSec() {
    if (this._audioCtx && this._baseCtxTime !== null && this._playStreamOrigin !== null) {
      const rate = this.data.playbackRate || 1.0;
      return Math.max(0, this._playStreamOrigin + Math.max(0, this._audioCtx.currentTime - this._baseCtxTime) * rate);
    }
    return this._playStreamOrigin || 0;
  },

  _getFrontendStreamSec() {
    const clockSec = Math.max(0, this._getLiveHeadSec() - MIN_DELAY_SEC);
    this._subtitleDisplaySec = Math.max(this._subtitleDisplaySec || 0, clockSec);
    return this._subtitleDisplaySec;
  },

  _getLiveHeadSec() {
    let head = this._latestLiveStreamSec || 0;
    if (this._liveWallStartMs && this._liveBaseSec !== null) {
      const wallEst = this._liveBaseSec + (Date.now() - this._liveWallStartMs) / 1000;
      if (wallEst > head) head = wallEst;
    }
    return head;
  },

  _updateLiveHead(headSec) {
    if (!Number.isFinite(headSec) || headSec < (this._latestLiveStreamSec || 0)) return;
    this._latestLiveStreamSec = headSec;
    this._liveBaseSec = headSec;
    this._liveWallStartMs = Date.now();
  },

  _syncLiveLag() {
    if (!this.sid || this._playStreamOrigin === null) return;

    if (this._isPaused && this._pauseStartedAtMs) {
      const pausedSec = (Date.now() - this._pauseStartedAtMs) / 1000;
      const totalLag = (this._lagBaseSec || 0) + pausedSec;
      const lagSec = totalLag >= 0.8 ? Math.min(MAX_CACHE_SEC, Math.max(1, Math.round(totalLag))) : 0;
      if (lagSec > 0) this._atLiveEdge = false;
      const offsetSec = Math.max(MIN_DELAY_SEC, Math.min(MAX_CACHE_SEC, MIN_DELAY_SEC + lagSec));
      if (lagSec !== this.data.rewindDisplaySec || offsetSec !== this.data.offsetSec) {
        this.setData({ rewindDisplaySec: lagSec, offsetSec });
      }
      return;
    }

    if ((this.data.playbackRate || 1.0) < 1.0 && this.data.isPlaying && !this._isPaused) {
      const liveEdge = Math.max(0, this._getLiveHeadSec() - MIN_DELAY_SEC);
      const rawLag = Math.max(0, liveEdge - this._getCurrentStreamSec());
      if (rawLag >= 1.5) {
        this._atLiveEdge = false;
        this._lagBaseSec = Math.min(MAX_CACHE_SEC, rawLag);
        const lagSec = Math.min(MAX_CACHE_SEC, Math.max(1, Math.round(rawLag)));
        const offsetSec = Math.min(MAX_CACHE_SEC, MIN_DELAY_SEC + lagSec);
        if (lagSec !== this.data.rewindDisplaySec || offsetSec !== this.data.offsetSec) {
          this.setData({ rewindDisplaySec: lagSec, offsetSec });
        }
        return;
      }
    }

    if (this._atLiveEdge) {
      if (this.data.rewindDisplaySec !== 0 || this.data.offsetSec !== MIN_DELAY_SEC) {
        this.setData({ rewindDisplaySec: 0, offsetSec: MIN_DELAY_SEC, atCacheStart: false });
      }
      return;
    }

    const lagSec = Math.max(0, Math.min(MAX_CACHE_SEC, Math.round(this._lagBaseSec || 0)));
    const offsetSec = Math.max(MIN_DELAY_SEC, Math.min(MAX_CACHE_SEC, MIN_DELAY_SEC + lagSec));
    if (lagSec !== this.data.rewindDisplaySec || offsetSec !== this.data.offsetSec) {
      this.setData({ rewindDisplaySec: lagSec, offsetSec });
    }
  },

  _syncTabVisibility() {
    const tab = this.getTabBar && this.getTabBar();
    if (tab && tab.data.selected === 0 && tab.data.hidden !== this.data.isPlaying) tab.setData({ hidden: this.data.isPlaying });
  },

  _startUiTicker() {
    clearInterval(this._uiTimer);
    this._uiTimer = setInterval(() => {
      if (!this.sid) return;
      this._syncTabVisibility();
      this._syncLiveLag();
      const streamSec = this._getCurrentStreamSec();
      this._syncSubtitles(streamSec);
      if (!this.data.isPlaying || this._isPaused) { this._statsClock = null; return; }
      const rel = Math.max(0, streamSec - (this._initialStreamSec || 0));
      const elapsedText = this.formatDuration(rel);
      if (elapsedText !== this.data.elapsedText) this.setData({ elapsedText });
      this._recordStats();
    }, 100);
  },

  _fetchSegment(gen, isInitial) {
    const ctx = this._ensureAudioCtx();
    if (!ctx || !this.segmentBaseUrl) return Promise.reject(new Error('audio context unavailable'));

    const url = isInitial
      ? `${this.segmentBaseUrl}&offsetSec=${this.data.offsetSec}&durationSec=${SEGMENT_SEC}&ts=${Date.now()}`
      : `${this.segmentBaseUrl}&afterFrameId=${this._frameCursor}&durationSec=${SEGMENT_SEC}`;

    return new Promise((resolve, reject) => {
      this._fetching = true;
      const task = wx.request({
        url,
        method: 'GET',
        responseType: 'arraybuffer',
        timeout: 20000,
        success: (res) => {
          if (this._reqTask === task) this._reqTask = null;
          if (gen !== this._gen) { this._fetching = false; return reject(new Error('stale')); }
          if (res.statusCode !== 200 || !res.data || res.data.byteLength < 64) {
            this._fetching = false;
            return reject(new Error(`segment status ${res.statusCode}`));
          }

          const respStation = getHeader(res.header, 'x-live-station');
          if (respStation && this.data.activeStation && respStation.toUpperCase() !== this.data.activeStation.toUpperCase()) {
            this._fetching = false;
            return reject(new Error('station mismatch'));
          }

          const lastFrameId = Number(getHeader(res.header, 'x-segment-last-frame-id') || 0);
          const startSec = Number(getHeader(res.header, 'x-segment-start-sec') || 0);
          const endSec = Number(getHeader(res.header, 'x-segment-end-sec') || (startSec + SEGMENT_SEC));
          const actualOffset = Number(getHeader(res.header, 'x-live-offset-sec') || this.data.offsetSec || MIN_DELAY_SEC);
          const liveHead = Number(getHeader(res.header, 'x-live-head-sec'));
          if (Number.isFinite(liveHead)) this._updateLiveHead(liveHead);
          const discontinuous = getHeader(res.header, 'x-segment-discontinuous') === '1';
          const atCacheStart = getHeader(res.header, 'x-cache-at-start') === '1';
          const rawBuffer = res.data.slice(0);

          this._decodeAudio(ctx, res.data).then((buf) => {
            this._fetching = false;
            if (gen !== this._gen || !this._wantPlay) return reject(new Error('stale'));
            const seg = { buffer: buf, rawBuffer, lastFrameId, startSec, endSec, actualOffset, discontinuous, atCacheStart };
            this._cacheAudioSegment(seg);
            resolve(seg);
          }).catch((err) => {
            this._fetching = false;
            if (lastFrameId > 0 && gen === this._gen) this._frameCursor = lastFrameId;
            reject(err);
          });
        },
        fail: (err) => {
          if (this._reqTask === task) this._reqTask = null;
          this._fetching = false;
          reject(err || new Error('request failed'));
        }
      });
      this._reqTask = task;
    });
  },

  _scheduleSegment(ctx, seg, isInitial, trimOffset = 0) {
    if (ctx.state === 'suspended' && !this._isPaused && typeof ctx.resume === 'function') {
      try { ctx.resume(); } catch (_) { }
    }
    const trim = Math.max(0, Math.min(trimOffset || 0, Math.max(0, seg.buffer.duration - 0.05)));
    const playDur = Math.max(0.05, seg.buffer.duration - trim);
    const rate = this.data.playbackRate || 1.0;
    const wallDur = playDur / rate;

    const src = ctx.createBufferSource();
    src.buffer = seg.buffer;
    if (src.playbackRate) src.playbackRate.value = rate;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    const segStart = seg.startSec + trim;
    const hasGap = !isInitial && this._lastScheduledEndSec !== null && Math.abs(segStart - this._lastScheduledEndSec) > 0.8;

    let startAt = this._nextSched;
    const underrun = !isInitial && startAt > 0 && startAt < now + 0.02;
    const needResync = isInitial || seg.discontinuous || hasGap || underrun;
    if (isInitial || startAt === 0 || underrun || hasGap) {
      startAt = now + 0.04;
    }
    if (this._baseCtxTime === null || needResync) {
      this._baseCtxTime = startAt;
      this._playStreamOrigin = segStart;
      if (this._initialStreamSec === null) this._initialStreamSec = seg.startSec;
    }

    if (trim > 0) src.start(startAt, trim);
    else src.start(startAt);

    this._nextSched = startAt + wallDur;
    this._lastScheduledEndSec = segStart + playDur;
    if (seg.lastFrameId > 0) this._frameCursor = seg.lastFrameId;
    this._sources.push(src);
    src.onended = () => {
      const idx = this._sources.indexOf(src);
      if (idx !== -1) this._sources.splice(idx, 1);
      try { src.disconnect(); } catch (_) { }
    };

    if (!isInitial && (seg.discontinuous || hasGap) && !this._silentJump) {
      wx.showToast({ title: '缓存已滚动，已续接至最近音频', icon: 'none' });
    }
    this._silentJump = false;

    if (!seg.fromLocalCache && seg.endSec > 0) {
      if (this._liveBaseSec === null || seg.endSec > this._getLiveHeadSec()) {
        this._liveBaseSec = Math.max(seg.endSec, seg.startSec + MIN_DELAY_SEC);
        this._liveWallStartMs = Date.now();
      }
    }

    const patch = {};
    if (needResync || this._syncOffsetOnNextSeg) {
      this._syncOffsetOnNextSeg = false;
      if (this._atLiveEdge) {
        this._lagBaseSec = 0;
        patch.offsetSec = MIN_DELAY_SEC;
        patch.rewindDisplaySec = 0;
        patch.atCacheStart = false;
      } else {
        const lagSec = Math.max(1, Math.min(MAX_CACHE_SEC, Math.round(this._lagBaseSec || 0)));
        patch.offsetSec = Math.min(MAX_CACHE_SEC, MIN_DELAY_SEC + lagSec);
        patch.rewindDisplaySec = lagSec;
        patch.atCacheStart = Boolean(seg.atCacheStart);
      }
    } else if (!this._atLiveEdge && seg.atCacheStart !== undefined && this.data.atCacheStart !== seg.atCacheStart) {
      patch.atCacheStart = seg.atCacheStart;
    }
    return patch;
  },

  _pumpNextSegment(gen) {
    if (gen !== this._gen || !this._wantPlay || this._isPaused || !this.segmentBaseUrl || this._fetching) return;
    const ctx = this._ensureAudioCtx();
    if (!ctx) return;

    if (this._nextSched > 0 && (this._nextSched - ctx.currentTime) > 2.2) {
      this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 350);
      return;
    }

    if (this._cachePlayIdx !== null && this._cachePlayIdx < this._audioCache.length) {
      const idx = this._cachePlayIdx;
      const entry = this._audioCache[idx];
      const trim = this._cacheTrimSec || 0;
      const isInitial = this._baseCtxTime === null;
      this._cachePlayIdx = idx + 1;
      this._cacheTrimSec = 0;
      this._fetching = true;

      this._decodeAudio(ctx, entry.arrayBuffer.slice(0)).then((buf) => {
        this._fetching = false;
        if (gen !== this._gen || !this._wantPlay || this._isPaused) return;
        const seg = {
          buffer: buf,
          lastFrameId: entry.lastFrameId,
          startSec: entry.startSec,
          endSec: entry.endSec,
          fromLocalCache: true,
          atCacheStart: idx === 0
        };
        const patch = this._scheduleSegment(ctx, seg, isInitial, trim);
        if (!this.data.isPlaying || this.data.isBuffering || this.data.loading) {
          patch.isPlaying = true;
          patch.isBuffering = false;
          patch.loading = false;
          this._startUiTicker();
        }
        if (Object.keys(patch).length) this.setData(patch);
        if (patch.isPlaying && this._subManual) this._scheduleSubAutoReturn();
        this._syncSubtitles(this._getCurrentStreamSec());
        if (this._cachePlayIdx >= this._audioCache.length) this._cachePlayIdx = null;
        this._pumpNextSegment(gen);
      }).catch((err) => {
        this._fetching = false;
        if (gen !== this._gen || !this._wantPlay || this._isPaused) return;
        console.error('[live] 本地缓存解码失败', err);
        this._cachePlayIdx = null;
        this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 300);
      });
      return;
    }

    this._cachePlayIdx = null;
    const isInitial = this._frameCursor === 0;
    this._fetchSegment(gen, isInitial).then((seg) => {
      if (gen !== this._gen || !this._wantPlay || this._isPaused) return;
      const patch = this._scheduleSegment(ctx, seg, isInitial);
      if (!this.data.isPlaying || this.data.isBuffering || this.data.loading) {
        patch.isPlaying = true;
        patch.isBuffering = false;
        patch.loading = false;
        this._startUiTicker();
      }
      if (Object.keys(patch).length) this.setData(patch);
      if (patch.isPlaying && this._subManual) this._scheduleSubAutoReturn();
      this._syncSubtitles(this._getCurrentStreamSec());
      this._pumpNextSegment(gen);
    }).catch((err) => {
      if (gen !== this._gen || !this._wantPlay || this._isPaused) return;
      if (err && err.message !== 'stale') console.error('[live] 分段拉取/解码重试', err);
      this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 700);
    });
  },

  _clearSubReturnTimer() {
    clearTimeout(this._subReturnTimer);
    this._subReturnTimer = null;
  },

  _scheduleSubAutoReturn() {
    this._clearSubReturnTimer();
    if (!this._subManual || !this.data.isPlaying || this._isPaused || this.data.dictVisible) return;
    this._subReturnTimer = setTimeout(() => {
      this._subReturnTimer = null;
      if (!this._subManual || this._subDragging || !this.data.isPlaying || this._isPaused || this.data.dictVisible) return;
      this._returnSubToActive();
    }, SUB_RETURN_MS);
  },

  _returnSubToActive() {
    this._clearSubReturnTimer();
    this._subManual = false;
    const targetIdx = this.data.activeSubIdx >= 0
      ? this.data.activeSubIdx
      : Math.max(0, (this.data.subtitleList || []).length - 1);
    const targetY = this._getSnapY(targetIdx);
    this.setData({
      subAnimate: true,
      subScrollY: targetY,
      snappedIdx: -1,
      showJumpBtn: false
    });
  },

  _getSubItemPx() {
    return SUBTITLE_LINE_RPX * ((this.windowWidth || 375) / 750);
  },

  _getSnapY(idx) {
    const count = this._visibleCount || (this.data.subtitleList ? this.data.subtitleList.length : 0);
    if (!count) return 0;
    const clamped = Math.max(0, Math.min(count - 1, idx));
    return -Math.round((clamped + 0.5) * this._getSubItemPx());
  },

  _findClosestSubIdx(scrollY) {
    const count = this.data.subtitleList ? this.data.subtitleList.length : 0;
    if (!count) return 0;
    const idx = Math.round((-scrollY / this._getSubItemPx()) - 0.5);
    return Math.max(0, Math.min(count - 1, idx));
  },

  onTokenTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._tappedToken = {
      sIdx: Number(e.currentTarget.dataset.sidx),
      gIdx: Number(e.currentTarget.dataset.gidx),
      x: t.clientX,
      y: t.clientY,
      at: Date.now()
    };
  },

  onTokenTouchEnd(e) {
    const info = this._tappedToken;
    this._tappedToken = null;
    if (!info || this._subDragging) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (t && Math.hypot(t.clientX - info.x, t.clientY - info.y) >= 10) return;
    this._openTokenDict(info.sIdx, info.gIdx);
  },

  onSubTouchStart(e) {
    if (!this.data.subtitleList.length || !e.touches || !e.touches.length) return;
    this._clearSubReturnTimer();
    this._subTouchStartY = e.touches[0].clientY;
    this._subStartScrollY = this.data.subScrollY;
    this._subDragging = false;
    this._lastSubMoveAt = 0;
  },

  onSubTouchMove(e) {
    if (!this.data.subtitleList.length || !e.touches || !e.touches.length) return;
    const delta = e.touches[0].clientY - this._subTouchStartY;
    if (!this._subDragging) {
      if (Math.abs(delta) < 6) return;
      this._subDragging = true;
      this._subManual = true;
      this._tappedToken = null;
      this.setData({ subAnimate: false, subDragging: true, showJumpBtn: false });
    }

    const lastIdx = Math.max(0, (this._visibleCount || (this.data.subtitleList || []).length) - 1);
    const maxY = this._getSnapY(0);
    const minY = this._getSnapY(lastIdx);

    let newY = this._subStartScrollY + delta;
    if (newY > maxY) newY = maxY + (newY - maxY) * 0.3;
    else if (newY < minY) newY = minY + (newY - minY) * 0.3;

    const now = Date.now();
    if (now - this._lastSubMoveAt >= 16) {
      this._lastSubMoveAt = now;
      this.setData({
        subScrollY: Math.round(newY),
        snappedIdx: this._findClosestSubIdx(newY)
      });
    }
  },

  onSubTouchEnd() {
    if (!this._subDragging) return;
    this._subDragging = false;

    const bestIdx = this._findClosestSubIdx(this.data.subScrollY);
    const targetY = this._getSnapY(bestIdx);
    const seg = this._segments[bestIdx];
    const isPreview = this._isPreviewSubtitleLine(bestIdx);
    const canJump = !isPreview && Boolean(seg && this._isStreamSecPlayable(seg.streamStart));
    this._subManual = true;

    this.setData({
      subDragging: false,
      subAnimate: true,
      subScrollY: targetY,
      snappedIdx: bestIdx,
      showJumpBtn: Boolean(seg) && !isPreview,
      canJumpSnapped: canJump
    });

    if (this.data.isPlaying && !this._isPaused && !this.data.dictVisible) {
      this._scheduleSubAutoReturn();
    }
  },

  handleJumpToSubtitle() {
    const idx = this.data.snappedIdx;
    const seg = this._segments[idx];
    if (!seg || !this.sid || this._isPreviewSubtitleLine(idx)) return;
    this._clearSubReturnTimer();
    this._subManual = false;
    if (!this._isStreamSecPlayable(seg.streamStart)) {
      this.setData({ showJumpBtn: false, snappedIdx: -1 });
      this._seekToOffset(MIN_DELAY_SEC, true);
      return;
    }
    this._rSubIdx = idx;
    this._rWordIdx = -999;
    this._silentJump = true;
    this.setData({ showJumpBtn: false, snappedIdx: -1, activeSubIdx: idx });
    this._jumpToStreamSec(seg.streamStart);
  },

  _jumpToStreamSec(targetStreamSec, instantReset = false) {
    if (!this.segmentBaseUrl || !this.sid) return;
    if (!this._isStreamSecPlayable(targetStreamSec)) {
      this._seekToOffset(MIN_DELAY_SEC, true);
      return;
    }
    const cacheIdx = this._findCachedSegmentIndex(targetStreamSec);
    if (cacheIdx !== -1) {
      const entry = this._audioCache[cacheIdx];
      let playIdx = cacheIdx;
      let trimSec = Math.max(0, targetStreamSec - entry.startSec);
      const segDur = Math.max(0.2, entry.endSec - entry.startSec);
      if (trimSec >= segDur - 0.08 && cacheIdx + 1 < this._audioCache.length) {
        playIdx = cacheIdx + 1;
        trimSec = 0;
      }

      this._isPaused = false;
      this._wantPlay = true;
      this._pauseStartedAtMs = 0;
      this._ensureAudioCtx();
      this._clearAudioNodes();
      this._gen = (this._gen || 0) + 1;
      this._nextSched = 0;
      this._baseCtxTime = null;
      this._playStreamOrigin = null;
      this._lastScheduledEndSec = null;
      this._cachePlayIdx = playIdx;
      this._cacheTrimSec = trimSec;
      this._syncOffsetOnNextSeg = true;

      const rawLag = Math.max(0, Math.round(this._getLiveHeadSec() - targetStreamSec - MIN_DELAY_SEC));
      const rewindDisplaySec = rawLag <= 1 ? 0 : Math.min(MAX_CACHE_SEC, rawLag);
      this._atLiveEdge = rewindDisplaySec === 0;
      this._lagBaseSec = rewindDisplaySec;
      const estOffset = Math.min(MAX_CACHE_SEC, MIN_DELAY_SEC + rewindDisplaySec);
      const patch = {
        offsetSec: estOffset,
        rewindDisplaySec,
        atCacheStart: playIdx === 0 && !this._atLiveEdge,
        isBuffering: true,
        isPlaying: false
      };
      if (instantReset) patch.instantPanelReset = true;
      this.setData(patch);
      if (instantReset) setTimeout(() => this.setData({ instantPanelReset: false }), 60);
      this._pumpNextSegment(this._gen);
      return;
    }

    const liveHead = this._getLiveHeadSec() || targetStreamSec;
    const fallbackOffset = Math.max(MIN_DELAY_SEC, Math.round(liveHead - targetStreamSec));
    this._seekToOffset(fallbackOffset, instantReset);
  },

  _resetSubtitles(statusText = '字幕加载中...') {
    this._clearSubReturnTimer();
    this._segments = [];
    this._subtitlePool = new Map();
    this._subtitleDisplaySec = 0;
    this._visibleCount = 0;
    this._lastVisTailKey = '';
    this._subManual = false;
    this._subDragging = false;
    this._rSubIdx = -1;
    this._rWordIdx = -999;
    this.setData({
      subtitleState: 'loading',
      subtitleStatusText: statusText,
      subtitleList: [],
      subtitleWaiting: true,
      subtitleHasVisibleWords: false,
      activeSubIdx: -1,
      activeWordIndex: -1,
      subScrollY: 0,
      subAnimate: false,
      subDragging: false,
      snappedIdx: -1,
      showJumpBtn: false,
      selectedSubIdx: -1,
      selectedTokenIdx: -1
    });
  },

  _getSubLineMetrics() {
    const winW = this.windowWidth || 375;
    const rpxToPx = winW / 750;
    const availPx = winW * 0.88 * 0.95 * 0.95 - 96 * rpxToPx;
    const fontPx = SUBTITLE_FONT_RPX * rpxToPx;
    return { maxLinePx: Math.max(150, availPx * 0.92), fontPx, rpxToPx };
  },

  _getVisibleSegments(activeIdx) {
    const segs = this._segments || [];
    if (!segs.length || activeIdx < 0) return [];
    const refIdx = Math.min(activeIdx, segs.length - 1);
    const cutoffSeq = segs[refIdx].parentSeq;
    let end = refIdx + 1;
    while (end < segs.length && segs[end].parentSeq === cutoffSeq) end += 1;
    if (end < segs.length) {
      const nextSeq = segs[end].parentSeq;
      while (end < segs.length && segs[end].parentSeq === nextSeq) end += 1;
    }
    return segs.slice(0, end);
  },

  _upsertSubtitles(list) {
    if (!Array.isArray(list) || !list.length) return;
    const activeSt = String(this.data.activeStation || '').toUpperCase();
    let changed = false;
    const pool = this._subtitlePool || (this._subtitlePool = new Map());
    const { maxLinePx, fontPx, rpxToPx } = this._getSubLineMetrics();

    for (const seg of list) {
      if (!seg || typeof seg.seq !== 'number') continue;
      if (seg.station && activeSt && seg.station.toUpperCase() !== activeSt) continue;

      const old = pool.get(seg.seq);
      if (old && Number.isFinite(seg.revision) && Number.isFinite(old.revision) && seg.revision < old.revision) continue;
      const segSig = Number.isFinite(seg.revision) ? seg.revision : JSON.stringify([seg.text, seg.isFinal, seg.streamStart, seg.streamEnd, seg.words, seg.tokens]);
      if (old && old.signature === segSig) {
        old.revision = seg.revision;
        continue;
      }
      const lines = splitSegmentToLines(seg, maxLinePx, fontPx, rpxToPx);
      if (!lines.length) continue;
      pool.set(seg.seq, { revision: seg.revision, signature: segSig, streamStart: seg.streamStart, streamEnd: seg.streamEnd, source: seg });

      if (old) {
        const firstIdx = this._segments.findIndex((x) => x.parentSeq === seg.seq);
        const count = this._segments.filter((x) => x.parentSeq === seg.seq).length;
        if (firstIdx !== -1) this._segments.splice(firstIdx, count, ...lines);
        else this._segments.push(...lines);
      } else {
        this._segments.push(...lines);
      }
      changed = true;
    }

    if (!changed) return;

    this._segments.sort((a, b) => a.streamStart - b.streamStart || a.parentSeq - b.parentSeq);
    this._pruneExpiredSubtitles();
    this._syncSubtitles(this._getCurrentStreamSec(), true);
  },

  _pruneExpiredSubtitles() {
    const segs = this._segments;
    if (!segs || segs.length <= 1) return false;
    const cutoffSec = this._getCacheWindowStartSec();
    if (cutoffSec <= 0) return false;

    let dropCount = 0;
    while (dropCount < segs.length - 1 && segs[dropCount].streamEnd < cutoffSec) {
      dropCount += 1;
    }
    if (!dropCount) return false;

    segs.splice(0, dropCount);
    const keepSeqs = new Set(segs.map((x) => x.parentSeq));
    if (this._subtitlePool) {
      for (const seq of Array.from(this._subtitlePool.keys())) {
        if (!keepSeqs.has(seq)) this._subtitlePool.delete(seq);
      }
    }

    const itemPx = this._getSubItemPx();
    const shiftPx = dropCount * itemPx;
    if (this._rSubIdx >= 0) this._rSubIdx = Math.max(0, this._rSubIdx - dropCount);
    this._lastVisTailKey = '';

    const patch = {};
    if (this.data.selectedSubIdx >= 0) {
      patch.selectedSubIdx = this.data.selectedSubIdx >= dropCount ? this.data.selectedSubIdx - dropCount : -1;
      if (patch.selectedSubIdx === -1) patch.selectedTokenIdx = -1;
    }

    if (this._subDragging) {
      this._subStartScrollY += shiftPx;
      patch.subAnimate = false;
      patch.subScrollY = Math.round(this.data.subScrollY + shiftPx);
      if (this.data.snappedIdx >= 0) patch.snappedIdx = Math.max(0, this.data.snappedIdx - dropCount);
    } else if (this._subManual) {
      if (this.data.snappedIdx >= dropCount) {
        patch.snappedIdx = this.data.snappedIdx - dropCount;
        patch.subAnimate = false;
        patch.subScrollY = this._getSnapY(patch.snappedIdx);
      } else {
        patch.snappedIdx = 0;
        patch.subAnimate = true;
        patch.subScrollY = this._getSnapY(0);
      }
      const nextSeg = segs[patch.snappedIdx];
      patch.canJumpSnapped = Boolean(nextSeg && this._isStreamSecPlayable(nextSeg.streamStart));
    }

    if (Object.keys(patch).length) this.setData(patch);
    return true;
  },

  _syncSubtitles(streamSec, forceList = false) {
    const pruned = this._pruneExpiredSubtitles();
    if (pruned) forceList = true;
    const segs = this._segments;
    if (!segs.length) {
      if (!this.data.subtitleWaiting) this.setData({ subtitleWaiting: true, subtitleStatusText: '字幕加载中...' });
      return;
    }

    let idx = segs.findIndex((s) => streamSec >= s.streamStart && streamSec <= s.streamEnd);
    if (idx === -1) {
      const nextIdx = segs.findIndex((s) => s.streamStart > streamSec);
      idx = nextIdx === -1 ? segs.length - 1 : nextIdx - 1;
    }

    this._subtitleDisplaySec = Math.max(this._getFrontendStreamSec(), streamSec);
    let displayIdx = segs.length - 1;
    while (displayIdx >= 0 && segs[displayIdx].streamStart > this._subtitleDisplaySec) displayIdx--;
    if (displayIdx < 0) {
      if (!this.data.subtitleWaiting) this.setData({ subtitleWaiting: true });
      return;
    }
    const visible = this._getVisibleSegments(displayIdx);
    const frontSentence = this._subtitlePool.get(segs[displayIdx].parentSeq);
    const hasPreview = visible[visible.length - 1].parentSeq !== segs[displayIdx].parentSeq;
    const waiting = !hasPreview && (!frontSentence || this._subtitleDisplaySec > frontSentence.streamEnd + 0.15);
    const waitingChanged = waiting !== this.data.subtitleWaiting;
    this._visibleCount = visible.length + (waiting ? 1 : 0);
    const tail = visible[visible.length - 1];
    const visTailKey = `${visible.length}|${tail.seq}|${tail.text}`;
    const listChg = forceList || visTailKey !== this._lastVisTailKey;

    const cur = segs[idx];
    const words = cur ? cur.words || [] : [];
    let wIdx = -1;
    if (words.length) {
      if (streamSec > words[words.length - 1].streamEnd) wIdx = words.length;
      else if (streamSec >= words[0].streamStart) {
        wIdx = words.findIndex((w) => streamSec >= w.streamStart && streamSec <= w.streamEnd);
        if (wIdx === -1) {
          const nw = words.findIndex((w) => w.streamStart > streamSec);
          wIdx = nw === -1 ? words.length - 1 : Math.max(0, nw - 1);
        }
      }
    }

    const shouldFollow = idx >= 0 && !this._subManual && !this._subDragging && this.data.isPlaying && !this._isPaused;
    const userCovered = cur && streamSec <= cur.streamEnd + 0.15;
    const targetScrollY = shouldFollow ? this._getSnapY(!userCovered && waiting ? visible.length : idx) : this.data.subScrollY;
    const scrollChg = shouldFollow && targetScrollY !== this.data.subScrollY;
    const subChg = this._rSubIdx !== idx || this.data.subtitleState !== 'ready';
    let jumpPatch = null;
    if (this._subManual && !this._subDragging && this.data.snappedIdx >= 0) {
      const snapped = segs[this.data.snappedIdx];
      const showJumpBtn = Boolean(snapped) && !this._isPreviewSubtitleLine(this.data.snappedIdx);
      const canJumpSnapped = showJumpBtn && this._isStreamSecPlayable(snapped.streamStart);
      if (showJumpBtn !== this.data.showJumpBtn || canJumpSnapped !== this.data.canJumpSnapped) {
        jumpPatch = { showJumpBtn, canJumpSnapped };
      }
    }
    if (!subChg && this._rWordIdx === wIdx && !scrollChg && !listChg && !waitingChanged && !jumpPatch) return;

    const patch = { activeWordIndex: wIdx, subtitleWaiting: waiting, subtitleStatusText: '字幕加载中...', ...jumpPatch };
    let layoutVersion;
    if (listChg) {
      patch.subtitleState = 'ready';
      const previousList = this.data.subtitleList || [];
      const previous = new Map(previousList.map((line) => [line.seq, line]));
      const entrySchedule = { next: 0, groups: new Map() };
      if (visible.length < previousList.length) {
        patch.subtitleList = visible.map((line) => toViewSubtitle(line, previous.get(line.seq), entrySchedule));
      } else {
        visible.forEach((line, index) => {
          if (!previousList[index] || previousList[index].seq !== line.seq || previousList[index].viewKey !== line.viewKey) {
            patch[`subtitleList[${index}]`] = toViewSubtitle(line, previous.get(line.seq), entrySchedule);
          }
        });
      }
      if (Object.keys(patch).some((key) => key.startsWith('subtitleList'))) {
        layoutVersion = this._subtitleLayoutVersion = (this._subtitleLayoutVersion || 0) + 1;
      }
      this._lastVisTailKey = visTailKey;
    }
    if (subChg) {
      patch.subtitleState = 'ready';
      patch.activeSubIdx = idx;
      this._rSubIdx = idx;
    }
    if (scrollChg) {
      patch.subAnimate = this.data.activeSubIdx >= 0;
      patch.subScrollY = targetScrollY;
    }
    this._rWordIdx = wIdx;
    this.setData(patch, layoutVersion ? () => this._layoutSubtitleWords(layoutVersion) : undefined);
  },

  _layoutSubtitleWords(version) {
    if (!(this.data.subtitleList || []).some((line) => line.needsLayout)) return;
    const token = this._token;
    const q = wx.createSelectorQuery().in(this);
    q.select('.subtitle-track').boundingClientRect();
    q.selectAll('.sub-item.needs-layout').boundingClientRect();
    q.selectAll('.sub-item.needs-layout .subtitle-token').boundingClientRect();
    q.exec((res) => {
      if (version !== this._subtitleLayoutVersion || token !== this._token) return;
      const [track, rows, rects] = res || [];
      const patch = {};
      const gapPx = 6 * (this.windowWidth || 375) / 750;
      (this.data.subtitleList || []).forEach((sub, sIdx) => {
        if (!sub.needsLayout) return;
        const row = (rows || []).find((item) => Number((item.dataset || {}).sidx) === sIdx);
        const scale = row && row.width && track && track.width ? row.width / track.width : 1;
        const widths = new Map((rects || []).filter((r) => Number((r.dataset || {}).sidx) === sIdx)
          .map((r) => [Number(r.dataset.widx), r.width / scale]));
        const { fontPx, rpxToPx } = this._getSubLineMetrics();
        sub.renderWords.forEach((w) => {
          if (!(widths.get(w.wIdx) > 0)) {
            widths.set(w.wIdx, estimateWordPx(w.word + (w.space ? ' ' : ''), fontPx) + (w.first ? 3 * rpxToPx : 0) + (w.last ? 3 * rpxToPx : 0));
          }
        });
        const total = sub.renderWords.reduce((sum, w) => sum + widths.get(w.wIdx) + (w.last ? gapPx : 0), 0) - gapPx;
        let x = -total / 2;
        sub.renderWords.forEach((w, index) => {
          const path = `subtitleList[${sIdx}].renderWords[${index}]`;
          patch[`${path}.x`] = x;
          patch[`${path}.ready`] = true;
          x += widths.get(w.wIdx) + (w.last ? gapPx : 0);
        });
        patch[`subtitleList[${sIdx}].needsLayout`] = false;
        patch.subtitleHasVisibleWords = true;
      });
      if (Object.keys(patch).length) this.setData(patch);
    });
  },

  _openTokenDict(sIdx, gIdx) {
    const sub = (this.data.subtitleList || [])[sIdx];
    const group = sub && (sub.tokens || [])[gIdx];
    if (!Array.isArray(group) || !group.length) return;

    const surface = cleanSurface(group.map((w) => w.word).join(' '));
    if (!surface) return;
    activity.add('words', 1, this.data.activeStation);
    activity.persist();
    const isPhrase = group.length > 1;
    const lookup = buildLookupTerm(surface, isPhrase);

    this._clearSubReturnTimer();
    if (!this.data.dictVisible) {
      this._resumeAfterDict = Boolean(this.data.isPlaying && !this._isPaused);
    }
    if (this.data.isPlaying) {
      this._isPaused = true;
      this._wantPlay = false;
      this._pauseStartedAtMs = Date.now();
      if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }
    }

    const context = sub.fullText || sub.text || '';
    const reqId = (this._dictReqSeq || 0) + 1;
    this._dictReqSeq = reqId;
    if (this._dictReqTask) { try { this._dictReqTask.abort(); } catch (_) { } this._dictReqTask = null; }

    this.setData({
      isPlaying: false,
      sheetVisible: true,
      sheetMode: 'dict',
      dictVisible: true,
      dictLoading: true,
      selectedSubIdx: sIdx,
      selectedTokenIdx: gIdx,
      dictWord: surface,
      dictLookup: lookup,
      dictIsPhrase: isPhrase,
      dictContext: context,
      dictIpa: '',
      dictPos: '',
      dictGender: '',
      dictLemma: '',
      dictDefs: [],
      dictZh: '',
      dictContextZh: '',
      dictHint: ''
    });

    this._dictReqTask = wx.request({
      url: `${API_BASE}/live-stream/dict`,
      method: 'GET',
      data: {
        word: surface,
        lookup,
        isPhrase: isPhrase ? '1' : '0',
        context
      },
      timeout: 8000,
      success: (res) => {
        this._dictReqTask = null;
        if (this._dictReqSeq !== reqId) return;
        const d = (res.statusCode === 200 && res.data) ? res.data : {};
        let hint = '';
        if (!d.zhTranslation && d.translationConfigured === false) {
          hint = '请在后端 .env 中配置 AZURE_TRANSLATOR_KEY 后即可显示中文释义';
        } else if (!d.zhTranslation && d.translationError) {
          hint = `翻译暂不可用：${d.translationError}`;
        }
        const defs = (Array.isArray(d.definitions)
          ? d.definitions
          : (Array.isArray(d.frDefinitions) ? d.frDefinitions.map((fr) => ({ fr, zh: '' })) : [])
        ).map((item) => ({ fr: normalizeFr(item.fr), zh: item.zh || '' }));
        this.setData({
          dictLoading: false,
          dictIpa: d.ipa || '',
          dictPos: d.pos || '',
          dictGender: d.gender || '',
          dictLemma: normalizeFr(d.lemma || ''),
          dictDefs: defs,
          dictZh: d.zhTranslation || '',
          dictContextZh: d.contextZh || '',
          dictHint: hint
        });
      },
      fail: () => {
        this._dictReqTask = null;
        if (this._dictReqSeq !== reqId) return;
        this.setData({ dictLoading: false, dictHint: '词典服务连接失败，请稍后重试' });
      }
    });
  },

  handleCloseSheet() {
    if (this.data.sheetVisible) {
      this.setData({ sheetVisible: false });
    }
  },

  handleSheetAfterLeave() {
    const wasDict = this.data.sheetMode === 'dict';
    this.setData({ sheetVisible: false, sheetMode: '', dictVisible: false });
    if (wasDict) this.handleDictAfterLeave();
  },

  _resumeFromPause() {
    let totalLag = this._lagBaseSec || 0;
    if (this._pauseStartedAtMs) {
      totalLag += (Date.now() - this._pauseStartedAtMs) / 1000;
      this._pauseStartedAtMs = 0;
    }
    const curSec = this._getCurrentStreamSec();
    const expired = totalLag >= (MAX_CACHE_SEC - MIN_DELAY_SEC) || !this._isStreamSecPlayable(curSec);
    if (expired) {
      this._clearSubReturnTimer();
      this._subManual = false;
      this.setData({ showJumpBtn: false, snappedIdx: -1 });
      this._seekToOffset(MIN_DELAY_SEC, true);
      return;
    }
    if (totalLag >= 0.8) {
      this._lagBaseSec = Math.min(MAX_CACHE_SEC, Math.round(totalLag));
      this._atLiveEdge = false;
    }
    this._isPaused = false;
    this._wantPlay = true;
    this._syncOffsetOnNextSeg = true;
    this._ensureAudioCtx();
    this.setData({ isPlaying: this._sources.length > 0, isBuffering: this._sources.length === 0 });
    if (this._sources.length > 0) this._startUiTicker();
    this._pumpNextSegment(this._gen);
    if (this._subManual) this._scheduleSubAutoReturn();
  },

  handleDictAfterLeave() {
    const shouldResume = this._resumeAfterDict && Boolean(this.sid);
    this._resumeAfterDict = false;
    this.setData({ dictVisible: false, selectedSubIdx: -1, selectedTokenIdx: -1 });
    if (shouldResume) this._resumeFromPause();
  },

  _connectWs(wsUrl, token) {
    this._closeWs();
    this._wsUrl = wsUrl;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
      const timer = setTimeout(() => {
        console.warn('[live][ws] connect timeout:', wsUrl);
        finish();
        retry();
      }, 2500);

      const fromSec = Number.isFinite(this._initialStreamSec) ? this._initialStreamSec : null;
      const url = fromSec === null ? wsUrl : `${wsUrl}&fromStreamSec=${encodeURIComponent(fromSec)}`;
      const sock = wx.connectSocket({ url });
      this._ws = sock;
      const retry = () => {
        if (this._token !== token || this._ws !== sock || !this.sid || bgAudio.isActive()) return;
        this._ws = null;
        try { sock.close({ code: 1000 }); } catch (_) { }
        this._wsRetryCount = (this._wsRetryCount || 0) + 1;
        const delay = Math.min(5000, 500 * Math.pow(2, Math.min(4, this._wsRetryCount - 1)));
        this._wsRetryTimer = setTimeout(() => {
          if (this._token === token && this.sid && !bgAudio.isActive()) this._connectWs(wsUrl, token);
        }, delay);
      };
      sock.onOpen(() => {
        if (this._token !== token) { sock.close({ code: 1000 }); return; }
        this._wsRetryCount = 0;
        finish();
      });
      sock.onError((err) => {
        console.error('[live][ws] error:', err);
        finish();
        retry();
      });
      sock.onClose((res) => {
        if (this._token === token && this._wantPlay) console.warn('[live][ws] closed:', res);
        finish();
        retry();
      });
      sock.onMessage((res) => {
        if (this._token !== token || this._ws !== sock) return;
        let msg;
        try { msg = JSON.parse(res.data); } catch (_) { return; }
        this._updateLiveHead(msg.liveHeadSec);
        if (msg.type === 'ping') sock.send({ data: JSON.stringify({ type: 'pong', ts: Date.now() }) });
        else if (msg.type === 'subtitle' || msg.type === 'subtitle_snapshot') {
          const st = String(msg.station || (msg.segment && msg.segment.station) || '').toUpperCase();
          if (st && st !== String(this.data.activeStation || '').toUpperCase()) return;
          if (this._initialStreamSec === null && Number.isFinite(msg.playbackAnchorSec)) {
            this._subtitleDisplaySec = Math.max(this._subtitleDisplaySec || 0, msg.playbackAnchorSec);
          }
          this._upsertSubtitles(msg.type === 'subtitle_snapshot' ? msg.segments : [msg.segment]);
        }
      });
    });
  },

  _closeWs() {
    clearTimeout(this._wsRetryTimer);
    this._wsRetryTimer = null;
    const sock = this._ws;
    this._ws = null;
    if (sock) { try { sock.close({ code: 1000 }); } catch (_) { } }
  },

  _stopSession(sid) {
    if (!sid) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500);
      wx.request({
        url: `${API_BASE}/live-stream/stop`,
        method: 'POST',
        data: { sid },
        complete: () => { clearTimeout(timer); resolve(); }
      });
    });
  },

  _seekToOffset(targetOffsetSec, instantReset = false) {
    if (!this.segmentBaseUrl || !this.sid) return;
    const clamped = Math.max(MIN_DELAY_SEC, Math.min(MAX_CACHE_SEC, Math.round(targetOffsetSec)));
    const rewindDisplaySec = Math.max(0, clamped - MIN_DELAY_SEC);

    this._isPaused = false;
    this._wantPlay = true;
    this._pauseStartedAtMs = 0;
    this._lagBaseSec = rewindDisplaySec;
    this._atLiveEdge = rewindDisplaySec === 0;
    this._cachePlayIdx = null;
    this._cacheTrimSec = 0;
    this._ensureAudioCtx();
    this._clearAudioNodes();
    this._gen = (this._gen || 0) + 1;
    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;
    this._playStreamOrigin = null;
    this._lastScheduledEndSec = null;
    this._silentJump = true;

    const patch = {
      offsetSec: clamped,
      rewindDisplaySec,
      isBuffering: true,
      isPlaying: false
    };
    if (rewindDisplaySec === 0) patch.atCacheStart = false;
    if (instantReset) patch.instantPanelReset = true;
    this.setData(patch);

    if (instantReset) {
      setTimeout(() => this.setData({ instantPanelReset: false }), 60);
    }
    this._pumpNextSegment(this._gen);
  },

  handleDernier5() {
    if (!this.sid || this.data.atCacheStart) return;
    this._clearSubReturnTimer();
    this._subManual = false;
    this.setData({ showJumpBtn: false, snappedIdx: -1 });
    const targetSec = Math.max(0, this._getCurrentStreamSec() - 5);
    if (this._findCachedSegmentIndex(targetSec) !== -1) {
      this._jumpToStreamSec(targetSec);
    } else {
      this._seekToOffset((this.data.offsetSec || MIN_DELAY_SEC) + 5);
    }
  },

  handleAvant5() {
    if (!this.sid || this.data.rewindDisplaySec <= 0) return;
    this._clearSubReturnTimer();
    this._subManual = false;
    this.setData({ showJumpBtn: false, snappedIdx: -1 });
    const liveEdge = Math.max(0, this._getLiveHeadSec() - MIN_DELAY_SEC);
    const targetSec = Math.min(liveEdge, this._getCurrentStreamSec() + 5);
    if (this._findCachedSegmentIndex(targetSec) !== -1 && targetSec < liveEdge - 1) {
      this._jumpToStreamSec(targetSec);
    } else {
      this._seekToOffset(Math.max(MIN_DELAY_SEC, (this.data.offsetSec || MIN_DELAY_SEC) - 5));
    }
  },

  retour() {
    if (!this.sid) return;
    this._clearSubReturnTimer();
    this._subManual = false;
    this.setData({ showJumpBtn: false, snappedIdx: -1 });
    this._seekToOffset(MIN_DELAY_SEC, true);
  },

  togglePlay() {
    if (!this.sid) return;
    if (this.data.isPlaying) {
      this._isPaused = true;
      this._wantPlay = false;
      this._pauseStartedAtMs = Date.now();
      this._clearSubReturnTimer();
      if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }
      this.setData({ isPlaying: false });
      this._syncLiveLag();
    } else {
      this._resumeFromPause();
    }
  },

  toggleBlindMode() {
    const next = !this.data.blindMode;
    if (next) {
      this._clearSubReturnTimer();
      this._subManual = false;
      this._subDragging = false;
      this.setData({ blindMode: true, showJumpBtn: false, snappedIdx: -1, subDragging: false });
    } else {
      this.setData({ blindMode: false }, () => {
        this._syncSubtitles(this._getCurrentStreamSec());
      });
    }
  },

  openSettingsMenu() {
    this.setData({ sheetVisible: true, sheetMode: 'settings' });
  },

  selectPlaybackRate(e) {
    const rate = Number(e.currentTarget.dataset.rate);
    if (Number.isFinite(rate)) this._applyPlaybackRate(rate);
  },

  selectSleepOption(e) {
    const mins = Number(e.currentTarget.dataset.min);
    if (!Number.isFinite(mins) || mins <= 0) return;
    this.setData({ sleepSelectedMin: mins });
  },

  startSleepTimer() {
    const mins = Number(this.data.sleepSelectedMin) || 30;
    this._clearSleepTimer(false);
    this._sleepEndAt = Date.now() + mins * 60 * 1000;
    this.setData({
      sleepActive: true,
      sleepRemainText: this.formatDuration(mins * 60)
    });
    this._sleepTimer = setInterval(() => this._tickSleepTimer(), 1000);
  },

  confirmCancelSleepTimer() {
    wx.showModal({
      title: '取消定时关闭',
      content: '确定要取消当前的倒计时吗？',
      confirmText: '确定取消',
      confirmColor: '#FF9800',
      cancelText: '继续计时',
      success: (res) => {
        if (!res.confirm) return;
        this._clearSleepTimer(true);
        wx.showToast({ title: '已取消定时关闭', icon: 'none' });
      }
    });
  },

  _clearSleepTimer(updateUi = true) {
    clearInterval(this._sleepTimer);
    this._sleepTimer = null;
    this._sleepEndAt = 0;
    if (updateUi && (this.data.sleepActive || this.data.sleepRemainText)) {
      this.setData({ sleepActive: false, sleepRemainText: '' });
    }
  },

  _tickSleepTimer() {
    if (!this._sleepEndAt) return;
    const remainSec = Math.ceil((this._sleepEndAt - Date.now()) / 1000);
    if (remainSec <= 0) {
      this._clearSleepTimer(true);
      if (this.sid || this.data.activeStation) {
        this.handleStop();
        wx.showToast({ title: '定时已到，已停止播放', icon: 'none' });
      }
      return;
    }
    const text = this.formatDuration(remainSec);
    if (text !== this.data.sleepRemainText) this.setData({ sleepRemainText: text });
  },

  _applyPlaybackRate(rate) {
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1.0 || rate === this.data.playbackRate) return;

    const curSec = this._getCurrentStreamSec();
    this.setData({ playbackRate: rate });

    if (this.sid && this.data.isPlaying && !this._isPaused) {
      this._silentJump = true;
      this._jumpToStreamSec(curSec);
    } else if (this._playStreamOrigin !== null && this._audioCtx && this._baseCtxTime !== null) {
      this._playStreamOrigin = curSec;
      this._baseCtxTime = this._audioCtx.currentTime;
    }
  },

  handleStop() {
    this._clearSleepTimer(true);
    this._teardown(true);
    this._resetSubtitles();
    this.setData({ activeStation: '', loading: false, offsetSec: MIN_DELAY_SEC, rewindDisplaySec: 0, atCacheStart: false });
  },

  _teardown(notify = true) {
    this._token = (this._token || 0) + 1;
    this._gen = (this._gen || 0) + 1;
    this._wantPlay = false;
    this._isPaused = false;
    this._resumeAfterDict = false;
    this._syncOffsetOnNextSeg = false;
    this._clearSubReturnTimer();
    clearInterval(this._uiTimer);
    this._uiTimer = null;
    if (this._startReqTask) { try { this._startReqTask.abort(); } catch (_) { } this._startReqTask = null; }
    if (bgAudio.isActive()) bgAudio.stop();
    this._closeWs();
    this._destroyAudioCtx();

    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;
    this._playStreamOrigin = null;
    this._lastScheduledEndSec = null;
    this._silentJump = false;
    this._initialStreamSec = null;
    this._latestLiveStreamSec = 0;
    this._liveBaseSec = null;
    this._liveWallStartMs = 0;
    this._atLiveEdge = true;
    this._lagBaseSec = 0;
    this._pauseStartedAtMs = 0;
    this._tappedToken = null;
    if (Array.isArray(this._audioCache)) {
      for (let i = 0; i < this._audioCache.length; i++) this._audioCache[i].arrayBuffer = null;
    }
    this._audioCache = [];
    this._segments = [];
    if (this._subtitlePool && typeof this._subtitlePool.clear === 'function') this._subtitlePool.clear();
    this._subtitlePool = new Map();
    this._subtitleDisplaySec = 0;
    this._visibleCount = 0;
    this._lastVisTailKey = '';
    this._cachePlayIdx = null;
    this._cacheTrimSec = 0;
    this._recordStats(true);

    if (this._dictReqTask) { try { this._dictReqTask.abort(); } catch (_) { } this._dictReqTask = null; }
    this._dictReqSeq = (this._dictReqSeq || 0) + 1;
    const oldSid = this.sid;
    this.sid = this.segmentBaseUrl = this.streamBaseUrl = null;
    this.setData({
      isPlaying: false,
      isBuffering: false,
      elapsedText: '00:00',
      sheetVisible: false,
      sheetMode: '',
      dictVisible: false,
      subtitleList: [],
      selectedSubIdx: -1,
      selectedTokenIdx: -1,
      showJumpBtn: false,
      snappedIdx: -1
    });
    this._syncTabVisibility();
    return (notify && oldSid) ? this._stopSession(oldSid) : Promise.resolve();
  },

  async handlePlay(e) {
    const station = e.currentTarget.dataset.station;
    if (!station) return;
    try { wx.setStorageSync(LAST_STATION_KEY, station); } catch (_) { }

    const prevStop = this._teardown(true);
    const ctx = this._createFreshAudioCtx();
    const token = ++this._token;
    const gen = ++this._gen;

    const stItem = this.data.stations.find((s) => s.station === station);
    this._resetSubtitles();
    this._wantPlay = true;
    this._isPaused = false;
    this.setData({
      loading: true,
      isBuffering: true,
      isPlaying: false,
      activeStation: station,
      playingName: station,
      color: stItem ? stItem.color : this.data.color,
      elapsedText: '00:00',
      offsetSec: MIN_DELAY_SEC,
      rewindDisplaySec: 0,
      atCacheStart: false,
      instantPanelReset: false
    });

    try {
      await prevStop;
      if (this._token !== token) return;

      const info = await new Promise((resolve, reject) => {
        const task = wx.request({
          url: `${API_BASE}/live-stream/start`,
          data: { station: station.toLowerCase(), delaySec: MIN_DELAY_SEC },
          success: (r) => {
            if (this._startReqTask === task) this._startReqTask = null;
            if (r.statusCode === 200 && r.data && r.data.sid) resolve(r.data);
            else reject(new Error('start failed'));
          },
          fail: (err) => {
            if (this._startReqTask === task) this._startReqTask = null;
            reject(err);
          }
        });
        this._startReqTask = task;
      });
      if (this._token !== token) {
        this._stopSession(info.sid);
        return;
      }

      this.sid = info.sid;
      this.segmentBaseUrl = info.segmentBaseUrl;
      this.streamBaseUrl = info.streamBaseUrl || `${API_BASE}/live-stream/stream?station=${encodeURIComponent(station.toLowerCase())}&sid=${encodeURIComponent(info.sid)}`;
      this._subtitleDisplaySec = Number(info.playbackAnchorSec) || 0;
      this._updateLiveHead(Number(info.liveHeadSec));
      this._upsertSubtitles(info.subtitles);

      await this._connectWs(info.wsUrl, token);
      if (this._token !== token) return;
      const seg = await this._fetchSegment(gen, true);
      if (this._token !== token) return;

      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await ctx.resume();
      }

      const metaPatch = this._scheduleSegment(ctx, seg, true);
      this.setData({
        ...metaPatch,
        loading: false,
        isBuffering: false,
        isPlaying: true,
        elapsedText: '00:00',
        subtitleStatusText: '字幕加载中...'
      }, () => {
        if (this._token !== token) return;
        this._startUiTicker();
        this._syncSubtitles(this._getCurrentStreamSec());
      });
      this._pumpNextSegment(gen);
    } catch (err) {
      if (this._token !== token) return;
      console.error('[live] 启动失败', err);
      wx.showToast({ title: '连接电台服务失败', icon: 'none' });
      this._teardown(true);
      this.setData({ activeStation: '', loading: false });
    }
  },

  handleMovableViewChange(e) {
    const { y, source } = e.detail;
    if (source !== 'friction') return;
    const ts = e.timeStamp;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.timeStamp !== ts) return;
      let best = 0, minDiff = Infinity;
      this.data.stations.forEach((_, i) => {
        const diff = Math.abs(-i * 0.75 * this.windowHeight - y);
        if (diff < minDiff) { minDiff = diff; best = i; }
      });
      const st = this.data.stations[best];
      if (st.station !== this.data.playingName) {
        try { wx.setStorageSync(LAST_STATION_KEY, st.station); } catch (_) { }
      }
      this.setData({ moveY: -best * 0.75 * this.windowHeight, color: st.color, playingName: st.station });
    }, 38);
    this.timeStamp = ts;
  },

  _handoffToBackground() {
    if (!this.sid || !this.streamBaseUrl || !this._wantPlay || this._isPaused || !this.data.isPlaying) return;
    const curSec = this._getCurrentStreamSec();
    this._recordStats(true);
    this._gen = (this._gen || 0) + 1;
    this._clearAudioNodes();
    clearInterval(this._uiTimer);
    this._uiTimer = null;
    if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }

    const started = bgAudio.start({
      streamBaseUrl: this.streamBaseUrl,
      station: this.data.activeStation,
      sid: this.sid,
      startStreamSec: curSec
    });
    if (started) {
      this._closeWs();
    } else {
      this._isPaused = true;
      this._wantPlay = false;
      this._pauseStartedAtMs = Date.now();
      this.setData({ isPlaying: false });
    }
  },

  _resumeFromBackground() {
    if (!bgAudio.isActive()) return false;
    const bg = bgAudio.stop();
    if (bg.elapsedSec > 0.5 && this.data.activeStation) {
      activity.add('radio', bg.elapsedSec, this.data.activeStation);
    }
    if (!this.sid) return true;
    if (this._sleepEndAt && Date.now() >= this._sleepEndAt) {
      this._tickSleepTimer();
      return true;
    }
    if (bg.stoppedByUser) {
      this.handleStop();
      return true;
    }

    if (this._wsUrl) {
      this._connectWs(this._wsUrl, this._token);
    }

    const estSec = Math.max(this._subtitleDisplaySec || 0, bg.estimatedStreamSec || 0);
    this._subtitleDisplaySec = estSec;

    if (bg.pausedByUser) {
      this._isPaused = true;
      this._wantPlay = false;
      this._pauseStartedAtMs = Date.now();
      this._playStreamOrigin = estSec;
      this._baseCtxTime = null;
      this.setData({ isPlaying: false, isBuffering: false });
      this._syncLiveLag();
      this._syncSubtitles(estSec, true);
      return true;
    }

    this._silentJump = true;
    if (this._atLiveEdge && (this.data.playbackRate || 1.0) === 1.0) {
      this._seekToOffset(MIN_DELAY_SEC);
    } else {
      this._jumpToStreamSec(estSec);
    }
    this._syncSubtitles(estSec, true);
    return true;
  },

  onLoad() {
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.windowHeight = sys.windowHeight;
    this.windowWidth = sys.windowWidth || 375;
    try {
      const saved = wx.getStorageSync(LAST_STATION_KEY);
      const savedIdx = this.data.stations.findIndex((s) => s.station === saved);
      if (savedIdx > 0) {
        const st = this.data.stations[savedIdx];
        this.setData({
          moveY: -savedIdx * 0.75 * this.windowHeight,
          color: st.color,
          playingName: st.station
        });
      }
    } catch (_) { }
    this._token = this._gen = 0;
    this._sources = [];
    this._segments = [];
    this._subtitlePool = new Map();
    this._subtitleDisplaySec = 0;
    this._audioCache = [];
    this._cachePlayIdx = null;
    this._cacheTrimSec = 0;
    this._frameCursor = this._nextSched = 0;
    this._baseCtxTime = null;
    this._playStreamOrigin = null;
    this._lastScheduledEndSec = null;
    this._silentJump = false;
    this._initialStreamSec = null;
    this._latestLiveStreamSec = 0;
    this._liveBaseSec = null;
    this._liveWallStartMs = 0;
    this._atLiveEdge = true;
    this._lagBaseSec = 0;
    this._pauseStartedAtMs = 0;
    this._tappedToken = null;
    if (wx.setInnerAudioOption) wx.setInnerAudioOption({ obeyMuteSwitch: false });
  },

  onReady() {
    this.setData({ pageMounted: true });
  },

  onShow() {
    wx.hideHomeButton();
    const tab = this.getTabBar && this.getTabBar();
    if (tab) tab.setData({ selected: 0, hidden: this.data.isPlaying });
    if (this._sleepEndAt) this._tickSleepTimer();
    const resumedBg = this._resumeFromBackground();
    if (!resumedBg && this.sid) this._syncSubtitles(this._getCurrentStreamSec(), true);
  },

  onHide() {
    this._handoffToBackground();
    activity.persist();
    activity.flush().catch(() => {});
  },

  onUnload() {
    bgAudio.setHandlers({});
    clearTimeout(this.timer);
    this.timer = null;
    this._clearSleepTimer(false);
    this._teardown(true);
  }
});
