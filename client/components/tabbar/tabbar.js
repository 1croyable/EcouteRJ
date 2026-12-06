Component({

  properties: {
    activate: Number
  },

  data: {

  },

  methods: {
    onTabSelect(e) {
      const index = e.currentTarget.dataset.index;
      if (Number(index) === Number(this.properties.activate)) {
        return;
      }

      let targetUrl = "";
      switch (index) {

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