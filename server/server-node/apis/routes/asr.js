const express = require('express');
const asrManager = require('../../modules/asr/asrManager');

const router = express.Router();

router.get('/health', async (_req, res) => {
    let status = await asrManager.health();
    if (status.status === 'offline') {
        asrManager.ensureStarted().catch(() => { });
        status = { ...status, status: 'starting' };
    }
    res.json(status);
});

router.post('/stream/start', async (req, res) => {
    const { streamId, station } = req.body || {};
    if (!streamId) return res.status(400).json({ error: 'missing streamId' });
    try {
        const data = await asrManager.startStream(String(streamId), String(station || 'FRANCEINFO'));
        res.json(data);
    } catch (err) {
        res.status(503).json({ error: err.message });
    }
});

router.post('/stream/push', express.raw({ type: 'application/octet-stream', limit: '4mb' }), async (req, res) => {
    const streamId = String(req.query.streamId || '');
    const endSec = Number(req.query.endSec || 0);
    if (!streamId || !Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'missing streamId or pcm body' });
    }
    try {
        const data = await asrManager.pushStreamChunk(streamId, req.body, endSec);
        res.json(data);
    } catch (err) {
        res.status(503).json({ error: err.message });
    }
});

router.post('/stream/stop', async (req, res) => {
    const { streamId } = req.body || {};
    if (!streamId) return res.status(400).json({ error: 'missing streamId' });
    const data = await asrManager.stopStream(String(streamId));
    res.json(data);
});

router.post('/transcribe', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' }), async (req, res) => {
    try {
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
            const sr = Number(req.query.sr || 16000);
            const data = await asrManager.transcribeAudioBuffer(req.body, req.get('content-type') || 'application/octet-stream', sr);
            return res.json(data);
        }
        if (req.body && req.body.audioPath) {
            const data = await asrManager.transcribeFile(String(req.body.audioPath));
            return res.json(data);
        }
        return res.status(400).json({ error: 'provide raw audio body or JSON { audioPath }' });
    } catch (err) {
        return res.status(503).json({ error: err.message });
    }
});

module.exports = router;
