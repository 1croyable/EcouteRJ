// app.js
App({
  onLaunch() {
    // 展示本地存储能力
    const logs = wx.getStorageSync('logs') || []
    logs.unshift(Date.now())
    wx.setStorageSync('logs', logs)

    // 登录
    wx.login({
      success: res => {
        // 发送 res.code 到后台换取 openId, sessionKey, unionId
      }
    })
  },
  globalData: {
    userInfo: null,
    currentPodcast: {}, // 正在播放的播客信息
    currentPodcastLog: {},
    innerAudioContext: null, // 全局播放器实例
    isPlaying: false,
    currentTime: { "time": 0, "tourner": false },
    subtitleList: { "newSubtitles": [], "ifRemain": true }, // [{startTime, endTime, transcript}]
    loading: false,
    playedSegments: [],
    played_segments_sec: [],
    saving: false, // 表示当前是否正在保存，如果有就放弃现在的保存过程
    shareIntent: {},
    togglePlayBoardUp: false,
    sessionLogs: [], // { station, segment_start, segment_end, position}
    listening_statistics: {},
    last_listening_statistics_sec: undefined,
  },

  eventBus: {},
  emit(event, data) {
    if (this.eventBus[event]) {
      this.eventBus[event].forEach(fn => fn(data));
    }
  },
  on(event, fn) {
    if (!this.eventBus[event]) this.eventBus[event] = [];
    this.eventBus[event].push(fn);
  },
  off(event, fn) {
    if (this.eventBus[event]) {
      this.eventBus[event] = this.eventBus[event].filter(f => f !== fn);
    }
  },

  setGlobalData(key, value) {
    this.globalData[key] = value;
    this.emit(`globalData:${key}`, value);
  },

  watchGlobalData(key, callback) {
    this.on(`globalData:${key}`, callback);
  },

  record_log_first() {
    const app = getApp();
    if (app.globalData.saving) return;
    else app.globalData.saving = true;
    return new Promise((resolve, reject) => {
      const app = getApp();
      const completed = false;
      const last_position = 0;
      const subtitle_cursor = 0;
      const segment_json = [];
      const completed_times = 0;
      const played_segments_sec = [];
      const total_listened_pourcentage = 0
      const wechat_openid = app.globalData.userInfo.openid;
      const podcast_url = app.globalData.currentPodcast.url;
      const data = { last_position, subtitle_cursor, segment_json, completed_times, completed, played_segments_sec, total_listened_pourcentage, wechat_openid, podcast_url };
      console.log('这是首次播放，需要记录新的数据');
      wx.request({
        url: 'http://127.0.0.1:3000/poadcast/record',
        method: 'POST',
        data,
        success: function (res) {
          app.setGlobalData("currentPodcastLog", res.data.log);
          app.globalData.userInfo.logs = res.data.newLogsMeta;
          console.log('首次记录，修改全局的用户信息', app.globalData.userInfo.logs);
          app.globalData.saving = false;
          resolve(res.data);
        },
        fail: function (err) { app.globalData.saving = false; reject(new Error("请求失败：" + err)); }
      })
    });
  },

  // 记录播放进度，completed一般为false，除非是真的播放完的那一下记录会改成true
  record_log(completed = false, toEnd = false) {
    const app = getApp();
    if (app.globalData.saving) return;
    else app.globalData.saving = true;
    // 异步地发起一个listening_statistics记录
    console.log("listening_statistics", app.globalData.listening_statistics)
    wx.request({
      url: 'http://127.0.0.1:3000/poadcast/saveDailyListening',
      method: 'POST',
      data: {
        'wechat_openid': app.globalData.userInfo.openid,
        'listening_statistics': app.globalData.listening_statistics,
        'category': 'podcast'
      },
      success(res) { console.log('记录当天播放时长成功', res); app.globalData.listening_statistics = {}; app.globalData.last_listening_statistics_sec = undefined; },
      fail: function (err) { console.error(err); app.globalData.listening_statistics = {}; app.globalData.last_listening_statistics_sec = undefined; }
    });

    return new Promise((resolve, reject) => {
      const app = getApp();
      const last_position = toEnd ? 0 : app.globalData.currentTime.time;
      const subtitle_cursor = Math.min(app.globalData.subtitleList.newSubtitles[app.globalData.subtitleList.newSubtitles.length - 1].endTime + 5, app.globalData.currentPodcast.duration);
      const segment_json = app.globalData.playedSegments;
      const completed_times = completed ? app.globalData.currentPodcastLog.completed_times + 1 : app.globalData.currentPodcastLog.completed_times;
      const played_segments_sec = app.globalData.played_segments_sec;
      const total_listened_pourcentage = Math.round(played_segments_sec.reduce((ans, { start, end }) => ans + end - start, 0) * 100 / app.globalData.currentPodcast.duration);
      const wechat_openid = app.globalData.userInfo.openid;
      const podcast_url = app.globalData.currentPodcast.url; // 这个要在后端去寻找podcast_archive表的数据，因为这里的id可能是每日推荐表的id，而我们要的是播客archive表的id
      const data = { last_position, subtitle_cursor, segment_json, completed_times, completed, played_segments_sec, total_listened_pourcentage, wechat_openid, podcast_url };
      wx.request({
        url: 'http://127.0.0.1:3000/poadcast/record',
        method: 'POST',
        data,
        success: function (res) {
          app.setGlobalData("currentPodcastLog", res.data.log);
          app.globalData.userInfo.logs = res.data.newLogsMeta;
          console.log('更新用户播放历史，修改全局的用户信息', app.globalData.userInfo.logs);
          app.globalData.saving = false;
          app.emit("update:userInfo.logs", res.data.newLogsMeta)
          resolve(res.data);
        },
        fail: function (err) { app.globalData.saving = false; console.error("Erreur lors de la récupération des sous-titres", err); }
      })
    })
  },

  async fetchLogs() {
    console.log("进入fetchLogs")
    const app = getApp();
    return new Promise((resolve, reject) => {
      wx.request({
        url: 'http://127.0.0.1:3000/poadcast/fetchLogs?wechat_openid=' + app.globalData.userInfo.openid + '&podcast_url=' + app.globalData.currentPodcast.url,
        method: 'GET',
        success: function (res) {
          if (res.statusCode === 200) {
            app.setGlobalData("currentPodcastLog", res.data.log);
            app.globalData.saving = false;
            console.log("fetchLogs的结果：", res.data)
            resolve(res.data);
          } else {
            app.globalData.saving = false;
            reject(new Error("请求失败："), res);
          }
        },
        fail: function (err) {
          console.error("获取历史记录失败，", err);
          app.globalData.saving = false;
          reject(new Error("请求失败：" + err));
        }
      })
    })
  }
})
