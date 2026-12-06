const express = require('express');
const asr = require('../../modules/asr/asrManager');

const router = express.Router();

router.get('/health', async (_req, res) => {
    const status = await asr.health();
    if (status.status === 'offline') {
        asr.ensureStarted().catch(() => { });
        return res.json({ ...status, status: 'starting' });
    }
    res.json(status);
});

router.post('/stream/start', async (req, res) => {
    const { streamId, station = 'FRANCEINFO' } = req.body || {};
    if (!streamId) return res.status(400).json({ error: 'missing streamId' });
    try { res.json(await asr.startStream(String(streamId), String(station))); }
    catch (err) { res.status(503).json({ error: err.message }); }
});

router.post('/stream/push', express.raw({ type: 'application/octet-stream', limit: '4mb' }), async (req, res) => {
    const streamId = String(req.query.streamId || '');
    if (!streamId || !Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'missing streamId or pcm body' });
    }
    try { res.json(await asr.pushStreamChunk(streamId, req.body, Number(req.query.endSec || 0))); }
    catch (err) { res.status(503).json({ error: err.message }); }
});

router.post('/stream/stop', async (req, res) => {
    const { streamId } = req.body || {};
    if (!streamId) return res.status(400).json({ error: 'missing streamId' });
    res.json(await asr.stopStream(String(streamId)));
});

router.post('/transcribe', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' }), async (req, res) => {
    try {
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
            return res.json(await asr.transcribeAudioBuffer(req.body, req.get('content-type') || 'application/octet-stream', Number(req.query.sr || 16000)));
        }
        if (req.body && req.body.audioPath) {
            return res.json(await asr.transcribeFile(String(req.body.audioPath)));
        }
        res.status(400).json({ error: 'provide raw audio body or JSON { audioPath }' });
    } catch (err) {
        res.status(503).json({ error: err.message });
    }
});

module.exports = router;
