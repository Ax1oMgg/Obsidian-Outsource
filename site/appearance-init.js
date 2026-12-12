(() => {
  try {
    const root = document.documentElement;
    const theme = localStorage.getItem("vkr-theme");
    if (theme) root.dataset.vkrTheme = theme;
    if (localStorage.getItem("vkr-font") === "sans") root.dataset.vkrFont = "sans";
  } catch {}
})();
