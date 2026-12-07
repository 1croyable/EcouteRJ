const session = require('../../utils/session');
const haptic = require('../../utils/haptic');
Page({
  data: { avatar: '', nickname: '', saving: false, changed: false, nameValid: true, choosingAvatar: false, editingName: false },
  onLoad() {
    const user = session.restore()?.user || {};
    this.setData({ avatar: user.avatarUrl || '', nickname: user.username || '法语听友' });
  },
  openAvatar() { haptic.light(); this.setData({ choosingAvatar: true }); },
  closeAvatar() { this.setData({ choosingAvatar: false }); },
  startEditName() { haptic.light(); this.setData({ editingName: true }); },
  finishEditName() { this.setData({ editingName: false }); },
  chooseAvatar(e) {
    if (!e.detail.avatarUrl) return;
    haptic.light();
    this._avatarFile = e.detail.avatarUrl;
    this.setData({ avatar: e.detail.avatarUrl, changed: true, choosingAvatar: false });
  },
  avatarError() { this.setData({ avatar: '' }); },
  nicknameInput(e) { this.setData({ nickname: e.detail.value, changed: true, nameValid: true }); },
  nicknameReview(e) {
    if (e.detail.pass === false) { this.setData({ nameValid: false }); wx.showToast({ title: '请换一个昵称', icon: 'none' }); }
  },
  async save(e) {
    if (this.data.saving || !this.data.changed) return;
    haptic.medium();
    const nickname = String(e.detail.value.nickname || this.data.nickname || '').trim();
    if (!nickname || [...nickname].length > 24 || !this.data.nameValid) return wx.showToast({ title: '请输入合适的昵称（1–24字）', icon: 'none' });
    this.setData({ saving: true });
    try {
      if (this._avatarFile) {
        const result = await session.uploadAvatar(this._avatarFile);
        session.saveUser({ ...getApp().globalData.userInfo, avatar_url: result.avatar_url });
        this._avatarFile = null;
      }
      await session.api('/profile', { username: nickname }, 'POST');
      session.saveUser({ ...getApp().globalData.userInfo, username: nickname });
      this.setData({ changed: false });
      wx.showToast({ title: '资料已更新', icon: 'success' });
      wx.navigateBack();
    } catch (error) { wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' }); }
    finally { this.setData({ saving: false }); }
  }
});
