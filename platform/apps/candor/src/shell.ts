import { MEMBER_CSS } from "./orbit.js";
import { esc, newNonce, pageCsp } from "./http.js";

/**
 * The frame of Candor's own pages for members (`/app`, `/auth/*`): server-rendered HTML with no script at all
 * and one nonce'd style block, under the same CSP as the portal (`pageCsp`), plus COOP, CORP and `no-store`.
 * Every value put into a page goes through `esc`.
 */
export const MEMBER_PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
});

export interface ShellOptions {
  /** Extra CSS, inside the nonce'd block (the trust page preview's theme). */
  css?: string;
  /** The signed-in person's navigation and sign-out form; absent on sign-in pages. */
  nav?: { csrf: string; name: string | null; role: string | null; path?: string };
  headers?: Record<string, string>;
}

export function htmlPage(status: number, title: string, body: string, opts: ShellOptions = {}): Response {
  const nonce = newNonce();

  const signedIn = opts.nav;
  const links = [
    ["/app", "Overview"], ["/app/evidence", "Evidence"], ["/app/access", "Access"],
    ["/app/trust-page", "Trust page"], ["/app/reviews", "Reviews"], ["/app/log", "Disclosure log"],
    ["/app/settings", "Settings"],
  ] as const;
  const path = signedIn?.path?.replace(/\/$/, "") || "/app";
  const nav = signedIn
    ? `<header class="app-header">
      <div class="app-head">
        <a class="candor-brand" href="/app"><span class="seal" aria-hidden="true"></span>Candor</a>
        <div class="identity">
          <span class="who"><bdi>${esc(signedIn.name ?? "Signed in")}</bdi>${signedIn.role ? ` <small>${esc(signedIn.role)}</small>` : ""}</span>
          <form method="post" action="/auth/logout" class="inline">${csrfField(signedIn.csrf)}<button type="submit">Sign out</button></form>
        </div>
      </div>
      <nav aria-label="Candor">${links.map(([href,label]) =>
        `<a href="${href}"${path === href || (href !== "/app" && path.startsWith(href + "/")) ? ' aria-current="page"' : ""}>${label}</a>`
      ).join("")}</nav>
    </header>`
    : "";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">` +
    `<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}${title === "Candor" ? "" : " · Candor"}</title><style nonce="${nonce}">${MEMBER_CSS}${opts.css ?? ""}</style></head><body class="${signedIn ? "workspace" : "entry"}"><a class="skip" href="#content">Skip to content</a>${nav}<main id="content" tabindex="-1">${signedIn ? "" : '<span class="seal" aria-hidden="true"></span>'}${body}</main></body></html>`;
  return new Response(html, { status, headers: { ...MEMBER_PAGE_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": pageCsp(nonce), ...(opts.headers ?? {}) } });
}

export const csrfField = (csrf: string) => `<input type="hidden" name="csrf" value="${esc(csrf)}">`;

/** A 303: to a page of Candor's own, or (signing out) to Accounts' end-session endpoint. */
export function seeOther(location: string, headers: Record<string, string | string[]> = {}): Response {
  const h = new Headers({ location, "cache-control": "no-store" });
  for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
  return new Response(null, { status: 303, headers: h });
}
