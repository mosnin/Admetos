// The theme follows the system until the person picks one (STANDARD section 9). Their pick is the one thing
// the app keeps in browser storage: a preference, never workspace data.
const KEY = "admetos.theme";

export function applyTheme(): void {
  const picked = localStorage.getItem(KEY);
  const dark = picked ? picked === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
}

export function toggleTheme(): void {
  const dark = !document.documentElement.classList.contains("dark");
  localStorage.setItem(KEY, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
}
