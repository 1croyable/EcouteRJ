function vibrate(type = 'light') {
  if (typeof wx !== 'undefined' && typeof wx.vibrateShort === 'function') {
    wx.vibrateShort({ type });
  }
}

module.exports = {
  light: () => vibrate('light'),
  medium: () => vibrate('medium')
};
