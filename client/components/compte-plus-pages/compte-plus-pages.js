// components/compte-plus-pages/compte-plus-pages.js
Component({

  /**
   * 组件的属性列表
   */
  properties: {
    text: String,
    path: String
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
    handleOpenPage() {
      wx.navigateTo({
        url: this.properties.path,
        success() { console.log('navigateTo success'); },
        fail(err) { console.error('navigateTo fail', err); }
      });
    },
  }
})