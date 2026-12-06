const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { getConfig } = require('../../config/configLoader');

const cfg = (key, fallback) => {
    try { const v = getConfig(key); return v !== null && v !== undefined && v !== '' ? v : fallback; }
    catch (_) { return fallback; }
};

const resolveBin = (val, fallback) => (val && val !== fallback && !fs.existsSync(val) ? fallback : (val || fallback));

function resolveFfmpeg(configured) {
    if (configured && configured !== 'ffmpeg' && fs.existsSync(configured)) return configured;
    try { const bundled = require('@ffmpeg-installer/ffmpeg').path; if (bundled && fs.existsSync(bundled)) return bundled; } catch (_) { }
    return configured || 'ffmpeg';
}

class AsrManager {
    constructor() {
        this.host = cfg('asr.WORKER_HOST', '127.0.0.1');
        this.port = Number(cfg('asr.WORKER_PORT', 3099));
        this.pythonPath = resolveBin(process.env.ASR_PYTHON_PATH || cfg('asr.PYTHON_PATH', 'python'), 'python');
        this.ffmpegPath = resolveFfmpeg(process.env.FFMPEG_PATH || cfg('asr.FFMPEG_PATH', 'ffmpeg'));
        this.modelId = cfg('asr.MODEL_ID', 'bofenghuang/whisper-large-v3-french');
        const relDir = cfg('asr.MODEL_DIR', '');
        this.modelDir = relDir ? path.resolve(__dirname, '../../', relDir) : '';
        this.workerScript = path.resolve(__dirname, '../../../ASR_Server/asr_worker.py');
        this.child = null;
        this.starting = null;
        this.stopping = false;
        this.agent = new http.Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 8 });
    }

    _request(method, urlPath, body = null, contentType = 'application/json', timeout = 30000) {
        const buf = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8'));
        const headers = buf ? { 'Content-Type': contentType, 'Content-Length': buf.length } : {};
        return new Promise((resolve, reject) => {
            const req = http.request({ hostname: this.host, port: this.port, path: urlPath, method, headers, timeout, agent: this.agent }, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('error', reject);
                res.on('aborted', () => reject(new Error('ASR worker response interrupted')));
                res.on('close', () => { if (!res.complete) reject(new Error('ASR worker response closed')); });
                res.on('end', () => {
                    const txt = (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)).toString('utf8');
                    try { resolve({ status: res.statusCode, data: JSON.parse(txt) }); }
                    catch (_) { resolve({ status: res.statusCode, data: { raw: txt } }); }
                });
            });
            req.setNoDelay(true);
            req.on('timeout', () => { req.destroy(); reject(new Error('ASR worker timeout')); });
            req.on('error', reject);
            if (buf) req.write(buf);
            req.end();
        });
    }

    async health() {
        try {
            const { status, data } = await this._request('GET', '/health', null, '', 2500);
            return status === 200 && data ? data : { ready: false, status: 'unhealthy' };
        } catch (err) {
            return { ready: false, status: 'offline', error: err.message };
        }
    }

    ensureStarted() {
        if (!this.starting) this.starting = this._start().finally(() => { this.starting = null; });
        return this.starting;
    }

    async _start() {
        const cur = await this.health();
        if (cur.ready) return cur;
        if (cur.status === 'error') throw new Error(cur.error || 'ASR model failed to load');
        if (cur.status === 'loading' || (this.child && this.child.exitCode === null && !this.child.killed)) return this._waitUntilReady();
        if (!fs.existsSync(this.workerScript)) throw new Error(`ASR worker not found: ${this.workerScript}`);

        const env = {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            ASR_HOST: this.host,
            ASR_PORT: String(this.port),
            ASR_MODEL_ID: this.modelId,
            ASR_MODEL_DIR: this.modelDir,
            TRANSFORMERS_VERBOSITY: 'error',
            HF_HUB_DISABLE_PROGRESS_BARS: '1',
            TOKENIZERS_PARALLELISM: 'false'
        };
        const child = spawn(this.pythonPath, [this.workerScript], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        this.child = child;
        this.startError = null;
        child.stdout.on('data', (b) => { const s = b.toString('utf8').trim(); if (s) console.log(s); });
        child.stderr.on('data', (b) => { const s = b.toString('utf8').trim(); if (s) console.error(s); });
        child.on('exit', () => { if (this.child === child) this.child = null; });
        child.on('error', (err) => { this.startError = err; });
        await new Promise((resolve) => setTimeout(resolve, 15000));
        return this._waitUntilReady();
    }

    async _waitUntilReady() {
        const deadline = Date.now() + 300000;
        while (!this.stopping && Date.now() < deadline) {
            if (this.startError) throw this.startError;
            const state = await this.health();
            if (state.ready) return state;
            if (state.status === 'error') throw new Error(state.error || 'ASR model failed to load');
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        throw new Error(this.stopping ? 'ASR worker stopped' : 'ASR worker readiness timeout');
    }

    async startStream(streamId, station = 'FRANCEINFO') {
        await this.ensureStarted();
        const { status, data } = await this._request('POST', '/stream/start', { streamId, station }, 'application/json', 5000);
        if (status !== 200 || !data.ok) throw new Error(data.error || 'ASR stream start failed');
        return data;
    }

    pushStreamChunk(streamId, pcmBuf, endSec, station = 'FRANCEINFO', afterRevision = 0, generation = '') {
        const qs = `streamId=${encodeURIComponent(streamId)}&endSec=${encodeURIComponent(String(endSec))}&station=${encodeURIComponent(station)}&afterRevision=${afterRevision}&generation=${encodeURIComponent(generation)}`;
        return this._request('POST', `/stream/push?${qs}`, pcmBuf, 'application/octet-stream', 20000)
            .then((r) => (r.status === 200 ? r.data : { ok: false, httpStatus: r.status, ...(r.data || {}) }));
    }

    stopStream(streamId) {
        return this._request('POST', '/stream/stop', { streamId }, 'application/json', 4000).then((r) => r.data).catch(() => ({ ok: false }));
    }

    transcribeAudioBuffer(buf, contentType = 'application/octet-stream', sr = 16000) {
        return this._request('POST', `/transcribe?sr=${sr}`, buf, contentType, 60000).then((r) => r.data);
    }

    transcribeFile(audioPath) {
        return this._request('POST', '/transcribe', { audioPath }, 'application/json', 60000).then((r) => r.data);
    }

    shutdown() {
        this.stopping = true;
        this.agent.destroy();
        if (this.child) { try { this.child.kill(); } catch (_) { } this.child = null; }
    }
}

const manager = new AsrManager();
process.on('SIGINT', () => manager.shutdown());
process.on('SIGTERM', () => manager.shutdown());
module.exports = manager;
