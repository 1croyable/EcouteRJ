const app = getApp();

Component({

  /**
   * 组件的属性列表
   */
  properties: {
    isPlaying: Boolean,
    loading: Boolean
  },

  /**
   * 组件的初始数据
   */
  data: {
    subtitles: [], // 保存要展示的字幕
    activateIndex: -1, // 高亮的字幕，表示正在播放的那个
    scrollY: 0, // 滚动高度
    bottomY: 0, // 滚动的最低点
    topY: 0, // 滚动最高点
    smoothAnimation: false, // 是否开启平滑过渡
    transitionDuration: 300, // 平滑过渡的时间
    subtitleStartTime: '--:--:--', // 当前字幕条的开始时间
    subtitleScrollStyle: '', // subtitle-scroll的内联样式
    hideCrontroller: true, // 显示字幕条跳转
    hideCtlPlay: true, // 关闭跳转播放按钮，只有当对其结束才能跳转
    activeSubtitleFontSize: 17,
  },

  /**
   * 组件的方法列表
   */
  methods: {
    formatTime(sec) {
      const iso = new Date(sec * 1000).toISOString();
      // ≥1小时显示 "HH:MM:SS"，否则显示 "MM:SS"
      return sec >= 3600 ? iso.substr(11, 8) : iso.substr(14, 5);
    },
    onTouchStart(e) {
      if (this.properties.loading) return;
      // 立刻关掉任何过渡，进入手动拖拽状态
      this.setData({ smoothAnimation: false, hideCrontroller: false, hideCtlPlay: true });
      if (this.hideCtlFlagTimer) clearTimeout(this.hideCtlFlagTimer);
      const y = e.touches[0].clientY;
      this.touchStartY = y;
      this.moveHistory = [];
      this.startScrollY = this.data.scrollY;
      this.isTouching = true;
      this.autoScrollFlag = false;
      this.lastHandleMove = Date.now();;
    },

    onTouchMove(e) {
      if (!this.isTouching || this.properties.loading) return;
      const delta = e.touches[0].clientY - this.touchStartY;
      let newY = this.startScrollY + delta;
      // 阻尼：超出边界时缩小位移
      if (newY > this.bottomY) {
        newY = this.bottomY + (newY - this.bottomY) * 0.3;
      } else if (newY < this.topY) {
        newY = this.topY + (newY - this.topY) * 0.3;
      }
      // 记录数据
      const now = Date.now();
      this.moveHistory.push({ time: now, y: newY });
      if (this.moveHistory.length > 5) this.moveHistory.shift();
      // 更新时间显示模式
      const bestIdx = this.findClosestIdx(newY)
      
      if (now - this.lastHandleMove > 18) {
        this.setData({ scrollY: newY, subtitleStartTime: this.formatTime(this.data.subtitles[bestIdx].startTime) });
        this.lastHandleMove = now;
      }
    },

    onTouchEnd() {
      if (app.globalData.loading) return;

      const now = Date.now();
      const recordLen = this.moveHistory.length;
      this.isTouching = false;
      this.autoScrollFlag = true;
      let finalY = this.data.scrollY;

      // 手指一交互就显示控制条，在手指放开后3秒内无再次交互，隐藏控制条
      this.hideCtlFlagTimer = setTimeout(() => {
        this.setData({ hideCrontroller: true });
      }, 3000);

      // 回弹到边界
      let useHistory = true; // 标志是否使用惯性，如果是超出边界就不用惯性了，直接回弹
      if (finalY > this.bottomY) { finalY = this.bottomY; useHistory = false; }
      else if (finalY < this.topY) { finalY = this.topY; useHistory = false; }
      // 平滑回弹动画
      // 不启用惯性，直接回弹 useHistory在这里false的原因是放手的位置在界外
      if (!useHistory) {
        this.setData({
          smoothAnimation: true,
          scrollY: finalY,
          transitionDuration: 300
        });
        return;
      }

      // 现在考虑放手的位置在界内
      if (recordLen <= 1 || now - this.moveHistory[recordLen - 1].time > 50) {
        // 微调finalY让文字在中间
        const bestIdx = this.findClosestIdx(finalY)
        finalY = this.bottomY - bestIdx * 30;
        this.setData({
          smoothAnimation: true,
          scrollY: finalY,
          transitionDuration: 100,
          hideCtlPlay: false
        });
        return;
      } else {
        // 没有出界，但是要使用惯性，先惯性后微调，微调要在动画结束时检测
        if (recordLen <= 1) return;
        const y1 = this.moveHistory[0].y;
        const y2 = this.moveHistory[recordLen - 1].y;
        const t1 = this.moveHistory[0].time;
        const t2 = this.moveHistory[recordLen - 1].time;

        // 初速度 (rpx/ms)
        const v0 = (y2 - y1) / (t2 - t1);
        // 阻力系数 (rpx/ms²)
        const deceleration = 0.002;
        // 计算位移和时长
        const distance = (v0 * v0) / (2 * deceleration);
        const dir = v0 > 0 ? 1 : -1;
        let targetY = finalY + dir * distance;
        // 边界约束
        if (targetY > this.bottomY) targetY = Math.min(targetY, this.bottomY + 30);
        if (targetY < this.topY) targetY = Math.max(targetY, this.topY - 30);
        const duration = Math.min(Math.abs(v0) / deceleration, 300);
        this.setData({
          smoothAnimation: true,
          scrollY: targetY,
          transitionDuration: duration
        });
      }
    },

    findClosestIdx(finalY) {
      const offsets = this.data.subtitles.map((_, i) => {
        return (finalY + i * 30) - this.bottomY;
      });
      let bestIdx = 0;
      offsets.forEach((off, i) => {
        if (Math.abs(off) < Math.abs(offsets[bestIdx])) {
          bestIdx = i;
        }
      });
      return bestIdx;
    },

    onTransitionEnd() {
      if (app.globalData.loading || this.isTouching) return;
      // 更新时间显示模式
      if (this.autoScrollFlag === false) this.autoScrollFlag = true;
      const offsets = this.data.subtitles.map((_, i) => {
        return (this.data.scrollY + i * 30) - this.bottomY;
      });
      let bestIdx = 0;
      offsets.forEach((off, i) => {
        if (Math.abs(off) < Math.abs(offsets[bestIdx])) {
          bestIdx = i;
        }
      });
      // 动画结束后关闭过渡
      this.setData({ smoothAnimation: false, subtitleStartTime: this.formatTime(this.data.subtitles[bestIdx].startTime) });

      if (offsets.every(val => Math.abs(val) > 0.001)) {
        // 如果没有对齐，就要对齐
        const finalY = this.bottomY - bestIdx * 30;
        this.setData({
          smoothAnimation: true,
          scrollY: finalY,
          transitionDuration: 100,
          hideCtlPlay: false
        });
      }
    },
    autoScroll(index) {
      if (app.globalData.loading) return;
      const subtitleList = this.data.subtitles;
      const subtitleScrollYs = subtitleList.map((_, i) => {
        return (this.data.scrollY + i * 30);
      });
      const targetY = this.data.scrollY + (this.bottomY - subtitleScrollYs[index])
      this.setData({
        smoothAnimation: true,
        scrollY: targetY,
        transitionDuration: 300
      });
    },
    retourner() {
      if (app.globalData.loading) return;
      const offsets = this.data.subtitles.map((_, i) => {
        return (this.data.scrollY + i * 30) - this.bottomY;
      });
      let bestIdx = 0;
      offsets.forEach((off, i) => {
        if (Math.abs(off) < Math.abs(offsets[bestIdx])) {
          bestIdx = i;
        }
      });
      const subtitle = this.data.subtitles[bestIdx];
      const targetTime = subtitle.startTime;
      const app = getApp();
      const audio = app.globalData.innerAudioContext;
      audio.seek(targetTime);
      // 如果音频是停滞状态，则播放
      if (audio.paused) {
        audio.play();
      }
      // 直接隐藏
      if (!this.data.hideCrontroller) {
        this.setData({ hideCrontroller: true })
      }
    },
    blank() { },

    async initMeasureCanvas() {
      try {
        const dpr = wx.getSystemInfoSync().pixelRatio || 1;
        await new Promise((resolve) => {
          wx.createSelectorQuery().in(this)
            .select('#measureCanvas')
            .fields({ node: true, size: true })
            .exec(res => {
              const canvas = res && res[0] && res[0].node;
              if (!canvas) { resolve(); return; }
              canvas.width = Math.max(1, Math.round((res[0].width || 1) * dpr));
              canvas.height = Math.max(1, Math.round((res[0].height || 1) * dpr));
              const ctx = canvas.getContext('2d');
              ctx.scale(dpr, dpr);
              this._canvas = canvas;
              this._ctx2d = ctx;
              resolve();
            });
        });
      } catch (_) { }
    },
  },

  lifetimes: {
    attached() {
      const app = getApp();
      const that = this;
      // 初始化滚动高度
      const { windowHeight, windowWidth } = wx.getSystemInfoSync(); // 获取屏幕高度和宽度
      this.windowWidth = windowWidth;
      this.subtitleContainerHeight = windowHeight * 0.42; // 初始化内置变量：整体的高度42vh，单位px
      this.controllerPositionY = this.subtitleContainerHeight * 0.382 - 10; // 控制条位置是0.382的高度再向上10px
      const subtitleList = app.globalData.subtitleList.newSubtitles || [];
      const subtitleHeight = subtitleList.length * 30; // 每一条字幕30px
      const bottomY = this.controllerPositionY;
      const topY = bottomY - subtitleHeight + 30;

      this.bottomY = bottomY;
      this.topY = topY;
      this.autoScrollFlag = true; // 判断是否可以自动滚动字幕

      if (this.data.subtitles.length > 0) {
        this.setData({
          "subtitles": subtitleList,
          "scrollY": this.controllerPositionY,
          "subtitleStartTime": this.formatTime(this.data.subtitles[0].startTime)
        })
      } else {
        this.setData({
          "subtitles": subtitleList,
          "scrollY": this.controllerPositionY,
        })
      }

      // 监听字幕条更新
      this._subtitleListHandler = (data) => {
        // 先更新数据
        if (data.newSubtitles.length > 0) {
          that.setData({
            subtitles: data.newSubtitles,
            subtitleStartTime: this.formatTime(data.newSubtitles[0].startTime)
          });
        } else {
          that.setData({
            subtitles: data.newSubtitles,
          });
        }
        // 重新计算字幕条的位置
        const subtitleHeight = data.newSubtitles.length * 30; // 每一条字幕30px
        const bottomY = this.controllerPositionY;
        const topY = bottomY - subtitleHeight + 30;
  
        this.bottomY = bottomY;
        this.topY = topY;
        // 计算适配的字体大小
        if (this._ctx2d) {
          const top3Texts = data.newSubtitles.map(({ transcript }) => transcript).sort((a, b) => b.length - a.length).slice(0, 3);
          const maxWidth = (this.windowWidth - 30) * 0.95;

          let chosenSize = 17;
          for (let size = 17; size >= 12; size--) {
            this._ctx2d.font = `${size}px sans-serif`;

            let allFit = true;
            for (let text of top3Texts) {
              const w = this._ctx2d.measureText(text).width;
              if (w > maxWidth) {
                allFit = false;
                break;
              }
            }

            if (allFit) {
              chosenSize = size;
              break;
            }
          }
          this.setData({activeSubtitleFontSize: chosenSize - 1});
        }
      }
      app.watchGlobalData("subtitleList", that._subtitleListHandler)

      // 监听播放进度更新
      this._progressWatcher = ({ time, tourner }) => {
        // 更新字幕高亮的
        const subtitleList = this.data.subtitles;
        const currIndex = subtitleList.findIndex(({ startTime, endTime }) => {
          return time >= startTime && time <= endTime;
        })
        // 如果是在边界外就跳转到第一句话或者最后一句话
        this.currIndex = currIndex;

        console.log(currIndex)
        if (currIndex === -1) {
          if (time < subtitleList[0].startTime) this.currIndex = 0;
          if (time > subtitleList[subtitleList.length - 1].endTime) this.currIndex = subtitleList.length - 1;
        }

        // 无论autoScrollFlag是不是true，只要currIndex发生变化，就变化高亮显示
        if (this.currIndex !== -1 && this.currIndex !== this.data.activateIndex) {
          if (this.autoScrollFlag && this.data.hideCrontroller) {
            // 可以更新字幕滚动
            this.autoScroll(this.currIndex);
          }
          this.setData({ activateIndex: this.currIndex });
        }
      }
      app.watchGlobalData("currentTime", this._progressWatcher);

      this.initMeasureCanvas();
    },

    detached() {
      const app = getApp();
      app.off("globalData:subtitleList", this._subtitleListHandler);
      app.off("globalData:currentTime", this._progressWatcher);
    }
  }
})