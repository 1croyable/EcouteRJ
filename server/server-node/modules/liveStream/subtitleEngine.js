const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const { groupWordsToTokens } = require('./frenchTokenizer');
const asrManager = require('../asr/asrManager');

const PCM_SAMPLE_RATE = 16000;
const PCM_BYTES_PER_SAMPLE = 4;
const PUSH_STEP_BYTES = PCM_SAMPLE_RATE * PCM_BYTES_PER_SAMPLE; // 1.0s of 16kHz f32le

function round3(num) {
    return Math.round(num * 1000) / 1000;
}

function projectSegmentToPlayback(segment, playbackAnchorSec) {
    const anchor = Number(playbackAnchorSec || 0);
    const projectWord = (w) => ({
        ...w,
        start: round3(w.streamStart - anchor),
        end: round3(w.streamEnd - anchor)
    });
    const words = (segment.words || []).map(projectWord);
    const rawTokens = Array.isArray(segment.tokens) ? segment.tokens : groupWordsToTokens(segment.words || []);
    const tokens = rawTokens.map((group) => group.map(projectWord));
    return {
        id: segment.id,
        seq: segment.seq,
        station: segment.station,
        model: segment.model,
        provider: segment.provider,
        isFinal: segment.isFinal !== false,
        streamStart: segment.streamStart,
        streamEnd: segment.streamEnd,
        start: round3(segment.streamStart - anchor),
        end: round3(segment.streamEnd - anchor),
        text: segment.text,
        words,
        tokens,
        latencyMs: segment.latencyMs || 0,
        createdAt: segment.createdAt
    };
}

class BaseSubtitleProvider {
    constructor(stationConfig, onSegmentCallback) {
        this.stationConfig = stationConfig;
        this.onSegmentCallback = onSegmentCallback;
        this.running = false;
        this.seq = 0;
    }

    start(_initialStreamTimeMs = 0) {
        this.running = true;
    }

    onAudioChunk(_chunkBuffer, _streamTimeMs) { }

    emitSegment({ seq, streamStart, streamEnd, text, words, tokens, isFinal = true, provider = 'whisper-arc', latencyMs = 0 }) {
        if (!this.running || !text) return;
        const resolvedSeq = typeof seq === 'number' && seq > 0 ? seq : ++this.seq;
        if (resolvedSeq > this.seq) this.seq = resolvedSeq;

        const wordList = Array.isArray(words) ? words : [];
        const tokenList = Array.isArray(tokens) ? tokens : groupWordsToTokens(wordList);
        const segment = {
            id: `${this.stationConfig.station.toLowerCase()}-${resolvedSeq}`,
            seq: resolvedSeq,
            station: this.stationConfig.station,
            model: this.stationConfig.model,
            provider,
            isFinal,
            streamStart: round3(streamStart),
            streamEnd: round3(Math.max(streamStart, streamEnd)),
            text: String(text).trim(),
            words: wordList,
            tokens: tokenList,
            latencyMs,
            createdAt: Date.now()
        };

        try {
            if (typeof this.onSegmentCallback === 'function') {
                this.onSegmentCallback(segment);
            }
        } catch (err) {
            console.error('[SubtitleEngine] onSegment callback error:', err && err.message);
        }
    }

    stop() {
        this.running = false;
    }
}

class WhisperAsrSubtitleProvider extends BaseSubtitleProvider {
    constructor(stationConfig, onSegmentCallback) {
        super(stationConfig, onSegmentCallback);
        this.streamId = null;
        this.ffmpeg = null;
        this.pcmChunks = [];
        this.pcmBytes = 0;
        this.pcmOriginSec = 0;
        this.totalPcmSamples = 0;
        this.pushChain = Promise.resolve();
        this.sentenceSeqMap = new Map();
    }

    start(initialStreamTimeMs = 0) {
        if (this.running) return;
        super.start(initialStreamTimeMs);

        this.streamId = `${this.stationConfig.station.toLowerCase()}-${randomUUID().slice(0, 8)}`;
        this.pcmChunks = [];
        this.pcmBytes = 0;
        this.pcmOriginSec = round3(initialStreamTimeMs / 1000);
        this.totalPcmSamples = 0;
        this.inFlight = false;
        this.pendingPcm = [];
        this.pendingEndSec = 0;
        this.sentenceSeqMap.clear();

        this.readyPromise = asrManager.ensureStarted()
            .then(() => asrManager.startStream(this.streamId, this.stationConfig.station))
            .catch((err) => {
                console.error(`[WhisperASR] startStream failed (${this.streamId}):`, err && err.message);
            });

        const ff = spawn(asrManager.ffmpegPath, [
            '-loglevel', 'error',
            '-f', 'mp3',
            '-i', 'pipe:0',
            '-ac', '1',
            '-ar', String(PCM_SAMPLE_RATE),
            '-f', 'f32le',
            'pipe:1'
        ], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        });
        this.ffmpeg = ff;

        ff.stdout.on('data', (chunk) => {
            if (!this.running || !chunk.length) return;
            this.pcmChunks.push(chunk);
            this.pcmBytes += chunk.length;

            while (this.pcmBytes >= PUSH_STEP_BYTES) {
                const merged = Buffer.concat(this.pcmChunks, this.pcmBytes);
                const slice = merged.subarray(0, PUSH_STEP_BYTES);
                const rem = merged.subarray(PUSH_STEP_BYTES);
                this.pcmChunks = rem.length ? [rem] : [];
                this.pcmBytes = rem.length;

                this.totalPcmSamples += slice.length / PCM_BYTES_PER_SAMPLE;
                const chunkEndSec = round3(this.pcmOriginSec + this.totalPcmSamples / PCM_SAMPLE_RATE);
                this._enqueuePcmPush(Buffer.from(slice), chunkEndSec);
            }
        });

        ff.stderr.on('data', (errBuf) => {
            const msg = errBuf.toString('utf8').trim();
            if (msg) console.error(`[WhisperASR][ffmpeg] ${msg}`);
        });

        ff.stdin.on('error', () => { });
        ff.on('exit', () => {
            if (this.ffmpeg === ff) this.ffmpeg = null;
        });
    }

    onAudioChunk(chunkBuffer, _streamTimeMs) {
        if (!this.running || !chunkBuffer || !chunkBuffer.length) return;
        if (this.ffmpeg && this.ffmpeg.stdin && !this.ffmpeg.stdin.destroyed) {
            try { this.ffmpeg.stdin.write(chunkBuffer); } catch (_) { }
        }
    }

    _enqueuePcmPush(pcmBuf, chunkEndSec) {
        this.pendingPcm.push(pcmBuf);
        this.pendingEndSec = chunkEndSec;
        if (!this.inFlight) this._drainPending();
    }

    async _drainPending() {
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
                    const res = await asrManager.pushStreamChunk(sid, batch, endSec);
                    if (!this.running || this.streamId !== sid || !res || !Array.isArray(res.segments)) continue;
                    for (const s of res.segments) {
                        if (!s || !s.text) continue;
                        let seq = this.sentenceSeqMap.get(s.sentenceId);
                        if (!seq) {
                            seq = ++this.seq;
                            this.sentenceSeqMap.set(s.sentenceId, seq);
                        }
                        this.emitSegment({
                            seq,
                            streamStart: s.streamStart,
                            streamEnd: s.streamEnd,
                            text: s.text,
                            words: s.words || [],
                            isFinal: s.isFinal !== false,
                            provider: 'whisper-arc',
                            latencyMs: res.latencyMs || res.inferMs || 0
                        });
                    }
                } catch (err) {
                    if (this.running) {
                        console.error(`[WhisperASR] push error (${sid}):`, err && err.message);
                    }
                }
            }
        } finally {
            this.inFlight = false;
            if (this.running && this.streamId === sid && this.pendingPcm.length) {
                this._drainPending();
            }
        }
    }

    stop() {
        super.stop();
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
        if (sid) {
            asrManager.stopStream(sid).catch(() => { });
        }
    }
}

function createSubtitleProvider(stationConfig, onSegmentCallback) {
    return new WhisperAsrSubtitleProvider(stationConfig, onSegmentCallback);
}

module.exports = {
    BaseSubtitleProvider,
    WhisperAsrSubtitleProvider,
    projectSegmentToPlayback,
    createSubtitleProvider
};
