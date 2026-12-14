// Theme before first paint (same rule as src/lib/theme.ts): saved pick, else the device setting.
// A file, not inline, so the page's Content-Security-Policy needs no 'unsafe-inline' for scripts.
try {
  var t = localStorage.getItem("spandan.theme");
  if (t !== "light" && t !== "dark") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  if (t === "light") document.querySelector('meta[name="theme-color"]').setAttribute("content", "#f4f4ef");
} catch (e) {}
