try {
  const choice = localStorage.getItem("admetos.theme");
  const dark = choice === "dark" || (choice !== "light" && matchMedia("(prefers-color-scheme:dark)").matches);
  document.documentElement.classList.toggle("dark",dark);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
} catch {}
