const app = getApp();
const { API_BASE } = require('../../config');

Component({

  /**
   * 组件的属性列表
   */
  properties: {
    info: {
      type: Object,
      observer(newVal) {
        this.setData({
          isChoosed: newVal.url === app.globalData.currentPodcast?.url
        })
      }
    },
    loading: false
  },

  /**
   * 组件的初始数据
   */
  data: {
    isPlaying: false,
    isChoosed: false, // 标记是否选中了这个，就是全局正播放或者暂停的那个博客是不是当前这个
  },

  /**
   * 组件的方法列表
   */
  methods: {
    play() {
      this.triggerEvent("play", this.data.info)
    },

    pause() {
      if (this.properties.loading) return;
      const app = getApp();
      if (app.globalData.innerAudioContext) {
        app.globalData.innerAudioContext.pause();
        app.setGlobalData("isPlaying", false)
      }
    },

    restore() {
      if (this.properties.loading) return;
      const app = getApp();
      if (app.globalData.innerAudioContext) {
        app.globalData.innerAudioContext.play();
        app.setGlobalData("isPlaying", true)
      }
    },

    openPlusInfo() {
      wx.request({
        url: `${API_BASE}/poadcast/getPodcastArchive?type=1&podcast_url=` + this.properties.info.url,
        method: 'GET',
        success: (res) => {
          this.triggerEvent("recOpenPlusInfo", { podcastInfo: res.data.info, previewAudio: res.data.previewAudio, from: 'rec' });
        },
        fail: (err) => {
          console.error(err);
        }
      })
    }
  },

  attached() {
    const app = getApp();

    // 订阅全局isPlaying变化
    this._isPlayingHandler = (isPlaying) => {
      // 只有自己才用真正的 isPlaying，否则保持 false
      this.setData({
        isPlaying: this.data.isChoosed ? isPlaying : false
      });
    }
    app.watchGlobalData("isPlaying", this._isPlayingHandler);
    // 订阅播客切换
    this._podcastHandler = (newPodcast) => {
      this.setData({
        isChoosed: this.properties.info.url === app.globalData.currentPodcast?.url
      })
    };
    app.watchGlobalData("currentPodcast", this._podcastHandler);
  },

  detached() {
    app.off("globalData:isPlaying", this._isPlayingHandler);
    app.off("globalData:currentPodcast", this._podcastHandler);
  }
})