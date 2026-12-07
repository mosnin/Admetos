import { SCOPES, parseScopes } from "@admetos/contracts";

/** Server-rendered pages: plain HTML, no scripts, no styling beyond the browser's. */

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

const SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: SECURITY_HEADERS });
}

function hidden(name: string, value: string | undefined): string {
  return value ? `<input type="hidden" name="${esc(name)}" value="${esc(value)}">` : "";
}

function error(message: string | undefined): string {
  return message ? `<p role="alert">${esc(message)}</p>` : "";
}

export function loginPage(opts: { oauthQuery?: string; appName?: string; error?: string }, status = 200): Response {
  const q = hidden("oauth_query", opts.oauthQuery);
  return page(
    "Sign in with Admetos",
    `<h1>Sign in with Admetos</h1>
${opts.appName ? `<p>${esc(opts.appName)}</p>` : ""}
${error(opts.error)}
<form method="post" action="/login">${q}<input type="hidden" name="mode" value="sign-in">
<p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="username" required></p>
<p><label for="password">Password</label><br><input id="password" name="password" type="password" autocomplete="current-password" required></p>
<p><button type="submit">Sign in</button></p>
</form>
<details><summary>Create an account</summary>
<form method="post" action="/login">${q}<input type="hidden" name="mode" value="sign-up">
<p><label for="new-name">Name</label><br><input id="new-name" name="name" autocomplete="name" required></p>
<p><label for="new-email">Email</label><br><input id="new-email" name="email" type="email" autocomplete="email" required></p>
<p><label for="new-password">Password</label><br><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="10" required></p>
<p><button type="submit">Create account</button></p>
</form>
</details>`,
    status,
  );
}

export function consentPage(opts: { oauthQuery: string; appName: string; scope: string | undefined }): Response {
  const items = parseScopes(opts.scope)
    .map((s) => `<li>${esc(SCOPES[s])}</li>`)
    .join("");
  const q = hidden("oauth_query", opts.oauthQuery);
  return page(
    "Sign in with Admetos",
    `<h1>Sign in with Admetos</h1>
<h2>${esc(opts.appName)}</h2>
<ul>${items}</ul>
<form method="post" action="/consent">${q}
<button type="submit" name="accept" value="true">Allow</button>
<button type="submit" name="accept" value="false">Deny</button>
</form>`,
  );
}

export function selectOrgPage(opts: { oauthQuery: string; orgs: { id: string; name: string }[]; error?: string }, status = 200): Response {
  const q = hidden("oauth_query", opts.oauthQuery);
  const choices = opts.orgs
    .map(
      (o) =>
        `<li><form method="post" action="/select-org">${q}<input type="hidden" name="organizationId" value="${esc(o.id)}"><button type="submit">${esc(o.name)}</button></form></li>`,
    )
    .join("");
  const create = `<form method="post" action="/select-org">${q}
<p><label for="org-name">Name</label><br><input id="org-name" name="name" required></p>
<p><label for="org-slug">Handle</label><br><input id="org-slug" name="slug" pattern="[a-z][a-z0-9-]*[a-z0-9]" minlength="2" maxlength="40" required></p>
<p><button type="submit">Create organization</button></p>
</form>`;
  return page(
    "Choose an organization",
    `<h1>Choose an organization</h1>
${error(opts.error)}
${opts.orgs.length ? `<ul>${choices}</ul><details><summary>New organization</summary>${create}</details>` : create}`,
    status,
  );
}

export function errorPage(message: string): Response {
  return page("Sign in with Admetos", `<h1>Sign in with Admetos</h1>${error(message)}`, 400);
}

export function accountPage(email: string): Response {
  return page(
    "Admetos",
    `<h1>Admetos</h1>
<p>${esc(email)}</p>
<form method="post" action="/logout"><button type="submit">Sign out</button></form>`,
  );
}
