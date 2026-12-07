const session = require('./session');
let pending, owner, timer, saving, persistedAt = 0;

function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function state() {
  const user = getApp().globalData.userInfo;
  if (!user || !user.openid) return null;
  if (owner !== user.openid) {
    owner = user.openid;
    pending = wx.getStorageSync(`activity:${owner}`) || { days: {}, batch: null };
  }
  return pending;
}

function persist() {
  if (owner && pending) wx.setStorageSync(`activity:${owner}`, pending);
}

function stop() {
  clearTimeout(timer);
  timer = null;
  persist();
}

const VALID_STATIONS = new Set(['FRANCEINFO', 'FRANCEINTER', 'FRANCEMUSIQUE', 'FRANCECULTURE', 'MOUV', 'FIP']);

function add(category, amount, station = '') {
  const data = state();
  if (!data || !Number.isFinite(amount) || amount <= 0) return;
  const day = dayKey();
  const values = data.days[day] || (data.days[day] = { radio: 0, podcast: 0, words: 0, stations: {} });
  values[category] += amount;
  const st = String(station || '').toUpperCase();
  if (st && VALID_STATIONS.has(st) && (category === 'radio' || category === 'words')) {
    if (!values.stations) values.stations = {};
    const stVal = values.stations[st] || (values.stations[st] = { duration: 0, words: 0 });
    if (category === 'radio') stVal.duration += amount;
    else stVal.words += amount;
  }
  if (Date.now() - persistedAt > 5000) { persist(); persistedAt = Date.now(); }
  if (!timer) timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, 30000);
}

async function flush() {
  if (saving) return saving;
  const data = state();
  if (!data) return;
  clearTimeout(timer); timer = null;
  if (!data.batch && !Object.keys(data.days).length) return;
  if (!data.batch) {
    data.batch = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, days: data.days };
    data.days = {};
  }
  persist();
  const storageKey = `activity:${owner}`;
  saving = session.api('/activity', data.batch, 'POST').then(() => {
    data.batch = null;
    wx.setStorageSync(storageKey, data);
  }).finally(() => { saving = null; });
  return saving;
}

function duration(seconds) {
  if (seconds > 0 && seconds < 60) return '不足1分钟';
  const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}小时${minutes % 60}分` : `${minutes}分钟`;
}

async function summary() {
  let unsynced = false;
  try { await flush(); } catch (_) { unsynced = true; }
  const result = await session.api('/summary', { today: dayKey() });
  return { ...result, unsynced };
}

module.exports = { add, flush, persist, stop, summary, duration, dayKey };
