// The one-shot "just signed in" flag that lets the preloader play exactly once per sign-in. Ported from
// Podium's components/preloader/flag.ts (our own code). The app keeps nothing in browser storage but
// preferences, so the carrier here is only the short-lived cookie: the Worker's sign-in callback sets it
// (worker/index.ts), setup sets it when it hands over to the dashboard, the shell reads and clears it.
// It carries no identity and no secret; Max-Age is 60 s so an abandoned sign-in never replays it.
export const PRELOADER_FLAG = "admetos_preloader";
const MAX_AGE = 60;

export function setPreloaderFlag(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${PRELOADER_FLAG}=1; Max-Age=${MAX_AGE}; Path=/; SameSite=Lax`;
}

export function clearPreloaderFlag(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${PRELOADER_FLAG}=; Max-Age=0; Path=/; SameSite=Lax`;
}

/** Read and clear in one step; use it as a useState initializer so the first render already decides. */
export function consumePreloaderFlag(): boolean {
  if (typeof document === "undefined") return false;
  const set = document.cookie.split(/;\s*/).some((part) => part === `${PRELOADER_FLAG}=1`);
  if (set) clearPreloaderFlag();
  return set;
}
