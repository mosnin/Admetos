// Pre-paint theme, so a dark-mode visitor never sees a white flash. Same rule as src/lib/theme.ts.
try {
  var t = localStorage.getItem("admetos.theme");
  if (t === "light") document.documentElement.classList.add("light");
  if (t === "dark" || (!t && matchMedia("(prefers-color-scheme: dark)").matches)) document.documentElement.classList.add("dark");
} catch (e) {}
