const http = require('http');
const https = require('https');
const { randomUUID } = require('crypto');
const { resolveStation, STATIONS } = require('./stations');
const { Mp3FrameExtractor } = require('./mp3FrameSync');
const { createSubtitleProvider, projectSegmentToPlayback } = require('./subtitleEngine');
const asrManager = require('../asr/asrManager');

const MIN_DELAY_SEC = 3;
const RING_BUFFER_MS = 300 * 1000;
const SUBTITLE_KEEP_SEC = 360;
const WS_CLOSED_GRACE_MS = 30000;
const SESSION_IDLE_TTL_MS = 6000;
const round3 = (n) => Math.round(n * 1000) / 1000;

class StationChannel {
    constructor(stationConfig) {
        this.stationConfig = stationConfig;
        this.running = false;
        this.upstreamConnected = false;
        this.upstreamReq = null;
        this.upstreamRes = null;
        this.reconnectTimer = null;
        this._burstSettled = false;
        this._burstTimer = null;

        this.extractor = new Mp3FrameExtractor();
        this.frames = [];
        this.nextFrameId = 1;
        this.audioCursorMs = 0;
        this.waiters = new Set();

        this.segments = [];
        this.revision = 0;
        this.sessions = new Set();
        this.subtitleProvider = createSubtitleProvider(stationConfig, (seg) => this._onSubtitle(seg));
    }

    getBufferedMs() {
        if (!this.frames.length) return 0;
        const last = this.frames[this.frames.length - 1];
        return (last.streamTimeMs + last.durationMs) - this.frames[0].streamTimeMs;
    }

    attachSession(session) {
        this.sessions.add(session);
        console.log(`[LiveStreamHub] [${this.stationConfig.station}] 连接 +1 (active=${this.sessions.size})`);
        if (!this.running) this.start();
        this.onWsChanged();
    }

    detachSession(session) {
        if (!this.sessions.delete(session)) return;
        console.log(`[LiveStreamHub] [${this.stationConfig.station}] 连接 -1 (active=${this.sessions.size})`);
        this.onWsChanged();
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.audioCursorMs = 0;
        this._burstSettled = false;
        clearTimeout(this._burstTimer);
        this._burstTimer = null;
        this.extractor.reset();
        this._connectUpstream(this.stationConfig.liveStream);
    }

    onWsChanged() {
        const listeners = Array.from(this.sessions).some((session) => session.ws && session.ws.readyState === 1);
        if (!listeners) {
            this.subtitleStartVersion = (this.subtitleStartVersion || 0) + 1;
            this.subtitleStarting = false;
            this.transcriptionStartMs = null;
            this.subtitleRetryAt = 0;
            if (this.subtitleProvider.running) this.subtitleProvider.stop();
            this.segments = [];
            return;
        }
        if (this.running && this._burstSettled && !this.subtitleProvider.running && !this.subtitleStarting && Date.now() >= (this.subtitleRetryAt || 0)) {
            this.subtitleStarting = true;
            const version = this.subtitleStartVersion = (this.subtitleStartVersion || 0) + 1;
            if (this.transcriptionStartMs == null) this.transcriptionStartMs = this.audioCursorMs;
            asrManager.ensureStarted().then(() => {
                if (!this.running || version !== this.subtitleStartVersion || this.subtitleProvider.running) return;
                const seedTargetMs = this.transcriptionStartMs;
                const seedFrames = this.frames.filter((f) => f.streamTimeMs >= seedTargetMs);
                const seedOriginMs = seedFrames.length ? seedFrames[0].streamTimeMs : this.audioCursorMs;
                this.subtitleProvider.start(seedOriginMs);
                if (seedFrames.length) {
                    this.subtitleProvider.onAudioChunk(Buffer.concat(seedFrames.map((f) => f.buffer)), this.audioCursorMs);
                }
                this.transcriptionStartMs = null;
            }).catch(() => { if (version === this.subtitleStartVersion) this.subtitleRetryAt = Date.now() + 15000; })
                .finally(() => { if (version === this.subtitleStartVersion) this.subtitleStarting = false; });
        }
    }

    _connectUpstream(streamUrl) {
        if (!this.running) return;
        const client = streamUrl.startsWith('https:') ? https : http;
        const opts = { headers: { 'Icy-MetaData': '0', 'User-Agent': 'EcouteRJ/2.2' } };

        const req = client.get(streamUrl, opts, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return this._connectUpstream(new URL(res.headers.location, streamUrl).toString());
            }
            if (res.statusCode !== 200) {
                res.resume();
                return this._scheduleReconnect(3000);
            }

            this.upstreamConnected = true;
            this.upstreamRes = res;
            this.extractor.reset();

            res.on('data', (chunk) => {
                if (!this.running || !chunk.length) return;
                const extracted = this.extractor.push(chunk);
                for (const f of extracted) {
                    this.frames.push({ id: this.nextFrameId++, streamTimeMs: this.audioCursorMs, durationMs: f.durationMs, buffer: f.buffer });
                    this.audioCursorMs += f.durationMs;
                }
                const cutoff = this.audioCursorMs - RING_BUFFER_MS;
                while (this.frames.length && this.frames[0].streamTimeMs < cutoff) this.frames.shift();

                if (extracted.length) {
                    if (!this._burstSettled) {
                        if (!this._burstTimer) {
                            this._burstTimer = setTimeout(() => {
                                this._burstTimer = null;
                                if (!this.running) return;
                                const keepFromMs = Math.max(0, this.audioCursorMs - MIN_DELAY_SEC * 1000);
                                let cursor = 0;
                                this.frames = this.frames
                                    .filter((f) => f.streamTimeMs >= keepFromMs)
                                    .map((f) => {
                                        const rebased = { ...f, streamTimeMs: cursor };
                                        cursor += f.durationMs;
                                        return rebased;
                                    });
                                this.audioCursorMs = cursor;
                                for (const s of this.sessions) {
                                    if (s.joinedAtStreamMs === null) s.joinedAtStreamMs = 0;
                                }
                                this._burstSettled = true;
                                this.onWsChanged();
                                this._wakeWaiters();
                            }, 450);
                        }
                    } else {
                        const aligned = Buffer.concat(extracted.map((f) => f.buffer));
                        try {
                            if (!this.subtitleProvider.running) this.onWsChanged();
                            else this.subtitleProvider.onAudioChunk(aligned, this.audioCursorMs);
                        } catch (err) {
                            console.error(`[LiveStreamHub] [${this.stationConfig.station}] subtitle chunk error:`, err && err.message);
                        }
                        this._wakeWaiters();
                    }
                }
            });

            res.on('end', () => { this.upstreamConnected = false; this._scheduleReconnect(2000); });
            res.on('error', () => { this.upstreamConnected = false; this._scheduleReconnect(3000); });
        });

        req.on('error', () => { this.upstreamConnected = false; this._scheduleReconnect(3000); });
        this.upstreamReq = req;
    }

    _scheduleReconnect(ms) {
        if (!this.running || this.reconnectTimer) return;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this._connectUpstream(this.stationConfig.liveStream);
        }, ms);
    }

    _trySlice({ afterFrameId = 0, offsetMs = MIN_DELAY_SEC * 1000, durationMs = 2000, minStreamMs = 0 }) {
        if (!this._burstSettled) return null;
        const bufferedMs = this.getBufferedMs();
        const minDelayMs = MIN_DELAY_SEC * 1000;
        if (!this.frames.length || bufferedMs < minDelayMs) return null;

        const earliestMs = Math.max(this.frames[0].streamTimeMs, minStreamMs || 0);
        const sessionBufferedMs = Math.max(0, this.audioCursorMs - earliestMs);
        let startIdx = -1;
        let discontinuous = false;
        let hitCacheStart = false;

        if (afterFrameId > 0) {
            startIdx = this.frames.findIndex((f) => f.id > afterFrameId && f.streamTimeMs >= earliestMs);
            if (startIdx === -1) return null;
            if (this.frames[startIdx].id > afterFrameId + 1) discontinuous = true;
        } else {
            const maxOffsetMs = Math.max(minDelayMs, sessionBufferedMs);
            if (offsetMs >= maxOffsetMs) hitCacheStart = true;
            const effectiveOffsetMs = Math.max(minDelayMs, Math.min(offsetMs, maxOffsetMs));
            const targetMs = Math.max(earliestMs, this.audioCursorMs - effectiveOffsetMs);
            startIdx = this.frames.findIndex((f) => f.streamTimeMs >= targetMs);
            if (startIdx === -1) startIdx = this.frames.findIndex((f) => f.streamTimeMs >= earliestMs);
            if (startIdx === -1) return null;
        }

        if (this.audioCursorMs - this.frames[startIdx].streamTimeMs < durationMs) return null;

        const selected = [];
        let accMs = 0;
        for (let i = startIdx; i < this.frames.length && accMs < durationMs; i++) {
            selected.push(this.frames[i]);
            accMs += this.frames[i].durationMs;
        }

        const first = selected[0], last = selected[selected.length - 1];
        if (first.streamTimeMs <= earliestMs + 50) hitCacheStart = true;

        return {
            buffer: Buffer.concat(selected.map((f) => f.buffer)),
            lastFrameId: last.id,
            startSec: round3(first.streamTimeMs / 1000),
            endSec: round3((last.streamTimeMs + last.durationMs) / 1000),
            durationSec: round3(accMs / 1000),
            offsetSec: round3(Math.max(minDelayMs, this.audioCursorMs - first.streamTimeMs) / 1000),
            bufferedSec: round3(sessionBufferedMs / 1000),
            discontinuous,
            hitCacheStart
        };
    }

    waitForSegment(options) {
        const hit = this._trySlice(options);
        if (hit) return Promise.resolve(hit);

        return new Promise((resolve, reject) => {
            const waiter = { options, resolve, reject, timer: null };
            waiter.timer = setTimeout(() => {
                this.waiters.delete(waiter);
                reject(new Error('segment timeout'));
            }, 15000);
            this.waiters.add(waiter);
        });
    }

    _wakeWaiters() {
        for (const w of Array.from(this.waiters)) {
            const seg = this._trySlice(w.options);
            if (seg) {
                clearTimeout(w.timer);
                this.waiters.delete(w);
                w.resolve(seg);
            }
        }
    }

    _onSubtitle(seg) {
        seg = { ...seg, revision: ++this.revision };
        const existingIdx = this.segments.findIndex((x) => x.seq === seg.seq);
        if (existingIdx !== -1) {
            this.segments[existingIdx] = seg;
        } else {
            this.segments.push(seg);
        }
        const minKeep = seg.streamEnd - SUBTITLE_KEEP_SEC;
        while (this.segments.length && this.segments[0].streamEnd < minKeep) this.segments.shift();
        for (const s of this.sessions) s.pushSubtitle(seg, existingIdx !== -1);
    }

    getSubtitlesFor(session, afterSeq = 0) {
        const anchor = session.playbackAnchorSec || 0;
        const minSec = Math.max(0, (session.joinedAtStreamMs || 0) / 1000, anchor);
        let first = this.segments.findIndex((s) => s.streamEnd >= minSec);
        if (first === -1) return [];
        return this.segments.slice(first)
            .filter((s) => s.seq > afterSeq)
            .map((s) => projectSegmentToPlayback(s, anchor));
    }

    stop() {
        this.running = false;
        this.subtitleStartVersion = (this.subtitleStartVersion || 0) + 1;
        this.upstreamConnected = false;
        this._burstSettled = false;
        clearTimeout(this._burstTimer);
        this._burstTimer = null;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        for (const w of this.waiters) { clearTimeout(w.timer); w.reject(new Error('channel stopped')); }
        this.waiters.clear();
        try { this.subtitleProvider.stop(); } catch (_) { }
        try { this.upstreamRes && this.upstreamRes.destroy(); } catch (_) { }
        try { this.upstreamReq && this.upstreamReq.destroy(); } catch (_) { }
        this.upstreamReq = this.upstreamRes = null;
        this.frames = [];
        this.segments = [];
        this.audioCursorMs = 0;
    }
}

class LiveSession {
    constructor(sid, channel, delayMs) {
        this.sid = sid;
        this.channel = channel;
        this.station = channel.stationConfig.station;
        this.model = channel.stationConfig.model;
        this.delayMs = Math.max(MIN_DELAY_SEC * 1000, delayMs);
        this.joinedAtStreamMs = channel._burstSettled ? Math.max(0, channel.audioCursorMs - this.delayMs) : null;
        this.playbackAnchorSec = Math.max(0, round3((this.joinedAtStreamMs || 0) / 1000));
        this.lastActivityAt = Date.now();
        this.ws = null;
        this.wsHadConnected = false;
        this.wsClosedAt = null;
        this.lastPushedSeq = 0;
    }

    touch() { this.lastActivityAt = Date.now(); }

    isExpired(now) {
        if (this.ws && this.ws.readyState === 1) return false;
        if (this.wsHadConnected && this.wsClosedAt) {
            return (now - this.wsClosedAt) >= WS_CLOSED_GRACE_MS && (now - this.lastActivityAt) >= WS_CLOSED_GRACE_MS;
        }
        return (now - this.lastActivityAt) >= SESSION_IDLE_TTL_MS;
    }

    send(payload) {
        if (this.ws && this.ws.readyState === 1) {
            try { this.ws.send(JSON.stringify({ station: this.station, ...payload })); } catch (_) { }
        }
    }

    attachWs(ws) {
        if (this.ws && this.ws !== ws) try { this.ws.close(1000, 'replaced'); } catch (_) { }
        this.ws = ws;
        this.wsHadConnected = true;
        this.wsClosedAt = null;
        this.lastPushedSeq = 0;
        this.touch();
        this.channel.onWsChanged();
        this.send({ type: 'status', status: this.channel.segments.length ? 'ready' : 'loading', message: '字幕加载中...' });
        this._replaySubtitles();
    }

    detachWs(ws) {
        if (this.ws === ws) {
            this.ws = null;
            this.wsClosedAt = Date.now();
            this.channel.onWsChanged();
        }
    }

    updateAnchor(anchorSec) {
        this.playbackAnchorSec = anchorSec;
        this.lastPushedSeq = 0;
        this._replaySubtitles();
    }

    _replaySubtitles() {
        const segments = this.channel.getSubtitlesFor(this);
        this.send({
            type: 'subtitle_snapshot',
            segments,
            revision: this.channel.revision,
            liveHeadSec: round3(this.channel.audioCursorMs / 1000),
            playbackAnchorSec: this.playbackAnchorSec
        });
        this.lastPushedSeq = segments.reduce((seq, seg) => Math.max(seq, seg.seq), 0);
    }

    pushSubtitle(seg, isUpdate = false) {
        if (!this.ws || this.ws.readyState !== 1) return;
        if (!isUpdate && seg.seq <= this.lastPushedSeq) return;
        this.send({
            type: 'subtitle', segment: projectSegmentToPlayback(seg, this.playbackAnchorSec),
            revision: seg.revision, liveHeadSec: round3(this.channel.audioCursorMs / 1000)
        });
        if (seg.seq > this.lastPushedSeq) this.lastPushedSeq = seg.seq;
    }

    destroy() {
        if (this.ws) { try { this.ws.close(1000, 'closed'); } catch (_) { } this.ws = null; }
        this.channel.detachSession(this);
    }
}

class LiveStreamHub {
    constructor() {
        this.channels = new Map();
        this.sessions = new Map();
        this._reaper = setInterval(() => this._reap(), 1500);
        if (this._reaper.unref) this._reaper.unref();
    }

    _reap() {
        const now = Date.now();
        for (const [sid, s] of Array.from(this.sessions.entries())) {
            if (s.isExpired(now)) {
                console.log(`[LiveStreamHub] 自动回收断连会话 ${sid} (${s.station})`);
                this.removeSession(sid);
            }
        }
    }

    startAll() {
        for (const cfg of STATIONS) {
            let ch = this.channels.get(cfg.station);
            if (!ch) {
                ch = new StationChannel(cfg);
                this.channels.set(cfg.station, ch);
            }
            ch.start();
        }
    }

    createSession(stationInput, delaySec = MIN_DELAY_SEC) {
        const cfg = resolveStation(stationInput);
        if (!cfg) return null;
        let ch = this.channels.get(cfg.station);
        if (!ch) {
            ch = new StationChannel(cfg);
            this.channels.set(cfg.station, ch);
        }
        const session = new LiveSession(randomUUID(), ch, Math.max(MIN_DELAY_SEC, delaySec) * 1000);
        this.sessions.set(session.sid, session);
        ch.attachSession(session);
        return session;
    }

    getSession(sid) { return this.sessions.get(sid) || null; }

    removeSession(sid) {
        const s = this.sessions.get(sid);
        if (!s) return false;
        this.sessions.delete(sid);
        s.destroy();
        return true;
    }

    getStats() {
        const out = {};
        for (const [code, ch] of this.channels.entries()) {
            out[code] = {
                running: ch.running,
                upstreamConnected: ch.upstreamConnected,
                bufferedSec: round3(ch.getBufferedMs() / 1000),
                activeConnections: Array.from(ch.sessions).filter((session) => session.ws && session.ws.readyState === 1).length,
                segmentsCount: ch.segments.length,
                revision: ch.revision,
                liveHeadSec: round3(ch.audioCursorMs / 1000),
                asrLagSec: ch.subtitleProvider.running ? round3(Math.max(0, ch.audioCursorMs / 1000 - (ch.subtitleProvider.processedEndSec || 0))) : 0,
                asr: ch.subtitleProvider.getStats(),
                model: ch.stationConfig.model
            };
        }
        return out;
    }

    shutdownAll() {
        for (const sid of Array.from(this.sessions.keys())) this.removeSession(sid);
        for (const ch of this.channels.values()) ch.stop();
        this.channels.clear();
    }
}

module.exports = new LiveStreamHub();
module.exports.MIN_DELAY_SEC = MIN_DELAY_SEC;
module.exports.MAX_BUFFER_SEC = RING_BUFFER_MS / 1000;
