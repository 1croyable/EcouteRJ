// routes/live.js
const express = require('express');
const http = require('http');
const https = require('https');
const { randomUUID } = require('crypto');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { getConfig } = require('../../config/configLoader');
const mm = require('music-metadata');
const mysqlConnection = require("../../db/connection");

const router = express.Router();
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream');
const { promisify } = require('util');
const pipelineAsync = promisify(pipeline);

const PUBLIC_BASE = getConfig('public.BASE_URL');
const SOCKS_URL = getConfig('public.SOCKS_URL');
// 存储播放直播流的会话
const sessions = new Map();

router.get('/stream', async (req, res) => {
    try {
        const station = req.query.station;
        if (!station) return res.status(400).json({ error: 'missing station' });

        const sid = randomUUID();
        sessions.set(sid, { station, lastRequest: null, createdAt: Date.now() });

        const url = `${PUBLIC_BASE}/live/play/${sid}`;

        return res.json({ sid, url, nowServerTime: Math.floor(Date.now() / 1000) });
    } catch (e) {
        console.error('[live] /stream error', e);
        return res.status(500).json({ error: 'internal' });
    }
});

router.get('/play/:sid', (req, res) => {
    const { sid } = req.params;
    console.log('收到会话', sid, '的播放请求', { remote: req.socket && req.socket.remoteAddress, ua: req.headers['user-agent'] });
    const sess = sessions.get(sid);
    if (!sess) return res.status(404).send('invalid sid');

    const station = sess.station;

    function segmentRangeForTimestamp(tsSec) {
        const start = Math.floor(tsSec / 600) * 600 + 1;
        const end = start + 600 - 1;
        return { start, end };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let targetStart, targetEnd;
    let ifFirstTime = true;

    if (!sess.lastRequest) {
        const wantTs = nowSec - 1200;
        const r = segmentRangeForTimestamp(wantTs);
        targetStart = r.start;
        targetEnd = r.end;
    } else {
        const nextStart = sess.lastRequest + 1;
        targetStart = nextStart;
        targetEnd = targetStart + 600 - 1;
        ifFirstTime = false;
    }

    const fileName = `${targetStart}-${targetEnd}.mp3`;
    const filePath = path.join(__dirname, '..', '..', '..', 'lives', String(station), fileName);

    (async () => {
        try {
            const stats = await fs.promises.stat(filePath);
            if (!stats.isFile()) throw new Error('not a file');

            if (ifFirstTime) {
                // 首次请求，返回单段
                let segDuration = 600;
                const meta = await mm.parseFile(filePath);
                if (meta && meta.format && meta.format.duration) segDuration = Number(meta.format.duration);
                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('Content-Length', stats.size);
                res.setHeader('X-Segment-Duration', String(segDuration));

                sess.lastRequest = targetEnd;
                // 为兼容性同时写入多种起始字段，便于 /session/save 使用
                sess.lastRequestStart = targetStart;
                sess.segment_start = targetStart;
                console.log('正在返回：', { sid, station, file: fileName, size: stats.size, nextLastRequest: sess.lastRequest });

                const stream = fs.createReadStream(filePath);
                stream.on('error', (err) => {
                    console.error('stream error', filePath, err && err.message);
                    try { res.end(); } catch (e) { }
                });
                stream.pipe(res);
                stream.on('end', () => {
                    try { res.end(); } catch (e) { }
                });
                return;
            }

            // 非首次请求：尝试返回前后两段拼接
            const prevStart = targetStart - 600;
            const prevEnd = prevStart + 600 - 1;
            const prevFileName = `${prevStart}-${prevEnd}.mp3`;
            const prevPath = path.join(__dirname, '..', '..', '..', 'lives', String(station), prevFileName);


            const prevStats = await fs.promises.stat(prevPath);
            if (!prevStats.isFile()) throw new Error('not a file');

            // 非首次请求：先在后端合并前后两段为一个临时文件，再一次性返回该临时文件（更可靠）
            try {
                const total = Number(prevStats.size) + Number(stats.size);

                // 准备临时目录
                const tmpDir = path.join(__dirname, '..', '..', '..', 'tempAudios');
                await fs.promises.mkdir(tmpDir, { recursive: true });
                const tmpFilePath = path.join(tmpDir, `${sid}.mp3`);

                // 使用 pipeline 写入 prev 然后 append current，保证顺序且可 await
                try {
                    console.log('[live] 合并开始', { prevSize: prevStats.size, curSize: stats.size, tmpFile: tmpFilePath });
                    // 写入 prev（覆盖或新建）
                    await pipelineAsync(
                        fs.createReadStream(prevPath),
                        fs.createWriteStream(tmpFilePath, { flags: 'w' })
                    );
                    // 追加 current
                    await pipelineAsync(
                        fs.createReadStream(filePath),
                        fs.createWriteStream(tmpFilePath, { flags: 'a' })
                    );
                } catch (mergeErr) {
                    console.error('[live] 合并文件时出错', mergeErr && mergeErr.message);
                    throw mergeErr;
                }

                const tmpStats = await fs.promises.stat(tmpFilePath);
                console.log('[live] 合并完成', { tmpSize: tmpStats.size, expected: total });

                let segDurationPrev = 600;
                let segDurationCur = 600;
                try {
                    const metaPrev = await mm.parseFile(prevPath);
                    if (metaPrev && metaPrev.format && metaPrev.format.duration) segDurationPrev = Number(metaPrev.format.duration);
                } catch (e) { }
                try {
                    const metaCur = await mm.parseFile(filePath);
                    if (metaCur && metaCur.format && metaCur.format.duration) segDurationCur = Number(metaCur.format.duration);
                } catch (e) { }

                const totalDuration = segDurationPrev + segDurationCur;

                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('Content-Length', String(tmpStats.size));
                res.setHeader('X-Segment-Duration', String(totalDuration));

                sess.lastRequest = targetEnd;
                sess.lastRequestStart = targetStart;
                sess.segment_start = targetStart;
                console.log('正在返回合并文件：', { sid, station, tmpFile: tmpFilePath, size: tmpStats.size, nextLastRequest: sess.lastRequest });

                const tmpStream = fs.createReadStream(tmpFilePath);
                tmpStream.on('error', (err) => {
                    console.error('[live] tmpStream error', tmpFilePath, err && err.message);
                    try { res.end(); } catch (e) { }
                });
                tmpStream.pipe(res);
                tmpStream.on('end', async () => {
                    try { res.end(); } catch (e) { }
                    try { await fs.promises.unlink(tmpFilePath); } catch (e) { }
                });
                return;
            } catch (err) {
                console.warn('[live] 合并或读取片段失败', { prevPath, filePath, err: err && err.message });
                return res.status(404).json({ error: 'segment not found', file: fileName });
            }
        } catch (e) {
            console.warn('没有找到对应的音频文件', filePath, e && e.message);
            return res.status(404).json({ error: 'segment not found', file: fileName });
        }
    })();
});

router.post('/delete', (req, res) => {
    const { sid } = req.body;
    if (!sid) {
        return res.status(200).json({ error: 'missing sid' });
    }

    if (sessions.has(sid)) {
        sessions.delete(sid);
        console.log(`[live] 会话 ${sid} 已删除`);
        return res.status(200).json({ message: 'session deleted' });
    } else {
        console.warn(`[live] 会话 ${sid} 不存在`);
        return res.status(404).json({ error: 'session not found' });
    }
});

router.post('/session/save', async (req, res) => {
    try {
        const { wechat_openid, sid, position } = req.body;
        if (!wechat_openid || !sid || position == null) {
            return res.status(400).json({ error: 'missing fields' });
        }

        const sess = sessions.get(sid);
        if (!sess) return res.status(400).json({ error: 'invalid sid' });

        const segment_end = Number(sess.lastRequest);
        const segment_start = Number(sess.lastRequestStart);
        const station = sess.station;

        // 先查询是否存在该 wechat_openid + station 的记录
        const selectSql = `SELECT id FROM live_sessions WHERE wechat_openid = ? AND station = ? LIMIT 1`;
        const rows = await mysqlConnection.execute('ecouterj', selectSql, [wechat_openid, station]);

        if (rows && rows.length > 0) {
            const updateSql = `
                UPDATE live_sessions
                SET segment_start = ?, segment_end = ?, position = ?, updated_at = NOW()
                WHERE wechat_openid = ? AND station = ?
            `;
            await mysqlConnection.execute('ecouterj', updateSql, [segment_start, segment_end, position, wechat_openid, station]);
        } else {
            const insertSql = `
                INSERT INTO live_sessions (wechat_openid, station, segment_start, segment_end, position, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, NOW(), NOW())
            `;
            await mysqlConnection.execute('ecouterj', insertSql, [wechat_openid, station, segment_start, segment_end, position]);
        }

        return res.json({
            station,
            segment_start,
            segment_end,
            position
        });
    } catch (err) {
        console.error('save session error', err);
        return res.status(500).json({ error: 'server error' });
    }
});

router.get('/reload', async (req, res) => {
    const { wechat_openid } = req.query;
    if (!wechat_openid) {
        return res.status(400).json({ error: 'missing wechat_openid' });
    }

    const selectSql = `SELECT segment_start, segment_end, position, station FROM live_sessions WHERE wechat_openid = ?`;
    const rows = await mysqlConnection.execute('ecouterj', selectSql, [wechat_openid]);

    return res.json(rows);
})

module.exports = router;