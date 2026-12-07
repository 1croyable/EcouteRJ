const session = require('../../utils/session');
Page({
  data: { isLoggingIn: false, error: '', returning: false },
  onLoad() { this.setData({ returning: Boolean(session.restore()?.token) }); },
  async handleLogin() {
    if (this.data.isLoggingIn) return;
    this.setData({ isLoggingIn: true, error: '' });
    try {
      await session.login();
      wx.switchTab({ url: '/pages/radios/radios', fail: () => {
        this.setData({ isLoggingIn: false, error: '页面打开失败，请重试' });
      } });
    } catch (error) { this.setData({ isLoggingIn: false, error: error.message || '登录失败，请重试' }); }
  },
  privacy() {
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail: () => this.explain() });
    else this.explain();
  },
  explain() { wx.showModal({ title: '登录与个人资料', content: '微信登录用于识别账户、同步收听记录。头像和昵称可在登录后自愿填写。隐私保护指引可在小程序右上角「…」中查看。', showCancel: false, confirmText: '知道了' }); }
});
