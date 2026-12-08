import { safeReturnPath } from "../src/lib/links";

/** A same-origin page to come back to after sign-in; never /auth or /api, never another origin. */
export function returnPath(raw: string | null): string {
  const path = safeReturnPath(raw);
  return path.startsWith("/auth/") || path.startsWith("/api/") ? "/" : path;
}
