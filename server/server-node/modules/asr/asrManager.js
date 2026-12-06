const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { getConfig } = require('../../config/configLoader');

function safeCfg(key, fallback) {
    try {
        const v = getConfig(key);
        return v !== null && v !== undefined && v !== '' ? v : fallback;
    } catch (_) {
        return fallback;
    }
}

class AsrManager {
    constructor() {
        this.host = safeCfg('asr.WORKER_HOST', '127.0.0.1');
        this.port = Number(safeCfg('asr.WORKER_PORT', 3099));
        const configuredPython = process.env.ASR_PYTHON_PATH || safeCfg('asr.PYTHON_PATH', 'python');
        this.pythonPath = (configuredPython !== 'python' && !fs.existsSync(configuredPython)) ? 'python' : configuredPython;
        this.backend = process.env.ASR_BACKEND || safeCfg('asr.BACKEND', 'auto');
        this.modelId = safeCfg('asr.MODEL_ID', 'bofenghuang/whisper-large-v3-french');
        this.device = process.env.ASR_DEVICE || safeCfg('asr.DEVICE', 'auto');
        const relModelDir = safeCfg('asr.MODEL_DIR', '../ASR_Server/models/whisper-large-v3-french-ov-int8');
        this.modelDir = path.resolve(__dirname, '../../', relModelDir);
        this.workerScript = path.resolve(__dirname, '../../../ASR_Server/asr_worker.py');
        const configuredFfmpeg = process.env.FFMPEG_PATH || safeCfg('asr.FFMPEG_PATH', 'ffmpeg');
        this.ffmpegPath = (configuredFfmpeg !== 'ffmpeg' && !fs.existsSync(configuredFfmpeg)) ? 'ffmpeg' : configuredFfmpeg;

        this.child = null;
        this.starting = null;
        this.ready = false;
        this.lastHealth = null;
    }

    _request(method, urlPath, bodyBuf = null, headers = {}, timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            const reqHeaders = { ...headers };
            if (bodyBuf) reqHeaders['Content-Length'] = Buffer.byteLength(bodyBuf);
            const req = http.request({
                hostname: this.host,
                port: this.port,
                path: urlPath,
                method,
                headers: reqHeaders,
                timeout: timeoutMs
            }, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    try {
                        resolve({ status: res.statusCode, data: JSON.parse(text) });
                    } catch (_) {
                        resolve({ status: res.statusCode, data: { raw: text } });
                    }
                });
            });
            req.on('timeout', () => { req.destroy(); reject(new Error('ASR worker timeout')); });
            req.on('error', reject);
            if (bodyBuf) req.write(bodyBuf);
            req.end();
        });
    }

    async health() {
        try {
            const res = await this._request('GET', '/health', null, {}, 2500);
            if (res.status === 200 && res.data) {
                this.ready = Boolean(res.data.ready);
                this.lastHealth = res.data;
                return res.data;
            }
            return { ready: false, status: 'unhealthy' };
        } catch (err) {
            this.ready = false;
            return { ready: false, status: 'offline', error: err.message };
        }
    }

    async ensureStarted() {
        if (this.starting) return this.starting;
        this.starting = this._startInternal().finally(() => { this.starting = null; });
        return this.starting;
    }

    async _startInternal() {
        const existing = await this.health();
        if (existing && (existing.ready || existing.status === 'loading')) {
            console.log(`[ASR_Server] Reusing existing worker on http://${this.host}:${this.port} (ready=${existing.ready})`);
            return existing;
        }

        if (!fs.existsSync(this.workerScript)) {
            throw new Error(`ASR worker script not found: ${this.workerScript}`);
        }

        console.log(`[ASR_Server] Spawning Python worker (backend=${this.backend}, device=${this.device}) -> ${this.modelId}`);
        const env = {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            ASR_HOST: this.host,
            ASR_PORT: String(this.port),
            ASR_BACKEND: this.backend,
            ASR_MODEL_ID: this.modelId,
            ASR_MODEL_DIR: this.modelDir,
            ASR_DEVICE: this.device
        };

        const child = spawn(this.pythonPath, [this.workerScript], {
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        });
        this.child = child;

        child.stdout.on('data', (buf) => {
            const msg = buf.toString('utf8').trim();
            if (msg) console.log(`[ASR_Worker] ${msg}`);
        });
        child.stderr.on('data', (buf) => {
            const msg = buf.toString('utf8').trim();
            if (msg) console.error(`[ASR_Worker] ${msg}`);
        });
        child.on('exit', (code, sig) => {
            console.log(`[ASR_Worker] exited code=${code} sig=${sig}`);
            if (this.child === child) this.child = null;
            this.ready = false;
        });

        return { ready: false, status: 'starting' };
    }

    async startStream(streamId, station = 'FRANCEINFO') {
        const payload = Buffer.from(JSON.stringify({ streamId, station }), 'utf8');
        const res = await this._request('POST', '/stream/start', payload, { 'Content-Type': 'application/json' }, 5000);
        return res.data;
    }

    async pushStreamChunk(streamId, pcmFloat32Buf, chunkEndSec) {
        const qs = `streamId=${encodeURIComponent(streamId)}&endSec=${encodeURIComponent(String(chunkEndSec))}`;
        const res = await this._request('POST', `/stream/push?${qs}`, pcmFloat32Buf, {
            'Content-Type': 'application/octet-stream'
        }, 20000);
        return res.data;
    }

    async stopStream(streamId) {
        const payload = Buffer.from(JSON.stringify({ streamId }), 'utf8');
        try {
            const res = await this._request('POST', '/stream/stop', payload, { 'Content-Type': 'application/json' }, 4000);
            return res.data;
        } catch (_) {
            return { ok: false };
        }
    }

    async transcribeAudioBuffer(rawBuf, contentType = 'application/octet-stream', sampleRate = 16000) {
        const res = await this._request('POST', `/transcribe?sr=${sampleRate}`, rawBuf, {
            'Content-Type': contentType
        }, 60000);
        return res.data;
    }

    async transcribeFile(filePath) {
        const payload = Buffer.from(JSON.stringify({ audioPath: filePath }), 'utf8');
        const res = await this._request('POST', '/transcribe', payload, {
            'Content-Type': 'application/json'
        }, 60000);
        return res.data;
    }

    shutdown() {
        if (this.child) {
            try { this.child.kill(); } catch (_) { }
            this.child = null;
        }
    }
}

const manager = new AsrManager();
process.on('SIGINT', () => manager.shutdown());
process.on('SIGTERM', () => manager.shutdown());

module.exports = manager;
