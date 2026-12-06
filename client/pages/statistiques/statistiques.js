import { createScopedThreejs } from 'threejs-miniprogram'
const { API_BASE } = require('../../config');

let THREE, renderer, scene, camera, canvas, loopId;

Page({
  data: {
    showJelly: '-1',
    leftInFlag: true,
    totalPodcast: 0,
    totalRadio: 0,
    showpodcast: true,
    showAnim: false,
    totalCompleted: 0,
    totalCheckIns: 0,
    consecutiveCheckIns: 0
  },

  barGroups: null,          // 存放柱子实例
  digitTextures: null,      // 存放预加载数字图片
  DIGIT_CHARS: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'm', '.'],
  transition: null,         // { start, duration, fromH[], toH[], labelStrs[], labelFadeStart } 用于动画
  globalMaxH: 1,            // 用于颜色/光照归一

  palette: [
    0xFFF3E0, 0xFFE0B2, 0xFFCC80, 0xFFB74D, 0xFFA726,
    0xFB8C00, 0xF57C00, 0xEF6C00, 0xE65100
  ],
  colorForHeight(h, maxH) {
    const t = Math.min(1, Math.max(0, h / Math.max(maxH, 0.0001)));
    const idx = Math.round(t * (this.palette.length - 1));
    return this.palette[idx];
  },

  computeHeightsAndLabels(arr) {
    const vals = arr.map(v => Number(v) || 0);
    const maxVal = Math.max(...vals, 1);
    const heights = vals.map(v => (v / maxVal) * 1.3 || 0.002);
    const labels = vals.map(v => {
      let s = v.toFixed(1);
      if (s.endsWith('.0')) s = s.slice(0, -2);
      return s + 'm';
    });
    return { heights, labels };
  },

  preloadDigitTextures() {
    if (this.digitTextures) return Promise.resolve(this.digitTextures);
    return new Promise((resolve, reject) => {
      const loader = new THREE.TextureLoader();
      const out = {};
      let loaded = 0;
      const total = this.DIGIT_CHARS.length;
      this.DIGIT_CHARS.forEach(ch => {
        loader.load('../../src/digits/' + ch + '.png', tex => {
          out[ch] = tex;
          if (++loaded === total) {
            this.digitTextures = out;
            resolve(out);
          }
        }, undefined, reject);
      });
    });
  },

  // 确保每根柱子有一个 labelGroup，内部放若干 Sprite
  ensureLabelsCreated(labels) {
    const charW = 0.1, charH = 0.1, spacing = charW * 0.7;
    for (let i = 0; i < this.barGroups.length; i++) {
      const bg = this.barGroups[i];
      if (!bg.labelGroup) {
        const labelGroup = new THREE.Group();
        bg.group.add(labelGroup);
        bg.labelGroup = labelGroup;
      }
      // 初次创建或重建 sprites，使数量与字符串长度一致
      const str = labels[i] || '0m';
      const need = str.length;
      const sprites = bg.labelGroup.children;
      // 增
      while (sprites.length < need) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({
          map: this.digitTextures['0'],
          transparent: true, opacity: 0
        }));
        sp.scale.set(charW, charH, 1);
        bg.labelGroup.add(sp);
      }
      // 减
      while (sprites.length > need) sprites.pop();
      // 排列
      for (let j = 0; j < need; j++) {
        sprites[j].position.set((j - (need - 1) / 2) * spacing, 0, 0);
      }
    }
  },

  // 切换时更新每根柱子的字符贴图，不重建材质
  updateLabelSprites(labels, alpha = 0) {
    for (let i = 0; i < this.barGroups.length; i++) {
      const bg = this.barGroups[i];
      if (!bg.labelGroup) continue;
      const str = labels[i] || '0m';
      const sprites = bg.labelGroup.children;
      for (let j = 0; j < sprites.length; j++) {
        const ch = str[j] || '0';
        const tex = this.digitTextures[ch] || this.digitTextures['0'];
        const mat = sprites[j].material;
        if (mat.map !== tex) {
          mat.map = tex;
          mat.needsUpdate = true;
        }
        mat.opacity = alpha; // 切换时先设为 0，过渡后淡入
      }
    }
  },

  async startBarsTransition(dataset) {
    // 计算目标高度 & 标签
    const srcArr = this.renderData[dataset] || [0, 0, 0, 0, 0, 0, 0];
    const { heights: toH, labels } = this.computeHeightsAndLabels(srcArr);

    // 首次需要贴图
    await this.preloadDigitTextures();
    this.ensureLabelsCreated(labels);
    // 切换时先把新标签的字符贴上，但透明
    this.updateLabelSprites(labels, 0);

    this.barGroups.forEach(bg => { bg.light.intensity = 0; });

    // 记录过渡状态
    const fromH = this.barGroups.map(bg => bg.body.scale.y || 0.0001);
    this.transition = {
      start: Date.now(),
      duration: 900,
      fromH,
      toH,
      labelStrs: labels,
      labelFadeStart: null,
      labelFadeMs: 250
    };
    // 更新用于颜色/光照归一的 max 值（基于目标集）
    this.globalMaxH = Math.max(...toH, 0.0001);
  },

  installLoop() {
    const easeOutQuad = t => 1 - (1 - t) * (1 - t);

    const loop = () => {
      const now = Date.now();

      if (this.transition) {
        const { start, duration, fromH, toH, labelFadeMs } = this.transition;
        const elapsed = now - start;

        const t = Math.min(1, Math.max(0, elapsed / duration));
        const eased = easeOutQuad(t);

        // 灯光和自发光的淡入系数：跟随过渡进度
        const lightAlpha = eased;

        // 标签淡入
        const labelAlpha = Math.min(1, Math.max(0, (elapsed - duration) / labelFadeMs));

        for (let i = 0; i < this.barGroups.length; i++) {
          const bg = this.barGroups[i];
          const h = fromH[i] + (toH[i] - fromH[i]) * eased;

          bg.body.scale.y = Math.max(0.0001, h);
          bg.body.position.y = bg.body.scale.y / 2;

          const hex = this.colorForHeight(h, this.globalMaxH);
          bg.body.material.color.setHex(hex);
          bg.body.material.emissive.setHex(hex);
          bg.body.material.emissiveIntensity = (0.3 + 0.7 * (h / this.globalMaxH)) * lightAlpha;

          // 灯光强度乘以淡入系数
          bg.light.color.setHex(hex);
          bg.light.intensity = (0.6 + 1.3 * (h / this.globalMaxH)) * lightAlpha;

          if (bg.labelGroup) {
            bg.labelGroup.position.y = bg.body.scale.y + 0.06;
            bg.labelGroup.lookAt(camera.position);
            for (const sp of bg.labelGroup.children) {
              sp.material.opacity = labelAlpha;
            }
          }
        }

        if (t >= 1 && labelAlpha >= 1) {
          this.transition = null;
        }
      }

      renderer.render(scene, camera);
      loopId = canvas.requestAnimationFrame(loop);
    };

    this.loop = loop;
    loop();
  },

  toogleShowFlag() {
    if (this.showFlagBtnTimer) return;
    this.setData({ "showpodcast": !this.data.showpodcast, "showAnim": true });

    const target = this.data.showpodcast ? 'podcast' : 'radio';
    if (this.barGroups && this.barGroups.length) {
      this.startBarsTransition(target);
    }

    this.showFlagBtnTimer = setTimeout(() => {
      this.setData({ "showAnim": false });
      this.showFlagBtnTimer = null;
    }, 400);
  },

  handleJelly(e) {
    if (this.jellyTimer) return;
    const { no } = e.currentTarget.dataset;
    this.setData({ showJelly: no });
    this.jellyTimer = setTimeout(() => {
      this.setData({ showJelly: '-1' });
      clearTimeout(this.jellyTimer);
      this.jellyTimer = null;
    }, 400);
  },

  async onLoad() {
    // 加载带渲染的数据
    const app = getApp();
    const today = new Date();
    const data = await new Promise((resolve, reject) => {
      wx.request({
        url: `${API_BASE}/poadcast/getStatistics?wechat_openid=` + app.globalData.userInfo.openid + '&clientToday=' + today.toISOString(),
        method: "GET",
        success(res) {
          resolve(res.data);
        },
        reject(err) {
          console.error(err);
          reject();
        }
      })
    });

    console.log("得到的数据是：", data);
    this.renderData = data;
    this.setData({ totalPodcast: data.totalPodcast, totalRadio: data.totalRadio, totalCompleted: data.totalCompleted, totalCheckIns: data.totalCheckIns, consecutiveCheckIns: data.consecutiveCheckIns })
  },

  async onReady() {
    setTimeout(() => {
      this.setData({ leftInFlag: false })
    }, 1800);

    // 等待page总右侧加载进来
    await new Promise((res) => {
      setTimeout(() => {
        res();
      }, 500);
    })

    wx.createSelectorQuery()
      .select('#webgl')
      .node()
      .exec(async (res) => {
        canvas = res[0].node;

        // 创建一个与canvas关联的three.js
        THREE = createScopedThreejs(canvas);

        const sys = wx.getSystemInfoSync();
        const dpr = sys.pixelRatio || 1;
        const width = canvas.width;
        const height = canvas.height;

        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        renderer.setPixelRatio(dpr);
        renderer.setSize(width, height, false);
        renderer.outputEncoding = THREE.sRGBEncoding;

        // Scène + caméra
        scene = new THREE.Scene();
        scene.background = null;

        camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
        camera.position.set(1.1, 1, 2.6);
        camera.lookAt(0.1, 0.4, 0);

        // 构建数据点
        const renderData = this.renderData.podcast.map(v => Number(v) || 0);
        const maxVal = Math.max(...renderData, 1);
        const ballY = renderData.map(v => (v / maxVal) * 1.3);
        console.log('ballY:', ballY);

        const ballX = [1.25 - 5, 2.5 - 5, 3.75 - 5, 5 - 5, 6.25 - 5, 7.5 - 5, 8.75 - 5];
        ballX.forEach((val, idx, arr) => {
          arr[idx] = arr[idx] / 5;
        })

        // 黑色背景墙（放在柱子后面，改用能被光照影响的材质）
        const wallZ = -0.2;
        const wall = new THREE.Mesh(
          new THREE.PlaneGeometry(5, 3),
          new THREE.MeshStandardMaterial({ color: 0xaaaaaa, metalness: 0, roughness: 1 })
        );
        wall.position.set(-1, 0, wallZ);
        scene.add(wall);

        // 在 XY 平面添加底部网格（大小、颜色可调）
        const bottomGrid = new THREE.GridHelper(2, 10, 0x777777, 0x999999);
        bottomGrid.rotation.y = Math.PI / 2;
        bottomGrid.position.set(0.1, 0, -0.6);
        scene.add(bottomGrid);

        // 在 ZY 平面（侧面）添加网格，x 放在 1.25 - 5 - 0.06 的位置（与最左侧柱子对齐）
        const sideGrid = new THREE.GridHelper(1, 5, 0x777777, 0x999999);
        sideGrid.rotation.z = -Math.PI / 2;
        sideGrid.position.set(-0.9, 0.5, -0.1);
        scene.add(sideGrid);

        // 创建柱子（每根柱子内部放一个 PointLight，使柱子本身发光照亮墙面）
        if (!this.barGroups) this.barGroups = [];
        for (let i = 0; i < 7; i++) {
          const g = new THREE.Group();
          // 你的材质/mesh/light 保持
          const mat = new THREE.MeshPhysicalMaterial({
            color: this.palette[0],
            metalness: 1.5,
            roughness: 0.4,
            clearcoat: 0.1,
            transparent: true,
            opacity: 0.8,
            emissive: this.palette[0],
            emissiveIntensity: 0.5
          });
          const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
          body.scale.set(0.12, 0.001, 0.12);
          body.position.set(0, 0.0005, 0);
          g.add(body);

          const pl = new THREE.PointLight(this.palette[this.palette.length - 1], 0.2, 1.3, 1.5);
          pl.position.set(0, 0.2, -0.1);
          g.add(pl);

          g.position.set(ballX[i], 0, 0);
          scene.add(g);

          this.barGroups.push({ group: g, body, light: pl });
        }

        this.installLoop();

        // 用 podcast 做首次过渡（取代原先 animStart 那段）
        await this.startBarsTransition('podcast');

        wx.onWindowResize(() => {
          const w = canvas.width, h = canvas.height;
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h, false);
        });
      });
  },

  onShow() {

  },

  onHide() {

  },

  onUnload() {
    try {
      if (loopId) {
        canvas.cancelAnimationFrame(loopId);
        loopId = null;
      }
      if (renderer) {
        renderer.dispose();
        renderer = null;
      }
      camera = null;
      scene = null;
      canvas = null;
      THREE = null;
    } catch (e) {
      console.error('onUnload cleanup error:', e);
    }
  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh() {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage() {

  }
})