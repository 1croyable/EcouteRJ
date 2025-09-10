// pages/radios/radios.js
const app = getApp();

Page({

  /**
   * 页面的初始数据
   */
  data: {
    color: '#FFCA28',
    playingName: 'FRANCEINFO',
    stations: [
      { id: 1, station: "FRANCEINFO", color: "#FFCA28", shadow_color: "#FFCA28" },
      { id: 2, station: "FRANCEINTER", color: "#D32F2F", shadow_color: "#B71C1C" },
      { id: 3, station: "FRANCEMUSIQUE", color: "#D81B60", shadow_color: "#880E4F" },
      { id: 4, station: "FRANCECULTURE", color: "#8E24AA", shadow_color: "#4A148C" },
      { id: 5, station: "MOUV", color: "#66BB6A", shadow_color: "#2E7D32" },
      { id: 6, station: "FIP", color: "#FF5722", shadow_color: "#C41C00" }
    ],
    moveY: '0px',
    loading: false,
    activeStation: '',
    progressTotalDuration: 1,
    playedTime: 0,
    formattedTime: '',
    isPlaying: false,
    usePositionProgress: false,
    positionProgress: 0,
  },

  handleTouchStart(e) {
    // 记录开始拖动状态
    this.setData({ usePositionProgress: true });
    // 保存起始播放状态，供 end 时恢复
    this._wasPlayingBeforeDrag = this.data.isPlaying;
    if (this.data.isPlaying && this.audio) this.audio.pause();

    // 记录初始信息
    this.touchStartPosition = e.touches[0].clientX;
    const pct = (this.touchStartPosition - this.progressLeft) / this.progressLength * 100;
    const clamped = Math.max(0, Math.min(100, pct));
    this.touchCurrentPercentage = clamped;
    this.setData({ positionProgress: clamped });
  },

  handleTouchMove(e) {
    if (!this.data.usePositionProgress) return;
    const x = e.touches[0].clientX;
    let pct = (x - this.progressLeft) / this.progressLength * 100;
    pct = Math.max(0, Math.min(100, pct));
    this.touchCurrentPercentage = pct;
    this.setData({ positionProgress: pct });
    // 变化时间显示

    const time = this.data.progressTotalDuration * pct / 100;
    this.deltaTime = Math.abs(time - this.data.progressTotalDuration);
    const formattedTime = this.formatTime(this.deltaTime);
    this.setData({ formattedTime })
  },

  record_listening_statistics() {
    console.log("listening_statistics", app.globalData.listening_statistics)
    wx.request({
      url: 'http://127.0.0.1:3000/poadcast/saveDailyListening',
      method: 'POST',
      data: {
        'wechat_openid': app.globalData.userInfo.openid,
        'listening_statistics': app.globalData.listening_statistics,
        'category': 'radio'
      },
      success(res) { console.log('记录当天播放时长成功', res); app.globalData.listening_statistics = {}; app.globalData.last_listening_statistics_sec = undefined; },
      fail: function (err) { console.error(err); app.globalData.listening_statistics = {}; app.globalData.last_listening_statistics_sec = undefined; }
    });
  },

  handleTouchEnd() {
    if (!this.data.usePositionProgress) return;
    // 计算最终百分比（优先用 touchCurrentPercentage）
    const pct = this.touchCurrentPercentage;
    const total = this.data.progressTotalDuration || 1;
    const targetTime = Math.max(0, Math.min(total - 1, pct / 100 * total));
    this.deltaTime = -Math.abs(targetTime - total);

    app.globalData.last_listening_statistics_sec = targetTime;

    // 复原 UI 模式
    this.setData({ usePositionProgress: false, positionProgress: 0, playedTime: targetTime, formattedTime: this.formatTime(-this.deltaTime) });

    // 跳转并根据拖前播放状态决定是否播放
    try {
      if (this.audio) {
        this.audio.seek(targetTime);
        if (this._wasPlayingBeforeDrag) {
          this.audio.play();
        } else {
          // 保持暂停状态
          this.setData({ isPlaying: false });
        }
      }
    } catch (e) {
      console.warn('seek/play 失败', e);
    }

    // 清理临时字段
    this._wasPlayingBeforeDrag = false;
    this.touchStartPosition = null;
    this.touchCurrentPercentage = null;
  },

  retour() {
    if (this.data.usePositionProgress) return;
    const audio = this.audio;
    const target = this.data.progressTotalDuration - 1;
    audio.seek(target);
    app.globalData.last_listening_statistics_sec = target;
    if (this.data.isPlaying) {
      this.setData({ formattedTime: '' });
    } else {
      audio.play();
      this.setData({ formattedTime: '' });
    }
  },

  formatTime(sec) {
    if (sec < 1) return '';
    else {
      const iso = new Date(sec * 1000).toISOString();
      // ≥1小时显示 "HH:MM:SS"，否则显示 "MM:SS"
      const str = sec >= 3600 ? iso.substr(11, 8) : iso.substr(14, 5);
      return '- ' + str;
    }
  },

  handleDernier5() {
    if (!this.audio || this.data.playedTime - 5 <= 0 || this.data.usePositionProgress) return;
    const audio = this.audio;
    const currentTime = audio.currentTime;
    const target = Math.max(0, currentTime - 5);
    this.deltaTime -= Math.abs(currentTime - target);
    audio.seek(target);
    const formattedTime = this.formatTime(Math.abs(this.deltaTime));

    app.globalData.last_listening_statistics_sec = target;

    this.setData({ formattedTime, playedTime: target });
  },

  handleAvant5() {
    if (!this.audio || this.deltaTime >= 0 || this.data.playedTime + 5 >= this.data.progressTotalDuration || this.data.usePositionProgress) return;
    const audio = this.audio;
    const currentTime = audio.currentTime;
    const target = Math.min(this.data.progressTotalDuration - 1, currentTime + 5);
    this.deltaTime += Math.abs(currentTime - target);
    audio.seek(target);
    const formattedTime = this.formatTime(Math.abs(this.deltaTime));

    app.globalData.last_listening_statistics_sec = target;

    this.setData({ formattedTime, playedTime: target });
  },

  togglePlay() {
    if (!this.audio || this.data.usePositionProgress) return;
    if (!this.data.isPlaying) {
      this.audio.play();
    } else {
      // 暂停，并且记录时长
      this.audio.pause();
    }
  },

  _teardownAudio() {
    if (!this.audio) return;
    this.destroying = true;
    this.canLoadNextSeg = false;
    this.endManually = true;

    if (this.playerTimer) {
      clearInterval(this.playerTimer);
      this.playerTimer = null;
    }

    this.deltaTime = 0;
    this.setData({
      progressTotalDuration: 1,
      playedTime: 0,
      formattedTime: '',
      isPlaying: false,
      usePositionProgress: false,
      positionProgress: 0
    })

    this.record_listening_statistics();

    try {
      try { this.audio.stop(); } catch (e) { }
      this.audio.destroy();
      this.setData({ isPlaying: false })
      wx.request({
        url: 'http://127.0.0.1:3000/live/delete',
        method: 'POST',
        data: { sid: this.sid },
        success() { console.log('删除本地播放器和后端session【成功】'); },
        fail(err) { console.log('删除本地播放器和后端session【失败】', err) }
      })
      const fsm = wx.getFileSystemManager();
      if (this.localFile) {
        try { fsm.unlinkSync && fsm.unlinkSync(this.localFile); } catch (e) { console.error(e) }
      }
      if (this.nextPath && this.nextPath !== this.localFile) {
        try { fsm.unlinkSync && fsm.unlinkSync(this.nextPath); } catch (e) { console.error(e) }
      }
    } catch (e) {
      console.warn('[live] safe destroy error', e);
    } finally {
      this.audio = null;
    }
  },

  async downloadNextSeg(){
    wx.request({
      url: that.liveUrl,
      method: 'GET',
      responseType: 'arraybuffer',
      success(res) {
        if (res.statusCode !== 200 || !res.data) {
          console.error('[live] download failed', res.statusCode);
          that.downloadingNext = false;
          return;
        }

        const expectedSize = Number(res.header['content-length'] || res.header['Content-Length'] || res.header['Content-length'] || res.header['x-segment-size'] || 0);
        const bufferSize = (res.data && res.data.byteLength) || 0;
        console.log('[live] 下载到内存 bytes:', bufferSize, '期望 Content-Length:', expectedSize);

        // 写入原本的本地文件.tmp，等待替换原来的url
        const newPath = that.localFile.replace(/-\d+\.mp3$/, '-' + (that.lastAudioDuration.length - 1) + '.mp3');
        const fsm = wx.getFileSystemManager();

        // 先检查内存大小是否与 header 匹配
        if (expectedSize && bufferSize && expectedSize !== bufferSize) {
          console.error('[live] 内存大小与 header 不匹配，放弃写入', { expectedSize, bufferSize });
          that.downloadingNext = false;
          return;
        }

        fsm.writeFile({
          filePath: newPath,
          data: res.data,
          encoding: 'binary',
          success() {
            // 写入成功后再读取本地文件信息进行最终比对
            fsm.getFileInfo({
              filePath: newPath,
              success(info) {
                const fileSize = info.size;
                console.log('[live] tmp 写入后文件大小:', fileSize, '期望:', expectedSize, '内存:', bufferSize);

                that.nextPath = newPath;
                const segDurHeader = res.header['x-segment-duration'] || res.header['X-Segment-Duration'];
                that.lastAudioDuration.push(Number(segDurHeader || 600));
                that.canLoadNextSeg = true;
                that.downloadingNext = false;
                console.log('新的lastAudioDuration已更新，', that.lastAudioDuration, 'newPath: ', newPath);
              },
              fail(err) {
                console.error('[live] getFileInfo failed', err);
                try {
                  fsm.unlink({
                    filePath: that.nextPath,
                    success() { },
                    fail() { }
                  });
                } catch (e) { }
                that.downloadingNext = false;
                that.setData({ activeStation: '' });
              }
            });
          },
          fail(err) { console.error(err); that.downloadingNext = false; that.setData({ activeStation: '' }); }
        });
      },
      fail(err) { console.error(err); that.downloadingNext = false; that.setData({ activeStation: '' }); }
    });
  },

  async handlePlay(e) {
    console.log("ecouter被点击")
    const that = this;
    if (that.data.loading) return;
    const station = e.currentTarget.dataset.station;
    console.log("执行播放准备阶段，被点击的站点：", station, '下面检查是否有现存的播放器');
    that.setData({ loading: true, activeStation: station });

    try {
      if (that.audio) {
        console.log("检查到有现存的播放器，先记录当前信息")
        // 记录当前的播放信息
        await new Promise((resolve, reject) => {
          wx.request({
            url: 'http://127.0.0.1:3000/live/session/save',
            method: 'POST',
            data: {
              wechat_openid: app.globalData.userInfo.openid,
              sid: that.sid,
              position: that.data.playedTime
            },
            success: (res) => {
              console.log("记录当前的播放信息 【成功】，下面保存到本地")
              const { station, segment_start, segment_end, position } = res.data;
              const idx = app.globalData.sessionLogs.findIndex((val) => val.station === station);
              if (idx === -1) {
                app.globalData.sessionLogs.push(res.data);
              } else {
                app.globalData.sessionLogs[idx].segment_start = segment_start;
                app.globalData.sessionLogs[idx].segment_end = segment_end;
                app.globalData.sessionLogs[idx].position = position;
              }
              console.log("记录完成，现在的记录是：", app.globalData.sessionLogs, '下面删除播放器')
              that._teardownAudio();
              resolve();
            },
            fail(err) { console.error(err) }
          })
        })
      } else {
        console.log("没有现存播放器")
      }

      // 显示历史记录
      console.log("当前的历史记录：", app.globalData.sessionLogs)
      const currentStationLog = app.globalData.sessionLogs.find((val) => val.station === station);
      console.log("被点击的站点的记录信息是：", currentStationLog)

      // 请求后端创建 session 并拿到 sid 和 play url
      const streamResp = await new Promise((resolve, reject) => {
        wx.request({
          url: 'http://127.0.0.1:3000/live/stream',
          method: 'GET',
          data: { station: station },
          success: res => resolve(res.data || {}),
          fail: reject,
        });
      });

      const { sid, url, nowServerTime } = streamResp;
      if (!sid || !url) throw new Error('invalid stream response');
      else console.log("请求后端创建 session 并拿到 sid 和 play url 【成功】 sid是：", sid, 'url是：', url)

      that.audio = wx.createInnerAudioContext();
      that.audio.autoplay = false;
      that.audio.obeyMuteSwitch = false;

      function _createTimer() {
        if (!that.playerTimer) {
          console.log("创建新的interval")
          // 开始播放后打开一个计时器，这个计时器在第一次的时候是0，第二次的时候应该是第一个10分钟音频的结束位置，比如可能是605秒位置，所以我们用数组[0, d1, d2, ...]
          that.playerTime = that.lastAudioDuration[that.segmentCount];
          that.setData({ progressTotalDuration: that.playerTime + 1 });
          that.playerTimer = setInterval(() => {
            // 重新设置时间
            that.playerTime++;
            console.log('现在的播放进度：', that.data.playedTime, "播放器的总长", that.data.progressTotalDuration, "前端的比例", that.data.playedTime / that.data.progressTotalDuration * 100 + '%')
            that.setData({ progressTotalDuration: that.playerTime + 1 })

            // 如果是暂停的，而且没有被点击，就要更新progressTotalDuration
            if (!that.data.isPlaying && !that.data.usePositionProgress) {
              that.deltaTime -= 1;
              const formattedTime = that.formatTime(Math.abs(that.deltaTime));
              that.setData({ formattedTime })
            }

            // 如果是正在拖动进度条，就要更新时间显示，先拿到当前位置，然后根据百分比计算时间
            if (that.data.usePositionProgress) {
              const touchCurrentPercentage = that.touchCurrentPercentage;
              const time = that.data.progressTotalDuration * touchCurrentPercentage / 100;
              that.deltaTime = -Math.abs(time - that.data.progressTotalDuration);
              const formattedTime = that.formatTime(-that.deltaTime);
              that.setData({ formattedTime })
            }

            // 如果时间到达警戒线，就拉取新的10分钟
            if (that.audio && !that.destroying) {
              const duration = that.audio.duration

              if (duration > 0 && that.playerTime >= duration - 60 && !that.downloadingNext && !that.canLoadNextSeg) {
                that.downloadingNext = true;
                that.lastPosition = duration; // 上一个位置一定是duration，因为是这一段播放完才加载下一段
                console.log('接近尾部，开始获取下一段');

                try {
                  // 用 wx.request 下载（后端会在非首次返回时返回前后两段的合并）
                  wx.request({
                    url: that.liveUrl,
                    method: 'GET',
                    responseType: 'arraybuffer',
                    success(res) {
                      if (res.statusCode !== 200 || !res.data) {
                        console.error('[live] download failed', res.statusCode);
                        that.downloadingNext = false;
                        return;
                      }

                      const expectedSize = Number(res.header['content-length'] || res.header['Content-Length'] || res.header['Content-length'] || res.header['x-segment-size'] || 0);
                      const bufferSize = (res.data && res.data.byteLength) || 0;
                      console.log('[live] 下载到内存 bytes:', bufferSize, '期望 Content-Length:', expectedSize);

                      // 写入原本的本地文件.tmp，等待替换原来的url
                      const newPath = that.localFile.replace(/-\d+\.mp3$/, '-' + (that.lastAudioDuration.length - 1) + '.mp3');
                      const fsm = wx.getFileSystemManager();

                      // 先检查内存大小是否与 header 匹配
                      if (expectedSize && bufferSize && expectedSize !== bufferSize) {
                        console.error('[live] 内存大小与 header 不匹配，放弃写入', { expectedSize, bufferSize });
                        that.downloadingNext = false;
                        return;
                      }

                      fsm.writeFile({
                        filePath: newPath,
                        data: res.data,
                        encoding: 'binary',
                        success() {
                          // 写入成功后再读取本地文件信息进行最终比对
                          fsm.getFileInfo({
                            filePath: newPath,
                            success(info) {
                              const fileSize = info.size;
                              console.log('[live] tmp 写入后文件大小:', fileSize, '期望:', expectedSize, '内存:', bufferSize);

                              that.nextPath = newPath;
                              const segDurHeader = res.header['x-segment-duration'] || res.header['X-Segment-Duration'];
                              that.lastAudioDuration.push(Number(segDurHeader || 600));
                              that.canLoadNextSeg = true;
                              that.downloadingNext = false;
                              console.log('新的lastAudioDuration已更新，', that.lastAudioDuration, 'newPath: ', newPath);
                            },
                            fail(err) {
                              console.error('[live] getFileInfo failed', err);
                              try {
                                fsm.unlink({
                                  filePath: that.nextPath,
                                  success() { },
                                  fail() { }
                                });
                              } catch (e) { }
                              that.downloadingNext = false;
                              that.setData({ activeStation: '' });
                            }
                          });
                        },
                        fail(err) { console.error(err); that.downloadingNext = false; that.setData({ activeStation: '' }); }
                      });
                    },
                    fail(err) { console.error(err); that.downloadingNext = false; that.setData({ activeStation: '' }); }
                  });
                } catch (err) {
                  console.error('[live] 替换并重启播放失败', err);
                  that.downloadingNext = false;
                  that.setData({ activeStation: '' });
                }
              }
            }
          }, 1000);
        }
      }

      function _onAudioEnd() {
        if (that.onChanging) return;
        console.log('触发onEnd回调, that.canLoadNextSeg（标记是否可以加载下一段）和that.endManually（是否内部代码手动停止）: ', that.canLoadNextSeg, that.endManually)
        if (that.canLoadNextSeg && !that.endManually) {
          console.log("可以加在下一段，并且不是内部代码手动停止，执行加载逻辑")
          that.onChanging = true;
          if (that.playerTimer) {
            clearInterval(that.playerTimer);
            that.playerTimer = null;
          }
          that.setData({ loading: true });
          try {
            const fsm = wx.getFileSystemManager();
            // 删除本地文件 => 让localFile指向新文件
            console.log("先删除本地文件 that.localFile", that.localFile);
            console.log("先看一下两个文件的差别")
            const nextData = fsm.readFileSync(that.nextPath);
            const currData = fsm.readFileSync(that.localFile);
            console.log('下一段音频的数据：', nextData);
            console.log("上一段音频的数据：", currData);

            fsm.unlink({
              filePath: that.localFile,
              success() {
                console.log("删除本地文件成功，接下去从只要切换localfile的指向即可")
                that.localFile = that.nextPath;
                // 重建播放器
                console.log('localFile指向切换成功，可以开始重建播放器，先要手动停止当前播放器，销毁前音频长度：', that.audio.duration)
                const currData = fsm.readFileSync(that.localFile);
                console.log("播放源的localFile音频的数据：", currData);

                that.endManually = true;
                that.nextPath = null;
                that.audio.stop();
                that.audio.destroy();
                console.log("成功销毁播放器，开始重建");
                that.endManually = false;

                const seekSeconds = that.lastPosition - that.lastAudioDuration[that.segmentCount];
                that.segmentCount++;

                // 重建播放器并从断点处播放
                that.audio = wx.createInnerAudioContext();
                that.audio.autoplay = false;
                that.audio.obeyMuteSwitch = false;
                that.audio.hasLoadedLastPosition = false;

                that.audio.onError(err => {
                  console.error('播放出错', err);
                  that._teardownAudio && that._teardownAudio();
                });

                that.audio.onCanplay(() => {
                  if (!that.audio.hasLoadedLastPosition) {
                    that.audio.hasLoadedLastPosition = true;
                    that.playerTime = seekSeconds;
                    that.audio.seek(seekSeconds);
                  }
                });

                that.audio.onPlay(() => {
                  that.setData({ isPlaying: true, formattedTime: '', loading: false })
                  console.log("【后续音频】开始播放, that.audio.duration", that.audio.duration)
                  _createTimer();
                });

                that.audio.onPause(() => {
                  that.setData({ isPlaying: false })
                })

                that.audio.onEnded(() => {
                  that.setData({ isPlaying: false })
                  _onAudioEnd();
                })

                that.audio.onTimeUpdate(() => {
                  const time = that.audio.currentTime;
                  that.setData({ playedTime: that.audio.currentTime });

                  const date = new Date().toISOString().slice(0,10);
                  if(!app.globalData.last_listening_statistics_sec) {
                    // 初次记录，就初始化，这里不用管后端是否已经有记录了，在后端的行为是加上本次的，这只是本次的记录
                    app.globalData.last_listening_statistics_sec = time;
                    app.globalData.listening_statistics[date] = 0;
                  } else {
                    // 不是初次记录，就更新时长
                    app.globalData.listening_statistics[date] += Math.abs(app.globalData.last_listening_statistics_sec - time);
                    app.globalData.last_listening_statistics_sec = time;
                  }
                })

                console.log("设置that.audio.src = that.localFile", '准备从', seekSeconds, 's 开始播放，再看一下localFile的数据信息');
                console.log("新的音频位置：", that.localFile)
                const currData2 = fsm.readFileSync(that.localFile);
                console.log(currData2);

                that.audio.src = that.localFile;
                that.canLoadNextSeg = false;
                that.audio.play();
              },
              fail(err) { console.error(err); that._teardownAudio(); }
            });
          } catch (e) { console.error('apply tmp failed', e); that._teardownAudio(); }
          finally {
            that.onChanging = false;
          }
        } else {
          console.error('继续加载失败')
          that.setData({ activeStation: '', loading: false });
          that._teardownAudio();
        }
      }

      that.audio.onPlay(() => {
        console.log("【第一个音频】开始播放")
        that.setData({ isPlaying: true })
        if (that.data.loading) that.setData({ loading: false });
        _createTimer();
      });

      that.audio.onCanplay(() => {
        if (currentStationLog && !that.audio.hasLoadedLastPosition) {
          const { segment_start, segment_end, position } = currentStationLog;
          if (nowServerTime - 1200 >= segment_start && nowServerTime - 1200 <= segment_end) {
            // 在范围内，需要跳转
            const seekSeconds = segment_start + position;
            // 如果实在太近了，说明前一次播放拉取了但是没执行，比如600秒，播放到580，这一次就要先拉取一下以便播放到末尾直接跳转，这一次是第一次拉取，仍然是600秒音频，这一次的拉取正常进行过了已经，后端已经记录过1次拉取，然后这就相当于提前拉好再放了而已，如果拉到的没播，不要紧，后端记录了20分钟的拉取还是对的，下一次还是这
            console.log("需要跳转到", seekSeconds)
            if (segment_end - seekSeconds < 60) {

            }

            that.audio.hasLoadedLastPosition = true;
            that.playerTime = seekSeconds;
            that.audio.seek(seekSeconds);
          }
        }
      })

      that.audio.onError(err => {
        console.error('播放出错', err);
        this.setData({ activeStation: '' });
        that._teardownAudio && that._teardownAudio();
      });

      that.audio.onEnded(() => {
        that.setData({ isPlaying: false })
        _onAudioEnd();
      })

      that.audio.onPause(() => {
        that.setData({ isPlaying: false })
      })

      that.audio.onTimeUpdate(() => {
        const time = that.audio.currentTime;
        that.setData({ playedTime: time });

        const date = new Date().toISOString().slice(0,10);
        if(!app.globalData.last_listening_statistics_sec) {
          // 初次记录，就初始化，这里不用管后端是否已经有记录了，在后端的行为是加上本次的，这只是本次的记录
          app.globalData.last_listening_statistics_sec = time;
          app.globalData.listening_statistics[date] = 0;
        } else {
          // 不是初次记录，就更新时长
          app.globalData.listening_statistics[date] += Math.abs(app.globalData.last_listening_statistics_sec - time);
          app.globalData.last_listening_statistics_sec = time;
        }
      })

      const fsm = wx.getFileSystemManager();
      that.localFile = `${wx.env.USER_DATA_PATH}/live_${sid}-0.mp3`;

      // 下载首段并写入本地
      console.log("配置音频完成，下载首段并写入本地 that.localFile: ", that.localFile);
      await new Promise((resolve, reject) => {
        wx.request({
          url: url,
          method: 'GET',
          responseType: 'arraybuffer',
          success(res) {
            if (res.statusCode !== 200 || !res.data) {
              return reject(new Error('download failed: ' + res.statusCode));
            }
            console.log("第一次下载【成功】，接下来记录到本地that.localFile")
            fsm.writeFile({
              filePath: that.localFile,
              data: res.data,
              encoding: 'binary',
              success() {
                console.log("后端返回的时长", Number((res.header['x-segment-duration'] || res.header['X-Segment-Duration'])));
                that.lastAudioDuration = [0, Number((res.header['x-segment-duration'] || res.header['X-Segment-Duration']) || 600)];
                console.log('记录成功，', that.lastAudioDuration[1], '是第一段10分钟音频的真实长度')
                resolve(that.localFile);
              },
              fail(err) { reject(err); that.setData({ activeStation: '' }); }
            });
          },
          fail(err) { reject(err); that.setData({ activeStation: '' }); }
        });
      });

      // 记录一些信息
      that.sid = sid;
      that.liveUrl = url;
      that.segmentCount = 0; // 从0开始计数
      that.lastPosition = 0;

      // 播放
      console.log("准备完成，开始播放加载")
      that.audio.src = that.localFile;
      that.audio.play();
    } catch (err) {
      console.error('播放流程出错', err && (err.message || err));
      that._teardownAudio && that._teardownAudio();
      if (that.data.loading) that.setData({ loading: false });
      this.setData({ activeStation: '' });
    }
  },

  handleMovableViewChange(e) {
    const { y, source } = e.detail;

    if (source === 'friction') {
      const currentTime = e.timeStamp;

      if (this.timer) {
        clearTimeout(this.timer);
      }

      this.timer = setTimeout(() => {
        if (this.timeStamp === currentTime) {
          const startYMap = this.data.stations.map((val, index) => - index * 0.75 * this.windowHeight);
          let bestIndex = 0;
          let temp = Infinity;
          startYMap.forEach(((val, index) => {
            const curr = Math.abs(val - y);
            if (curr < temp) {
              temp = curr;
              bestIndex = index;
            }
          }))
          this.setData({ moveY: startYMap[bestIndex], color: this.data.stations[bestIndex].color, playingName: this.data.stations[bestIndex].station });
        }
      }, 38);

      this.timeStamp = currentTime;
    }
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad(options) {
    const { windowWidth, windowHeight } = wx.getSystemInfoSync();
    this.windowHeight = windowHeight
    this.deltaTime = 0; // 显示用户的时间偏移量
    this.progressLength = windowWidth * 0.78 * 0.95 * 0.93;
    this.progressLeft = windowWidth / 2 - this.progressLength / 2;
    this.endManually = false;
    wx.request({
      url: 'http://127.0.0.1:3000/live/reload?wechat_openid=' + app.globalData.userInfo.openid,
      method: 'GET',
      success(res) {
        app.globalData.sessionLogs = res.data;
        console.log("app.globalData.sessionLogs", app.globalData.sessionLogs);
      },
      fail(err) { console.error(err) }
    })
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady() {

  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    wx.hideHomeButton();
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
    if (this.audio && this.sid) {
      wx.request({
        url: 'http://127.0.0.1:3000/live/session/save',
        method: 'POST',
        data: {
          wechat_openid: app.globalData.userInfo.openid,
          sid: this.sid,
          position: this.data.playedTime
        },
        success() { },
        fail(err) { console.error(err) }
      });
    }
    this._teardownAudio();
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

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage() {

  }
})