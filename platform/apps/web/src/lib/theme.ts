const KEY = "admetos.theme";

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage off: the preference lasts this visit */
  }
};

export function applyTheme(): void {
  const picked = read(KEY);
  const dark = picked ? picked === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.classList.toggle("light", !dark);
}

export function toggleTheme(): void {
  const dark = !document.documentElement.classList.contains("dark");
  write(KEY, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.classList.toggle("light", !dark);
}

export const isDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
