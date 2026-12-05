// pages/radios/radios.js
const app = getApp();

const API_BASE = 'http://127.0.0.1:3000';
const MIN_DELAY_SEC = 3;
const SEGMENT_SEC = 2;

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
    activeWordIndex: -1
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

  _ensureAudioCtx() {
    if (typeof wx.createWebAudioContext !== 'function') return null;
    if (!this._audioCtx || this._audioCtx.state === 'closed') this._audioCtx = wx.createWebAudioContext();
    if (this._audioCtx.state === 'suspended') try { this._audioCtx.resume(); } catch (_) { }
    return this._audioCtx;
  },

  _clearAudioNodes() {
    clearTimeout(this._pumpTimer);
    this._pumpTimer = null;
    if (this._reqTask) { try { this._reqTask.abort(); } catch (_) { } this._reqTask = null; }
    this._fetching = false;
    (this._sources || []).forEach((s) => { try { s.onended = null; s.stop(); s.disconnect(); } catch (_) { } });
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

  _pumpNextSegment(gen) {
    if (gen !== this._gen || !this._wantPlay || this._isPaused || !this.segmentBaseUrl || this._fetching) return;
    const ctx = this._ensureAudioCtx();
    if (!ctx) return;

    if (this._nextSched > 0 && (this._nextSched - ctx.currentTime) > 2.2) {
      this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 350);
      return;
    }

    this._fetching = true;
    const isInitial = this._frameCursor === 0;
    const url = isInitial
      ? `${this.segmentBaseUrl}&offsetSec=${this.data.offsetSec}&durationSec=${SEGMENT_SEC}&ts=${Date.now()}`
      : `${this.segmentBaseUrl}&afterFrameId=${this._frameCursor}&durationSec=${SEGMENT_SEC}`;

    this._reqTask = wx.request({
      url,
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: 20000,
      success: (res) => {
        this._reqTask = null;
        if (gen !== this._gen) { this._fetching = false; return; }
        if (res.statusCode !== 200 || !res.data || res.data.byteLength < 64) {
          this._fetching = false;
          this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 800);
          return;
        }

        const lastFrameId = Number(getHeader(res.header, 'x-segment-last-frame-id') || 0);
        const segStartSec = Number(getHeader(res.header, 'x-segment-start-sec') || 0);
        const actualOffset = Number(getHeader(res.header, 'x-live-offset-sec') || this.data.offsetSec || MIN_DELAY_SEC);
        const discontinuous = getHeader(res.header, 'x-segment-discontinuous') === '1';
        const atCacheStart = getHeader(res.header, 'x-cache-at-start') === '1';

        let done = false;
        const onDecoded = (buf) => {
          if (done) return;
          done = true;
          this._fetching = false;
          if (gen !== this._gen || !this._wantPlay || !buf || buf.duration <= 0) return;

          if (ctx.state === 'suspended' && !this._isPaused) try { ctx.resume(); } catch (_) { }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);

          const now = ctx.currentTime;
          let startAt = this._nextSched;
          if (startAt === 0 || startAt < now + 0.02) {
            startAt = now + 0.04;
            if (this._baseCtxTime === null || isInitial || discontinuous) {
              this._baseCtxTime = startAt;
              this._reprojectSubtitles(segStartSec);
            }
          }

          src.start(startAt);
          this._nextSched = startAt + buf.duration;
          if (lastFrameId > 0) this._frameCursor = lastFrameId;
          this._sources.push(src);
          src.onended = () => {
            const idx = this._sources.indexOf(src);
            if (idx !== -1) this._sources.splice(idx, 1);
            try { src.disconnect(); } catch (_) { }
          };

          const patch = {};
          if (isInitial || discontinuous) {
            const clampedOffset = Math.max(MIN_DELAY_SEC, Math.round(actualOffset));
            patch.offsetSec = clampedOffset;
            patch.rewindDisplaySec = Math.max(0, clampedOffset - MIN_DELAY_SEC);
            patch.atCacheStart = atCacheStart;
          } else if (this.data.atCacheStart !== atCacheStart) {
            patch.atCacheStart = atCacheStart;
          }
          if (!this._isPaused && (!this.data.isPlaying || this.data.isBuffering || this.data.loading)) {
            patch.isPlaying = true;
            patch.isBuffering = false;
            patch.loading = false;
            this._startUiTicker();
          }
          if (Object.keys(patch).length) this.setData(patch);
          this._syncSubtitles(this._getPlaySec());
          this._pumpNextSegment(gen);
        };

        const onErr = (err) => {
          if (done) return;
          done = true;
          console.error('[live] decodeAudioData 失败', err);
          this._fetching = false;
          if (lastFrameId > 0) this._frameCursor = lastFrameId;
          this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 400);
        };

        try {
          const ret = ctx.decodeAudioData(res.data, onDecoded, onErr);
          if (ret && typeof ret.then === 'function') ret.then(onDecoded, onErr);
        } catch (err) { onErr(err); }
      },
      fail: () => {
        this._reqTask = null;
        this._fetching = false;
        if (gen === this._gen) this._pumpTimer = setTimeout(() => this._pumpNextSegment(gen), 800);
      }
    });
  },

  // 字幕时间轴与词级高亮
  _resetSubtitles() {
    this._segments = [];
    this._segMap = {};
    this._lastSeq = 0;
    this._anchorSec = 0;
    this._rSegId = null;
    this._rWordIdx = -999;
    this._rPrev = '';
    this.setData({
      subtitleState: 'loading',
      subtitleStatusText: '字幕加载中...',
      prevSubtitleText: '',
      currentSubtitleText: '',
      currentWords: [],
      activeWordIndex: -1
    });
  },

  _reprojectSubtitles(anchorSec) {
    this._anchorSec = Number(anchorSec || 0);
    for (const seg of this._segments) {
      if (typeof seg.streamStart !== 'number') continue;
      seg.start = round3(seg.streamStart - this._anchorSec);
      seg.end = round3(seg.streamEnd - this._anchorSec);
      if (Array.isArray(seg.words)) {
        seg.words = seg.words.map((w) => ({
          ...w,
          start: round3(w.streamStart - this._anchorSec),
          end: round3(w.streamEnd - this._anchorSec)
        }));
      }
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
    if (segChg) { patch.subtitleState = 'ready'; patch.currentSubtitleText = cur.text; patch.currentWords = words; this._rSegId = cur.id; }
    if (segChg || this._rPrev !== prevText) { patch.prevSubtitleText = prevText; this._rPrev = prevText; }
    this._rWordIdx = wIdx;
    this.setData(patch);
  },

  _connectWs(wsUrl, token) {
    this._closeWs();
    const sock = wx.connectSocket({ url: wsUrl });
    this._ws = sock;
    sock.onOpen(() => {
      if (this._token !== token) { try { sock.close({}); } catch (_) { } }
    });
    sock.onMessage((res) => {
      if (this._token !== token) return;
      try {
        const msg = JSON.parse(res.data);
        if (msg.type === 'ping') sock.send({ data: JSON.stringify({ type: 'pong', ts: Date.now() }) });
        else if (msg.type === 'anchor') this._reprojectSubtitles(msg.playbackAnchorSec);
        else if (msg.type === 'subtitle' && msg.segment) this._upsertSubtitles([msg.segment]);
      } catch (_) { }
    });
  },

  _closeWs() {
    if (this._ws) { try { this._ws.close({ code: 1000 }); } catch (_) { } this._ws = null; }
  },

  _seekToOffset(targetOffsetSec, instantReset = false) {
    if (!this.segmentBaseUrl || !this.sid) return;
    const clamped = Math.max(MIN_DELAY_SEC, Math.min(300, Math.round(targetOffsetSec)));
    const rewindDisplaySec = Math.max(0, clamped - MIN_DELAY_SEC);

    this._ensureAudioCtx();
    this._clearAudioNodes();
    this._gen = (this._gen || 0) + 1;
    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;
    this._isPaused = false;
    this._wantPlay = true;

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
    clearInterval(this._uiTimer);
    this._closeWs();
    this._clearAudioNodes();
    if (this._audioCtx) try { this._audioCtx.suspend(); } catch (_) { }

    this._frameCursor = 0;
    this._nextSched = 0;
    this._baseCtxTime = null;
    this._recordStats(0, true);

    const oldSid = this.sid;
    this.sid = this.segmentBaseUrl = null;
    if (notify && oldSid) {
      wx.request({ url: `${API_BASE}/live-stream/stop`, method: 'POST', data: { sid: oldSid } });
    }
    this.setData({ isPlaying: false, isBuffering: false, elapsedText: '00:00' });
  },

  async handlePlay(e) {
    const station = e.currentTarget.dataset.station;
    if (!station || this.data.loading) return;

    this._teardown(true);
    this._ensureAudioCtx();
    const token = ++this._token;
    const gen = ++this._gen;

    this._resetSubtitles();
    this._wantPlay = true;
    this._isPaused = false;
    this.setData({
      loading: true,
      isBuffering: true,
      activeStation: station,
      playingName: station,
      offsetSec: MIN_DELAY_SEC,
      rewindDisplaySec: 0,
      atCacheStart: false,
      instantPanelReset: false
    });

    try {
      const info = await new Promise((resolve, reject) => {
        wx.request({
          url: `${API_BASE}/live-stream/start`,
          data: { station: station.toLowerCase(), delaySec: MIN_DELAY_SEC },
          success: (r) => (r.statusCode === 200 && r.data && r.data.sid ? resolve(r.data) : reject(new Error('start failed'))),
          fail: reject
        });
      });
      if (this._token !== token) return;

      this.sid = info.sid;
      this.segmentBaseUrl = info.segmentBaseUrl;
      this.setData({ loading: false });

      this._pumpNextSegment(gen);
      this._connectWs(info.wsUrl, token);
    } catch (err) {
      console.error('[live] 启动失败', err);
      if (this._token !== token) return;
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
    if (wx.setInnerAudioOption) wx.setInnerAudioOption({ obeyMuteSwitch: false });
  },

  onShow() { wx.hideHomeButton(); },

  onUnload() {
    clearTimeout(this.timer);
    this._teardown(true);
    if (this._audioCtx) { try { this._audioCtx.close(); } catch (_) { } this._audioCtx = null; }
  }
});
