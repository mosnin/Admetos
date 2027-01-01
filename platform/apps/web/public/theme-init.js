// Pre-paint theme, so a dark-mode visitor never sees a white flash. Same rule as src/lib/theme.ts.
try {
  var t = localStorage.getItem("theme");
  if (t === "dark" || ((!t || t === "system") && matchMedia("(prefers-color-scheme: dark)").matches)) document.documentElement.classList.add("dark");
} catch (e) {}
