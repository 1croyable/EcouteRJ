// components/play-board/play-board.js
const { API_BASE } = require('../../config');
Component({
  /**
   * 组件的属性列表
   */
  properties: {
    posterUrl: String,
    show: {
      type: Boolean,
      value: false,
      observer(newVal) {
        // 属性 show 改变时触发
        setTimeout(() => {
          this.setData({
            panelY: newVal ? this.data.screenHeight : 0
          });
        }, 100);
      }
    }
  },

  /**
   * 组件的初始数据
   */
  data: {
    screenHeight: 0, // 可滑动区域的高度
    screenWidth: 0, // 可滑动区域的宽度
    loadedPercentage: 0, // 表示已加载的长度
    playedSegments: [], // 表示已播放的位置
    panelY: 0,
    _panelY: 0, // 只记录中间数据而不会影响视图，只有改变y值才会触发动画，改变这个不会
    fautUp: false, // 指示，这一次松手是否要收起
    fautDown: false, // 指示，这一次松手是否要合上
    controlerBottomStyle: "-15px",
    loading: true, // 比如，拉取字幕的时候要等待
    // --------------播放数据--------------
    currentPodcast: {},  // 存放全局的currentPodcast
    currentPodcastLog: {}, // 当前的播放日志
    isPlaying: false, // 存放全局的isPlaying
    currentTimeFormatted: "--:--:--", // 播放进度
    duration: "--:--:--", // 总时间
    activeSubtitleIndex: 0, // 高亮的字幕信息
    subtitles: [],
    ifRemain: false,
    scrollTop: 0, // scroll-view组件的滚动高度
    userScrolling: false, // 当用户正在手动滚动时禁用自动滚动更新
    alignOK: true, // 是否对齐了，只有当：1、用户正在滚动，2、对齐成功 才会显示点击跳转
    showJumpPlay: false, // 是否可以显示跳转按钮在字幕区域
    // 三个区域
    warningAreaLength: 0,
    progressBarFillStyle: '', // 一个线性渐变
    currentProgress: 0, // 百分比，为小圆点移动
    markerPosition: 0, // 百分比，浮标位置
    currentTime: 0, // 与全局的currentTime一样
    actTitle: false,
  },

  /**
   * 组件的方法列表
   */
  methods: {
    // 跳转入警戒区后触发，拉取下一段字幕
    onFetchSubtitle(e) {
      if (this.data.loading) return;
      const { start, duration } = e.detail;
      this.fetchSubtitle(start, duration);
    },

    fetchSubtitle(start, duration) {
      console.log('获取新的字幕中。。。')
      const that = this;
      const app = getApp();
      app.setGlobalData('loading', true);
      // 暂停音频播放
      that.pausePlayback();
      wx.request({
        // url: 'http://192.168.0.106:3000/poadcast/fetchSubtitles',
        // url: 'https://joiecomedy.fun:9002/poadcast/fetchSubtitles',
        url: `${API_BASE}/poadcast/fetchSubtitles`,
        method: 'POST',
        data: {
          audioUrl: that.data.currentPodcast.url,
          startTime: start,
          duration
        },
        success: function (res) {
          if (res.data && res.data.subtitles) {
            const newSubtitles = that.data.subtitles.concat(res.data.subtitles || []).sort((a, b) => a.startTime - b.startTime);
            app.setGlobalData('subtitleList', { newSubtitles, 'ifRemain': res.data.ifRemain });
            console.log('获取到的新字幕：', res.data.subtitles)
          } else {
            console.warn("⚠️ Aucune sous-titre reçue.");
          }
          app.setGlobalData('loading', false);
          that.restore();
        },
        fail: function (err) {
          console.error("Erreur lors de la récupération des sous-titres", err);
          app.setGlobalData('loading', false);
          that.restore();
        }
      });
    },

    // 几个负责控制播放面板上下滑动的函数
    onTouchEnd(e) {
      if (!this.playBoardOpen && this.data._panelY > 150) {
        // 当前是闭合，判断是否要展开
        this.playBoardOpen = true;
        this.setData({
          panelY: this.data.screenHeight,
        });
      } else if (this.playBoardOpen && this.data._panelY < this.data.screenHeight - 250) {
        // 当前是展开，判断是否要闭合
        this.playBoardOpen = false;
        this.setData({
          panelY: 0,
        });
      } else {
        // 回到原位
        if (this.playBoardOpen) {
          this.setData({
            panelY: this.data.screenHeight
          })
        } else if (!this.playBoardOpen) {
          this.setData({
            panelY: 0
          })
        }
      }
    },

    onDragChange(e) {
      // 不触发渲染，只会记录当前的y值
      this.data._panelY = e.detail.y;
    },

    // 暂停播放
    pausePlayback() {
      const app = getApp();

      const audioContext = app.globalData.innerAudioContext;
      if (audioContext) {
        audioContext.pause();
        app.setGlobalData('isPlaying', false)
      }
    },

    // 恢复播放（非跳转）
    restore() {
      const app = getApp();

      const audioContext = app.globalData.innerAudioContext
      if (audioContext) {
        audioContext.play();
      }
    },

    onRotateCouteau() {
      this.rotateCouteau = !this.rotateCouteau;
    },

    // 格式化时间辅助函数
    formatTime(sec) {
      const iso = new Date(sec * 1000).toISOString();
      // ≥1小时显示 "HH:MM:SS"，否则显示 "MM:SS"
      return sec >= 3600 ? iso.substr(11, 8) : iso.substr(14, 5);
    },

    handleMoreActionClick() {
      if (this.data.loading) return;
      // 收起当前面板 -> 展开更多选项（同时传递好信息）
      this.setData({ panelY: 0 });
      this.triggerEvent('playboardMoreActionClick', { 'podcastInfo': this.data.currentPodcast, 'fromBoard': true });
    }
  },

  lifetimes: {
    attached() {
      // 初始化一些变量
      const app = getApp();

      this.rotateCouteau = false;
      this.playBoardOpen = false;
      this.played_segments_sec = app.globalData.played_segments_sec; // 以精确的秒数记录的播放进度

      const currentPodcastLog = app.globalData.currentPodcastLog;
      console.log('初次加载播放面板，先要获取最新的播放历史', currentPodcastLog);

      const that = this;
      // 初始化滑动区域
      const { windowWidth, windowHeight } = wx.getSystemInfoSync();

      this.setData({
        screenHeight: windowHeight,
        screenWidth: windowWidth,
        currentPodcast: app.globalData.currentPodcast,
        isPlaying: app.globalData.isPlaying,
        currentPodcastLog: app.globalData.currentPodcastLog
      })

      // 监听1：进度变化
      this._progressWatcher = ({ time, tourner }) => {
        // 记录用户的每天播放进度, last_listening_statistics_sec默认是undefined
        const date = new Date().toISOString().slice(0,10);
        if(!app.globalData.last_listening_statistics_sec) {
          console.log("初次记录，要初始化")
          // 初次记录，就初始化，这里不用管后端是否已经有记录了，在后端的行为是加上本次的，这只是本次的记录
          app.globalData.last_listening_statistics_sec = time;
          app.globalData.listening_statistics[date] = 0;
        } else {
          // 不是初次记录，就更新时长
          if (!tourner) {
            app.globalData.listening_statistics[date] += Math.abs(app.globalData.last_listening_statistics_sec - time);
          }
          // 如果是跳转过来的，就不用记录，但是要更新上次的位置。
          app.globalData.last_listening_statistics_sec = time;
        }

        // 更新字幕，自动轮播，就算用户正在滚动也是自动高亮下一条，只是不去修改字幕滚动
        // that.updateActiveSubtitle(time);
        // 格式化时间为 "HH:MM:SS" 或 "MM:SS"并跟先给你当前播放进度显示（小圆点+格式化时间+可能的浮标变化）
        const formattedTime = that.formatTime(time);

        // 真实的播放进度比例
        const progressPercentage = time / that.data.currentPodcast.duration * 100;

        // 更新指针位置 markerPosition 作为一个动态分段的标志，就是指针的位置总是按照0.5%的精度移动，1/2f(2x)
        const markerPosition = 0.5 * Math.floor(2 * progressPercentage);
        if (!tourner) {
          // 更新已播放区域的分段情况
          let playedSegments = [...app.globalData.playedSegments];
          const i = playedSegments.findIndex((item) => Math.abs(markerPosition - (item.end + 0.5)) < 0.001);
          if (i !== -1) {
            // 刚好是end的下一个0.5，说明这一次更新可以直接更新，但是如果这一次更新恰好是某一个分段的起始点，那要合并两个分段
            if (i + 1 <= playedSegments.length - 1) {
              // 存在下一个分段，需要判断是否是起始点
              if (playedSegments[i + 1].start === markerPosition) {
                // 合并两个分段
                const left = playedSegments[i];
                const right = playedSegments[i + 1];
                playedSegments.splice(i, 2, { 'start': left.start, 'end': right.end });
              } else {
                playedSegments[i].end = markerPosition;
              }
            } else {
              // 不存在下一个分段，直接加上去
              playedSegments[i].end = markerPosition;
            }
          } else {
            // 没有找到，说明可能是：1、在某个分段中 2、在所有分段外
            if (!playedSegments.some((item) => item.start <= markerPosition && markerPosition <= item.end)) {
              // 在所有分段外，就要另起一个分段
              playedSegments.push({ "start": markerPosition, "end": markerPosition });
              playedSegments.sort((a, b) => a.start - b.start);
            }
            // 在某个分段中，不用管
          }

          // 更新视图和渲染数据
          if (that.rotateCouteau) {
            that.setData({
              currentTime: time,
              currentTimeFormatted: formattedTime,
              currentProgress: progressPercentage,
              playedSegments
            });
          } else {
            that.setData({
              currentTime: time,
              currentTimeFormatted: formattedTime,
              currentProgress: progressPercentage,
              markerPosition,
              playedSegments
            });
            app.globalData.playedSegments = playedSegments;
          }
        } else {
          that.setData({
            currentTime: time,
            currentTimeFormatted: formattedTime,
            currentProgress: progressPercentage,
            markerPosition
          });
        }

        // 计算精确的秒数更新并且判断是否要记录播放完毕
        const played_segments_sec = that.played_segments_sec;
        if (tourner) {
          // 由于跳转而发生的改变，可能会导致新的分段
          if (!played_segments_sec.some(({ start, end }) => { return start <= time && end >= time })) {
            // time不在现有的区间里，说明要重新建立一个新区间，否则什么都不用动
            played_segments_sec.push({ 'start': time, 'end': time });
            played_segments_sec.sort((a, b) => a.start - b.start);
          }
        } else {
          // 自然播放，直接更新区间状态，但是要考虑区间合并
          if (!played_segments_sec.some(({ start, end }) => { return start <= time && end >= time })) {
            // 进入这里，说明：不存在time在某个区间内的情况，可能的原因：1、time自然播放，领先现有区间 2、完全就是一个区间都没有
            if (played_segments_sec.length === 0) {
              // 情况2特殊处理
              played_segments_sec.push({ 'start': time, 'end': time })
              played_segments_sec.sort((a, b) => a.start - b.start);
            } else {
              // 自然播放状态下，当前time应该领先于某一段区间的end一些，找到第一个满足end < time即可
              const index = played_segments_sec.filter(({ start, end }) => end < time).length - 1;
              if (index !== -1) played_segments_sec[index].end = time;
              // 考虑合并
              const problemIdx = played_segments_sec.findIndex(({ start, end }, idx, arr) => {
                return idx + 1 <= arr.length - 1 && end >= arr[idx + 1].start
              });
              if (problemIdx !== -1) {
                const left = played_segments_sec[problemIdx];
                const right = played_segments_sec[problemIdx + 1]
                played_segments_sec.splice(problemIdx, 2, { 'start': left.start, 'end': right.end });
              }
            }
          }
        }

        const totalLength = this.data.playedSegments.reduce((ans, { start, end }) => ans + end - start, 0);
        if (Math.abs(totalLength - 100) < 1) {
          app.globalData.playedSegments = [];
          app.globalData.played_segments_sec = [];
          console.log('完整播放OK，并且是中间播放完的')

          this.setData({playedSegments: [], played_segments_sec: []});
          app.record_log(true);
        }

        // 监听进度条是否进入警戒区域。如果确实进入了警戒区，开始拉取新的一批字幕，前提是现在没有正在拉取
        if (that.data.ifRemain && !that.data.loading && time >= that.data.warningAreaLength) {
          const d = that.data.currentPodcast.duration;
          const start = d * that.data.loadedPercentage / 100;
          const duration = start <= Math.max(d * 0.2, 80)
            ? Math.min(Math.max(d * 0.3, 80), d - start)
            : d - start;
          // console.log(start, duration);
          that.fetchSubtitle(start, duration);
        }
      };
      app.watchGlobalData("currentTime", this._progressWatcher);

      // 监听2：字幕条更新
      this._subtitleListHandler = (data) => {
        // 首先更新内部的字幕
        const subtitleList = data.newSubtitles;
        const ifRemain = data.ifRemain;
        const totalLength = subtitleList.length;
        const totalSubtitleDuration = subtitleList.length !== 0 ? subtitleList[totalLength - 1].endTime : 0;
        const loadedPercentage = ifRemain ? totalSubtitleDuration / that.data.currentPodcast.duration * 100 : 100;
        // 找到警戒区
        const warningAreaLength = totalSubtitleDuration * 0.95;

        that.setData({
          warningAreaLength,
          subtitles: subtitleList,
          loadedPercentage,
          ifRemain
        });
      }
      app.watchGlobalData("subtitleList", this._subtitleListHandler)

      // 监听3：currentPodcast变化
      this._podcastHandler = (newPodcast) => {
        const duration = that.formatTime(newPodcast.duration);
        // 清除字幕
        app.setGlobalData('subtitleList', { 'newSubtitles': [], 'ifRemain': true });

        // 更新本地的currentPodcast，isPlaying播放状态、新的 duration，清除播放状态
        that.setData({
          currentPodcast: app.globalData.currentPodcast,
          isPlaying: app.globalData.isPlaying,
          duration,
          currentProgress: 0,
          markerPosition: 0,
          currentTime: 0,
          warningAreaLength: 0,
          loadedPercentage: 0,
          playedSegments: [],
          actTitle: false
        });
        if (this.t) clearTimeout(this.t);
        this.setData({ actTitle: true });
        this.t = setTimeout(() => {
          clearTimeout(this.t);
          this.t = null;
          this.setData({ actTitle: false });
        }, 8000);
        app.globalData.playedSegments = [];
      };
      app.watchGlobalData("currentPodcast", this._podcastHandler);

      // 监:4：isPlaying变化
      this._isPlayingHandler = (isPlaying) => {
        this.setData({
          isPlaying
        })
      }
      app.watchGlobalData("isPlaying", this._isPlayingHandler)

      // 监听5：降下播放面板
      this._togglePlayBoardUp = (togglePlayBoardUp) => {
        if (togglePlayBoardUp) {
          console.log('外部强制降下播放面板')
          this.playBoardOpen = true;
          this.setData({
            panelY: this.data.screenHeight
          });
        }
      }
      app.watchGlobalData("togglePlayBoardUp", this._togglePlayBoardUp)

      // 监听6：loading状态变化更新
      this._loadingHandler = (loading) => {
        this.setData({
          loading
        })
      }
      app.watchGlobalData("loading", this._loadingHandler)

      // 监听7：播放历史更新
      this._logHandler = (currentPodcastLog) => {
        // 很多属性都可以随着字幕条和时间进度更新而更新
        if (!!currentPodcastLog) {
          const { segment_json, played_segments_sec } = currentPodcastLog;
          this.played_segments_sec = played_segments_sec;
          app.globalData.played_segments_sec = played_segments_sec;
          app.globalData.playedSegments = segment_json;
          this.setData({
            currentPodcastLog,
            playedSegments: segment_json
          })
        } else {
          this.setData({ currentPodcastLog })
        }
      }
      app.watchGlobalData("currentPodcastLog", this._logHandler)
    },

    detached() {
      const app = getApp();
      app.off("globalData:currentTime", this._progressWatcher);
      app.off("globalData:currentPodcast", this._podcastHandler);
      app.off("globalData:subtitleList", this._subtitleListHandler);
      app.off("globalData:isPlaying", this._isPlayingHandler);
      app.off("globalData:togglePlayBoardUp", this._togglePlayBoardUp);
      app.off("globalData:currentPodcastLog", this._logHandler);
    }
  }
})