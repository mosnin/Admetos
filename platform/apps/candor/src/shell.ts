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
  nav?: { csrf: string; name: string | null; role: string | null };
  headers?: Record<string, string>;
}

export function htmlPage(status: number, title: string, body: string, opts: ShellOptions = {}): Response {
  const nonce = newNonce();
  const nav = opts.nav
    ? `<nav><a href="/app">Candor</a> <a href="/app/evidence">Evidence</a> <a href="/app/access">Access</a> <a href="/app/trust-page">Trust page</a> <a href="/app/reviews">Reviews</a> <a href="/app/log">Disclosure log</a> <a href="/app/settings">Settings</a>` +
      `<span class="who">${esc(opts.nav.name ?? "Signed in")}${opts.nav.role ? ` (${esc(opts.nav.role)})` : ""}</span>` +
      `<form method="post" action="/auth/logout" class="inline">${csrfField(opts.nav.csrf)}<button type="submit">Sign out</button></form></nav>`
    : "";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">` +
    `<title>${esc(title)}</title><style nonce="${nonce}">${MEMBER_CSS}${opts.css ?? ""}</style></head><body>${nav}<main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { ...MEMBER_PAGE_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": pageCsp(nonce), ...(opts.headers ?? {}) } });
}

export const csrfField = (csrf: string) => `<input type="hidden" name="csrf" value="${esc(csrf)}">`;

/** A 303: to a page of Candor's own, or (signing out) to Accounts' end-session endpoint. */
export function seeOther(location: string, headers: Record<string, string | string[]> = {}): Response {
  const h = new Headers({ location, "cache-control": "no-store" });
  for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
  return new Response(null, { status: 303, headers: h });
}

const MEMBER_CSS =
  "*{box-sizing:border-box}body{margin:0;background:#fafafa;color:#1a1a1a;font-family:system-ui,sans-serif;line-height:1.5}" +
  "nav{display:flex;gap:1rem;align-items:center;flex-wrap:wrap;padding:.75rem 1rem;background:#fff;border-bottom:1px solid #ddd}nav .who{margin-left:auto;color:#555}" +
  "main{max-width:60rem;margin:0 auto;padding:1.5rem 1rem}h1{margin:0 0 1rem}h2{margin-top:2rem}.muted{color:#555}" +
  "section,.card{background:#fff;border:1px solid #ddd;border-radius:6px;padding:1rem;margin:1rem 0}" +
  "table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #eee;vertical-align:top}" +
  "form.inline{display:inline;margin:0}label{display:block;margin:.4rem 0}textarea{width:100%;min-height:6rem;font:inherit}" +
  "input[type=text],input[type=number],input[type=date],select{padding:.3rem;font:inherit}button{font:inherit;padding:.35rem .8rem;cursor:pointer}" +
  ".ok{color:#0a6b2d}.bad{color:#a11}.notice{background:#eef6ee;border:1px solid #9c9;padding:.5rem 1rem;border-radius:6px}.error{background:#fbeaea;border:1px solid #d99;padding:.5rem 1rem;border-radius:6px}";
