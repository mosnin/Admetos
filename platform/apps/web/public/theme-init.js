// Pre-paint theme, so a dark-mode visitor never sees a white flash. Same rule as src/lib/theme.ts.
try {
  var t = localStorage.getItem("theme");
  if (t === "dark" || ((!t || t === "system") && matchMedia("(prefers-color-scheme: dark)").matches)) document.documentElement.classList.add("dark");
} catch (e) {}

// Only the incoming Accounts step opts into a document transition. Keep
// outgoing navigation to native pages independent of the login preloader.
window.addEventListener("pagereveal", (event) => {
  const clear = () => document.getElementById("accounts-arrival")?.remove();
  if (event.viewTransition) event.viewTransition.finished.then(clear, clear);
  else clear();
}, { once: true });
