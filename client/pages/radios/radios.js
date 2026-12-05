// pages/radios/radios.js
const app = getApp();

const API_BASE = 'http://127.0.0.1:3000';
const MIN_DELAY_SEC = 3;
const SEGMENT_SEC = 2;

const LEXICAL_ELISIONS = new Set([
  "aujourd'hui", "d'accord", "d'abord", "d'ailleurs",
  "quelqu'un", "quelqu'une", "presqu'île", "entr'aide"
]);

const cleanSurface = (text) => String(text || '')
  .trim()
  .replace(/^[.,!?;:«»()"""'']+|[.,!?;:«»()"""'']+$/g, '');

const buildLookupTerm = (surface, isPhrase) => {
  const normalized = surface.replace(/[’‘]/g, "'");
  if (isPhrase) return normalized;
  const lower = normalized.toLowerCase();
  if (LEXICAL_ELISIONS.has(lower)) return normalized;
  return normalized.replace(/^(?:l|d|s|n|c|j|m|t|qu)'/i, '');
};

const round3 = (n) => Math.round(n * 1000) / 1000;
const getHeader = (headers, key) => {
  if (!headers) return undefined;
  const k = Object.keys(headers).find((x) => x.toLowerCase() === key.toLowerCase());
  return k ? headers[k] : undefined;
};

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
    elapsedText: '00:00',

    subtitleState: 'loading',
    subtitleStatusText: '字幕加载中...',
    prevSubtitleText: '',
    currentSubtitleText: '',
    currentWords: [],
    currentTokens: [],
    activeWordIndex: -1,
    selectedTokenIdx: -1,

    dictVisible: false,
    dictWord: '',
    dictLookup: '',
    dictIsPhrase: false,
    dictContext: ''
  },

  formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
  },

  _recordStats(sec, flush = false) {
    const user = app.globalData.userInfo;
    if (!user || !user.openid) return;
    if (flush) {
      if (!Object.keys(app.globalData.listening_statistics || {}).length) return;
      wx.request({
        url: `${API_BASE}/poadcast/saveDailyListening`,
        method: 'POST',
        data: { wechat_openid: user.openid, listening_statistics: app.globalData.listening_statistics, category: 'radio' },
        complete() { app.globalData.listening_statistics = {}; app.globalData.last_listening_statistics_sec = undefined; }
      });
      return;
    }
    const day = new Date().toISOString().slice(0, 10);
    const last = app.globalData.last_listening_statistics_sec;
    if (last !== undefined && Math.abs(sec - last) < 5) {
      app.globalData.listening_statistics[day] = (app.globalData.listening_statistics[day] || 0) + Math.abs(sec - last);
    }
    app.globalData.last_listening_statistics_sec = sec;
  },

  _destroyAudioCtx() {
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

  _getPlaySec() {
    return (this._audioCtx && this._baseCtxTime !== null) ? Math.max(0, this._audioCtx.currentTime - this._baseCtxTime) : 0;
  },

  _startUiTicker() {
    clearInterval(this._uiTimer);
    this._uiTimer = setInterval(() => {
      if (!this.data.isPlaying || this._isPaused) return;
      const t = this._getPlaySec();
      const elapsedText = this.formatDuration(t);
      if (elapsedText !== this.data.elapsedText) this.setData({ elapsedText });
      this._recordStats(t);
      this._syncSubtitles(t);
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
          if (respStation && this._expectedStation && respStation.toUpperCase() !== this._expectedStation.toUpperCase()) {
            this._fetching = false;
            return reject(new Error('station mismatch'));
          }

          const lastFrameId = Number(getHeader(res.header, 'x-segment-last-frame-id') || 0);
          const startSec = Number(getHeader(res.header, 'x-segment-start-sec') || 0);
          const actualOffset = Number(getHeader(res.header, 'x-live-offset-sec') || this.data.offsetSec || MIN_DELAY_SEC);
          const discontinuous = getHeader(res.header, 'x-segment-discontinuous') === '1';
          const atCacheStart = getHeader(res.header, 'x-cache-at-start') === '1';

          let settled = false;
          const onDecoded = (buf) => {
            if (settled) return;
            settled = true;
            this._fetching = false;
            if (gen !== this._gen || !this._wantPlay) return reject(new Error('stale'));
            if (!buf || buf.duration <= 0) return reject(new Error('empty buffer'));
            resolve({ buffer: buf, lastFrameId, startSec, actualOffset, discontinuous, atCacheStart });
          };
          const onErr = (err) => {
            if (settled) return;
            settled = true;
            this._fetching = false;
            if (lastFrameId > 0 && gen === this._gen) this._frameCursor = lastFrameId;
            reject(err || new Error('decode failed'));
          };

          try {
            const ret = ctx.decodeAudioData(res.data, onDecoded, onErr);
            if (ret && typeof ret.then === 'function') ret.then(onDecoded, onErr);
          } catch (err) { onErr(err); }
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

  _scheduleSegment(ctx, seg, isInitial) {
    if (ctx.state === 'suspended' && !this._isPaused && typeof ctx.resume === 'function') {
      try { ctx.resume(); } catch (_) { }
    }
    const src = ctx.createBufferSource();
    src.buffer = seg.buffer;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    let startAt = this._nextSched;
    if (isInitial || startAt === 0 || startAt < now + 0.02) {
      startAt = now + 0.04;
      if (this._baseCtxTime === null || isInitial || seg.discontinuous) {
        this._baseCtxTime = startAt;
        this._reprojectSubtitles(seg.startSec);
      }
    }

    src.start(startAt);
    this._nextSched = startAt + seg.buffer.duration;
    if (seg.lastFrameId > 0) this._frameCursor = seg.lastFrameId;
    this._sources.push(src);
    src.onended = () => {
      const idx = this._sources.indexOf(src);
      if (idx !== -1) this._sources.splice(idx, 1);
      try { src.disconnect(); } catch (_) { }
    };

    const patch = {};
    if (isInitial || seg.discontinuous || this._syncOffsetOnNextSeg) {
      this._syncOffsetOnNextSeg = false;
      const clampedOffset = Math.max(MIN_DELAY_SEC, Math.round(seg.actualOffset));
      patch.offsetSec = clampedOffset;
      patch.rewindDisplaySec = Math.max(0, clampedOffset - MIN_DELAY_SEC);
      patch.atCacheStart = seg.atCacheStart;
    } else if (this.data.atCacheStart !== seg.atCacheStart) {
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

    const isInitial = this._frameCursor === 0;
    this._fetchSegment(gen, isInitial).then((seg) => {
      if (gen !== this._gen || !this._wantPlay || this._isPaused || this._audioCtx !== ctx) return;
      const patch = this._scheduleSegment(ctx, seg, isInitial);
      if (!this.data.isPlaying || this.data.isBuffering || this.data.loading) {
        patch.isPlaying = true;
        patch.isBuffering = false;
        patch.loading = false;
        this._startUiTicker();
      }
      if (Object.keys(patch).length) this.setData(patch);
      this._syncSubtitles(this._getPlaySec());
      this._pumpNextSegment(gen);
    }).catch((err) => {
      if (gen !== this._gen || !this._wantPlay || this._isPaused) return;
      if (err && err.message !== 'stale') console.error('[live] 分段拉取/解码重试', err);
      this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 700);
    });
  },

  _resetSubtitles(statusText = '字幕加载中...') {
    this._segments = [];
    this._segMap = {};
    this._lastSeq = 0;
    this._anchorSec = 0;
    this._rSegId = null;
    this._rWordIdx = -999;
    this._rPrev = '';
    this.setData({
      subtitleState: 'loading',
      subtitleStatusText: statusText,
      prevSubtitleText: '',
      currentSubtitleText: '',
      currentWords: [],
      currentTokens: [],
      activeWordIndex: -1,
      selectedTokenIdx: -1
    });
  },

  _reprojectSubtitles(anchorSec) {
    this._anchorSec = Number(anchorSec || 0);
    const shiftWord = (w) => ({
      ...w,
      start: round3(w.streamStart - this._anchorSec),
      end: round3(w.streamEnd - this._anchorSec)
    });
    for (const seg of this._segments) {
      if (typeof seg.streamStart !== 'number') continue;
      seg.start = round3(seg.streamStart - this._anchorSec);
      seg.end = round3(seg.streamEnd - this._anchorSec);
      if (Array.isArray(seg.words)) seg.words = seg.words.map(shiftWord);
      if (Array.isArray(seg.tokens)) seg.tokens = seg.tokens.map((g) => g.map(shiftWord));
    }
    this._segments.sort((a, b) => a.start - b.start);
    this._syncSubtitles(this._getPlaySec());
  },

  _upsertSubtitles(list) {
    if (!Array.isArray(list) || !list.length) return;
    for (const seg of list) {
      if (!seg || typeof seg.seq !== 'number') continue;
      if (seg.seq > this._lastSeq) this._lastSeq = seg.seq;
      if (this._segMap[seg.seq]) Object.assign(this._segMap[seg.seq], seg);
      else { this._segMap[seg.seq] = seg; this._segments.push(seg); }
    }
    this._segments.sort((a, b) => a.start - b.start);
    if (this._segments.length > 150) {
      this._segments.splice(0, this._segments.length - 150).forEach((s) => delete this._segMap[s.seq]);
    }
    this._syncSubtitles(this._getPlaySec());
  },

  _syncSubtitles(t) {
    const segs = this._segments;
    if (!segs.length) return;

    let idx = segs.findIndex((s) => t >= s.start && t <= s.end);
    if (idx === -1) {
      const nextIdx = segs.findIndex((s) => s.start > t);
      if (nextIdx === 0) {
        if (segs[0].start - t > 1.2) return;
        idx = 0;
      } else {
        idx = nextIdx === -1 ? segs.length - 1 : nextIdx - 1;
      }
    }

    const cur = segs[idx];
    const prevText = idx > 0 ? segs[idx - 1].text : '';
    const words = cur.words || [];
    let wIdx = -1;
    if (words.length) {
      if (t > words[words.length - 1].end) wIdx = words.length;
      else if (t >= words[0].start) {
        wIdx = words.findIndex((w) => t >= w.start && t <= w.end);
        if (wIdx === -1) {
          const nw = words.findIndex((w) => w.start > t);
          wIdx = nw === -1 ? words.length - 1 : Math.max(0, nw - 1);
        }
      }
    }

    const segChg = this._rSegId !== cur.id || this.data.subtitleState !== 'ready';
    if (!segChg && this._rWordIdx === wIdx && this._rPrev === prevText) return;

    const patch = { activeWordIndex: wIdx };
    if (segChg) {
      const tokens = (Array.isArray(cur.tokens) && cur.tokens.length)
        ? cur.tokens
        : words.map((w, i) => [{ ...w, wIdx: i }]);
      patch.subtitleState = 'ready';
      patch.currentSubtitleText = cur.text;
      patch.currentWords = words;
      patch.currentTokens = tokens;
      patch.selectedTokenIdx = -1;
      this._rSegId = cur.id;
    }
    if (segChg || this._rPrev !== prevText) { patch.prevSubtitleText = prevText; this._rPrev = prevText; }
    this._rWordIdx = wIdx;
    this.setData(patch);
  },

  handleTokenTap(e) {
    const gIdx = Number(e.currentTarget.dataset.gidx);
    const group = (this.data.currentTokens || [])[gIdx];
    if (!Array.isArray(group) || !group.length) return;

    const surface = cleanSurface(group.map((w) => w.word).join(' '));
    if (!surface) return;
    const isPhrase = group.length > 1;
    const lookup = buildLookupTerm(surface, isPhrase);

    if (!this.data.dictVisible) {
      this._resumeAfterDict = Boolean(this.data.isPlaying);
    }
    if (this.data.isPlaying) {
      this._isPaused = true;
      this._wantPlay = false;
      clearInterval(this._uiTimer);
      if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }
    }

    this.setData({
      isPlaying: false,
      dictVisible: true,
      selectedTokenIdx: gIdx,
      dictWord: surface,
      dictLookup: lookup,
      dictIsPhrase: isPhrase,
      dictContext: this.data.currentSubtitleText || ''
    });
  },

  handleCloseDict() {
    if (this.data.dictVisible) this.setData({ dictVisible: false });
  },

  handleDictAfterLeave() {
    const shouldResume = this._resumeAfterDict && Boolean(this.sid);
    this._resumeAfterDict = false;
    this.setData({ dictVisible: false, selectedTokenIdx: -1 });
    if (shouldResume) {
      this._isPaused = false;
      this._wantPlay = true;
      this._syncOffsetOnNextSeg = true;
      this._ensureAudioCtx();
      this.setData({ isPlaying: this._sources.length > 0, isBuffering: this._sources.length === 0 });
      if (this._sources.length > 0) this._startUiTicker();
      this._pumpNextSegment(this._gen);
    }
  },

  _connectWs(wsUrl, token) {
    this._closeWs();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
      const timer = setTimeout(finish, 2500);

      const sock = wx.connectSocket({ url: wsUrl });
      this._ws = sock;
      sock.onOpen(() => {
        if (this._token !== token) { try { sock.close({ code: 1000 }); } catch (_) { } }
        finish();
      });
      sock.onError(finish);
      sock.onClose(finish);
      sock.onMessage((res) => {
        if (this._token !== token) return;
        try {
          const msg = JSON.parse(res.data);
          if (msg.type === 'ping') sock.send({ data: JSON.stringify({ type: 'pong', ts: Date.now() }) });
          else if (msg.type === 'anchor') this._reprojectSubtitles(msg.playbackAnchorSec);
          else if (msg.type === 'subtitle' && msg.segment) this._upsertSubtitles([msg.segment]);
        } catch (_) { }
      });
    });
  },

  _closeWs() {
    if (this._ws) { try { this._ws.close({ code: 1000 }); } catch (_) { } this._ws = null; }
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
    const clamped = Math.max(MIN_DELAY_SEC, Math.min(300, Math.round(targetOffsetSec)));
    const rewindDisplaySec = Math.max(0, clamped - MIN_DELAY_SEC);

    this._isPaused = false;
    this._wantPlay = true;
    this._ensureAudioCtx();
    this._clearAudioNodes();
    this._gen = (this._gen || 0) + 1;
    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;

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
    this._seekToOffset((this.data.offsetSec || MIN_DELAY_SEC) + 5);
  },

  handleAvant5() {
    if (!this.sid || this.data.rewindDisplaySec <= 0) return;
    this._seekToOffset(Math.max(MIN_DELAY_SEC, (this.data.offsetSec || MIN_DELAY_SEC) - 5));
  },

  retour() {
    if (!this.sid) return;
    this._seekToOffset(MIN_DELAY_SEC, true);
  },

  togglePlay() {
    if (!this.sid) return;
    if (this.data.isPlaying) {
      this._isPaused = true;
      this._wantPlay = false;
      clearInterval(this._uiTimer);
      if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }
      this.setData({ isPlaying: false });
    } else {
      this._isPaused = false;
      this._wantPlay = true;
      this._syncOffsetOnNextSeg = true;
      this._ensureAudioCtx();
      this.setData({ isPlaying: this._sources.length > 0, isBuffering: this._sources.length === 0 });
      if (this._sources.length > 0) this._startUiTicker();
      this._pumpNextSegment(this._gen);
    }
  },

  handleStop() {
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
    clearInterval(this._uiTimer);
    this._closeWs();
    this._destroyAudioCtx();

    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;
    this._expectedStation = '';
    this._recordStats(0, true);

    const oldSid = this.sid;
    this.sid = this.segmentBaseUrl = null;
    this.setData({ isPlaying: false, isBuffering: false, elapsedText: '00:00', dictVisible: false, selectedTokenIdx: -1 });
    return (notify && oldSid) ? this._stopSession(oldSid) : Promise.resolve();
  },

  async handlePlay(e) {
    const station = e.currentTarget.dataset.station;
    if (!station || (this.data.loading && this.data.activeStation === station)) return;

    const prevStop = this._teardown(true);
    const ctx = this._createFreshAudioCtx();
    const token = ++this._token;
    const gen = ++this._gen;

    const stItem = this.data.stations.find((s) => s.station === station);
    this._resetSubtitles('正在连接频道...');
    this._wantPlay = true;
    this._isPaused = false;
    this._expectedStation = station;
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
        wx.request({
          url: `${API_BASE}/live-stream/start`,
          data: { station: station.toLowerCase(), delaySec: MIN_DELAY_SEC },
          success: (r) => (r.statusCode === 200 && r.data && r.data.sid ? resolve(r.data) : reject(new Error('start failed'))),
          fail: reject
        });
      });
      if (this._token !== token) {
        this._stopSession(info.sid);
        return;
      }

      this.sid = info.sid;
      this.segmentBaseUrl = info.segmentBaseUrl;
      this._expectedStation = info.station || station;

      const wsReady = this._connectWs(info.wsUrl, token);
      const firstSeg = this._fetchSegment(gen, true);
      const [seg] = await Promise.all([firstSeg, wsReady]);
      if (this._token !== token || this._gen !== gen || !this._wantPlay || this._audioCtx !== ctx) return;

      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try { await ctx.resume(); } catch (_) { }
      }
      if (this._token !== token || this._gen !== gen || !this._wantPlay) return;

      const metaPatch = this._scheduleSegment(ctx, seg, true);
      this.setData({
        ...metaPatch,
        loading: false,
        isBuffering: false,
        isPlaying: true,
        elapsedText: '00:00',
        subtitleStatusText: '字幕加载中...'
      });
      this._startUiTicker();
      this._syncSubtitles(this._getPlaySec());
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
      this.setData({ moveY: -best * 0.75 * this.windowHeight, color: st.color, playingName: st.station });
    }, 38);
    this.timeStamp = ts;
  },

  onLoad() {
    this.windowHeight = wx.getSystemInfoSync().windowHeight;
    this._token = this._gen = 0;
    this._sources = [];
    this._segments = [];
    this._segMap = {};
    this._frameCursor = this._nextSched = 0;
    this._baseCtxTime = null;
    this._expectedStation = '';
    if (wx.setInnerAudioOption) wx.setInnerAudioOption({ obeyMuteSwitch: false });
  },

  onReady() {
    this.setData({ pageMounted: true });
  },

  onShow() { wx.hideHomeButton(); },

  onUnload() {
    clearTimeout(this.timer);
    this._teardown(true);
  }
});
