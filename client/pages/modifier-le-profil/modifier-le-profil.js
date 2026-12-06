const app = getApp();
const { API_BASE } = require('../../config');

Page({
  data: {
    avatarUrl: '',
    userName: '',
    jellyActive: false,
    choosingAvatar: false,
    loading: false,
    editingName: false,
    draftName: '',
    hasPayloadChanged: false,
    saving: false
  },

  onLoad() {
    const { userInfo } = app.globalData;
    this.payload = {};
    this.setData({ userName: userInfo.username, avatarUrl: userInfo.avatar_url, draftName: userInfo.nickName });
  },

  handleJelly() {
    if (this.jellyTimer) return;
    this.setData({ jellyActive: true });

    this.jellyTimer = setTimeout(() => {
      this.setData({ jellyActive: false });
      clearTimeout(this.jellyTimer);
      this.jellyTimer = null;
    }, 400);
  },

  handleModifyAvatar() {
    if (this.data.loading) return;
    this.setData({ choosingAvatar: true });
  },

  close() {
    if (this.data.loading) return;
    this.setData({ choosingAvatar: false });
  },

  onChooseWeChatAvatar(e) {
    this.setData({ loading: true });
    const tempUrl = e.detail?.avatarUrl;
    this.payload.tempUrl = tempUrl;
    this.setData({ loading: false, avatarUrl: tempUrl, hasPayloadChanged: true });
    this.close();
  },

  startEditName() {
    this.setData({ editingName: true, loading: true });
  },

  onDraftNameInput(e) {
    if (!this.data.hasPayloadChanged) {
      this.setData({ hasPayloadChanged: true });
    }
    this.payload.userName = e.detail.value;
  },

  cancelEditName() {
    this.setData({ editingName: false, draftName: this.payload.userName, userName: this.payload.userName, loading: false });
  },

  save() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    const payload = this.payload;
    const openid = app.globalData.userInfo.openid;

    const { userName, tempUrl } = payload;

    const postProfile = (avatar_base64) => {
      const data = { wechat_openid: openid };
      if (userName) data.userName = userName;
      if (avatar_base64) data.avatar_base64 = avatar_base64;

      wx.request({
        url: `${API_BASE}/user/save-profile`,
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data,
        success: (res) => {
          console.log('保存成功');
          if (userName) {
            app.globalData.userInfo.nickName = userName;
            app.emit('update:userInfo.nickName');
          }
          if (avatar_base64) {
            app.globalData.userInfo.avatar_url = res.data.avatarUrl;
            app.globalData.userInfo.avatarUrl = res.data.avatarUrl;
            app.emit('update:userInfo.avatarUrl');
          }
          this.setData({ saving: false, hasPayloadChanged: false });
          this.payload = {};
        },
        fail: (err) => {
          console.error('保存失败', err)
          this.setData({ saving: false, hasPayloadChanged: false });
          this.payload = {};
        },
      });
    };

    // 如果没有头像临时路径，直接提交（只更新用户名）
    if (!tempUrl) {
      postProfile(null);
      return;
    }

    // 读取本地临时文件为 base64 并上传
    const fs = wx.getFileSystemManager();
    fs.readFile({
      filePath: tempUrl,
      encoding: 'base64',
      success: (res) => {
        const avatar_base64 = res.data;
        postProfile(avatar_base64);
      },
      fail: () => finish(false, '读取临时文件失败')
    });
  },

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