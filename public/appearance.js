try {
  const key = localStorage.getItem("admetos.theme");
  if (key === "light" || key === "dark") document.documentElement.dataset.theme = key;
} catch {
  // The system preference works without storage.
}
