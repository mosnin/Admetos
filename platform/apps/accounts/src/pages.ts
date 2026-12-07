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

function notice(message: string | undefined): string {
  return message ? `<p role="status">${esc(message)}</p>` : "";
}

function scopeList(scope: string | null | undefined): string {
  return `<ul>${parseScopes(scope ?? undefined)
    .map((s) => `<li>${esc(SCOPES[s])}</li>`)
    .join("")}</ul>`;
}

export function loginPage(opts: { oauthQuery?: string; next?: string; appName?: string; error?: string }, status = 200): Response {
  const q = hidden("oauth_query", opts.oauthQuery) + hidden("next", opts.next);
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
<p><a href="/forgot">Forgot password?</a></p>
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
  const q = hidden("oauth_query", opts.oauthQuery);
  return page(
    "Sign in with Admetos",
    `<h1>Sign in with Admetos</h1>
<h2>${esc(opts.appName)}</h2>
${scopeList(opts.scope)}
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

/** Signed in, address not yet confirmed. The link in the email carries on to `next`. */
export function checkEmailPage(opts: { email: string; next: string; sent?: boolean; error?: string }, status = 200): Response {
  return page(
    "Check your email",
    `<h1>Check your email</h1>
<p>${esc(opts.email)}</p>
${error(opts.error)}${notice(opts.sent ? "Sent" : undefined)}
<form method="post" action="/verify">${hidden("next", opts.next)}<button type="submit">Resend</button></form>`,
    status,
  );
}

export function forgotPage(opts: { sent?: boolean } = {}): Response {
  return page(
    "Reset your password",
    `<h1>Reset your password</h1>
${opts.sent ? notice("If that address has an account, a reset link is on its way.") : ""}
<form method="post" action="/forgot">
<p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="email" required></p>
<p><button type="submit">Send link</button></p>
</form>`,
  );
}

export function resetPage(opts: { token?: string; error?: string }, status = 200): Response {
  if (!opts.token) {
    return page("Reset your password", `<h1>Reset your password</h1>${error(opts.error ?? "This link has expired")}<p><a href="/forgot">Send a new link</a></p>`, status);
  }
  return page(
    "Reset your password",
    `<h1>Reset your password</h1>
${error(opts.error)}
<form method="post" action="/reset">${hidden("token", opts.token)}
<p><label for="password">New password</label><br><input id="password" name="password" type="password" autocomplete="new-password" minlength="10" required></p>
<p><button type="submit">Set password</button></p>
</form>`,
    status,
  );
}

export function resetDonePage(): Response {
  return page("Password changed", `<h1>Password changed</h1><p><a href="/login">Sign in</a></p>`);
}

export function deviceEntryPage(opts: { error?: string } = {}, status = 200): Response {
  return page(
    "Connect a device",
    `<h1>Connect a device</h1>
${error(opts.error)}
<form method="get" action="/device">
<p><label for="user_code">Code</label><br><input id="user_code" name="user_code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required></p>
<p><button type="submit">Continue</button></p>
</form>`,
    status,
  );
}

export function deviceConfirmPage(
  opts: { userCode: string; appName: string; scope: string | null | undefined; orgs: { id: string; name: string }[]; error?: string },
  status = 200,
): Response {
  const code = hidden("user_code", opts.userCode);
  const orgChoice = opts.orgs.length
    ? `<fieldset><legend>Organization</legend>${opts.orgs
        .map(
          (o, i) =>
            `<p><label><input type="radio" name="organizationId" value="${esc(o.id)}"${i === 0 ? " checked" : ""}> ${esc(o.name)}</label></p>`,
        )
        .join("")}</fieldset>`
    : `<fieldset><legend>New organization</legend>
<p><label for="org-name">Name</label><br><input id="org-name" name="name" required></p>
<p><label for="org-slug">Handle</label><br><input id="org-slug" name="slug" pattern="[a-z][a-z0-9-]*[a-z0-9]" minlength="2" maxlength="40" required></p>
</fieldset>`;
  return page(
    "Connect a device",
    `<h1>Connect a device</h1>
<h2>${esc(opts.appName)}</h2>
<p>${esc(opts.userCode)}</p>
${error(opts.error)}
${scopeList(opts.scope)}
<form method="post" action="/device">${code}
${orgChoice}
<button type="submit" name="accept" value="true">Allow</button>
</form>
<form method="post" action="/device">${code}<button type="submit" name="accept" value="false">Deny</button></form>`,
    status,
  );
}

export function deviceDonePage(approved: boolean): Response {
  return page("Connect a device", `<h1>${approved ? "Device connected" : "Request denied"}</h1><p>You can close this page.</p>`);
}

export function tooManyPage(): Response {
  return page("Slow down", `<h1>Slow down</h1>${error("Too many attempts. Try again in a few minutes.")}`, 429);
}

/** An org admin installs an app: the same look and copy rules as consent. */
export function installPage(
  opts: { appId: string; appName: string; scopes: readonly string[]; orgs: { id: string; name: string }[]; error?: string },
  status = 200,
): Response {
  const app = hidden("app", opts.appId);
  const orgChoice = `<fieldset><legend>Organization</legend>${opts.orgs
    .map(
      (o, i) =>
        `<p><label><input type="radio" name="organizationId" value="${esc(o.id)}"${i === 0 ? " checked" : ""}> ${esc(o.name)}</label></p>`,
    )
    .join("")}</fieldset>`;
  return page(
    "Install an app",
    `<h1>Install an app</h1>
<h2>${esc(opts.appName)}</h2>
${error(opts.error)}
${scopeList(opts.scopes.join(" "))}
<form method="post" action="/install">${app}
${orgChoice}
<button type="submit">Install</button>
</form>`,
    status,
  );
}

/** The apps an org has installed, each removable by an org admin. */
export function orgAppsPage(opts: { orgSlug: string; orgName: string; apps: { appId: string; name: string }[] }): Response {
  const rows = opts.apps
    .map(
      (a) =>
        `<li>${esc(a.name)} <form method="post" action="/orgs/${esc(opts.orgSlug)}/apps/remove">${hidden("app", a.appId)}<button type="submit">Remove</button></form></li>`,
    )
    .join("");
  return page("Apps", `<h1>Apps</h1><h2>${esc(opts.orgName)}</h2>${rows ? `<ul>${rows}</ul>` : "<p>None</p>"}`);
}

export function forbiddenPage(message: string): Response {
  return page("Admetos", `<h1>Admetos</h1>${error(message)}`, 403);
}
