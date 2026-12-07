const express = require("express");
const router = express.Router();
const mysqlConnection = require("../../db/connection");
const axios = require("axios");
const { getConfig } = require('../../config/configLoader');

const WECHAT_APP_ID = getConfig("wx.WECHAT_APP_ID");
const WECHAT_APP_SECRET = getConfig("wx.WECHAT_APP_SECRET");

const { issue } = require('../../modules/userSession');

router.post('/login', async (req, res) => {
    if (!req.body.code || typeof req.body.code !== 'string') return res.status(400).json({ status: 'error', message: '缺少微信登录凭证' });
    try {
        const response = await axios.get('https://api.weixin.qq.com/sns/jscode2session', {
            params: { appid: WECHAT_APP_ID, secret: WECHAT_APP_SECRET, js_code: req.body.code, grant_type: 'authorization_code' }, timeout: 8000
        });
        const openid = response.data.openid;
        if (!openid) return res.status(400).json({ status: 'error', message: '微信登录凭证已失效，请重试' });
        await mysqlConnection.execute('ecouterj',
            "INSERT INTO users (wechat_openid, username, avatar_url, created_at, last_login) VALUES (?, '法语听友', '', NOW(), NOW()) ON DUPLICATE KEY UPDATE last_login = NOW()", [openid]);
        const users = await mysqlConnection.execute('ecouterj', 'SELECT wechat_openid, username, avatar_url, created_at FROM users WHERE wechat_openid = ?', [openid]);
        res.json({ status: 'success', userInfo: users[0], openid, ...issue(openid) });
    } catch (_) { res.status(503).json({ status: 'error', message: '登录服务暂不可用，请稍后重试' }); }
});

router.use(require('./account'));

router.get("/play-history-for-userInfo", async (req, res) => {
    const { openid } = req.query;

    if (!openid) {
        return res.status(400).json({ status: "error", message: "Missing openid in query parameters" });
    }

    try {
        // 查询用户的播放历史记录
        const logResult = await mysqlConnection.execute("ecouterj",
            'SELECT * FROM listening_logs WHERE wechat_openid = ?',
            [openid]
        );

        let logsMeta = [];
        if (logResult && logResult.length > 0) {
            logsMeta = await Promise.all(logResult.map(async (log, index) => {
                const podcastResult = await mysqlConnection.execute("ecouterj",
                    'SELECT * FROM podcast_archive WHERE podcast_id = ?',
                    [log.podcast_id]
                );

                return {
                    id: index + 1,
                    completed: log.completed,
                    completed_times: log.completed_times,
                    last_updated: log.last_updated,
                    total_listened_pourcentage: log.total_listened_pourcentage,
                    last_position: log.last_position,
                    subtitle_cursor: log.subtitle_cursor,
                    podcastMeta: {
                        id: podcastResult[0].podcast_id, // 这是个遗留问题，有的地方通过id获取播客信息
                        podcast_id: podcastResult[0].podcast_id,
                        title: podcastResult[0].title,
                        url: podcastResult[0].url,
                        player_url: podcastResult[0].player_url,
                        duration: podcastResult[0].duration,
                        published_at: podcastResult[0].published_at,
                        description: podcastResult[0].description,
                        cover_image: podcastResult[0].cover_image,
                        content_length: podcastResult[0].content_length,
                        site: podcastResult[0].site,
                        direct_url: podcastResult[0].direct_url,
                    }
                };
            }));
        }

        return res.json({ status: "success", logs: logsMeta });
    } catch (error) {
        console.error("Error fetching play history:", error);
        res.status(500).json({ status: "error", message: "Server error" });
    }
});

router.get('/checkVip', async (req, res) => {
    try {
        const { wechat_openid } = req.query;
        if (!wechat_openid) return res.status(400).json({ status: 'error', message: 'missing wechat_openid' });

        let existingRows = await mysqlConnection.execute('ecouterj', 'SELECT vip_expires_at FROM users WHERE wechat_openid = ?', [wechat_openid]);

        const vip_expires_at = existingRows && existingRows[0] ? existingRows[0].vip_expires_at : null;

        return res.status(200).json({ status: 'success', vip_expires_at });
    } catch (err) {
        console.error('checkVip error', err);
        return res.status(500).json({ status: 'error', message: 'server error' });
    }
})

router.post('/checkIn', async (req, res) => {
    try {
        const { wechat_openid, vip_expires_at, now } = req.body;

        await mysqlConnection.execute('ecouterj',
            'UPDATE users SET vip_expires_at = ? WHERE wechat_openid = ?',
            [vip_expires_at, wechat_openid]
        );

        await mysqlConnection.execute('ecouterj',
            'INSERT INTO user_checkins (wechat_openid, sign_date) VALUES (?, ?)',
            [wechat_openid, now]
        );

        return res.status(200).json({ status: 'success' });
    } catch (err) {
        console.error('checkIn error', err);
        return res.status(500).json({ status: 'error', message: 'server error' });
    }
});

module.exports = router;
