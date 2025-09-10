const app = getApp();

Page({
  data: {
    podcastsRecommended: [],
    podcastHistory: [],
    isReFetchDailyPodcastsClicked: false,
    userInfo: null,
    loading: false, // 标志是否正在加载
    showPlayBoardOneUsed: false, // 仅表示是否显示，不表示展开或收起
    showInfo: false,
    podcastInfo: {},
    previewAudio: {},
    infoStyle: "filter: blur(0); position: absolute; top: 240rpx; left: 0; width: 100vw; height: 100vh; transition: filter 0.8s ease-in-out;",
    infoAnimation: null,
    blackStyle: "opacity: 0;",
    containerSmall: false,
    opacityStyle: 'opacity: 0',
    openFlag: false, // 一个标志位，用于控制信息页是否展开
    showMoreAction: false,
    blackMoreActionStyle: 'opacity: 0; visibility: hidden;',
    moreActionInfo: {},
    existed: true,
    downloading: false,
    downloadProgress: "00",
    downloadProgressWidth: 'width: 0%;'
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad() {
    const app = getApp();
    wx.hideHomeButton();
    await this.fetchDailyPodcasts();
    // 获取全局的播放记录信息
    if (app.globalData.userInfo.logs) {
      const podcastHistory = app.globalData.userInfo.logs;
      this.setData({ podcastHistory: podcastHistory.sort((a, b) => new Date(b.last_updated) - new Date(a.last_updated)).slice(0, 10) })
    }

    this.setData({
      userInfo: app.globalData.userInfo,
    });

    // 添加全局监听器
    this._playboardShowHandler = (showPlayBoardOneUsed) => {
      this.setData({ showPlayBoardOneUsed })
    }
    app.watchGlobalData("showPlayBoardOneUsed", this._playboardShowHandler)
    // 监听全局历史记录更新，这里的触发方式不同，是把组件的函数暴露到app.js，然后在app.js每次记录后都触发一次更新进而调用这个函数
    app.on("update:userInfo.logs", (logs) => {
      console.log("全局userInfo.logs更新")
      this.setData({ podcastHistory: logs.sort((a, b) => new Date(b.last_updated) - new Date(a.last_updated)).slice(0, 10) })
    })

    this._loadingHandler = (loading) => {
      this.setData({
        loading
      })
    }
    app.watchGlobalData("loading", this._loadingHandler)

    // 检测是否有重定向内容(通过分享链接进入)
    if (Object.keys(app.globalData.shareIntent).length > 0) {
      console.log("有重定向内容")
      const info = app.globalData.shareIntent;
      this.play(info);
    }

    this.DL_INDEX_KEY = 'telechargement-audios-soutitres-ECOUTERJ';
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady() {

  },

  /**
   * 生命周期函数--监听页面显示
   */

  reFetchDailyPodcasts() {
    if (this.data.loading) return;
    this.setData({ isReFetchDailyPodcastsClicked: true });
    this.fetchDailyPodcasts();
    setTimeout(() => {
      this.setData({ isReFetchDailyPodcastsClicked: false });
    }, 120);
  },

  fetchDailyPodcasts() {
    const that = this;

    wx.request({
      // url: "https://joiecomedy.fun:9002/poadcast/getDailyPoadcastRecommendation/",
      // url: "http://192.168.0.106:3000/poadcast/getDailyPoadcastRecommendation/",
      url: "http://127.0.0.1:3000/poadcast/getDailyPoadcastRecommendation/",
      method: "GET",
      success(res) {
        if (res.data.status === "success") {
          // 排除当前正在被选中的那个播客
          if (!app.globalData.currentPodcast || Object.keys(app.globalData.currentPodcast).length === 0) {
            that.setData({ podcastsRecommended: res.data.podcasts });
          } else {
            const temp = res.data.podcasts.filter((item) => item.url !== app.globalData.currentPodcast.url);
            temp.unshift(app.globalData.currentPodcast);
            that.setData({ podcastsRecommended: temp })
          }
        } else {
          console.error("Failed to fetch podcasts:", res.data.error);
        }
        console.log('成功获取新的博客列表：', that.data.podcastsRecommended)
      },
      fail(err) {
        console.error("Request failed:", err);
      }
    });
  },

  handlePlayBoardUp() {
    console.log('弹出播放面板')
    app.setGlobalData('showPlayBoardOneUsed', true)
  },

  handleLoadingChange(e) {
    app.setGlobalData('loading', e.detail.state);
  },

  async openInfo(podcastInfo, previewAudio, from) {
    // 根据博客信息查找完播次数
    const completed_times = await new Promise((resolve, reject) => {
      wx.request({
        url: 'http://127.0.0.1:3000/poadcast/fetchLogs?wechat_openid=' + app.globalData.userInfo.openid + '&podcast_url=' + podcastInfo.url,
        method: 'GET',
        success: async (res) => {
          if (res.statusCode === 200) {
            resolve(res.data.log.completed_times);
          } else {
            reject(new Error("请求失败："), res);
          }
        },
        fail: (err) => {
          console.error(err);
        }
      })
    });

    podcastInfo.completed_times = completed_times;

    this.setData({ podcastInfo, previewAudio, openFlag: true });

    // 如果有正在加载的音频，就删除播放器终止播放
    if (this.data.loading) {
      const audio = app.globalData.innerAudioContext;
      if (audio) {
        audio.stop();
        audio.destroy();
        app.globalData.innerAudioContext = null;
      }
      this.setData({ loading: false });
    }
    // 操控info的位置和大小
    this.left = 0;
    this.top = 0;

    switch (from) {
      case 'his':
        const index1 = app.globalData.userInfo.logs.findIndex((val) => val.podcastMeta.url === podcastInfo.url);
        this.left = 25 + 221 * index1 + 'rpx;';
        this.top = '240rpx;';
        this.width = '196rpx;';
        this.height = '288rpx;';
        break;
      case 'more':
        this.left = '40vw;';
        this.top = '60vh;';
        this.width = '196rpx;';
        this.height = '288rpx;';
        break;
      case 'rec':
        const index2 = this.data.podcastsRecommended.findIndex((val) => val.url === podcastInfo.url);
        this.left = '25rpx;';
        this.top = 660 + 238 * index2 + 'rpx;';
        this.width = '150rpx;';
        this.height = '210rpx;';
        break;
      default:
        console.error('错误的from参数');
        return;
    }

    const infoStyle = "position: absolute; top: " + this.top + "left: " + this.left + "width: " + this.width + " height: " + this.height + "filter: blur(5px); transition: filter 0.8s ease-in-out;";
    const blackStyle = "opacity: 1;"
    const opacityStyle = "opacity: 1;"

    // 显示info的页面
    this.setData({ showInfo: true, infoStyle, blackStyle, containerSmall: true, opacityStyle });

    // 动画放大，从模糊变清晰，放大时移动到左上角覆盖整个屏幕
    const animation = wx.createAnimation({
      duration: 250,
      timingFunction: "cubic-bezier(.19,.53,.25,.75)"
    });

    animation
      .top(0)
      .left(0)
      .width("100%")
      .height("100%")
      .step();

    this.setData({
      infoAnimation: animation.export()
    });

    setTimeout(() => {
      // 保持展开
      this.setData({
        infoStyle: "filter: blur(0); position: absolute; top: 240rpx; left: 0; width: 100vw; height: 100vh; transition: filter 0.8s ease-in-out;",
        infoAnimation: null
      });
    }, 250);

    setTimeout(() => {
      this.setData({
        blackStyle: "opacity: 0;"
      })
    }, 100);
  },

  async handleInfoOpen(e) {
    const { podcastInfo, previewAudio, from } = e.detail;

    await this.openInfo(podcastInfo, previewAudio, from);
  },

  handleInfoClose() {
    const left = this.left;
    const top = this.top;
    const width = this.width;
    const height = this.height;

    // 淡出遮罩
    this.setData({ blackStyle: "opacity: 1;", openFlag: false });
    setTimeout(() => {
      this.setData({ containerSmall: false });
      // 创建反向动画：从全屏收缩到初始大小和位置
      const animation = wx.createAnimation({
        duration: 250,
        timingFunction: "cubic-bezier(.19,.53,.25,.75)"
      });
      animation
        .left(`${left}`)
        .top(`${top}`)
        .width(`${width}`)
        .height(`${height}`)
        .step();

      // 设置动画并保持收起状态
      this.setData({
        infoAnimation: animation.export(),
        infoStyle: "filter: blur(0); position: absolute; top: " + this.top + "left: " + this.left + "width: " + this.width + "height: " + this.height + "transition: filter 0.8s ease-in-out;",
        opacityStyle: 'opacity: 0'
      });

      setTimeout(() => {
        this.setData({
          showInfo: false,
          infoAnimation: null,
        });
      }, 200);
    }, 50);
  },

  onShareAppMessage(res) {
    if (res.from !== 'button') return;
    const { pid, site, title, cover } = res.target.dataset;
    let imageUrl = cover;

    if (typeof cover === 'string' && cover.startsWith('data:image')) {
      const fs = wx.getFileSystemManager();
      fs.unlink({ filePath: this.filePath });
      const m = /^data:image\/(\w+);base64,/.exec(cover);
      const ext = m ? m[1].toLowerCase() : 'png';
      this.filePath = `${wx.env.USER_DATA_PATH}/share_tmp.${ext === 'jpeg' ? 'jpg' : ext}`;
      const base64Data = cover.replace(/^data:image\/\w+;base64,/, '');
      try {
        fs.writeFileSync(this.filePath, base64Data, 'base64');
        imageUrl = this.filePath;
      } catch (e) {
        console.error('writeFileSync error:', e);
      }
    }
    return {
      title: `${site}: ${title}`,
      path: `/pages/share-detail/index?pid=${pid}`,
      imageUrl
    };
  },

  onShareTimeline() {
    const s = this.data.sharePayload || {};
    console.log(s)
    return {
      title: s.title || 'EcouteRJ',
      query: s.pid ? `pid=${encodeURIComponent(s.pid)}` : '',
      imageUrl: s.cover || ''
    };
  },

  handlePlayEvent(e) {
    const info = e.detail;
    this.play(info);
  },

  async play(info) {
    if (this.data.loading) return;

    if (info.url === app.globalData.currentPodcast.url) {
      // 现在加载的播放器正是被点击的播放器，就不要重置播放器了，继续播放即可
      if (!app.globalData.isPlaying) {
        app.globalData.innerAudioContext.play();
      } else {
        // 如果是没有播放，play后会自动下拉播放面板，如果是有正在播放的内容，就要自己下拉面板
        app.setGlobalData('togglePlayBoardUp', true);
      }
    } else {
      // 播放覆盖：先把上一次的播放彻底重置，并更新全局播放状态，这个时候如果是跳转播放，那么应该自动降下播放面板
      if (app.globalData.innerAudioContext) {
        // 先把全局 isPlaying 置为 false
        app.setGlobalData('isPlaying', false);
        await app.record_log();
        // 卸载旧播放器的事件
        const oldCtx = app.globalData.innerAudioContext;
        // 依次卸载回调
        oldCtx.offPlay();
        oldCtx.offPause();
        oldCtx.offStop();
        oldCtx.offEnded();
        // 停止并销毁
        oldCtx.stop();
        oldCtx.destroy();
        app.globalData.innerAudioContext = null;
      }

      console.log("播放按钮被点击，点击的播客是：", info);
      app.setGlobalData('currentPodcast', info);
      app.setGlobalData('loading', true);
      // 获取历史记录
      const logData = await app.fetchLogs();
      let currentPodcastLog = null;
      if (!logData.log || Object.keys(logData.log).length === 0) {
        const { log } = await app.record_log_first();
        currentPodcastLog = log;
      } else currentPodcastLog = logData.log;
      console.log("日志数据:", currentPodcastLog);

      // 设置一个新的播放器，但是要考虑是否已下载
      const pid = info.podcast_id || info.id;
      let subtitles = [];
      let audioSrc = undefined;
      let ifRemain = false;

      const { existed, item } = this.hasDownloaded(pid);
      console.log(pid, existed, item);
      if (existed) {
        console.log('这个音频的url的音频已经加载过了，所以直接播放')
        // 直接加载已存在的内容
        const { audioPath, subsPath } = item;
        // —— 离线模式 —— 
        // 读取本地字幕文件
        audioSrc = audioPath;

        const fsm = wx.getFileSystemManager();
        subtitles = await new Promise((resolve, reject) => {
          fsm.readFile({
            filePath: subsPath,
            encoding: 'utf8',
            success(res) {
              resolve(JSON.parse(res.data));
            },
            fail(err) {
              reject(err);
            }
          });
        });
      } else {
        const podcast = app.globalData.currentPodcast;
        const sourceUrl = podcast.direct_url;
        const startTime = 0;
        const duration = podcast.duration;
        const content_length = podcast.content_length;

        const params = [
          `direct_url=${encodeURIComponent(sourceUrl)}`,
          `time=${startTime}`,
          `duration=${duration}`,
          `content_length=${content_length}`
        ].join('&');

        // const streamUrl = `http://192.168.0.106:3000/poadcast/stream?${params}`;
        // const streamUrl = `https://joiecomedy.fun:9002/poadcast/stream?${params}`;
        audioSrc = `http://127.0.0.1:3000/poadcast/stream?${params}`;

        const res = await new Promise((resolve, reject) => {
          wx.request({
            // url: 'http://192.168.0.106:3000/poadcast/fetchSubtitles',
            // url: 'https://joiecomedy.fun:9002/poadcast/fetchSubtitles',
            url: 'http://127.0.0.1:3000/poadcast/fetchSubtitles',
            method: 'POST',
            data: {
              audioUrl: info.url,
              startTime: 0,
              duration: Math.max(Math.max(info.duration * 0.2, 80), currentPodcastLog.subtitle_cursor)
            },
            success: function (res) {
              if (res.data && res.data.subtitles) {
                resolve(res.data)
              } else {
                console.warn("⚠️ Aucune sous-titre reçue.");
              }
            },
            fail: function (err) {
              console.error("Erreur lors de la récupération des sous-titres", err);
              reject(err)
            }
          });
        });
        subtitles = res.subtitles;
        ifRemain = res.ifRemain;
      }

      app.setGlobalData('subtitleList', { 'newSubtitles': subtitles, 'ifRemain': ifRemain });
      app.setGlobalData('highlightedSubtitleIndex', 0);
      const audio = wx.createInnerAudioContext();
      audio.src = audioSrc;
      this.configureAudio(audio);
      this.handlePlayBoardUp();
      app.globalData.innerAudioContext = audio;
      audio.play();
    }
  },

  async configureAudio(audio) {
    const that = this;
    // 自定义属性，表示是否已经加载过记录了
    audio.hasLoadedLastPosition = false;

    audio.onPlay(() => {
      app.setGlobalData("isPlaying", true);
      app.setGlobalData("togglePlayBoardUp", true);
    });
    audio.onPause(() => {
      console.log("暂停播放");
      app.record_log();
      app.setGlobalData("isPlaying", false);
    });
    audio.onEnded(() => {
      app.setGlobalData('isPlaying', false);
      const playedSegments = app.globalData.playedSegments;
      const totalLength = playedSegments.reduce((ans, { start, end }) => ans + end - start, 0);
      if (Math.abs(totalLength - 100) < 1) {
        app.globalData.playedSegments = [];
        app.globalData.played_segments_sec = [];
        console.log('完整播放OK')
        app.record_log(true, true);
      } else {
        app.record_log(false, true);
      }
    });
    audio.onTimeUpdate(() => {
      app.setGlobalData("currentTime", { 'time': audio.currentTime, 'tourner': false }); // 更新全局的播放进度
    });
    audio.onError((err) => {
      console.error("播放错误", err);
      wx.showToast({ title: '播放失败', icon: 'none' });
      app.setGlobalData('isPlaying', false)
      app.record_log();
    });
    audio.onCanplay(() => {
      app.setGlobalData('loading', false)

      // 检查是否有 last_position 并跳转
      if (app.globalData.currentPodcastLog && !app.globalData.currentPodcastLog.completed && app.globalData.currentPodcastLog.last_position > 0 && !audio.hasLoadedLastPosition) {
        console.log(`跳转到上次播放位置: ${app.globalData.currentPodcastLog.last_position} 秒`);
        audio.hasLoadedLastPosition = true;
        audio.seek(app.globalData.currentPodcastLog.last_position);
      }

      // 如果moreAction是显示的，那么就退出
      if (this.data.showMoreAction) {
        this.closeMoreAction();
      }
    })
    audio.onSeeked(() => {
      console.log("跳转完成");
      app.setGlobalData("currentTime", { 'time': audio.currentTime, 'tourner': true });
    });

    app.globalData.innerAudioContext = audio;
  },

  hasDownloaded(pid) {
    try {
      const list = wx.getStorageSync(this.DL_INDEX_KEY) || [];
      const idx = list.findIndex(it => it.pid === pid);
      return { existed: idx !== -1, item: list[idx] };
    } catch {
      return false;
    }
  },

  handleMoreAction(e) {
    const { podcastInfo, fromBoard } = e.detail;
    this.fromBoard = fromBoard || false;
    console.log('信息：', podcastInfo);
    const { existed } = this.hasDownloaded(podcastInfo.podcast_id);
    console.log(existed)

    this.setData({ showMoreAction: true, blackMoreActionStyle: 'opacity: 1; visibility: visible;', moreActionInfo: podcastInfo, existed });
  },

  closeMoreAction() {
    if (this.data.downloading) return;
    if (this.fromBoard) {
      app.setGlobalData('togglePlayBoardUp', true);
      this.fromBoard = false;
    }
    this.setData({ showMoreAction: false, blackMoreActionStyle: 'opacity: 0; visibility: hidden;', moreActionInfo: {}, existed: true, downloading: false, downloadProgress: '00', downloadProgressWidth: 'width: 0%;' });
  },

  async handleMoreActionBtnClick(e) {
    const type = e.target.dataset.type;
    const info = this.data.moreActionInfo;
    if (type === "1") {
      if (this.data.downloading || this.data.existed) return;
      const pid = info.podcast_id;

      try {
        this.setData({ downloading: true, downloadProgress: '00', downloadProgressWidth: 'width: 0%;' });
        const subtitles = await this.fetchMetaByUrl(info.url);
        console.log('收到', subtitles.length, '条字幕')

        const audioTempPath = await this.downloadWithProgress(info.direct_url, p => {
          let progress = p < 100 ? p : 99;
          progress = progress.toString().padStart(2, '0');
          this.setData({ downloadProgress: progress, downloadProgressWidth: `width: ${p * 90 / 100}%;` });
        });
        console.log('音频下载完成，临时音频路径：', audioTempPath)

        const audioSavedPath = await this.saveTempFile(audioTempPath);
        console.log('音频保存完整')

        const subsSavedPath = await this.writeSubtitlesToFile(pid, subtitles);

        this.addToDownloadIndex({
          pid,
          info,
          audioPath: audioSavedPath,
          subsPath: subsSavedPath,
          savedAt: Date.now()
        });

        wx.showToast({ title: 'Téléchargé', icon: 'success' });
        setInterval(() => {
          this.setData({ downloading: false, existed: true, downloadProgress: '00', downloadProgressWidth: 'width: 0vw;' });
        }, 450);
      } catch (err) {
        console.error('Téléchargement échoué', err);
        wx.showToast({ title: 'Échec du téléchargement', icon: 'error' });
        this.setData({ downloading: false, downloadProgress: '00', downloadProgressWidth: 'width: 0%;' });
      }
    } else if (type === "2") {
      wx.request({
        url: 'http://127.0.0.1:3000/poadcast/getPodcastArchive?type=1&podcast_url=' + info.url,
        method: 'GET',
        success: async (res) => {
          const podcastInfo = res.data.info;
          const previewAudio = res.data.previewAudio;
          await this.openInfo(podcastInfo, previewAudio, 'more');
          this.closeMoreAction();
        },
        fail: (err) => {
          console.error(err);
        }
      })
    } else if (type === "3") {
      this.closeMoreAction();
      this.play(info);
    }
  },

  fetchMetaByUrl(url) {
    const reqUrl = `http://127.0.0.1:3000/poadcast/fetchSubtitles`;
    return new Promise((resolve, reject) => {
      wx.request({
        url: reqUrl,
        method: 'POST',
        data: {
          audioUrl: url,
          startTime: 0,
          duration: this.data.moreActionInfo.duration
        },
        success: function (res) {
          if (res.data && res.data.subtitles) {
            resolve(res.data.subtitles.sort((a, b) => a.startTime - b.startTime))
          } else {
            console.warn("⚠️ Aucune sous-titre reçue.");
          }
        },
        fail: reject
      });
    });
  },

  downloadWithProgress(direct_url, onProgress) {
    const streamUrl = `http://127.0.0.1:3000/poadcast/teleStream?direct_url=${encodeURIComponent(direct_url)}`;

    return new Promise((resolve, reject) => {
      const task = wx.downloadFile({
        url: streamUrl,
        timeout: 5 * 60 * 1000,
        success: (res) => {
          if ((res.statusCode === 200 || res.statusCode === 206) && res.tempFilePath) {
            resolve(res.tempFilePath);
          } else {
            reject(new Error('downloadFile status ≠ 200'));
          }
        },
        fail: (err) => {
          console.log('下载失败', err);
          reject();
        }
      });
      task.onProgressUpdate?.((e) => {
        onProgress?.(e.progress || 0);
      });
    });
  },

  saveTempFile(tempPath) {
    return new Promise((resolve, reject) => {
      wx.getFileSystemManager().saveFile({
        tempFilePath: tempPath,
        success: (res) => {
          if (res.savedFilePath) resolve(res.savedFilePath);
          else reject(new Error('saveFile sans savedFilePath'));
        },
        fail: reject
      });
    });
  },

  writeSubtitlesToFile(pid, subtitles) {
    return new Promise((resolve, reject) => {
      const fsm = wx.getFileSystemManager();
      const base = `${wx.env.USER_DATA_PATH}/subs`;
      const filePath = `${base}/subs_${encodeURIComponent(pid)}.json`;

      fsm.access({
        path: base,
        success() {
          doWrite();
        },
        fail() {
          fsm.mkdir({
            dirPath: base,
            recursive: true,
            success() {
              doWrite();
            },
            fail(err) {
              reject(err);
            }
          });
        }
      });

      function doWrite() {
        try {
          const dataStr = JSON.stringify(subtitles);
          fsm.writeFile({
            filePath,
            data: dataStr,
            encoding: 'utf8',
            success() {
              resolve(filePath);
            },
            fail(err) {
              reject(err);
            }
          });
        } catch (e) {
          reject(e);
        }
      }
    });
  },

  addToDownloadIndex(item) {
    try {
      const list = wx.getStorageSync(this.DL_INDEX_KEY) || [];
      list.unshift(item);
      wx.setStorageSync(this.DL_INDEX_KEY, list);
      console.log('创建新的保存数据缓存', wx.getStorageSync(this.DL_INDEX_KEY))
    } catch (e) {
      console.warn('Échec maj index local', e);
    }
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide() {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload() {

  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh() {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {

  }
})