/* Applied before first paint so the stored theme never flashes. */
(function () {
  try {
    var q = new URLSearchParams(location.search);
    var theme = q.get('theme') || localStorage.getItem('warsha.theme') || 'system';
    var dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themeChoice = theme;
    /* Language: ?lang= wins, otherwise the stored choice (read by 404.html too). */
    var lang = q.get('lang') || localStorage.getItem('warsha.lang') || 'ar';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    try {
      localStorage.setItem('warsha.lang', lang);
    } catch (e) {
      /* private mode — preference simply does not persist */
    }
  } catch (e) {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.dataset.themeChoice = 'system';
  }
})();
