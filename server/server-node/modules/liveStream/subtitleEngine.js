const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const { groupWordsToTokens } = require('./frenchTokenizer');
const asrManager = require('../asr/asrManager');

const PCM_RATE = 16000;

const STEP_BYTES = PCM_RATE * 4 / 2;
const r3 = (n) => Math.round(n * 1000) / 1000;

function projectSegmentToPlayback(segment, playbackAnchorSec) {
    const anchor = Number(playbackAnchorSec || 0);
    const shift = (w) => ({ ...w, start: r3(w.streamStart - anchor), end: r3(w.streamEnd - anchor) });
    const rawTokens = Array.isArray(segment.tokens) ? segment.tokens : groupWordsToTokens(segment.words || []);
    return {
        ...segment,
        isFinal: segment.isFinal !== false,
        start: r3(segment.streamStart - anchor),
        end: r3(segment.streamEnd - anchor),
        words: (segment.words || []).map(shift),
        tokens: rawTokens.map((g) => g.map(shift)),
        latencyMs: segment.latencyMs || 0
    };
}

class WhisperAsrSubtitleProvider {
    constructor(stationConfig, onSegmentCallback) {
        this.stationConfig = stationConfig;
        this.onSegmentCallback = onSegmentCallback;
        this.running = false;
        this.seq = 0;
        this.streamId = null;
        this.ffmpeg = null;
        this.pcmChunks = [];
        this.pcmBytes = 0;
        this.pcmOriginSec = 0;
        this.totalSamples = 0;
        this.inFlight = false;
        this.pendingPcm = [];
        this.pendingEndSec = 0;
        this.sentenceSeqMap = new Map();
    }

    start(initialStreamTimeMs = 0) {
        if (this.running) return;
        this.running = true;
        this.streamId = `${this.stationConfig.station.toLowerCase()}-${randomUUID().slice(0, 8)}`;
        this.pcmChunks = [];
        this.pcmBytes = 0;
        this.pcmOriginSec = r3(initialStreamTimeMs / 1000);
        this.totalSamples = 0;
        this.inFlight = false;
        this.pendingPcm = [];
        this.pendingEndSec = 0;
        this.sentenceSeqMap.clear();

        this.lastWarnAt = 0;
        this.readyPromise = asrManager.ensureStarted()
            .then(() => asrManager.startStream(this.streamId, this.stationConfig.station))
            .catch((err) => console.error(`[WhisperASR] startStream pending (${this.streamId}):`, err && err.message));

        const ff = spawn(asrManager.ffmpegPath, [
            '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0',
            '-ac', '1', '-ar', String(PCM_RATE), '-f', 'f32le', 'pipe:1'
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        this.ffmpeg = ff;
        ff.on('error', (err) => console.error(`[WhisperASR][ffmpeg spawn error] (${asrManager.ffmpegPath}):`, err && err.message));

        ff.stdout.on('data', (chunk) => {
            if (!this.running || !chunk.length) return;
            this.pcmChunks.push(chunk);
            this.pcmBytes += chunk.length;
            while (this.pcmBytes >= STEP_BYTES) {
                const merged = Buffer.concat(this.pcmChunks, this.pcmBytes);
                const slice = merged.subarray(0, STEP_BYTES);
                const rem = merged.subarray(STEP_BYTES);
                this.pcmChunks = rem.length ? [rem] : [];
                this.pcmBytes = rem.length;
                this.totalSamples += slice.length / 4;
                this.pendingPcm.push(Buffer.from(slice));
                this.pendingEndSec = r3(this.pcmOriginSec + this.totalSamples / PCM_RATE);
                if (!this.inFlight) this._drain();
            }
        });

        ff.stderr.on('data', (b) => { const m = b.toString('utf8').trim(); if (m) console.error(`[WhisperASR][ffmpeg] ${m}`); });
        ff.stdin.on('error', () => { });
        ff.on('exit', () => { if (this.ffmpeg === ff) this.ffmpeg = null; });
    }

    onAudioChunk(chunkBuffer) {
        if (this.running && chunkBuffer && chunkBuffer.length && this.ffmpeg && !this.ffmpeg.stdin.destroyed) {
            try { this.ffmpeg.stdin.write(chunkBuffer); } catch (_) { }
        }
    }

    async _drain() {
        if (this.inFlight || !this.running) return;
        this.inFlight = true;
        const sid = this.streamId;
        try {
            if (this.readyPromise) await this.readyPromise;
            while (this.running && this.streamId === sid && this.pendingPcm.length) {
                const batch = Buffer.concat(this.pendingPcm);
                const endSec = this.pendingEndSec;
                this.pendingPcm = [];
                try {
                    const res = await asrManager.pushStreamChunk(sid, batch, endSec, this.stationConfig.station);
                    if (!this.running || this.streamId !== sid || !res) continue;
                    if (res.ok === false || !Array.isArray(res.segments)) {
                        if (Date.now() - this.lastWarnAt > 5000) {
                            this.lastWarnAt = Date.now();
                            console.warn(`[WhisperASR] worker not ready (${sid}):`, res.error || res.status || res.httpStatus);
                        }
                        if (res.httpStatus === 503) await new Promise((r) => setTimeout(r, 1200));
                        continue;
                    }
                    for (const s of res.segments) {
                        if (!s || !s.text) continue;
                        let seq = this.sentenceSeqMap.get(s.sentenceId);
                        if (!seq) { seq = ++this.seq; this.sentenceSeqMap.set(s.sentenceId, seq); }
                        this._emit(seq, s, res.latencyMs || res.inferMs || 0);
                    }
                } catch (err) {
                    if (this.running) console.error(`[WhisperASR] push error (${sid}):`, err && err.message);
                }
            }
        } finally {
            this.inFlight = false;
            if (this.running && this.streamId === sid && this.pendingPcm.length) this._drain();
        }
    }

    _emit(seq, s, latencyMs) {
        if (!this.running || typeof this.onSegmentCallback !== 'function') return;
        const words = Array.isArray(s.words) ? s.words : [];
        try {
            this.onSegmentCallback({
                id: `${this.stationConfig.station.toLowerCase()}-${seq}`,
                seq,
                station: this.stationConfig.station,
                model: this.stationConfig.model,
                provider: 'whisper-cuda',
                isFinal: s.isFinal !== false,
                streamStart: r3(s.streamStart),
                streamEnd: r3(Math.max(s.streamStart, s.streamEnd)),
                text: String(s.text).trim(),
                words,
                tokens: groupWordsToTokens(words),
                latencyMs,
                createdAt: Date.now()
            });
        } catch (err) {
            console.error('[SubtitleEngine] callback error:', err && err.message);
        }
    }

    stop() {
        this.running = false;
        const sid = this.streamId;
        this.streamId = null;
        this.pcmChunks = [];
        this.pcmBytes = 0;
        this.pendingPcm = [];
        this.inFlight = false;
        if (this.ffmpeg) {
            try { this.ffmpeg.stdin.end(); } catch (_) { }
            try { this.ffmpeg.kill(); } catch (_) { }
            this.ffmpeg = null;
        }
        if (sid) asrManager.stopStream(sid).catch(() => { });
    }
}

module.exports = {
    WhisperAsrSubtitleProvider,
    projectSegmentToPlayback,
    createSubtitleProvider: (stationConfig, cb) => new WhisperAsrSubtitleProvider(stationConfig, cb)
};
