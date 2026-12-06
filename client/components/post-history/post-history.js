const app = getApp();
const { API_BASE } = require('../../config');

Component({

  /**
   * 组件的属性列表
   */
  properties: {
    log: {
      type: Object,
      observer(newVal) {
        this.handleLogChange(newVal);
      }
    },
    loading: false
  },

  /**
   * 组件的初始数据
   */
  data: {
    formattedDuration: "0m0s",
    formattedProgress: "0m0s",
    completed: false,
    completed_times: 0,
    last_updated: '',
    total_listened_pourcentage: 0,
    podcastMeta: {},
    isPlaying: false,
    isChoosed: false
  },

  /**
   * 组件的方法列表
   */
  methods: {
    formatTime(seconds) {
      if (!seconds || seconds <= 0) return "0m0s";

      if (seconds >= 3600) {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const remainingSeconds = seconds % 60;
        return `${hours}h${minutes}m${remainingSeconds}s`;
      } else {
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        return `${minutes}m${remainingSeconds}s`;
      }
    },

    handleLogChange(log) {
      const { completed, completed_times, last_updated, total_listened_pourcentage, podcastMeta, last_position } = log;
      const formattedDuration = this.formatTime(podcastMeta.duration);
      const formattedProgress = this.formatTime(last_position);
      const isChoosed = podcastMeta.url === app.globalData.currentPodcast?.url

      this.setData({
        completed,
        completed_times,
        last_updated,
        total_listened_pourcentage,
        podcastMeta,
        formattedProgress,
        formattedDuration,
        isChoosed
      })
    },

    replay() {
      this.triggerEvent('play', this.properties.log.podcastMeta)
    },

    pause() {
      if (this.properties.loading) return;
      const app = getApp();
      if (app.globalData.innerAudioContext) {
        app.globalData.innerAudioContext.pause();
      }
    },

    restore() {
      if (this.properties.loading) return;
      const app = getApp();
      if (app.globalData.innerAudioContext) {
        app.globalData.innerAudioContext.play();
      }
    },

    showInfo() {
      wx.request({
        url: `${API_BASE}/poadcast/getPodcastArchive?type=1&podcast_url=` + this.properties.log.podcastMeta.url,
        method: 'GET',
        success: (res) => {
          this.triggerEvent("open-info-page", { podcastInfo: res.data.info, previewAudio: res.data.previewAudio, from: 'his' });
        },
        fail: (err) => {
          console.error(err);
        }
      })
    },

    showMoreAction() {
      wx.request({
        url: `${API_BASE}/poadcast/getPodcastArchive?type=2&podcast_url=` + this.properties.log.podcastMeta.url,
        method: 'GET',
        success: (res) => {
          this.triggerEvent("open-more-action", { podcastInfo: res.data.info });
        },
        fail: (err) => {
          console.error(err);
        }
      })
    }
  },

  lifetimes: {
    attached() {
      const app = getApp();

      // 订阅全局currentPodcast变化
      this._podcastHandler = (newPodcast) => {
        this.setData({ isChoosed: app.globalData.currentPodcast?.url === this.properties.log.podcastMeta.url });
      };
      app.watchGlobalData("currentPodcast", this._podcastHandler)

      // 订阅全局isPlaying变化
      this._isPlayingHandler = (isPlaying) => {
        // 只有自己才用真正的 isPlaying，否则保持 false
        this.setData({
          isPlaying: this.data.isChoosed ? isPlaying : false
        });
      }
      app.watchGlobalData("isPlaying", this._isPlayingHandler);
    },

    detached() {
      const app = getApp();
      app.off("globalData:isPlaying", this._isPlayingHandler);
      app.off("globalData:currentPodcast", this._podcastHandler);
    }
  }
})