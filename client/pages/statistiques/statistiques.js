const activity = require('../../utils/activity');
const haptic = require('../../utils/haptic');

const STATION_TABS = [
  { id: 'ALL', label: '全部', color: '#FF9800' },
  { id: 'FRANCEINFO', label: 'franceinfo', color: '#FFCA28' },
  { id: 'FRANCEINTER', label: 'France Inter', color: '#EF5350' },
  { id: 'FRANCEMUSIQUE', label: 'France Musique', color: '#EC407A' },
  { id: 'FRANCECULTURE', label: 'France Culture', color: '#AB47BC' },
  { id: 'MOUV', label: "Mouv'", color: '#66BB6A' },
  { id: 'FIP', label: 'FIP', color: '#FF7043' }
];

Page({
  data: {
    tabs: STATION_TABS,
    activeTab: 'ALL',
    barColor: '#FF9800',
    loading: true,
    error: '',
    days: [],
    total: '—',
    today: '—',
    words: '—',
    weekTime: '—',
    hasData: false
  },
  onLoad() { this.load(); },
  onPullDownRefresh() { this.load(); },
  async load() {
    if (this._loading) return;
    this._loading = true;
    this.setData({ error: '' });
    try {
      this._summary = await activity.summary();
      this.setData({ error: this._summary.unsynced ? '部分记录待同步，下拉重试' : '' });
      this.renderStats();
    } catch (_) { this.setData({ error: '暂时无法加载统计，请下拉重试' }); }
    finally { this._loading = false; this.setData({ loading: false }); wx.stopPullDownRefresh(); }
  },
  selectTab(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.activeTab) return;
    haptic.light();
    const tab = STATION_TABS.find(t => t.id === id) || STATION_TABS[0];
    this.setData({ activeTab: id, barColor: tab.color });
    if (this._summary) this.renderStats();
  },
  renderStats() {
    const tabId = this.data.activeTab;
    const summary = this._summary;
    const stationTotals = summary.stationTotals || [];
    const stationDays = summary.stationDays || [];

    let totalSec = 0;
    let totalWords = 0;
    if (tabId === 'ALL') {
      totalSec = Number(summary.total.radio) || 0;
      totalWords = Number(summary.total.words) || 0;
    } else {
      const hit = stationTotals.find(r => String(r.station || '').toUpperCase() === tabId);
      totalSec = hit ? (Number(hit.seconds) || 0) : 0;
      totalWords = hit ? (Number(hit.words) || 0) : 0;
    }

    const days = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date(); date.setDate(date.getDate() - i);
      const day = activity.dayKey(date);
      let seconds = 0;
      if (tabId === 'ALL') {
        seconds = (summary.days || [])
          .filter(row => row.day === day && row.category === 'radio')
          .reduce((sum, row) => sum + Number(row.seconds), 0);
      } else {
        seconds = stationDays
          .filter(row => row.day === day && String(row.station || '').toUpperCase() === tabId)
          .reduce((sum, row) => sum + Number(row.seconds), 0);
      }
      days.push({ day, label: `${date.getMonth() + 1}/${date.getDate()}`, seconds, time: activity.duration(seconds) });
    }

    const max = Math.max(60, ...days.map(day => day.seconds));
    this.setData({
      total: activity.duration(totalSec),
      today: days[6].time,
      words: totalWords,
      days: days.map(day => ({ ...day, barHeight: day.seconds / max * 100 })),
      weekTime: activity.duration(days.reduce((sum, day) => sum + day.seconds, 0)),
      hasData: days.some(day => day.seconds > 0)
    });
  }
});
