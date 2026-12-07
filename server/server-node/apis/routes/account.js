const express = require('express');
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const db = require('../../db/connection');
const { requireUser } = require('../../modules/userSession');
const router = express.Router();
const batches = new Map();
const VALID_STATIONS = new Set(['FRANCEINFO', 'FRANCEINTER', 'FRANCEMUSIQUE', 'FRANCECULTURE', 'MOUV', 'FIP']);
let stationTableReady = null;

function ensureStationTable() {
    if (!stationTableReady) {
        stationTableReady = db.execute('ecouterj', `
            CREATE TABLE IF NOT EXISTS radio_station_statistics (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                wechat_openid VARCHAR(64) NOT NULL,
                date DATE NOT NULL,
                station VARCHAR(32) NOT NULL,
                duration INT NOT NULL DEFAULT 0,
                words INT NOT NULL DEFAULT 0,
                UNIQUE KEY uniq_user_date_station (wechat_openid, date, station)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
        `).catch((err) => { stationTableReady = null; throw err; });
    }
    return stationTableReady;
}

router.use(['/summary', '/activity', '/profile', '/avatar'], requireUser);

router.get('/summary', async (req, res) => {
    const today = String(req.query.today || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isFinite(Date.parse(today))) return res.status(400).json({ status: 'error', message: '日期无效' });
    try {
        await ensureStationTable();
        const [totals, days, users, stationTotals, stationDays] = await Promise.all([
            db.execute('ecouterj', 'SELECT category, SUM(duration) AS seconds FROM listening_statistics WHERE wechat_openid = ? GROUP BY category', [req.wechatOpenid]),
            db.execute('ecouterj', "SELECT DATE_FORMAT(date, '%Y-%m-%d') AS day, category, SUM(duration) AS seconds FROM listening_statistics WHERE wechat_openid = ? AND date BETWEEN DATE_SUB(?, INTERVAL 6 DAY) AND ? GROUP BY date, category", [req.wechatOpenid, today, today]),
            db.execute('ecouterj', 'SELECT total_words FROM users WHERE wechat_openid = ?', [req.wechatOpenid]),
            db.execute('ecouterj', 'SELECT station, SUM(duration) AS seconds, SUM(words) AS words FROM radio_station_statistics WHERE wechat_openid = ? GROUP BY station', [req.wechatOpenid]),
            db.execute('ecouterj', "SELECT DATE_FORMAT(date, '%Y-%m-%d') AS day, station, SUM(duration) AS seconds, SUM(words) AS words FROM radio_station_statistics WHERE wechat_openid = ? AND date BETWEEN DATE_SUB(?, INTERVAL 6 DAY) AND ? GROUP BY date, station", [req.wechatOpenid, today, today])
        ]);
        const total = { radio: 0, podcast: 0, words: Number(users[0]?.total_words) || 0 };
        for (const row of totals) if (row.category === 'radio' || row.category === 'podcast') total[row.category] = Number(row.seconds) || 0;
        res.json({ status: 'success', total, days, stationTotals, stationDays });
    } catch (_) { res.status(500).json({ status: 'error', message: '统计暂时无法加载' }); }
});

router.post('/activity', async (req, res) => {
    const { id, days } = req.body;
    const entries = days && typeof days === 'object' && !Array.isArray(days) ? Object.entries(days) : [];
    if (typeof id !== 'string' || !id || id.length > 100 || !entries.length || entries.length > 366 || entries.some(([day, value]) =>
        !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || !value ||
        ['radio', 'podcast', 'words'].some(key => !Number.isFinite(value[key]) || value[key] < 0 || value[key] > 31536000) || !Number.isInteger(value.words))) {
        return res.status(400).json({ status: 'error', message: '统计数据无效' });
    }
    const key = `${req.wechatOpenid}:${id}`;
    if (!batches.has(key)) {
        const work = (async () => {
            await ensureStationTable();
            const connection = await db.createPool('ecouterj').getConnection();
            try {
                await connection.beginTransaction();
                await connection.execute('SELECT user_id FROM users WHERE wechat_openid = ? FOR UPDATE', [req.wechatOpenid]);
                let words = 0;
                for (const [day, value] of entries) {
                    words += value.words;
                    for (const category of ['radio', 'podcast']) {
                        if (!value[category]) continue;
                        const [rows] = await connection.execute('SELECT duration FROM listening_statistics WHERE wechat_openid = ? AND date = ? AND category = ? LIMIT 1', [req.wechatOpenid, day, category]);
                        if (rows.length) await connection.execute('UPDATE listening_statistics SET duration = duration + ? WHERE wechat_openid = ? AND date = ? AND category = ? LIMIT 1', [value[category], req.wechatOpenid, day, category]);
                        else await connection.execute('INSERT INTO listening_statistics (wechat_openid, date, category, duration) VALUES (?, ?, ?, ?)', [req.wechatOpenid, day, category, value[category]]);
                    }
                    if (value.stations && typeof value.stations === 'object') {
                        for (const [stRaw, stVal] of Object.entries(value.stations)) {
                            const st = String(stRaw || '').toUpperCase();
                            if (!VALID_STATIONS.has(st) || !stVal) continue;
                            const dur = Math.max(0, Math.round(Number(stVal.duration) || 0));
                            const w = Math.max(0, Math.round(Number(stVal.words) || 0));
                            if (!dur && !w) continue;
                            await connection.execute(
                                'INSERT INTO radio_station_statistics (wechat_openid, date, station, duration, words) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE duration = duration + VALUES(duration), words = words + VALUES(words)',
                                [req.wechatOpenid, day, st, dur, w]
                            );
                        }
                    }
                }
                if (words) await connection.execute('UPDATE users SET total_words = COALESCE(total_words, 0) + ? WHERE wechat_openid = ?', [words, req.wechatOpenid]);
                await connection.commit();
            } catch (error) { await connection.rollback(); throw error; }
            finally { connection.release(); }
        })();
        batches.set(key, { work, time: Date.now() });
    }
    try {
        await batches.get(key).work;
        for (const [batchKey, value] of batches) if (Date.now() - value.time > 86400000) batches.delete(batchKey);
        res.json({ status: 'success' });
    } catch (_) {
        batches.delete(key);
        res.status(500).json({ status: 'error', message: '统计尚未同步，请稍后重试' });
    }
});

router.post('/profile', async (req, res) => {
    const username = String(req.body.username || '').trim();
    if (!username || [...username].length > 24) return res.status(400).json({ status: 'error', message: '昵称请输入 1–24 个字' });
    try {
        await db.execute('ecouterj', 'UPDATE users SET username = ? WHERE wechat_openid = ?', [username, req.wechatOpenid]);
        res.json({ status: 'success', username });
    } catch (_) { res.status(500).json({ status: 'error', message: '昵称保存失败' }); }
});

router.post('/avatar', express.raw({ type: 'application/octet-stream', limit: '2mb' }), async (req, res) => {
    const buffer = req.body;
    if (!Buffer.isBuffer(buffer)) return res.status(400).json({ status: 'error', message: '头像格式无效' });
    let extension;
    if (buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) extension = 'jpg';
    else if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) extension = 'png';
    else if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') extension = 'webp';
    if (!extension) return res.status(400).json({ status: 'error', message: '请选择 JPG、PNG 或 WebP 头像' });
    try {
        const directory = path.join(__dirname, '../../public/avatar');
        const filename = `${crypto.createHash('sha256').update(req.wechatOpenid).digest('hex').slice(0, 24)}.${crypto.randomBytes(6).toString('hex')}.${extension}`;
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(path.join(directory, filename), buffer);
        const avatar_url = `/avatar/${filename}`;
        await db.execute('ecouterj', 'UPDATE users SET avatar_url = ? WHERE wechat_openid = ?', [avatar_url, req.wechatOpenid]);
        res.json({ status: 'success', avatar_url });
    } catch (_) { res.status(500).json({ status: 'error', message: '头像上传失败' }); }
});

module.exports = router;
