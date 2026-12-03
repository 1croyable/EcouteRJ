const express = require("express");
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
const router = express.Router();
const mysqlConnection = require("../../db/connection");
const { SubtitleManager } = require("../../modules/SubtitleManager");
const { calculateByteRange } = require("../../utilities/audioCache");
const axios = require("axios");
const https = require("https");
const http = require("http");
const { URL } = require("url");

// const HttpsProxyAgent = require('https-proxy-agent').HttpsProxyAgent;
// const HttpProxyAgent = require('http-proxy-agent').HttpProxyAgent;
// const proxyUrl = 'http://127.0.0.1:7890';

ffmpeg.setFfmpegPath(ffmpegPath);

router.get('/getDailyPoadcastRecommendation', async (req, res) => {
  try {
    const query = "SELECT * FROM daily_podcast_recommendation ORDER BY RAND() LIMIT 10";

    const result = await mysqlConnection.execute("ecouterj", query);

    res.json({ status: "success", podcasts: result });
  } catch (error) {
    console.error("Server error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
})

router.get('/stream', async (req, res) => {
  try {
    const { direct_url, time, duration, content_length } = req.query;
    if (!direct_url) {
      return res.status(400).send('Missing URL parameter');
    }

    // 解码原始 URL
    const decodedUrl = decodeURIComponent(direct_url);
    const targetUrl = direct_url || decodedUrl;

    const totalBytes = Number(content_length);

    // 构造 Range 头：如果传了 time+duration 且拿到 totalBytes，就用 calculateByteRange
    let rangeHeader;
    if (time != null && duration != null && totalBytes) {
      const { start, end } = await calculateByteRange(time, duration, totalBytes);
      rangeHeader = `bytes=${start}-${end}`;
    } else {
      rangeHeader = req.headers.range || 'bytes=0-';
    }

    // 发起代理请求
    const parsed = new URL(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const requestLib = isHttps ? https : http;
    // const agent = isHttps
    //   ? new HttpsProxyAgent(proxyUrl)
    //   : new HttpProxyAgent(proxyUrl);

    // const options = { headers: { Range: rangeHeader }, agent };
    const options = { headers: { Range: rangeHeader } };
    const proxyReq = requestLib.get(targetUrl, options, proxyRes => {
      const headers = {
        'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
        'Content-Length': proxyRes.headers['content-length'] || undefined,
        'Accept-Ranges': proxyRes.headers['accept-ranges'] || 'bytes'
      };
      if (proxyRes.headers['content-range']) {
        headers['Content-Range'] = proxyRes.headers['content-range'];
      }
      res.writeHead(proxyRes.statusCode, headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', err => {
      console.error('Proxy request error:', err);
      res.status(500).send('Audio proxy failed.');
    });
  } catch (err) {
    console.error('Stream route error:', err);
    res.status(500).send('Internal server error');
  }
});

router.get('/teleStream', async (req, res) => {
  try {
    const { direct_url } = req.query;
    if (!direct_url) {
      return res.status(400).send('Missing URL parameter');
    }
    const decodedUrl = decodeURIComponent(direct_url);

    // 用 axios 请求，自动处理重定向
    const response = await axios({
      url: decodedUrl,
      method: 'GET',
      responseType: 'stream',
    });

    // 只设置必要的响应头
    res.setHeader('Content-Type', response.headers['content-type'] || 'audio/mpeg');
    if (response.headers['content-length']) {
      res.setHeader('Content-Length', response.headers['content-length']);
    }
    if (response.headers['accept-ranges']) {
      res.setHeader('Accept-Ranges', response.headers['accept-ranges']);
    }
    if (response.headers['content-range']) {
      res.setHeader('Content-Range', response.headers['content-range']);
    }

    response.data.pipe(res);
    response.data.on('error', err => {
      console.error('Proxy stream error', err);
      if (!res.headersSent) res.status(502).end();
      else res.destroy(err);
    });
  } catch (err) {
    console.error('Stream route error:', err);
    res.status(500).send('Internal server error');
  }
});

router.post('/fetchSubtitles', async (req, res) => {
  try {
    const { audioUrl, startTime, duration } = req.body;

    console.log('获取字幕:', { audioUrl, startTime, duration });

    if (!audioUrl || startTime === undefined || duration === undefined) {
      return res.status(400).json({ error: 'Missing audioUrl, startTime, or duration' });
    }

    const manager = new SubtitleManager(audioUrl);
    const { subtitles, ifRemain } = await manager.fetchSubtitles(startTime, duration);
    res.json({ subtitles, ifRemain });
  } catch (err) {
    console.error('Error in /api/subtitles/fetch endpoint:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/batchTranscribeDaily', async (req, res) => {
  try {
    await SubtitleManager.batchTranscribeLatest();
    res.json({ success: true, message: 'Batch transcription submitted successfully.' });
  } catch (err) {
    console.error('Batch transcription failed:', err);
    res.status(500).json({ success: false, error: 'Batch transcription failed.' });
  }
});

router.post('/record', async (req, res) => {
  try {
    const {
      last_position,
      subtitle_cursor,
      segment_json,
      completed_times,
      completed,
      played_segments_sec,
      total_listened_pourcentage,
      wechat_openid,
      podcast_url
    } = req.body;

    if (!wechat_openid || !podcast_url) {
      return res.status(400).json({ error: 'Missing required fields: wechat_openid or podcast_url' });
    }

    // 查找播客 ID
    const podcastResult = await mysqlConnection.execute("ecouterj",
      'SELECT podcast_id FROM podcast_archive WHERE url = ?',
      [podcast_url]
    );

    if (podcastResult.length === 0) {
      return res.status(404).json({ error: 'Podcast not found' });
    }

    const podcast_id = podcastResult[0].podcast_id;

    // 查找是否已有记录
    const logResult = await mysqlConnection.execute("ecouterj",
      'SELECT * FROM listening_logs WHERE wechat_openid = ? AND podcast_id = ?',
      [wechat_openid, podcast_id]
    );

    if (logResult && logResult.length > 0) {
      // 如果记录存在，更新记录
      await mysqlConnection.execute("ecouterj",
        `UPDATE listening_logs 
         SET last_position = ?, subtitle_cursor = ?, segment_json = ?, completed_times = ?, completed = ?, played_segments_sec = ?, total_listened_pourcentage = ?, last_updated = NOW()
         WHERE wechat_openid = ? AND podcast_id = ?`,
        [
          last_position,
          subtitle_cursor,
          segment_json ? JSON.stringify(segment_json) : null,
          completed_times,
          completed,
          played_segments_sec ? JSON.stringify(played_segments_sec) : null,
          total_listened_pourcentage,
          wechat_openid,
          podcast_id
        ]
      );
      const logResult = await mysqlConnection.execute("ecouterj",
        'SELECT * FROM listening_logs WHERE wechat_openid = ? AND podcast_id = ?',
        [wechat_openid, podcast_id]
      );

      // 更新userInfo中的播放历史
      const playHistoryResponse = await axios.get(`http://127.0.0.1:3000/user/play-history-for-userInfo`, {
        params: { openid: wechat_openid }
      });
      const newLogsMeta = playHistoryResponse.data.logs;

      return res.status(200).json({ message: '更新成功', log: logResult[0], newLogsMeta });
    } else {
      // 如果记录不存在，插入新记录
      await mysqlConnection.execute("ecouterj",
        `INSERT INTO listening_logs 
         (wechat_openid, podcast_id, last_position, subtitle_cursor, segment_json, completed_times, completed, played_segments_sec, total_listened_pourcentage, created_at, last_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          wechat_openid,
          podcast_id,
          last_position,
          subtitle_cursor,
          segment_json ? JSON.stringify(segment_json) : null,
          completed_times,
          completed,
          played_segments_sec ? JSON.stringify(played_segments_sec) : null,
          total_listened_pourcentage
        ]
      );
      // 拿到处理后的记录
      const newLogResult = await mysqlConnection.execute("ecouterj",
        'SELECT * FROM listening_logs WHERE wechat_openid = ? AND podcast_id = ?',
        [wechat_openid, podcast_id]
      );
      // 更新userInfo中的播放历史
      const playHistoryResponse = await axios.get(`http://127.0.0.1:3000/user/play-history-for-userInfo`, {
        params: { openid: wechat_openid }
      });
      const newLogsMeta = playHistoryResponse.data.logs;
      return res.status(201).json({ message: '新记录插入成功', log: newLogResult[0], newLogsMeta });
    }
  } catch (err) {
    console.error('Error in /api/podcast/record endpoint:', err);
    res.status(500).json({ error: '服务端错误' });
  }
});

router.get('/fetchLogs', async (req, res) => {
  try {
    const { wechat_openid, podcast_url } = req.query;

    if (!wechat_openid || !podcast_url) {
      return res.status(400).json({ error: '缺少字段: wechat_openid or podcast_url' });
    }

    // 先查询播客 ID
    const podcastResult = await mysqlConnection.execute("ecouterj",
      'SELECT podcast_id FROM podcast_archive WHERE url = ?',
      [podcast_url]
    );

    if (podcastResult.length === 0) {
      return res.status(400).json({ error: 'Podcast不存在' });
    }
    const podcast_id = podcastResult[0].podcast_id;
    console.log("在fetchLogs中查询到的 podcast_id:", podcast_id);

    const logs = await mysqlConnection.execute("ecouterj",
      'SELECT * FROM listening_logs WHERE wechat_openid = ? AND podcast_id = ?',
      [wechat_openid, podcast_id]
    );
    console.log("查询到的日志:", logs);

    res.status(200).json({ status: 'success', log: logs[0] || {} });
  } catch (err) {
    console.error('Error fetching logs:', err);
    res.status(500).json({ error: '服务端错误' });
  }
});

router.get('/getPodcastArchive', async (req, res) => {
  const { podcast_url, pid, type } = req.query;
  console.log("获取播客归档信息:", { podcast_url, pid, type });
  // type1是更多信息，2是更多操作，3是共享页面需要
  try {
    let podcastResult;
    if (type === '1' || type === '2') {
      podcastResult = await mysqlConnection.execute("ecouterj",
        'SELECT * FROM podcast_archive WHERE url = ?',
        [podcast_url]
      );
    } else if (type === '3') {
      podcastResult = await mysqlConnection.execute("ecouterj",
        'SELECT * FROM podcast_archive WHERE podcast_id = ?',
        [pid]
      );
    } else {
      return res.status(400).json({ error: '缺少字段: podcast_url or pid' });
    }

    if (podcastResult.length === 0) {
      return res.status(404).json({ error: 'Podcast not found' });
    }

    const info = podcastResult[0];

    // type2是不用字幕的
    if (type === '2') { res.status(200).json({ status: 'success', info }); return; }

    // 获取预览字幕
    const subtitleFetchSec = Math.min(30, Math.floor(info.duration * 0.2));
    let previewSubtitles = [];
    const maxPreviewSec = Math.min(25, Math.floor(info.duration * 0.2));

    try {
      // 调用 fetchSubtitles 路由，获取字幕
      const subtitleRes = await axios.post(
        'http://127.0.0.1:3000/poadcast/fetchSubtitles',
        {
          audioUrl: info.url,
          startTime: 0,
          duration: subtitleFetchSec
        }
      );
      let subtitles = subtitleRes.data.subtitles || [];
      // 掐掉多出来的字幕
      if (subtitles.length > 1) {
        previewSubtitles = subtitles.filter(sub => sub.endTime < maxPreviewSec);
      } else {
        previewSubtitles = subtitles;
      }
    } catch (err) {
      console.error('获取预览字幕失败:', err);
      previewSubtitles = [];
    }

    const previewEndSec = Math.round(previewSubtitles[previewSubtitles.length - 1].endTime + 0.5);
    previewSubtitles[previewSubtitles.length - 1].transcript += ' ... ...';
    // 预览音频信息
    const previewAudio = {
      url: info.direct_url,
      start: 0,
      end: previewEndSec,
      duration: previewEndSec,
      previewSubtitles
    };

    res.json({ status: 'success', info, previewAudio });
  } catch (err) {
    console.error('获取播客完整信息时发生错误：', err);
    res.status(500).json({ error: '服务端错误' });
  }
})

router.post('/saveDailyListening', async (req, res) => {
  try {
    const { wechat_openid, category, listening_statistics } = req.body;

    if (!wechat_openid || !category || !listening_statistics || typeof listening_statistics !== 'object') {
      return res.status(400).json({ error: '缺少字段或字段类型错误: wechat_openid / category / listening_statistics' });
    }

    const entries = Object.entries(listening_statistics);

    if (entries.length === 0) {
      return res.status(200).json({ error: 'listening_statistics 为空' });
    }

    const results = [];
    for (const [dateStr, delta] of entries) {
      const add = Number(delta);

      const existing = await mysqlConnection.execute("ecouterj",
        'SELECT duration FROM listening_statistics WHERE wechat_openid = ? AND date = ? AND category = ?',
        [wechat_openid, dateStr, category]
      );

      if (existing.length > 0) {
        const newDuration = existing[0].duration + add;
        await mysqlConnection.execute("ecouterj",
          'UPDATE listening_statistics SET duration = ? WHERE wechat_openid = ? AND date = ? AND category = ?',
          [newDuration, wechat_openid, dateStr, category]
        );
        results.push({ date: dateStr, duration: newDuration, delta: add, action: 'update' });
      } else {
        await mysqlConnection.execute("ecouterj",
          'INSERT INTO listening_statistics (wechat_openid, date, category, duration) VALUES (?, ?, ?, ?)',
          [wechat_openid, dateStr, category, add]
        );
        results.push({ date: dateStr, duration: add, delta: add, action: 'insert' });
      }
    }

    if (results.length === 0) {
      return res.status(400).json({ error: '没有有效的增量数据' });
    }

    res.status(200).json({
      message: '批量保存成功',
      wechat_openid,
      category,
      results
    });
  } catch (err) {
    console.error('Error in /saveDailyListening:', err);
    res.status(500).json({ error: '服务端错误' });
  }
});

router.get('/getStatistics', async (req, res) => {
  try {
    const { wechat_openid, clientToday } = req.query;
    
    if (!wechat_openid || !clientToday) {
      return res.status(400).json({ error: '缺少字段: wechat_openid / clientToday' });
    }

    const today = new Date();
    const day = today.getUTCDay();
    const diffToMonday = (day === 0 ? -6 : 1 - day);
    const monday = new Date(today);
    monday.setUTCDate(today.getUTCDate() + diffToMonday);
    monday.setUTCHours(0, 0, 0, 0);
    const sunday = new Date(monday);
    sunday.setUTCDate(monday.getUTCDate() + 6);

    const fmt = d => d.toISOString().slice(0, 10);
    const weekStart = fmt(monday);
    const weekEnd = fmt(sunday);

    // 查询本周 podcast 和 radio 的数据
    const rows = await mysqlConnection.execute("ecouterj",
      `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS ds, category, duration
       FROM listening_statistics
       WHERE wechat_openid = ? AND date BETWEEN ? AND ?`,
      [wechat_openid, weekStart, weekEnd]
    );

    // 构建 7 天的数组
    const byKey = new Map();
    for (const r of rows) {
      byKey.set(`${r.ds}|${r.category}`, r.duration);
    }

    const podcastArr = [];
    const radioArr = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(Date.UTC(
        monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate() + i, 0, 0, 0, 0
      ));
      const ds = fmt(d);
      const p = byKey.get(`${ds}|podcast`) || 0;
      const r = byKey.get(`${ds}|radio`) || 0;
      podcastArr.push((p / 60).toFixed(1));
      radioArr.push((r / 60).toFixed(1));
    }


    // 播客/电台收听总时长
    const rows2 = await mysqlConnection.execute("ecouterj",
      `SELECT category, SUM(duration) as total_duration FROM listening_statistics
       WHERE wechat_openid = ? GROUP BY category`,
      [wechat_openid]
    );
    const totalPodcast = rows2.find(r => r.category === 'podcast')?.total_duration || 0;
    const totalRadio = rows2.find(r => r.category === 'radio')?.total_duration || 0;

    // 播放完成总次数
    const row3 = await mysqlConnection.execute("ecouterj",
      `SELECT SUM(completed_times) as total_completed FROM listening_logs
       WHERE wechat_openid = ?`,
      [wechat_openid]
    );
    const totalCompleted = row3[0]?.total_completed || 0;

    // 签到情况
    const checkInRows = await mysqlConnection.execute("ecouterj",
      `SELECT * FROM user_checkins 
       WHERE wechat_openid = ?`,
      [wechat_openid]
    );
    const totalCheckIns = checkInRows.length || 0;

    const checkInDates = totalCheckIns > 0 ? checkInRows.map(r => new Date(r.sign_date)) : [];
    const dateObjs = checkInDates.sort((a, b) => a - b);
    console.log("用户所有签到日期:", dateObjs);
    console.log("客户端传来的今天日期:", clientToday);
    let count = 0;
    if (dateObjs.length === 0 || dateObjs[dateObjs.length - 1].toISOString().slice(0, 10) !== clientToday.slice(0, 10)) {
      count = 0;
    } else {
      count = 1; // 最近一天肯定算
      for (let i = dateObjs.length - 1; i > 0; i--) {
        const diffDays = Math.round((dateObjs[i] - dateObjs[i - 1]) / (1000 * 60 * 60 * 24));
        if (diffDays === 1) {
          count += 1;
        } else break;
      }
    }

    res.json({
      status: 'success',
      weekStart,
      weekEnd,
      podcast: podcastArr,
      radio: radioArr,
      totalPodcast: (totalPodcast / 60).toFixed(1) || 0,
      totalRadio: (totalRadio / 60).toFixed(1) || 0,
      totalCompleted,
      totalCheckIns,
      consecutiveCheckIns: count
    });
  } catch (err) {
    console.error('Error in /getStatistics:', err);
    res.status(500).json({ error: '服务端错误' });
  }
});

module.exports = router;