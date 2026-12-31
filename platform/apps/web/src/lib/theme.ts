// The person's interface preferences, the one thing the app keeps in browser storage (never workspace data):
// the theme, which follows the system until the person picks one (STANDARD section 9), and whether the
// sidebar is folded to its rail.
const KEY = "admetos.theme";
const SIDEBAR = "admetos.sidebar";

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
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function toggleTheme(): void {
  const dark = !document.documentElement.classList.contains("dark");
  write(KEY, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export const isDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");

export const sidebarFolded = (): boolean => typeof window !== "undefined" && read(SIDEBAR) === "folded";
export const setSidebarFolded = (folded: boolean) => write(SIDEBAR, folded ? "folded" : "open");

// Sound and touch are device preferences. Never put account data here.
const FEEDBACK = "admetos.feedback.v1";
export function feedbackSettings() {
  const [sound, touch, volume] = (read(FEEDBACK) ?? "").split(",");
  return { sound: sound !== "off", touch: touch !== "off", volume: /^(?:[1-9]0|100)$/.test(volume ?? "") ? Number(volume) : 40 };
}
export function saveFeedback(p: ReturnType<typeof feedbackSettings>) {
  const value = [p.sound ? "on" : "off", p.touch ? "on" : "off", p.volume].join(",");
  write(FEEDBACK, value);
  return read(FEEDBACK) === value;
}
