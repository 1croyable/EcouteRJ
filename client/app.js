App({
  onLaunch() {
    require('./utils/session').restore(this);
  },
  onHide() {
    const activity = require('./utils/activity');
    activity.persist();
    activity.flush().catch(() => {});
  },
  globalData: {
    userInfo: null
  },

  eventBus: {},
  emit(event, data) {
    if (this.eventBus[event]) {
      this.eventBus[event].forEach((fn) => fn(data));
    }
  },
  on(event, fn) {
    if (!this.eventBus[event]) this.eventBus[event] = [];
    this.eventBus[event].push(fn);
  },
  off(event, fn) {
    if (this.eventBus[event]) {
      this.eventBus[event] = this.eventBus[event].filter((f) => f !== fn);
    }
  },
  setGlobalData(key, value) {
    this.globalData[key] = value;
    this.emit(`globalData:${key}`, value);
  },
  watchGlobalData(key, callback) {
    this.on(`globalData:${key}`, callback);
  }
});
