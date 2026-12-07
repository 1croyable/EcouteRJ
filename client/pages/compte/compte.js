const session = require('../../utils/session');
const activity = require('../../utils/activity');

Page({
  data: { user: {}, today: '—', totalListen: '—', words: '—', status: '正在同步收听记录', loggingOut: false },
  onShow() {
    wx.hideHomeButton();
    const tab = this.getTabBar && this.getTabBar();
    if (tab) tab.setData({ selected: 1, hidden: false });
    this.setData({ user: session.restore()?.user || {}, bienvenuText: 'Bienvenue !' });
    this.load();
  },
  async load() {
    if (this._loading) return;
    this._loading = true;
    const user = getApp().globalData.userInfo;
    const key = `summary:${user && user.openid}`;
    const cached = wx.getStorageSync(key);
    if (cached) this.present(cached);
    try {
      const result = await activity.summary();
      wx.setStorageSync(key, result);
      this.present(result);
      this.setData({ status: result.unsynced ? '部分记录待同步，下拉重试' : '已同步 · 下拉可刷新' });
    } catch (error) { this.setData({ status: cached ? '显示上次记录 · 下拉重试' : '暂时无法加载 · 下拉重试' }); }
    finally { this._loading = false; wx.stopPullDownRefresh(); }
  },
  present(result) {
    const today = activity.dayKey();
    const todaySec = (result.days || [])
      .filter(row => row.day === today && row.category === 'radio')
      .reduce((sum, row) => sum + Number(row.seconds), 0);
    this.setData({
      today: activity.duration(todaySec),
      totalListen: activity.duration(result.total.radio),
      words: result.total.words
    });
  },
  onPullDownRefresh() { this.load(); },
  profile() { wx.navigateTo({ url: '/pages/modifier-le-profil/modifier-le-profil' }); },
  avatarError() { this.setData({ 'user.avatarUrl': '' }); },
  statistics() { wx.navigateTo({ url: '/pages/statistiques/statistiques' }); },
  privacy() {
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail: () => this.privacyFallback() });
    else this.privacyFallback();
  },
  privacyFallback() {
    wx.showModal({ title: '隐私说明', content: '登录用于识别你的账户并同步收听记录。头像和昵称由你自行选择，可随时修改。收听时长和查词次数用于个人统计。完整隐私保护指引请在小程序右上角「…」中查看。', showCancel: false, confirmText: '知道了' });
  },
  logout() {
    wx.showModal({ title: '退出当前账户？', content: '已同步的收听记录会保留。', confirmText: '退出登录', confirmColor: '#bd542a', success: result => {
      if (!result.confirm || this.data.loggingOut) return;
      this.setData({ loggingOut: true });
      activity.stop();
      session.logout();
    } });
  }
});
