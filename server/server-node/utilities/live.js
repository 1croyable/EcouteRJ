const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { SocksProxyAgent } = require('socks-proxy-agent');

const proxyAgent = new SocksProxyAgent('socks5h://127.0.0.1:10808');

const stations = [
    { id: 1, station: "FRANCEINFO", liveStream: "https://icecast.radiofrance.fr/franceinfo-midfi.mp3?id=openapi" },
    { id: 2, station: "FRANCEINTER", liveStream: "https://icecast.radiofrance.fr/franceinter-midfi.mp3?id=openapi" },
    { id: 3, station: "FRANCEMUSIQUE", liveStream: "https://icecast.radiofrance.fr/francemusique-midfi.mp3?id=openapi" },
    { id: 4, station: "FRANCECULTURE", liveStream: "https://icecast.radiofrance.fr/franceculture-lofi.mp3?id=openapi" },
    { id: 5, station: "MOUV", liveStream: "https://icecast.radiofrance.fr/mouv-midfi.mp3?id=openapi" },
    { id: 6, station: "FIP", liveStream: "https://icecast.radiofrance.fr/fip-midfi.mp3?id=openapi" }
];

const LIVES_DIR = path.join(__dirname, '..', '..', 'lives');

const collectors = new Map();

async function ensureDir(dirPath) {
    try {
        await fs.promises.mkdir(dirPath, { recursive: true });
    } catch (e) {
        console.log("创建文件夹失败", e.message)
    }
}

async function cleanLivesDir() {
    try {
        await ensureDir(LIVES_DIR);
        const items = await fs.promises.readdir(LIVES_DIR);
        for (const name of items) {
            const full = path.join(LIVES_DIR, name);
            try {
                const st = await fs.promises.stat(full);
                if (st.isDirectory()) {
                    await fs.promises.rm(full, { recursive: true, force: true });
                } else {
                    await fs.promises.unlink(full).catch(() => { });
                }
            } catch (e) {
                console.warn('[live.cleanLivesDir] skip', full, e && e.message);
            }
        }
        console.log('[live] cleaned lives directory:', LIVES_DIR);
    } catch (e) {
        console.error('[live] failed to clean lives dir', e);
    }
}

function makeHttpRequest(url, onResponse, onError) {
    try {
        const parsed = new URL(url);
        const client = parsed.protocol === 'https:' ? https : http;
        const req = client.get(url, {
            headers: { 'Icy-MetaData': '0', 'User-Agent': 'EcouteRJ-collector/1.0' },
            // agent: proxyAgent
        }, onResponse);
        req.on('error', (err) => {
            onError(err);
        });
        return req;
    } catch (e) {
        onError(e);
        return null;
    }
}

function startStationCollector(stationConfig) {
    const stationName = String(stationConfig.station);
    const stationDir = path.join(LIVES_DIR, stationName);

    let buffers = [];
    let totalBytes = 0;
    let currentStart = Math.floor(Date.now() / 1000 / 600) * 600 + 1;

    let running = true;
    let activeReq = null;

    async function writeSegmentAndClear(startTs) {
        const endTs = startTs + 600 - 1;
        const fileName = `${startTs}-${endTs}.mp3`;
        const filePath = path.join(stationDir, fileName);
        try {
            await ensureDir(stationDir);
            if (totalBytes === 0) {
                await fs.promises.writeFile(filePath, Buffer.alloc(0));
            } else {
                const out = Buffer.concat(buffers, totalBytes);
                await fs.promises.writeFile(filePath, out);
            }
            await shiftLiveFile();
        } catch (e) {
            console.error('[live.collector] failed to write segment', filePath, e && e.message);
        } finally {
            buffers = [];
            totalBytes = 0;
        }
    }

    function reconnectWithDelay(delayMs = 3000) {
        if (!running) return;
        setTimeout(() => {
            if (!running) return;
            startStreaming();
        }, delayMs);
    }

    function startStreaming() {
        if (!running) return;
        try {
            activeReq = makeHttpRequest(stationConfig.liveStream, (res) => {
                console.log('[live.collector] connected to stream', stationName, 'status', res.statusCode, 'currentStart', new Date(currentStart * 1000).toISOString());
                res.on('data', (chunk) => {
                    if (!chunk || chunk.length === 0) return;
                    buffers.push(chunk);
                    totalBytes += chunk.length;
                });

                res.on('end', () => {
                    console.warn('[live.collector] stream ended for', stationName);
                    reconnectWithDelay(2000);
                });

                res.on('error', (err) => {
                    console.error('[live.collector] stream error for', stationName, err && err.message);
                    reconnectWithDelay(3000);
                });

            }, (err) => {
                console.error('[live.collector] request error', stationName, err && err.message);
                reconnectWithDelay(3000);
            });
        } catch (e) {
            console.error('[live.collector] failed to start streaming', stationName, e && e.message);
            reconnectWithDelay(5000);
        }
    }

    async function shiftLiveFile() {
        const files = await fs.promises.readdir(stationDir);
        if (files.length > 36) {
            const fileStats = await Promise.all(
                files.map(async (file) => {
                    const filePath = path.join(stationDir, file);
                    const stat = await fs.promises.stat(filePath);
                    return { file, mtime: stat.mtime };
                })
            );

            const { file: oldestFile } = fileStats.sort((a, b) => a.mtime - b.mtime)[0] || {};
            if (oldestFile) {
                fs.promises.unlink(path.join(stationDir, oldestFile)).catch(err => {
                    console.error('删除最旧的文件失败', oldestFile, err && err.message);
                });
            }
        }
    }

    startStreaming();

    const ticker = setInterval(async () => {
        if (!running) return;
        const nowSec = Math.floor(Date.now() / 1000);
        if (nowSec >= currentStart + 600) {
            await writeSegmentAndClear(currentStart);
            currentStart = Math.floor(nowSec / 600) * 600 + 1;
        }
    }, 1000);

    function stop() {
        running = false;
        try {
            clearInterval(ticker);
        } catch (e) { }
        try {
            if (activeReq && typeof activeReq.destroy === 'function') activeReq.destroy();
        } catch (e) { }
        collectors.delete(stationName);
        console.log('[live.collector] stopped', stationName);
    }

    collectors.set(stationName, { stop });
    return { stop };
}

async function startCollectors() {
    console.log('开始初始化采集器，等待10分钟整点出现后进行');
    await cleanLivesDir();
    for (const st of stations) {
        const dir = path.join(LIVES_DIR, String(st.station));
        await ensureDir(dir);
    }

    await new Promise(resolve => {
        const waiter = setInterval(() => {
            const now = Date.now();
            if (Math.floor(now / 1000) % 600 === 0) {
                clearInterval(waiter);
                resolve();
            }
        }, 1000);
    });

    for (const station of stations) {
        try {
            console.log('开始为', station.station, '启动采集器');
            startStationCollector(station);
        } catch (e) {
            console.error('启动', station.station, '采集器失败', e && e.message);
        }
    }

    return {
        stopAll: () => {
            for (const [name, obj] of collectors.entries()) {
                try { obj.stop(); } catch (e) { }
            }
        }
    };
}

module.exports = {
    startCollectors
};

