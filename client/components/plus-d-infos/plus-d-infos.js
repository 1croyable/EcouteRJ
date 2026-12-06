// components/plus-d-infos/plus-d-infos.js
const { API_BASE } = require('../../config');
Component({
  /**
   * 组件的属性列表
   */
  properties: {
    info: {
      type: Object,
      observer(newVal) {
        if (Object.keys(newVal).length === 0) return;
        const { published_at, duration } = newVal;
        const published_at_formatted = published_at.split("T")[0]; // 提取日期部分

        // 格式化 duration
        let duration_formatted = '';
        if (!duration || duration <= 0) return "0s";

        const hours = Math.floor(duration / 3600);
        const minutes = Math.floor((duration % 3600) / 60);
        const remainingSeconds = duration % 60;

        if (hours > 0) {
          duration_formatted = `${hours}h ${minutes}m ${remainingSeconds}s`;
        } else if (minutes > 0) {
          duration_formatted = `${minutes}m ${remainingSeconds}s`;
        } else {
          duration_formatted = `${remainingSeconds}s`;
        }

        this.setData({ published_at_formatted, duration_formatted })
      },
    },
    previewAudio: {
      type: Object,
      observer(newVal) {
        if (!newVal || !newVal.url) return;
        // 如果有正在播放的全局内容，暂停播放
        const app = getApp();
        if (app.globalData.isPlaying) {
          const audioContext = app.globalData.innerAudioContext;
          if (audioContext) {
            audioContext.pause();
            app.setGlobalData('isPlaying', false)
          }
        }
        // 加载当前播放的音频，音频加载好后，在onCanPlay里调用字幕渲染
        const { previewSubtitles, start, end, duration, url } = newVal;
        // 更新状态变量
        this.soutitres = previewSubtitles.sort((a, b) => a.startTime - b.startTime);
        this.duration = duration;
        this.setData({ posterBlur: 'filter: blur(5px);' })

        const params = [
          `direct_url=${encodeURIComponent(url)}`,
          `time=${start}`,
          `duration=${duration}`
        ].join('&');
        const streamUrl = `${API_BASE}/poadcast/stream?${params}`;
        // 创建本地播放器
        this.localAudio = wx.createInnerAudioContext();
        this.localAudio.autoplay = true;
        this.localAudio.src = streamUrl;

        // onCanplay 时跳转到预览起点
        this.localAudio.onCanplay(() => {
          this.setData({ posterBlur: 'filter: blur(0);', pret: true });
        });

        // 监听进度
        this.localAudio.onTimeUpdate(() => {
          const currentTime = this.localAudio.currentTime;
          // 动态渲染字幕
          const tempArr = this.soutitres.filter(({ startTime }) => startTime < currentTime)
          let idx = tempArr.length - 1;
          if (idx === -1) idx = 0;

          // 自动滚动进度条（写在同一个setData）
          const playedStyle = 'width: ' + currentTime * 100 / duration + '%;';
          if (idx >= 0 && idx <= this.soutitres.length - 1 && this.data.soutitre !== this.soutitres[idx]) this.setData({ soutitre: this.soutitres[idx].transcript || '', playedStyle });

          if (currentTime >= end) {
            this.localAudio.pause();
            this.setData({ fini: true });
          }
        });
        // 错误处理
        this.localAudio.onError(err => {
          console.error('预览播放器出错', err);
        });
      }
    },
    fromShare: {
      type: Boolean,
      value: false
    }
  },

  /**
   * 组件的初始数据
   */
  data: {
    published_at_formatted: '',
    duration_formatted: '',
    soutitre: '',
    playedStyle: 'width: 0;',
    posterBlur: '',
    fini: false,
    pret: false,
    downloading: false,
    downloadProgress: '00',
    existed: true,
    downloadProgressWidth: 'width: 0vw;'
  },

  /**
   * 组件的方法列表
   */
  methods: {
    openWebPage() {
      const url = this.data.info.player_url;
      wx.setClipboardData({
        data: url,
        success(res) {
          console.log('复制成功');
        },
        fail(err) {
          console.error('复制失败', err);
        }
      });
    },

    handleGoHome() {
      this.triggerEvent("goHome")
    },

    close() {
      this.triggerEvent('close-info-page')
    },

    handleGoPlay() {
      this.close();
      this.triggerEvent('play', this.properties.info)
    },

    replayAudio() {
      if (this.localAudio) {
        this.localAudio.seek(0);
        this.setData({
          fini: false,
          soutitre: '',
          playedStyle: 'width: 0;'
        });
        this.localAudio.play();
      }
    },

    async telecharger() {
      if (this.data.downloading || this.data.existed) return;
      const info = this.data.info
      const pid = info.podcast_id

      try {
        this.setData({ downloading: true, downloadProgress: '00', downloadProgressWidth: 'width: 0vw;' });

        const subtitles = await this.fetchMetaByUrl(info.url);
        console.log('收到', subtitles.length, '条字幕')

        const audioTempPath = await this.downloadWithProgress(info.direct_url, p => {
          let progress = p < 100 ? p : 99;
          progress = progress.toString().padStart(2, '0');
          this.setData({ downloadProgress: progress, downloadProgressWidth: `width: ${p * 90 / 100}vw;` });
        });
        console.log('音频下载完成，临时音频路径：', audioTempPath)

        const audioSavedPath = await this.saveTempFile(audioTempPath);
        console.log('音频保存完整')

        const subsSavedPath = await this.writeSubtitlesToFile(pid, subtitles);

        this.addToDownloadIndex({
          pid,
          info,
          audioPath: audioSavedPath,
          subsPath: subsSavedPath,
          savedAt: Date.now()
        });

        wx.showToast({ title: 'Téléchargé', icon: 'success' });
        setInterval(() => {
          this.setData({ downloading: false, existed: true, downloadProgress: '00', downloadProgressWidth: 'width: 0vw;' });
        }, 450);
      } catch (err) {
        console.error('Téléchargement échoué', err);
        wx.showToast({ title: 'Échec du téléchargement', icon: 'error' });
        this.setData({ downloading: false, downloadProgress: '00', downloadProgressWidth: 'width: 0vw;' });
      }
    },

    handleTouchStart(e) {
      // 获取触摸点，并暂停当前的播放器
      const touchX = e.touches[0].clientX;
      const duration = this.duration;
      const percent = touchX / this.windowWidth * 100;
      const currentTime = duration * percent / 100;
      this.currentTime = currentTime;

      // 动态渲染字幕
      const tempArr = this.soutitres.filter(({ startTime }) => startTime < currentTime)
      let idx = tempArr.length - 1;
      if (idx === -1) idx = 0;

      this.setData({
        playedStyle: `width: ${percent}%;`,
        soutitre: this.soutitres[idx].transcript || ''
      });

      if (this.localAudio) this.localAudio.pause();
    },

    handleTouchMove(e) {
      if (this.timer) return;
      else {
        this.timer = setTimeout(() => {
          // 获取触摸点，并暂停当前的播放器
          const touchX = e.touches[0].clientX;
          const duration = this.duration;
          const percent = touchX / this.windowWidth * 100;
          const currentTime = duration * percent / 100;
          this.currentTime = currentTime;

          // 动态渲染字幕
          const tempArr = this.soutitres.filter(({ startTime }) => startTime < currentTime)
          let idx = tempArr.length - 1;
          if (idx === -1) idx = 0;

          this.setData({
            playedStyle: `width: ${percent}%;`,
            soutitre: this.soutitres[idx].transcript || ''
          });

          clearTimeout(this.timer);
          this.timer = null;
        }, 30);
      }
    },

    handleTouchEnd() {
      const time = this.currentTime || 0;
      this.localAudio.seek(time);
      this.localAudio.play();
      this.setData({ fini: false });
    },

    hasDownloaded(pid) {
      try {
        const list = wx.getStorageSync(this.DL_INDEX_KEY) || [];
        console.log('页面初始化时：', list)
        return list.some(it => it.pid === pid);
      } catch {
        return false;
      }
    },

    fetchMetaByUrl(url) {
      const reqUrl = `${API_BASE}/poadcast/fetchSubtitles`;
      return new Promise((resolve, reject) => {
        wx.request({
          url: reqUrl,
          method: 'POST',
          data: {
            audioUrl: url,
            startTime: 0,
            duration: this.data.info.duration
          },
          success: function (res) {
            if (res.data && res.data.subtitles) {
              resolve(res.data.subtitles.sort((a, b) => a.startTime - b.startTime))
            } else {
              console.warn("⚠️ Aucune sous-titre reçue.");
            }
          },
          fail: reject
        });
      });
    },

    downloadWithProgress(direct_url, onProgress) {
      const streamUrl = `${API_BASE}/poadcast/teleStream?direct_url=${encodeURIComponent(direct_url)}`;

      return new Promise((resolve, reject) => {
        const task = wx.downloadFile({
          url: streamUrl,
          timeout: 5 * 60 * 1000,
          success: (res) => {
            if ((res.statusCode === 200 || res.statusCode === 206) && res.tempFilePath) {
              resolve(res.tempFilePath);
            } else {
              reject(new Error('downloadFile status ≠ 200'));
            }
          },
          fail: (err) => {
            console.log('下载失败', err);
            reject();
          }
        });
        task.onProgressUpdate?.((e) => {
          onProgress?.(e.progress || 0);
        });
      });
    },

    saveTempFile(tempPath) {
      return new Promise((resolve, reject) => {
        wx.getFileSystemManager().saveFile({
          tempFilePath: tempPath,
          success: (res) => {
            if (res.savedFilePath) resolve(res.savedFilePath);
            else reject(new Error('saveFile sans savedFilePath'));
          },
          fail: reject
        });
      });
    },

    writeSubtitlesToFile(pid, subtitles) {
      return new Promise((resolve, reject) => {
        const fsm = wx.getFileSystemManager();
        const base = `${wx.env.USER_DATA_PATH}/subs`;
        const filePath = `${base}/subs_${encodeURIComponent(pid)}.json`;

        fsm.access({
          path: base,
          success() {
            doWrite();
          },
          fail() {
            fsm.mkdir({
              dirPath: base,
              recursive: true,
              success() {
                doWrite();
              },
              fail(err) {
                reject(err);
              }
            });
          }
        });

        function doWrite() {
          try {
            const dataStr = JSON.stringify(subtitles);
            fsm.writeFile({
              filePath,
              data: dataStr,
              encoding: 'utf8',
              success() {
                resolve(filePath);
              },
              fail(err) {
                reject(err);
              }
            });
          } catch (e) {
            reject(e);
          }
        }
      });
    },

    addToDownloadIndex(item) {
      try {
        const list = wx.getStorageSync(this.DL_INDEX_KEY) || [];
        list.unshift(item);
        wx.setStorageSync(this.DL_INDEX_KEY, list);
        console.log('创建新的保存数据缓存', wx.getStorageSync(this.DL_INDEX_KEY))
      } catch (e) {
        console.warn('Échec maj index local', e);
      }
    }
  },

  lifetimes: {
    attached() {
      const { windowWidth } = wx.getSystemInfoSync();
      this.windowWidth = windowWidth;
      this.DL_INDEX_KEY = 'telechargement-audios-soutitres-ECOUTERJ';

      const existed = this.hasDownloaded(this.data.info.podcast_id);
      this.setData({ existed })
    },
    detached() {
      // 组件卸载时，销毁本地播放器
      if (this.localAudio) {
        this.localAudio.stop();
        this.localAudio.destroy();
        this.localAudio = null;
      }
    }
  },
})