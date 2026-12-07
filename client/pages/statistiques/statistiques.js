const activity = require('../../utils/activity');
Page({
  data: { loading: true, error: '', days: [], total: '—', today: '—', words: '—', weekTime: '—', hasData: false },
  onLoad() { this.load(); },
  onPullDownRefresh() { this.load(); },
  async load() {
    if (this._loading) return;
    this._loading = true;
    this.setData({ error: '' });
    try {
      this._summary = await activity.summary();
      const total = this._summary.total;
      this.setData({ total: activity.duration(total.radio), words: total.words, error: this._summary.unsynced ? '部分记录待同步，下拉重试' : '' });
      this.renderWeek();
    } catch (_) { this.setData({ error: '暂时无法加载统计，请下拉重试' }); }
    finally { this._loading = false; this.setData({ loading: false }); wx.stopPullDownRefresh(); }
  },
  renderWeek() {
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date(); date.setDate(date.getDate() - i);
      const day = activity.dayKey(date);
      const seconds = this._summary.days
        .filter(row => row.day === day && row.category === 'radio')
        .reduce((sum, row) => sum + Number(row.seconds), 0);
      days.push({ day, label: `${date.getMonth() + 1}/${date.getDate()}`, seconds, time: activity.duration(seconds) });
    }
    const max = Math.max(60, ...days.map(day => day.seconds));
    this.setData({
      today: days[6].time,
      days: days.map(day => ({ ...day, barHeight: day.seconds / max * 100 })),
      weekTime: activity.duration(days.reduce((sum, day) => sum + day.seconds, 0)),
      hasData: days.some(day => day.seconds > 0)
    });
  }
});
