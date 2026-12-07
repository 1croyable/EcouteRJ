const express = require('express');
const { WebSocketServer } = require('ws');
const { resolveStation, listStations } = require('../../modules/liveStream/stations');
const hub = require('../../modules/liveStream/LiveStreamHub');
const { lookupFrenchTerm } = require('../../modules/liveStream/dictionaryService');

const MIN_DELAY_SEC = hub.MIN_DELAY_SEC || 5;
const MAX_BUFFER_SEC = hub.MAX_BUFFER_SEC || 300;
const router = express.Router();

const getBase = (req) => `${req.protocol || 'http'}://${req.get('host') || '127.0.0.1:3000'}`;

const clampOffset = (v) => {
    const n = v !== undefined ? Number(v) : MIN_DELAY_SEC;
    return Number.isNaN(n) ? MIN_DELAY_SEC : Math.max(MIN_DELAY_SEC, Math.min(MAX_BUFFER_SEC, n));
};

router.get('/stations', (_req, res) => {
    const stats = hub.getStats();
    const stations = listStations().map((st) => ({
        ...st,
        minDelaySec: MIN_DELAY_SEC,
        active: Boolean(stats[st.station]),
        stats: stats[st.station] || null
    }));
    res.json({ stations });
});

router.get('/start', (req, res) => {
    const cfg = resolveStation(req.query.station);
    if (!cfg) {
        return res.status(req.query.station ? 404 : 400).json({
            error: req.query.station ? `unknown station: ${req.query.station}` : 'missing station',
            supported: listStations().map((s) => s.station.toLowerCase())
        });
    }

    const delaySec = clampOffset(req.query.delaySec);
    const session = hub.createSession(cfg.station, delaySec);
    const base = getBase(req);
    const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const stLower = encodeURIComponent(session.station.toLowerCase());
    const sidEnc = encodeURIComponent(session.sid);

    res.json({
        sid: session.sid,
        station: session.station,
        name: cfg.name,
        model: session.model,
        minDelaySec: MIN_DELAY_SEC,
        delaySec,
        playbackAnchorSec: session.playbackAnchorSec,
        liveHeadSec: Math.round(session.channel.audioCursorMs) / 1000,
        subtitles: session.channel.getSubtitlesFor(session),
        segmentBaseUrl: `${base}/live-stream/segment?station=${stLower}&sid=${sidEnc}`,
        streamBaseUrl: `${base}/live-stream/stream?station=${stLower}&sid=${sidEnc}`,
        wsUrl: `${wsBase}/live-stream/ws?sid=${sidEnc}`
    });
});

router.get('/segment', async (req, res) => {
    const { sid, station } = req.query;
    const afterFrameId = Math.max(0, Number(req.query.afterFrameId || 0) || 0);
    const offsetSec = clampOffset(req.query.offsetSec ?? req.query.delaySec);
    const durationSec = Math.max(1, Math.min(6, Number(req.query.durationSec || 2) || 2));

    let session = sid ? hub.getSession(String(sid)) : null;
    if (session && station) {
        const reqCfg = resolveStation(String(station));
        if (!reqCfg || reqCfg.station !== session.station) {
            return res.status(409).json({ error: 'station mismatch' });
        }
    }
    if (!session) {
        session = station ? hub.createSession(String(station), MIN_DELAY_SEC) : null;
        if (!session) return res.status(station ? 404 : 400).json({ error: 'invalid station or sid' });
    }

    session.touch();
    try {
        const seg = await session.channel.waitForSegment({
            afterFrameId,
            offsetMs: offsetSec * 1000,
            durationMs: durationSec * 1000,
            minStreamMs: session.joinedAtStreamMs || 0
        });
        session.touch();

        if (afterFrameId === 0 || seg.discontinuous) {
            session.updateAnchor(seg.startSec, seg.offsetSec, seg.bufferedSec);
        }

        res.set({
            'Content-Type': 'audio/mpeg',
            'Content-Length': String(seg.buffer.length),
            'Cache-Control': 'no-cache, no-store',
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Access-Control-Expose-Headers': 'X-Live-Station, X-Live-Head-Sec, X-Segment-Start-Sec, X-Segment-End-Sec, X-Segment-Last-Frame-Id, X-Live-Offset-Sec, X-Live-Buffered-Sec, X-Segment-Discontinuous, X-Cache-At-Start',
            'X-Live-Station': session.station,
            'X-Live-Head-Sec': String(session.channel.audioCursorMs / 1000),
            'X-Segment-Start-Sec': String(seg.startSec),
            'X-Segment-End-Sec': String(seg.endSec),
            'X-Segment-Last-Frame-Id': String(seg.lastFrameId),
            'X-Live-Offset-Sec': String(seg.offsetSec),
            'X-Live-Buffered-Sec': String(seg.bufferedSec),
            'X-Segment-Discontinuous': seg.discontinuous ? '1' : '0',
            'X-Cache-At-Start': seg.hitCacheStart ? '1' : '0'
        });
        return res.status(200).end(seg.buffer);
    } catch (err) {
        return res.headersSent ? res.end() : res.status(504).json({ error: (err && err.message) || 'segment timeout' });
    }
});

router.get('/stream', (req, res) => {
    const { sid, station } = req.query;
    const rawFrom = req.query.fromSec !== undefined ? Number(req.query.fromSec) : NaN;
    const fromSec = Number.isFinite(rawFrom) && rawFrom >= 0 ? rawFrom : null;

    let session = sid ? hub.getSession(String(sid)) : null;
    if (session && station) {
        const reqCfg = resolveStation(String(station));
        if (!reqCfg || reqCfg.station !== session.station) {
            return res.status(409).json({ error: 'station mismatch' });
        }
    }
    const autoCreated = !session && Boolean(station);
    if (autoCreated) {
        session = hub.createSession(String(station), MIN_DELAY_SEC);
    }
    if (!session) {
        return res.status(station ? 404 : 400).json({ error: 'invalid station or sid' });
    }

    if (req.socket && typeof req.socket.setNoDelay === 'function') req.socket.setNoDelay(true);
    res.set({
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-cache, no-store',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();

    const detach = session.channel.attachStreamConsumer(session, res, fromSec);
    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        detach();
        if (autoCreated) hub.removeSession(session.sid);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
});

router.post('/stop', (req, res) => {
    const sid = (req.body && req.body.sid) || req.query.sid;
    if (!sid) return res.status(400).json({ error: 'missing sid' });
    res.json({ ok: true, removed: hub.removeSession(String(sid)) });
});

router.delete('/session/:sid', (req, res) => {
    res.json({ ok: true, removed: hub.removeSession(req.params.sid) });
});

router.get('/dict', async (req, res) => {
    const word = String(req.query.word || '').trim();
    const lookup = String(req.query.lookup || word).trim();
    const isPhrase = req.query.isPhrase === '1' || req.query.isPhrase === 'true';
    const context = String(req.query.context || '').trim();
    if (!lookup) return res.status(400).json({ error: 'missing word' });

    try {
        const result = await lookupFrenchTerm({ word, lookup, isPhrase, context });
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ error: (err && err.message) || 'dict lookup failed' });
    }
});

function attachLiveStreamWebSocket(httpServer) {
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req, socket, head) => {
        let u;
        try { u = new URL(req.url, 'http://localhost'); } catch (_) { return socket.destroy(); }
        if (u.pathname !== '/live-stream/ws') return;

        const sid = u.searchParams.get('sid');
        const station = u.searchParams.get('station');
        let session = sid ? hub.getSession(sid) : null;
        const autoCreated = !session && Boolean(station);
        if (autoCreated) session = hub.createSession(station);
        if (!session) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); return socket.destroy(); }
        const fromSec = Number(u.searchParams.get('fromStreamSec'));
        if (u.searchParams.has('fromStreamSec') && Number.isFinite(fromSec) && fromSec >= 0) {
            session.playbackAnchorSec = Math.max((session.joinedAtStreamMs || 0) / 1000, fromSec);
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
            session.attachWs(ws);
            let missed = 0;

            ws.on('pong', () => { missed = 0; session.touch(); });
            const pingTimer = setInterval(() => {
                if (ws.readyState !== 1) return;
                if (++missed > 2) { clearInterval(pingTimer); try { ws.terminate(); } catch (_) { } return; }
                try { ws.ping(); ws.send(JSON.stringify({ type: 'ping', ts: Date.now(), liveHeadSec: session.channel.audioCursorMs / 1000 })); } catch (_) { }
            }, 5000);

            ws.on('message', (raw) => {
                missed = 0;
                session.touch();
                try { if (JSON.parse(String(raw)).type === 'ping') ws.send(JSON.stringify({ type: 'pong', ts: Date.now() })); } catch (_) { }
            });

            const onDrop = () => {
                clearInterval(pingTimer);
                session.detachWs(ws);
                if (autoCreated) hub.removeSession(session.sid);
            };
            ws.on('close', onDrop);
            ws.on('error', onDrop);
        });
    });

    console.log('[LiveStream] WebSocket attached at /live-stream/ws');
    return wss;
}

module.exports = { router, attachLiveStreamWebSocket };
