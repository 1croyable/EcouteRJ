// components/tabbar/tabbar.js
Component({

  /**
   * 组件的属性列表
   */
  properties: {
    activate: Number
  },

  /**
   * 组件的初始数据
   */
  data: {

  },

  /**
   * 组件的方法列表
   */
  methods: {
    onTabSelect(e) {
      const index = e.currentTarget.dataset.index;
      if (Number(index) === Number(this.properties.activate)) {
        return;
      }

      let targetUrl = "";
      switch (index) {
        // case "x":
        //   targetUrl = "/pages/home/home";
        //   break;
        // case "x":
        //   targetUrl = "/pages/spire/spire";
        //   break;
        case "0":
          targetUrl = "/pages/radios/radios";
          break;
        case "1":
          targetUrl = "/pages/compte/compte";
          break;
        default:
          return;
      }
      wx.redirectTo({
        url: targetUrl
      });
    }
  }
})