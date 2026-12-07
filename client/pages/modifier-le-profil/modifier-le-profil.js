const session = require('../../utils/session');

Page({
  data: {
    avatar: '',
    nickname: '',
    saving: false,
    changed: false,
    nameValid: true,
    inputType: 'nickname',
    choosingAvatar: false,
    editingName: false
  },

  onLoad() {
    const dev = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
    const isDevtools = dev && dev.platform === 'devtools';
    const user = session.restore()?.user || {};
    const origName = String(user.username || '法语听友').trim();
    this._origNickname = origName;
    this._avatarFile = null;
    this.setData({
      avatar: user.avatarUrl || '',
      nickname: origName,
      inputType: isDevtools ? 'text' : 'nickname',
      changed: false
    });
  },

  _syncChanged(nextNickname) {
    const trimmed = String(nextNickname !== undefined ? nextNickname : this.data.nickname).trim();
    const nameChanged = Boolean(trimmed) && trimmed !== (this._origNickname || '');
    const changed = Boolean(this._avatarFile) || nameChanged;
    if (changed !== this.data.changed) this.setData({ changed });
  },

  openAvatar() {
    this.setData({ choosingAvatar: true });
  },

  closeAvatar() {
    this.setData({ choosingAvatar: false });
  },

  startEditName() {
    this.setData({ editingName: true });
  },

  finishEditName(e) {
    const raw = (e && e.detail && e.detail.value !== undefined) ? e.detail.value : this.data.nickname;
    const trimmed = String(raw || '').trim() || this._origNickname || '法语听友';
    this.setData({ nickname: trimmed, editingName: false });
    this._syncChanged(trimmed);
  },

  chooseAvatar(e) {
    const url = e && e.detail && e.detail.avatarUrl;
    if (!url) {
      wx.showToast({ title: '未能获取微信头像，请尝试选择相册照片', icon: 'none' });
      return;
    }
    this._avatarFile = url;
    this.setData({ avatar: url, choosingAvatar: false });
    this._syncChanged();
  },

  chooseLocalAvatar() {
    if (this.data.saving) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = res && res.tempFiles && res.tempFiles[0];
        if (!file || !file.tempFilePath) return;
        this._avatarFile = file.tempFilePath;
        this.setData({ avatar: file.tempFilePath, choosingAvatar: false });
        this._syncChanged();
      }
    });
  },

  avatarError() {
    this.setData({ avatar: '' });
  },

  nicknameInput(e) {
    const val = e && e.detail ? e.detail.value : '';
    this.setData({ nickname: val, nameValid: true });
    this._syncChanged(val);
  },

  nicknameReview(e) {
    if (e && e.detail && e.detail.pass === false) {
      this.setData({ nameValid: false });
      wx.showToast({ title: '昵称未通过微信安全审核，请换一个', icon: 'none' });
    } else {
      this.setData({ nameValid: true });
    }
  },

  async save(e) {
    if (this.data.saving || !this.data.changed) return;
    const rawName = (e && e.detail && e.detail.value && e.detail.value.nickname) || this.data.nickname || '';
    const nickname = String(rawName).trim();
    if (!nickname || [...nickname].length > 24 || !this.data.nameValid) {
      return wx.showToast({ title: !this.data.nameValid ? '昵称未通过微信安全审核，请换一个' : '请输入合适的昵称（1–24字）', icon: 'none' });
    }

    const nameChanged = nickname !== (this._origNickname || '');
    const avatarChanged = Boolean(this._avatarFile);
    if (!nameChanged && !avatarChanged) {
      this.setData({ changed: false, editingName: false });
      return;
    }

    this.setData({ saving: true, editingName: false });
    try {
      if (avatarChanged) {
        const result = await session.uploadAvatar(this._avatarFile);
        session.saveUser({ ...getApp().globalData.userInfo, avatar_url: result.avatar_url });
        this._avatarFile = null;
      }
      if (nameChanged) {
        await session.api('/profile', { username: nickname }, 'POST');
        session.saveUser({ ...getApp().globalData.userInfo, username: nickname });
        this._origNickname = nickname;
      }
      this.setData({ nickname, changed: false });
      wx.showToast({ title: '资料已更新', icon: 'success' });
      wx.navigateBack();
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  }
});
