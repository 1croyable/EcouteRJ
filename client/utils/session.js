const { API_BASE } = require('../config');
const KEY = 'ecouterj.session.v1';
let signingIn;
let generation = 0;

function profile(user = {}) {
  const name = user.username || user.nickName || '法语听友';
  let avatar = user.avatar_url || user.avatarUrl || '';
  if (/^https?:\/\/127\.0\.0\.1.*\/avatar\//.test(avatar)) avatar = `/avatar/${avatar.split('/').pop()}`;
  return { ...user, username: name, nickName: name, avatar_url: avatar,
    avatarUrl: avatar.startsWith('/') ? `${API_BASE}${avatar}` : avatar,
    openid: user.openid || user.wechat_openid, logs: user.logs || [] };
}

function restore(appInstance) {
  const saved = wx.getStorageSync(KEY);
  const app = appInstance || getApp();
  if (saved && saved.user && app && app.globalData) app.globalData.userInfo = profile(saved.user);
  return saved;
}

function saveUser(user) {
  const saved = wx.getStorageSync(KEY) || {};
  saved.user = profile(user);
  wx.setStorageSync(KEY, saved);
  const app = getApp();
  if (app && app.setGlobalData) app.setGlobalData('userInfo', saved.user);
  return saved.user;
}

function request(path, data, method = 'GET', authenticated = true, contentType) {
  const saved = wx.getStorageSync(KEY) || {};
  return new Promise((resolve, reject) => wx.request({
    url: `${API_BASE}/user${path}`, data, method, timeout: 12000,
    header: { ...(authenticated ? { Authorization: `Bearer ${saved.token || ''}` } : {}), ...(contentType ? { 'content-type': contentType } : {}) },
    success(res) {
      if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.status === 'success') resolve(res.data);
      else reject(Object.assign(new Error((res.data && res.data.message) || '暂时无法连接，请稍后重试'), { status: res.statusCode }));
    },
    fail: () => reject(new Error('网络连接失败，请稍后重试'))
  }));
}

function login(force = false) {
  const saved = restore();
  if (!force && saved && saved.token && saved.expiresAt > Date.now() + 60000) return Promise.resolve(saved.user);
  if (signingIn) return signingIn;
  const started = generation;
  signingIn = new Promise((resolve, reject) => wx.login({ timeout: 10000,
    success: r => r.code ? resolve(r.code) : reject(new Error('微信登录失败，请重试')),
    fail: () => reject(new Error('微信登录失败，请重试'))
  })).then(code => request('/login', { code }, 'POST', false)).then(result => {
    if (started !== generation) throw new Error('登录已取消');
    const user = profile({ ...result.userInfo, openid: result.openid });
    wx.setStorageSync(KEY, { token: result.token, expiresAt: result.expiresAt, user });
    getApp().setGlobalData('userInfo', user);
    return user;
  }).finally(() => { if (started === generation) signingIn = null; });
  return signingIn;
}

async function api(path, data, method, contentType) {
  await login();
  const started = generation;
  try { return await request(path, data, method, true, contentType); }
  catch (error) {
    if (error.status !== 401 || started !== generation) throw error;
    await login(true);
    return request(path, data, method, true, contentType);
  }
}

function logout() {
  generation++;
  signingIn = null;
  wx.removeStorageSync(KEY);
  getApp().setGlobalData('userInfo', null);
  wx.reLaunch({ url: '/pages/index/index' });
}

async function uploadAvatar(filePath) {
  await login();
  const buffer = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({ filePath, success: r => resolve(r.data), fail: reject }));
  if (buffer.byteLength > 2 * 1024 * 1024) throw new Error('头像请小于 2 MB');
  return api('/avatar', buffer, 'POST', 'application/octet-stream');
}

module.exports = { restore, saveUser, login, api, logout, uploadAvatar };
