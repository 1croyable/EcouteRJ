const app = getApp();
const { API_BASE } = require('../../config');

Page({
  data: {
    podcastInfo: {},
    previewAudio: {}
  },

  async onLoad(options) {
    wx.hideHomeButton();
    const { pid } = options;
    app.globalData.shareIntent = { pid };
    if (!pid) {
      wx.showToast({ title: 'Lien invalide', icon: 'none' });
      return;
    }

    try {
      // 获取信息并修改重定向内容
      const { info, previewAudio } = await this.fetchPodcastInfo(pid);
      app.globalData.shareIntent = info;

      this.setData({
        podcastInfo: info,
        previewAudio
      })
    } catch (e) {
      wx.showToast({ title: 'Chargement échoué', icon: 'none' });
    }
  },

  fetchPodcastInfo(pid) {
    return new Promise((resolve, reject) => {
      wx.request({
        url: `${API_BASE}/poadcast/getPodcastArchive?type=3&pid=` + pid,
        method: 'GET',
        success: (res) => {
          console.log(res.data)
          resolve(res.data);
        },
        fail: (err) => {
          console.error(err);
        }
      });
    });
  },

  goHome() {
    wx.redirectTo({ url: '/pages/index/index' });
  }
});
