const app = getApp();

Component({
  properties: {
    markerPosition: {
      type: Number,
      observer(newVal, oldVal) {
        this.setData({ newPosition: newVal })
      }
    },
    loadedPercentage: Number,
    playedSegments: Array,
    currentTime: Number,
    currentTimeFormatted: String,
    duration: String,
    isPlaying: Boolean,
    avertissementTime: Number,
    loading: Boolean,
    ifRemain: Boolean,
  },

  data: {
    progressBarInnerWidth: 0,
    rotateCouteau: false, // 控制刀柄旋转
    newPosition: 0, // 如果用户通过鼠标控制进度条指针，就用这个渲染
    tempTime: '',
    tempTimeStyle: '',
  },

  methods: {
    // 点击暂停/重新播放
    togglePlayState() {
      const app = getApp();
      const audioContext = app.globalData.innerAudioContext;
      if (this.properties.isPlaying) {
        // 正在播放，要暂停，这里直接pause，在父组件会改变isPlaying状态进而改变这里的props
        audioContext.pause();
        app.setGlobalData('isPlaying', false)
      } else {
        audioContext.play();
        app.setGlobalData('isPlaying', true)
      }
    },

    handlePointerTouchStart(e) {
      // 初始化临时数字的样式
      const currentTime = app.globalData.innerAudioContext.currentTime;
      const iso = new Date(currentTime * 1000).toISOString();
      const formattedCurrTime = currentTime >= 3600 ? iso.substr(11, 8) : iso.substr(14, 5);

      const touchX = e.touches[0].clientX;
      const boxLeft = (this.windowWidth - this.data.progressBarInnerWidth) * 0.5;
      const boxRight = this.windowWidth - boxLeft;
      const newPosition = touchX < boxLeft ? boxLeft : (touchX > boxRight ? boxRight : touchX);

      // 动画：刀柄旋转
      this.setData({ rotateCouteau: true, tempTime: formattedCurrTime, tempTimeStyle: 'left:' + (newPosition - boxLeft) / this.data.progressBarInnerWidth * 100 + '%;' });
      this.triggerEvent('rotateCouteau');
      this.currPointer = this.properties.markerPosition;
    },

    handlePointerTouchEnd() {
      this.setData({ rotateCouteau: false });
      this.triggerEvent('rotateCouteau');
      const audio = app.globalData.innerAudioContext;

      const newPositionFormatted = 0.5 * Math.floor(2 * this.data.newPosition);
      const newPositionTime = newPositionFormatted / 100 * audio.duration

      // 执行跳转逻辑
      if (newPositionFormatted == this.currPointer) return;
      else audio.seek(newPositionTime);
      app.setGlobalData("currentTime", { 'time': audio.currentTime, 'tourner': true });
    },

    handleTouchMove(e) {
      const currentTime = Date.now();
      if (!this.lastTime || currentTime - this.lastTime > 20) {
        this.lastTime = currentTime;
        const touchX = e.touches[0].clientX;
        const boxLeft = (this.windowWidth - this.data.progressBarInnerWidth) * 0.5;
        const boxRight = this.windowWidth - boxLeft;
        const newPosition = touchX < boxLeft ? boxLeft : (touchX > boxRight ? boxRight : touchX);
        const newPositionPourcentage = (newPosition - boxLeft) / this.data.progressBarInnerWidth * 100;

        const duration = app.globalData.currentPodcast.duration;
        const currentTempTime = newPositionPourcentage * duration / 100;
        const iso = new Date(currentTempTime * 1000).toISOString();
        const formattedCurrTime = currentTempTime >= 3600 ? iso.substr(11, 8) : iso.substr(14, 5);

        this.setData({ newPosition: newPositionPourcentage, tempTime: formattedCurrTime, tempTimeStyle: 'left:' + newPositionPourcentage + '%;' });
      }
    },

    // 倒退15秒
    avant15() {
      const app = getApp();
      const audio = app.globalData.innerAudioContext;
      const target = Math.max(0, audio.currentTime - 15);
      audio.seek(target);
    },

    // 跳转前进 15 秒
    devant15() {
      const app = getApp();
      const audio = app.globalData.innerAudioContext;
      const target = Math.min(audio.duration, audio.currentTime + 15); // 最大不能超过duration
      audio.seek(target);
    },
  },

  lifetimes: {
    attached() {
      const { windowWidth } = wx.getSystemInfoSync();
      this.setData({
        "progressBarInnerWidth": windowWidth * 0.85 * 0.97 * 0.97
      })
      const boxLeft = (windowWidth - this.data.progressBarInnerWidth) * 0.5;
      const boxRight = windowWidth - boxLeft;
      // 初始化变量
      this.windowWidth = windowWidth;
      this.boxLeft = boxLeft;
      this.boxRight = boxRight;
      this.currPointer = 0; // 标志当前位置，用于手动拉动指针时判断前后      
    }
  }
})