const express = require("express");
const router = express.Router();
const mysqlConnection = require("../../db/connection");
const axios = require("axios");
const fs = require('fs');
const path = require('path');
const { getConfig } = require('../../config/configLoader');

const WECHAT_APP_ID = getConfig("wx.WECHAT_APP_ID");
const WECHAT_APP_SECRET = getConfig("wx.WECHAT_APP_SECRET");

router.post("/login", async (req, res) => {
    const { code, username, avatar_url } = req.body;

    if (!code) {
        return res.status(400).json({ status: "error", message: "Missing WeChat login code" });
    }

    try {
        const wechatResponse = await axios.get(
            `https://api.weixin.qq.com/sns/jscode2session?appid=${WECHAT_APP_ID}&secret=${WECHAT_APP_SECRET}&js_code=${code}&grant_type=authorization_code`
        );

        const { openid, session_key } = wechatResponse.data;
        if (!openid) {
            return res.status(400).json({ status: "error", message: "Failed to retrieve OpenID" });
        }

        const existingUser = await mysqlConnection.execute("ecouterj", "SELECT * FROM users WHERE wechat_openid = ?", [openid]);

        if (existingUser.length === 0) {
            await mysqlConnection.execute(
                "ecouterj",
                "INSERT INTO users (wechat_openid, username, avatar_url, created_at, last_login) VALUES (?, ?, ?, NOW(), NOW())",
                [openid, username, avatar_url]
            );

            const userInfo = await mysqlConnection.execute("ecouterj",
                "SELECT * FROM users WHERE wechat_openid = ?",
                [openid]
            );

            return res.json({ status: "success", message: "New user created", userInfo: userInfo[0], openid, logs: [] });
        } else {
            // 在这里就不是第一次登陆了
            await mysqlConnection.execute(
                "ecouterj",
                "UPDATE users SET last_login = NOW() WHERE wechat_openid = ?",
                [openid]
            );

            const playHistoryResponse = await axios.get(`http://127.0.0.1:3000/user/play-history-for-userInfo`, {
                params: { openid }
            });
            const logsMeta = playHistoryResponse.data.logs;

            const userInfo = await mysqlConnection.execute("ecouterj",
                "SELECT * FROM users WHERE wechat_openid = ?",
                [openid]
            );

            return res.json({ status: "success", message: "User info updated", userInfo: userInfo[0], openid, logs: logsMeta });
        }
    } catch (error) {
        console.error("WeChat Login Error:", error);
        res.status(500).json({ status: "error", message: "Server error" });
    }
});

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

router.post('/save-profile', async (req, res) => {
    try {
        const { wechat_openid, userName, avatar_base64 } = req.body;
        if (!wechat_openid) return res.status(400).json({ status: 'error', message: 'missing wechat_openid' });

        // 查找用户是否存在，按 wechat_openid 更新对应记录
        let existingRows = await mysqlConnection.execute('ecouterj', 'SELECT * FROM users WHERE wechat_openid = ? LIMIT 1', [wechat_openid]);
        if (Array.isArray(existingRows) && existingRows.length && Array.isArray(existingRows[0])) existingRows = existingRows[0];
        const existingUser = existingRows && existingRows[0] ? existingRows[0] : null;

        if (!existingUser) {
            return res.status(404).json({ status: 'error', message: 'user not found' });
        }

        let avatarUrl = null;
        if (avatar_base64) {
            const uploadsDir = path.join(__dirname, '..', '..', 'public', 'avatar');
            if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
            const filename = `${wechat_openid}.jpg`;
            const filePath = path.join(uploadsDir, filename);
            const buffer = Buffer.from(avatar_base64, 'base64');
            fs.writeFileSync(filePath, buffer);
            avatarUrl = `https://127.0.0.1:3000/avatar/${filename}`;
        }

        if (avatarUrl) {
            await mysqlConnection.execute('ecouterj',
                'UPDATE users SET avatar_url = ? WHERE wechat_openid = ?',
                [avatarUrl, wechat_openid]
            );
        }

        if (userName) {
            await mysqlConnection.execute('ecouterj',
                'UPDATE users SET username = ? WHERE wechat_openid = ?',
                [userName, wechat_openid]
            );
        }

        return res.status(200).json({ status: 'success', avatarUrl });
    } catch (err) {
        console.error('save-profile error', err);
        return res.status(500).json({ status: 'error', message: 'server error' });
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
