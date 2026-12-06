Component({

  properties: {
    text: String,
    path: String
  },

  data: {

  },

  methods: {
    handleOpenPage() {
      wx.navigateTo({
        url: this.properties.path,
        success() { console.log('navigateTo success'); },
        fail(err) { console.error('navigateTo fail', err); }
      });
    },
  }
})