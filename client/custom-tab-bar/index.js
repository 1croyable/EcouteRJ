Component({
  data: { selected: 0, hidden: false },
  methods: {
    change(e) {
      const index = Number(e.currentTarget.dataset.index);
      if (index === this.data.selected) return;
      wx.switchTab({ url: ['/pages/radios/radios', '/pages/compte/compte'][index] });
    }
  }
});
