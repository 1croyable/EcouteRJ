const app = getApp();
const { API_BASE } = require('../../config');

Page({
  data: {
    isLoggingIn: false
  },

  handleLogin() {
    if (this.data.isLoggingIn || this._loginLock) return;
    this._loginLock = true;
    this.setData({ isLoggingIn: true });

    const unlock = () => {
      this._loginLock = false;
      this.setData({ isLoggingIn: false });
    };

    wx.getUserProfile({
      desc: "登录，以便咪能记住你",
      success: (res) => {
        // wx.login 调用接口获取登录凭证
        wx.login({
          success: (loginRes) => {
            // 存下这个临时的登录凭证
            wx.request({
              // url: "https://joiecomedy.fun:9002/user/userInfo",
              // url: "http://192.168.0.106:3000/user/userInfo",
              url: `${API_BASE}/user/login`,
              method: "POST",
              data: {
                code: loginRes.code,
                username: res.userInfo.nickName,
                avatar_url: res.userInfo.avatarUrl
              },
              success: (response) => {
                if (response.data && response.data.status === "success") {
                  wx.showToast({ title: "Login successful", icon: "success" });
                  const created_at = new Date(response.data.userInfo.created_at).getTime();
                  const now = Date.now();
                  const days = Math.floor((now - created_at) / (24 * 60 * 60 * 1000));

                  app.globalData.userInfo = Object.assign({}, res.userInfo, response.data.userInfo, { openid: response.data.openid, logs: response.data.logs, days });
                  console.log('成功获取用户信息：', app.globalData.userInfo)
                  wx.redirectTo({
                    url: '../radios/radios',
                  })
                } else {
                  wx.showToast({ title: "Login failed", icon: "error" });
                  unlock();
                }
              },
              fail: (err) => {
                console.error("Login failed:", err);
                wx.showToast({ title: "Server error", icon: "error" });
                unlock();
              }
            });
          },
          fail: (err) => {
            console.error("wx.login failed:", err);
            wx.showToast({ title: "Login failed", icon: "error" });
            unlock();
          }
        });
      },
      fail: (err) => {
        console.error("User denied login:", err);
        wx.showToast({ title: "Login canceled", icon: "none" });
        unlock();
      }
    });
  },

  onLoad(options) { },

  onReady() {

  },

  onShow() {

  },

  onHide() {

  },

  onUnload() {

  },

  onPullDownRefresh() {

  },

  onReachBottom() {

  },

  onShareAppMessage() {

  }
})