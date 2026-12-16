/* Set light or dark mode before the page draws, so it does not flash. */
(function () {
  var t = null;
  try { t = localStorage.getItem("ts_theme"); } catch (e) {}
  if (t !== "dark" && t !== "light") t = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
})();
