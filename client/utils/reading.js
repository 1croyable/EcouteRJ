const choices = [
  { id: 'compact', name: '标准', note: '保持原有字幕字号与行距', font: 24, line: 54 },
  { id: 'comfortable', name: '舒适', note: '适合日常收听 · 推荐', font: 30, line: 68 },
  { id: 'large', name: '大字', note: '更大的字号与行距', font: 34, line: 78 }
];
function current() { return choices.find(item => item.id === wx.getStorageSync('reading.size')) || choices[0]; }
module.exports = { choices, current };
