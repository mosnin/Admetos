import { workspaceLink } from "./workspace-link.js";
import { auditApproval } from "./mcp-approval-labels.js";
import { AGENT_AUTHORITY_APP, AgentId, MCP_FIXED_INPUT_TOOLS, MCP_READ_GRANT_MAX, SCOPES, parseScopes } from "@admetos/contracts";
import type { HandleView, MessagingChannel, QuietHours } from "@admetos/contracts";
import type { AuditAction, AuditEntry } from "./audit.js";
import { button, consentRow, emptyState, formRow, group, input, panel, primaryLink, row, rows, segmented, select, stateWord, tabs, view } from "./ui.js";
import { brandLogo } from "./brand-logo.js";

/** Native Orbit views keep the authentication and consent journeys functional without scripting. */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

/** Styles, fonts and images from this origin only; nothing else loads. */
export const ASSET_SOURCES = "style-src 'self'; font-src 'self'; img-src 'self'";

const CSP = `default-src 'none'; ${ASSET_SOURCES}; base-uri 'none'; frame-ancestors 'none'`;

/** A sign-in form's check that a person is there (turnstile.ts): its markup, and the origins it loads from. */
export interface HumanCheckView {
  head: string;
  body: string;
  origins: readonly string[];
}

/** The auth policy, plus the check's script and frame when a form carries one. */
function checkedPage(title: string, body: string, status: number, check: HumanCheckView | undefined, step: AuthFrame = {}): Response {
  if (!check) return page(title, body, status, step);
  const from = check.origins.join(" ");
  return page(title, body, status, { ...step, head: check.head, csp: `default-src 'none'; ${AUTH_ASSET_SOURCES}; script-src 'self' ${from}; frame-src ${from}; base-uri 'none'; frame-ancestors 'none'` });
}

/** Explicit grants only. No external analytics, inline style, script or remote assets. */
export const CONSOLE_ASSET_SOURCES = ASSET_SOURCES;
const CONSOLE_CSP = `default-src 'none'; ${CONSOLE_ASSET_SOURCES}; script-src 'self'; base-uri 'none'; frame-ancestors 'none'`;
const REVIEW_CSP = `default-src 'none'; ${CONSOLE_ASSET_SOURCES}; script-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
const AUTH_ASSET_SOURCES = ASSET_SOURCES;
const AUTH_CSP = `${CSP}; script-src 'none'`;

const TABS_SCRIPT = `<script src="/assets/tabs.js" referrerpolicy="no-referrer" defer></script>`;
export type Layout = "auth" | "console";
const STYLES = ["apollo", "accounts"].map(file =>
  `<link rel="stylesheet" href="/assets/${file}.css" referrerpolicy="no-referrer">`).join("");
const BRAND = `<a class="account-brand" href="/" referrerpolicy="no-referrer"><img src="/brand-mark-96.png" referrerpolicy="no-referrer" width="32" height="32" alt="">Admetos</a>`;

/** Where a sign-in step sits: its place in the flow, the step before it, and the app being signed in to. */
export interface AuthFrame {
  /** The step's place: `at` counts from 0 of `of` steps. Drawn as the segmented bar, never as text. */
  step?: { at: number; of: number };
  /** The previous step, for Back. */
  back?: string;
  /** The app the person is signing in to, when known. */
  app?: string | undefined;
}

/** Reserved first-party names used by client registration, never populated from an OAuth parameter. */
export const ART_APPS = ["Operate", "Podium", "Pipes", "Stored", "Cadre", "Scalar"] as const;

// The identity panel stays the same for every client. A requesting app's
// self-supplied name must never appear inside Admetos branding.
const identityArt = `<aside class="identity-art" aria-hidden="true">
  <div class="identity-orbit"><i></i><i></i><i></i><i></i><i></i>
  <img src="/brand-mark-96.png" referrerpolicy="no-referrer" width="90" height="90" alt=""></div>
  <div class="identity-caption"><span>Admetos Accounts</span><strong>One account for your workspaces.</strong>
  <p>Choose the apps you use and control what your assistants can do.</p></div>
</aside>`;

function stepBar(step: { at: number; of: number } | undefined): string {
  if (!step || step.of < 2) return "";
  const at = Math.min(Math.max(step.at, 0), step.of - 1);
  return `<div class="identity-steps" role="progressbar" aria-valuemin="1" aria-valuemax="${step.of}" aria-valuenow="${at + 1}" aria-label="Step ${at + 1} of ${step.of}">${Array.from(
    { length: step.of },
    (_, i) => `<i${i <= at ? " data-on" : ""}></i>`,
  ).join("")}</div>`;
}

// With "no-referrer" browsers can send Origin: null on a normal form POST.
// Require the exact issuer on the server. Preserve Origin on same-origin
// submits and keep every referrer off cross-origin requests. Static assets
// have their own no-referrer policy so they never receive OAuth query data.
function securityHeaders(csp = CSP, posts = false) {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": csp,
    "x-content-type-options": "nosniff",
    "referrer-policy": posts ? "same-origin" : "no-referrer",
  };
}

export function page(title: string, body: string, status = 200, opts: { csp?: string; head?: string; layout?: Layout; localReview?: true } & AuthFrame = {}): Response {
  const layout = opts.layout ?? "auth";
  const posts = body.includes('method="post"');
  const meta = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · Admetos</title><link rel="icon" href="/brand-mark-96.png" referrerpolicy="no-referrer">`;
  const auth = layout === "auth";
  const back = opts.back ? `<a class="identity-back" href="${esc(opts.back)}">Back</a>` : "";
  const nav = auth ? back : `<nav aria-label="Account">
    <a href="/">Account</a>
    <a href="/connect">AI connections</a>
    <a href="/mcp-keys">Access keys</a>
  </nav>`;
  const top = `<header class="account-top">${BRAND}${nav}</header>`;
  const main = auth
    ? `<div class="identity-view"><div class="identity-content">${top}<main id="content" tabindex="-1">${stepBar(opts.step)}${body}</main></div>${identityArt}</div>`
    : `${top}<main id="content" tabindex="-1">${body}</main>`;
  const tabs = !auth && body.includes('class="ui-tabs"') ? TABS_SCRIPT : "";
  const head = opts.localReview ? "" : tabs + (opts.head ?? "");
  const csp = opts.localReview ? REVIEW_CSP : opts.csp ?? (auth ? AUTH_CSP : head ? CONSOLE_CSP : CSP);
  const html = `<!doctype html><html lang="en"><head>${meta}${STYLES}${head}</head>
<body class="orbit-account" data-layout="${layout}"><a class="orbit-skip" href="#content">Skip to content</a>${main}</body></html>`;
  return new Response(html, { status, headers: securityHeaders(csp, posts) });
}

export function hidden(name: string, value: string | undefined): string {
  return value ? `<input type="hidden" name="${esc(name)}" value="${esc(value)}">` : "";
}

export function error(message: string | undefined): string {
  return message ? `<p role="alert" id="error">${esc(message)}</p>` : "";
}

/** Ties a field to the page's error, so a screen reader reads it with the field. */
function invalid(message: string | undefined): string {
  return message ? ` aria-invalid="true" aria-describedby="error"` : "";
}

export function notice(message: string | undefined): string {
  return message ? `<p role="status">${esc(message)}</p>` : "";
}

/** Name and handle of an org being created; the handle travels in every token's org claim. */
function newOrgFields(): string {
  return `<p><label for="org-name">Workspace name</label><br><input id="org-name" name="name" autocomplete="organization" required></p>
<p><label for="org-slug">Workspace slug</label><br><input id="org-slug" name="slug" pattern="[a-z][a-z0-9\\-]*[a-z0-9]" minlength="2" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="northwind" aria-describedby="slug-rules" required>
<small id="slug-rules">This appears in your MCP address. Use 2–40 lowercase letters, numbers or hyphens. Start with a letter and end with a letter or number.</small></p>`;
}

/** A workspace's name, marked when it is the person's own. */
function workspaceName(o: { name: string; personal?: boolean | undefined }): string {
  return `${esc(o.name)}${o.personal ? " <small>Personal</small>" : ""}`;
}

/**
 * What an app asks for, grouped by what it means for the person: about them,
 * about the workspace, money, acting for them, and running the workspace. The
 * weighty ones say so in a word; nothing is a tick list to skim past.
 */
const SCOPE_GROUPS: readonly { label: string; weight?: "money" | "acts" | "admin"; scopes: readonly string[] }[] = [
  { label: "About you", scopes: ["openid", "profile", "email", "offline_access"] },
  { label: "The workspace", scopes: ["org:read", "events:read", "events:subscribe", "context:read", "agents:read", "connections:read", "realtime:subscribe", "messaging:read"] },
  { label: "Money", weight: "money", scopes: ["wallet:read", "wallet:charge", "cards:pay", "research:read", "research:run", "catalog:call"] },
  { label: "Acting for you", weight: "acts", scopes: ["events:publish", "context:write", "agents:act", "connections:use", "messaging:send"] },
  { label: "Running the workspace", weight: "admin", scopes: ["org:admin", "wallet:govern"] },
];

function scopeList(scope: string | null | undefined): string {
  const asked = parseScopes(scope ?? undefined);
  const placed = new Set(SCOPE_GROUPS.flatMap((g) => g.scopes));
  const groups = [...SCOPE_GROUPS, { label: "Also", scopes: asked.filter((s) => !placed.has(s)) }]
    .map((g) => ({ ...g, here: asked.filter((s) => g.scopes.includes(s)) }))
    .filter((g) => g.here.length);
  return `<div class="ui-sheet">${groups
    .map(
      (g) =>
        `<section aria-label="${esc(g.label)}"><h3 class="ui-sec-h">${esc(g.label)}</h3><ul class="ui-rows" role="list">${g.here
          .map((s) => consentRow({ title: SCOPES[s], ...("weight" in g && g.weight && s !== "wallet:read" ? { weight: g.weight } : {}) }))
          .join("")}</ul></section>`,
    )
    .join("")}</div>`;
}

/** Where a sign-in carries on to: the OAuth request it came from, or a page on this site. */
interface Resume {
  oauthQuery?: string | undefined;
  next?: string | undefined;
}

function resumeFields(r: Resume): string {
  return hidden("oauth_query", r.oauthQuery) + hidden("next", r.next);
}

/** Back to the email step, carrying the request it came from. */
function loginHref(r: Resume): string {
  if (r.oauthQuery) return `/login?${r.oauthQuery}`;
  return r.next ? `/login?${new URLSearchParams({ next: r.next })}` : "/login";
}

/** Native adaptation of Bencho one-time-code. A single input handles autofill,
 * paste, selection and correction. Only the issuer decides whether it worked.
 * No code is copied into page state, storage or another control. */
function codeInput(id: string, name: string, label: string, err?: string): string {
  return `<p class="account-code" data-orbit-bencho="one-time-code"><label for="${id}">${label}</label>
  <span class="otp-row"><span class="otp-cells" aria-hidden="true">${'<i></i>'.repeat(6)}</span>
  <input class="otp-field" id="${id}" name="${name}" autocomplete="one-time-code" inputmode="numeric"
    pattern="[0-9]{6}" maxlength="6" minlength="6" dir="ltr"${invalid(err)} required></span></p>`;
}

/** Email first: one field. What happens next is the same whether or not the address has an account. */
export function loginPage(
  opts: Resume & {
    appName?: string | undefined;
    email?: string;
    error?: string;
    google?: boolean;
    /** The error is not about the address (Google, an expired step). */ emailValid?: boolean;
    humanCheck?: HumanCheckView | undefined;
  },
  status = 200,
): Response {
  return checkedPage(
    "Sign in with Admetos",
    `<h1>Sign in to Admetos</h1>
<p>${opts.appName ? `Continue to ${esc(opts.appName)}. ` : ""}Enter your email to sign in or create an account.</p>
<form method="post" action="/login">${resumeFields(opts)}
<p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" value="${esc(opts.email ?? "")}"${invalid(opts.emailValid ? undefined : opts.error)} required></p>
${opts.humanCheck?.body ?? ""}${error(opts.error)}<p><button type="submit">Continue</button></p>
</form>${opts.google ? `
<form method="post" action="/login/google">${resumeFields(opts)}<button type="submit">Continue with Google</button></form>` : ""}`,
    status,
    opts.humanCheck,
    { step: { at: 0, of: 2 }, app: opts.appName },
  );
}

/** The code we emailed. Shown for every address, with or without an account. */
export function codePage(opts: Resume & { email: string; error?: string; sent?: boolean }, status = 200): Response {
  const keep = hidden("email", opts.email) + resumeFields(opts);
  const password = new URLSearchParams({ email: opts.email });
  if (opts.oauthQuery) password.set("oauth_query", opts.oauthQuery);
  else if (opts.next) password.set("next", opts.next);
  return page(
    "Sign in with Admetos",
    `<h1>Check your email</h1>
<p>Enter the code we sent to <strong>${esc(opts.email)}</strong></p>
<form method="post" action="/login/code">${keep}
${codeInput("code", "code", "Code", opts.error)}
${error(opts.error)}${notice(opts.sent ? "New code sent" : undefined)}<p><button type="submit">Continue</button></p>
</form>
<form method="post" action="/login/resend">${keep}<button type="submit">Send a new code</button></form>
<p><a href="/login/password?${esc(password.toString())}">Use a password instead</a></p>`,
    status,
    { step: { at: 1, of: 2 }, back: loginHref(opts) },
  );
}

/** For accounts that have a password. Wrong address and wrong password read the same. */
export function passwordPage(opts: Resume & { email: string; error?: string; humanCheck?: HumanCheckView | undefined }, status = 200): Response {
  return checkedPage(
    "Sign in with Admetos",
    `<h1>Enter your password</h1>
<p>Sign in with Admetos.</p>
<form method="post" action="/login/password">${resumeFields(opts)}
<p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="username" value="${esc(opts.email)}" required></p>
<p><label for="password">Password</label><br><input id="password" name="password" type="password" autocomplete="current-password"${invalid(opts.error)} required></p>
${opts.humanCheck?.body ?? ""}${error(opts.error)}<p><button type="submit">Sign in</button></p>
</form>
<p><a href="/forgot">Forgot password?</a></p>`,
    status,
    opts.humanCheck,
    { step: { at: 1, of: 2 }, back: loginHref(opts) },
  );
}

/** Second step, when two-step verification is on: the authenticator code, or a backup code. */
export function twoFactorPage(opts: Resume & { error?: string }, status = 200): Response {
  const keep = resumeFields(opts);
  return page(
    "Two-step verification",
    `<h1>Two-step verification</h1>
<p>One more step to sign in.</p>
<form method="post" action="/login/two-factor">${keep}
${codeInput("code", "code", "Code from your authenticator app", opts.error)}
${error(opts.error)}<p><button type="submit">Continue</button></p>
</form>
<details><summary>Use a backup code</summary>
<form method="post" action="/login/two-factor">${keep}
<p><label for="backup-code">Backup code</label><br><input id="backup-code" name="backupCode" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" required></p>
<p><button type="submit">Continue</button></p>
</form>
</details>`,
    status,
    { step: { at: 2, of: 3 }, back: loginHref(opts) },
  );
}

/** A new account's one question. */
export function namePage(opts: { next: string; error?: string }, status = 200): Response {
  return page(
    "Your name",
    `<h1>What&#39;s your name?</h1>
<p>This is how people and agents see you in every Admetos app.</p>
<form method="post" action="/welcome">${hidden("next", opts.next)}
<p><label for="name">Name</label><br><input id="name" name="name" autocomplete="name" maxlength="100"${invalid(opts.error)} required></p>
${error(opts.error)}<p><button type="submit">Continue</button></p>
</form>`,
    status,
    { step: { at: 2, of: 3 } },
  );
}

/**
 * Show the requesting app together with the exact return destination.
 */
export function consentPage(opts: { oauthQuery: string; appName: string; scope: string | undefined; returnsTo?: string; selfNamed?: boolean }): Response {
  const q = hidden("oauth_query", opts.oauthQuery);
  return page(
    "Sign in with Admetos",
    `<h1>Sign in with Admetos</h1>
<h2><bdi>${esc(opts.appName)}</bdi></h2>
${opts.returnsTo ? `<p>Returns to <bdi>${esc(opts.returnsTo)}</bdi></p>` : ""}
${scopeList(opts.scope)}
<form method="post" action="/consent">${q}
<button type="submit" name="accept" value="true">Allow</button>
<button type="submit" name="accept" value="false">Deny</button>
</form>`,
    200,
    { app: opts.selfNamed ? undefined : opts.appName },
  );
}

/** Only reached with more than one org (or none): personal space first. */
export function selectOrgPage(opts: { oauthQuery: string; orgs: { id: string; name: string; personal?: boolean; slug?: string }[]; error?: string }, status = 200): Response {
  const q = hidden("oauth_query", opts.oauthQuery);
  const choices = opts.orgs
    .map(
      (o) =>
        `<li><form method="post" action="/select-org">${q}<input type="hidden" name="organizationId" value="${esc(o.id)}"><button type="submit" class="workspace-choice"><span>${workspaceName(o)}</span>${o.slug ? `<small>${esc(o.slug)}</small>` : ""}</button></form></li>`,
    )
    .join("");
  const create = `<form method="post" action="/select-org">${q}
${newOrgFields()}
<p><button type="submit">Create workspace</button></p>
</form>`;
  return page(
    "Choose a workspace",
    `<h1>Choose a workspace</h1>
<p>${opts.orgs.length ? "Check the workspace slug before you continue." : "Create a workspace to continue."}</p>
${error(opts.error)}
${opts.orgs.length ? `<ul>${choices}</ul><details${opts.error ? " open" : ""}><summary>Create a workspace</summary>${create}</details>` : create}`,
    status,
  );
}

export function errorPage(message: string): Response {
  return page("Couldn’t continue", `<h1>Couldn’t continue</h1>${error(message)}
<p><a class="orbit-button" href="/connect">Review AI connections</a></p>
<p><a href="/">Return to your account</a></p>`, 400);
}

const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Member" } as const;
type RoleName = keyof typeof ROLE_LABEL;

function signOut(): string {
  return `<form method="post" action="/logout"><button type="submit">Sign out</button></form>`;
}

/** "Chrome on Mac" from a user agent; the full string stays in the title. */
export function deviceName(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : undefined;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : undefined;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? ua.slice(0, 60);
}

export function when(date: Date): string {
  const iso = new Date(date).toISOString();
  return `<time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")}</time>`;
}

/** "A", "A and B", "A, B and C". */
export function andList(items: readonly string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : (items[0] ?? "");
}

/** Signed in: who you are, your workspaces, how you sign in, your sessions, your data. */
export function accountPage(
  opts: {
    name: string;
    email: string;
    /** Personal workspace first. */
    orgs: { slug: string; name: string; role: RoleName; personal?: boolean }[];
    sessions: { id: string; userAgent?: string | null; createdAt: Date; current: boolean }[];
    hasPassword: boolean;
    twoFactor: boolean;
    /** The messaging service is configured: link to the Messaging page. */
    messaging?: boolean;
    /** Workspaces the person is the only owner of, with others in them: deleting the account waits on these. */
    eraseBlockers?: readonly { slug: string; name: string }[];
    /** The error is about deleting the account: open that disclosure, not the new-workspace one. */
    eraseError?: boolean;
    /** The card vault is connected: link the person's cards (cards.ts). */
    cards?: boolean;
    error?: string;
    notice?: string;
  },
  status = 200,
): Response {
  const blockers = opts.eraseBlockers ?? [];
  const erase = blockers.length
    ? `<p>First make someone else an owner of ${andList(blockers.map((b) => `<a href="/orgs/${esc(b.slug)}">${esc(b.name)}</a>`))}, or delete ${blockers.length > 1 ? "them" : "it"}.</p>`
    : `<form method="post" action="/account/delete"><button type="submit">Email me a code</button></form>`;
  const orgs = opts.orgs.map(o => {
    const slug = encodeURIComponent(o.slug);
    return `<li><span><a class="account-org" href="/orgs/${esc(slug)}"><bdi>${esc(o.name)}</bdi></a>
      <small>${o.personal ? "Personal" : ROLE_LABEL[o.role]} · ${esc(o.slug)}</small></span>
      <div class="account-choices">
        <a href="/connect?org=${esc(slug)}" aria-label="AI connections in ${esc(o.name)}">AI connections</a>
        <a class="orbit-button" data-variant="outline" data-size="sm" href="${esc(workspaceLink(o.slug))}"
          referrerpolicy="no-referrer" aria-label="Open ${esc(o.name)}">Open workspace</a>
      </div>
    </li>`;
  }).join("");
  const create = `<form method="post" action="/orgs">
${newOrgFields()}
<p><button type="submit">Create workspace</button></p>
</form>`;
  const sessions = opts.sessions
    .map((s) => {
      const name = deviceName(s.userAgent);
      const device = `<span${s.userAgent ? ` title="${esc(s.userAgent)}"` : ""}>${esc(name)} <small>${when(s.createdAt)}</small></span>`;
      return s.current
        ? `<li>${device} <span>This device</span></li>`
        : `<li>${device} <form method="post" action="/sessions/end">${hidden("session", s.id)}<button type="submit" aria-label="End session on ${esc(name)}">End</button></form></li>`;
    })
    .join("");
  const password = opts.hasPassword
    ? `<form method="post" action="/password">
<p><label for="current-password">Current password</label><br><input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required></p>
<p><label for="new-password">New password</label><br><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="10" required></p>
<p><button type="submit">Change password</button></p>
</form>`
    : `<form method="post" action="/password">
<p><label for="new-password">New password</label><br><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="10" required></p>
<p><button type="submit">Set password</button></p>
</form>`;
  const twoFactor = opts.twoFactor
    ? `<p>On</p>
<form method="post" action="/two-step/off">
<p><label for="two-factor-proof">Authenticator code, backup code or password</label><br><input id="two-factor-proof" name="proof" type="password" autocomplete="off" required></p>
<p><button type="submit">Turn off</button></p>
</form>`
    : `<p>Off</p>
<form method="post" action="/two-step/setup">
${opts.hasPassword ? `<p><label for="two-factor-password">Password</label><br><input id="two-factor-password" name="password" type="password" autocomplete="current-password" required></p>` : ""}
<p><button type="submit">Turn on</button></p>
</form>`;
  const preferences = [
    ["Assistant permissions", "Choose which tools and inputs each connection may use.", "/mcp-permissions"],
    ["Personal access keys", "Limit a key to read-only tasks or revoke one.", "/mcp-keys"],
    ...(opts.messaging ? [["Messaging", "Connect a verified channel to an agent.", "/messaging"]] : []),
    ...(opts.cards ? [["Cards", "Manage your personal payment methods.", "/cards"]] : []),
  ] as const;
  const workspaces = panel({
    id: "workspaces", label: "Your workspaces", note: String(opts.orgs.length),
    bodyHtml: `<ul class="account-grants">${orgs}</ul>
      <details class="ui-pad"${opts.error && !opts.eraseError ? " open" : ""}><summary>Create a workspace</summary>${create}</details>`,
  });
  const security = panel({
    id: "security", label: "Sign-in & security",
    bodyHtml: `<details class="ui-pad"><summary>${opts.hasPassword ? "Change password" : "Set a password"}</summary>${password}</details>
      <details class="ui-pad"><summary>Two-step verification ${stateWord(opts.twoFactor ? "On" : "Off", opts.twoFactor ? "good" : "warn")}</summary>${twoFactor}</details>
      <details class="ui-pad"><summary>Devices ${stateWord(String(opts.sessions.length))}</summary>
        <ul class="account-grants">${sessions}</ul></details>`,
  });
  const data = panel({
    id: "data", label: "Your data",
    bodyHtml: `<form class="ui-pad" method="post" action="/account/export">${button("Download your data")}</form>
      <details class="ui-pad"${opts.eraseError ? " open" : ""}><summary class="account-danger">Delete account</summary>${erase}</details>`,
  });
  const connections = panel({
    id: "assistants", label: "Apps & assistants",
    bodyHtml: `<nav aria-label="Account controls" class="account-spaces">${preferences.map(([label, note, href]) =>
      `<a href="${esc(href!)}"><span>${esc(label!)}<small>${esc(note!)}</small></span><span aria-hidden="true">→</span></a>`).join("")}</nav>`,
  });
  return page("Your account", view({
    title: opts.name || "Your account", answer: opts.email, actionHtml: signOut(), stack: true,
    bodyHtml: `${error(opts.error)}${notice(opts.notice)}
      <section class="account-invite">
        <div><h2>Connect an assistant</h2><p>Choose a workspace, set permissions and review your authorizations.</p></div>
        ${primaryLink("AI connections", "/connect")}
      </section>
      ${workspaces}
      <div class="account-split"><div>${connections}</div><div>${security}${data}</div></div>`,
  }), status, { layout: "console" });
}

/** Deleting the account, step two: the code we just emailed. Nothing is deleted until it is entered. */
export function deleteAccountPage(opts: { email: string; error?: string; sent?: boolean }, status = 200): Response {
  return page(
    "Delete account",
    `<h1>Delete your account</h1>
<p>Your account and personal workspace are deleted, and you leave every other workspace. This can't be undone.</p>
<p>Enter the code we sent to <strong>${esc(opts.email)}</strong></p>
${error(opts.error)}${notice(opts.sent ? "New code sent" : undefined)}
<form method="post" action="/account/delete/confirm">
${codeInput("code", "code", "Code", opts.error)}
<p><button type="submit">Delete account</button></p>
</form>
<form method="post" action="/account/delete">${hidden("resend", "1")}<button type="submit">Send a new code</button></form>
<p><a href="/">Keep my account</a></p>`,
    status,
    { layout: "console" },
  );
}

/** After deleting: there is no session left to show anything else to. */
export function accountDeletedPage(): Response {
  return page("Account deleted", `<h1>Account deleted</h1><p>You're signed out everywhere.</p>`);
}

/** Turning on two-step verification: the key as text (no QR service), then a code to confirm it. */
export function twoFactorSetupPage(opts: { uri: string; key: string; error?: string }, status = 200): Response {
  return page(
    "Two-step verification",
    `
<h1>Two-step verification</h1>
<p>Add this key to your authenticator app, then enter the code it shows.</p>
${error(opts.error)}
<dl>
<dt>Key</dt><dd><code id="totp-key">${esc(opts.key)}</code></dd>
<dt>Setup link</dt><dd><code id="totp-uri">${esc(opts.uri)}</code></dd>
</dl>
<form method="post" action="/two-step/confirm">${hidden("uri", opts.uri)}
${codeInput("code", "code", "Code")}
<p><button type="submit">Turn on</button></p>
</form>`,
    status,
    { layout: "console" },
  );
}

/** Shown once, right after two-step verification is turned on. */
export function backupCodesPage(codes: readonly string[]): Response {
  return page(
    "Backup codes",
    `<h1>Two-step verification is on</h1>
<p>Save these backup codes. Each one works once, if you lose your authenticator.</p>
<ul id="backup-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join("")}</ul>
<p><a href="/">Done</a></p>`,
    200,
    { layout: "console" },
  );
}

function roleOptions(roles: readonly RoleName[], selected: RoleName): string {
  return roles.map((r) => `<option value="${r}"${r === selected ? " selected" : ""}>${ROLE_LABEL[r]}</option>`).join("");
}

function roleSelect(roles: readonly RoleName[], selected: RoleName, attrs = ` aria-label="Role"`): string {
  return select({ attrs: `name="role"${attrs}`, optionsHtml: roleOptions(roles, selected) });
}

/** "Today", "Yesterday", "4 days ago", "3 weeks ago", "5 months ago", or a date past a year. */
export function daysAgo(date: Date, now: Date): string {
  const iso = new Date(date).toISOString();
  const days = Math.floor((now.getTime() - new Date(date).getTime()) / 86_400_000);
  const words = days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 14 ? `${days} days ago` : days < 60 ? `${Math.floor(days / 7)} weeks ago` : days < 365 ? `${Math.floor(days / 30)} months ago` : iso.slice(0, 10);
  return `<time datetime="${iso}">${words}</time>`;
}

/** Two letters for the avatar: initials of the name, else the address. */
export function initials(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? `${[...words[0]!][0]}${[...words[words.length - 1]!][0]}` : [...(words[0] ?? email)].slice(0, 2).join("");
  return letters.toUpperCase();
}

/**
 * The members table. Everyone sees who is in the workspace, their
 * role and the teams they approve for (ADR 0044). Owners and admins also see
 * two-step status and last activity, change a role in its row, and remove a
 * person from the row's menu. Invitations sit under the members.
 */
/** The Members count: people, and the invitations still out, counted apart ("4 people, 1 invited"). */
export function peopleCount(people: number, invited: number): string {
  const p = `${people} ${people === 1 ? "person" : "people"}`;
  return invited ? `${p}, ${invited} invited` : p;
}

function membersTable(o: {
  base: string;
  manager: boolean;
  showTeams: boolean;
  now: Date;
  assignable: readonly RoleName[];
  teamsOf: Map<string, string[]>;
  members: { id: string; userId: string; name: string; email: string; role: RoleName; editable: boolean; twoFactor?: boolean; lastActive?: Date }[];
  invitations: { id: string; email: string; role: RoleName }[];
}): string {
  const head = `<tr><th scope="col">Member</th><th scope="col">Role</th>${o.showTeams ? `<th scope="col">Approves for</th>` : ""}${o.manager ? `<th scope="col">Two-step</th><th scope="col">Active</th><th scope="col"><span class="ac-sr">Actions</span></th>` : ""}</tr>`;
  const who = (name: string, email: string, sub?: string) =>
    `<th scope="row"><span class="ac-person"><span class="ac-avatar" aria-hidden="true">${esc(initials(name, email))}</span><span>${esc(name || email)}${sub ? `<small>${sub}</small>` : name ? `<small>${esc(email)}</small>` : ""}</span></span></th>`;
  const rows = o.members.map((m) => {
    const role = m.editable
      ? `<form method="post" action="${o.base}/members/role">${hidden("member", m.id)}${roleSelect(o.assignable, m.role, ` aria-label="Role of ${esc(m.email)}"`)}<button type="submit" class="ui-btn orbit-button" aria-label="Save role of ${esc(m.email)}">Save</button></form>`
      : `<span>${ROLE_LABEL[m.role]}</span>`;
    const teams = o.teamsOf.get(m.userId) ?? [];
    const approves = o.showTeams ? `<td data-label="Approves for">${teams.length ? `<span class="ac-chips">${teams.sort((a, b) => a.localeCompare(b)).map((t) => `<span class="ac-chip" title="${esc(t)}">${esc(t)}</span>`).join("")}</span>` : `<span aria-label="None">-</span>`}</td>` : "";
    const facts = o.manager
      ? `<td data-label="Two-step">${m.twoFactor ? stateWord("On", "good") : stateWord("Off", "bad")}</td><td data-label="Active">${m.lastActive ? daysAgo(m.lastActive, o.now) : `<span aria-label="Never">-</span>`}</td><td class="ac-act">${
          m.editable
            ? `<details class="ac-menu"><summary class="ui-btn orbit-button" aria-label="More for ${esc(m.email)}">More</summary><form method="post" action="${o.base}/members/remove">${hidden("member", m.id)}${button("Remove from workspace", `data-destructive aria-label="Remove ${esc(m.email)}"`)}</form></details>`
            : ""
        }</td>`
      : "";
    return `<tr>${who(m.name, m.email)}<td data-label="Role">${role}</td>${approves}${facts}</tr>`;
  });
  const invited = o.invitations.map((i) => {
    const pad = `${o.showTeams ? `<td data-label="Approves for"></td>` : ""}${o.manager ? `<td data-label="Two-step"></td><td data-label="Active"></td>` : ""}`;
    const cancel = o.manager ? `<td class="ac-act"><form method="post" action="${o.base}/invitations/cancel">${hidden("invitation", i.id)}${button("Cancel", `aria-label="Cancel invitation to ${esc(i.email)}"`)}</form></td>` : "";
    return `<tr>${who("", i.email, "Invited")}<td data-label="Role"><span>${ROLE_LABEL[i.role]}</span></td>${pad}${cancel}</tr>`;
  });
  return `<table class="ac-members"><thead>${head}</thead><tbody>${[...rows, ...invited].join("")}</tbody></table>`;
}

/**
 * One org: its members and installed apps (everyone sees them), and for
 * owners and admins the invitations, app removal and name. Controls appear only where the viewer
 * is allowed to use them; the server checks again on every post. A personal workspace has no invitations.
 */
export function orgPage(
  opts: {
    org: { slug: string; name: string; personal: boolean };
    /** Roles the viewer may hand out; empty for members. */
    assignable: readonly RoleName[];
    /** Everyone but the last owner. */
    canLeave: boolean;
    /** `twoFactor` and `lastActive` are filled for owners and admins only; members never see them. */
    members: { id: string; userId: string; name: string; email: string; role: RoleName; editable: boolean; twoFactor?: boolean; lastActive?: Date }[];
    invitations: { id: string; email: string; role: RoleName }[];
    /** `pending` is shown to owners and admins: tool declaration changes waiting for their approval (ADR 0026). */
    apps: { appId: string; name: string; pending?: { digest: string; review: string; changes: { tool: string; kind: string; from?: string; to?: string }[] } }[];
    /** Agents bound to the org; the section is left out until there is one. */
    agents: { agentId?: string; name: string; revoked: boolean }[];
    /** Teams (ADR 0042), by name. Never in a personal workspace; left out until there is one, unless the viewer may make one. */
    teams?: { id: string; name: string; members: { userId: string; name: string }[] }[];
    /** Owners and admins of a workspace that is not personal. */
    canManageTeams?: boolean;
    /** Owners, of a workspace that is not personal. */
    canDelete?: boolean;
    /** Owners and admins of a workspace that is not personal, with the card vault connected (cards.ts). */
    cards?: boolean;
    /** The connections service is configured (ADR 0035). */
    connections?: boolean;
    /** Billing's wallet read is connected (wallet.ts). */
    wallet?: boolean;
    error?: string;
    /** The clock "last active" is read against; tests pin it. */
    now?: Date;
  },
  status = 200,
): Response {
  const base = `/orgs/${esc(opts.org.slug)}`;
  const manager = opts.assignable.length > 0;
  // The members table: one row per person, the role changed in the row.
  const teamsOf = new Map<string, string[]>();
  for (const t of opts.teams ?? []) for (const m of t.members) teamsOf.set(m.userId, [...(teamsOf.get(m.userId) ?? []), t.name]);
  const showTeams = (opts.teams ?? []).length > 0;
  const now = opts.now ?? new Date();
  const members = membersTable({ base, manager, showTeams, now, assignable: opts.assignable, teamsOf, members: opts.members, invitations: opts.invitations });
  const invite = formRow({
    action: `${base}/invite`,
    label: "Invite",
    fieldsHtml: `${input({ id: "invite-email", label: "Invite by email", attrs: `name="email" type="email" autocomplete="off" placeholder="name@company.com" required` })}${select({ id: "invite-role", label: "Role", attrs: `name="role"`, optionsHtml: roleOptions(opts.assignable, "member") })}`,
    buttonHtml: button("Invite", "data-primary"),
  });
  const toolChanges = (a: (typeof opts.apps)[number]) =>
    a.pending?.changes.length
      ? a.pending.changes.map((t) => `<code>${esc(t.tool)}</code> ${t.kind === "added" ? `new, ${esc(t.to ?? "")}` : `${esc(t.from ?? "")} to ${esc(t.to ?? "")}`}`)
      : [];
  const apps = opts.apps
    .map((a) => {
      const changes = manager ? toolChanges(a) : [];
      const approve =
        manager && a.pending?.changes.length
          ? `<form method="post" action="${base}/apps/approve-tools">${hidden("app", a.appId)}${hidden("digest", a.pending.digest)}${button("Approve changes", `data-primary aria-label="Approve tool changes of ${esc(a.name)}"`)}</form>`
          : "";
      const removeApp = manager ? `<form method="post" action="${base}/apps/remove">${hidden("app", a.appId)}${button("Remove", `data-destructive aria-label="Remove ${esc(a.name)}"`)}</form>` : "";
      const target = new URLSearchParams({ org: opts.org.slug, app: a.appId });
      const review = `<a href="/mcp-permissions?${esc(target.toString())}" aria-label="Review permissions for ${esc(a.name)}">Permissions</a>`;
      return row({
        title: a.name, href: workspaceLink(opts.org.slug, "apps", a.appId),
        attrs: `id="app-${esc(a.appId)}"`,
        ...(changes.length ? { metaHtml: [`Tool changes waiting: ${changes.join(", ")}<details><summary>Review all proposed tools</summary><pre>${esc(a.pending!.review)}</pre></details>`] } : {}),
        actionsHtml: `${review}${approve}${removeApp}`,
      });
    })
    .join("");
  const agents = opts.agents.map(a => row({
    title: a.name,
    ...(a.revoked ? { valueHtml: stateWord("Revoked", "bad") } : manager && a.agentId
      ? { actionsHtml: `<a href="/mcp-permissions?${esc(new URLSearchParams({ org: opts.org.slug, target: "agent:" + a.agentId }).toString())}">Tool permissions</a>` }
      : {}),
  })).join("");
  const teamGroups = (opts.teams ?? [])
    .map((t) => {
      const people = t.members
        .map((m) =>
          row({
            title: m.name,
            ...(opts.canManageTeams
              ? { actionsHtml: `<form method="post" action="${base}/teams/remove">${hidden("team", t.id)}${hidden("user", m.userId)}${button("Remove", `aria-label="Remove ${esc(m.name)} from ${esc(t.name)}"`)}</form>` }
              : {}),
          }),
        )
        .join("");
      const empty = people ? "" : `<li class="ui-row"><span class="ui-row-main"><span class="ui-row-meta">No one yet</span></span></li>`;
      if (!opts.canManageTeams) return group({ label: t.name, count: t.members.length, rowsHtml: people || empty });
      const inTeam = new Set(t.members.map((m) => m.userId));
      const candidates = opts.members.filter((m) => !inTeam.has(m.userId));
      const add = candidates.length
        ? formRow({
            action: `${base}/teams/add`,
            hiddenHtml: hidden("team", t.id),
            fieldsHtml: select({ attrs: `name="user" aria-label="Add to ${esc(t.name)}"`, optionsHtml: candidates.map((m) => `<option value="${esc(m.userId)}">${esc(m.name || m.email)}</option>`).join("") }),
            buttonHtml: button("Add", `aria-label="Add to ${esc(t.name)}"`),
          })
        : "";
      const del = `<form method="post" action="${base}/teams/delete">${hidden("team", t.id)}${button("Delete team", `data-destructive aria-label="Delete team ${esc(t.name)}"`)}</form>`;
      const tools = `<li class="ui-row ui-row-form"><span class="ui-row-main">${add}</span><span class="ui-row-act">${del}</span></li>`;
      const limits = `<li class="ui-row"><span class="ui-row-main">
        <a href="/mcp-permissions?org=${esc(opts.org.slug)}&amp;target=team:${esc(t.id)}">Review MCP limits for ${esc(t.name)}</a>
        <span class="ui-row-meta">Removing a member or deleting a team can restore inherited MCP access.</span></span></li>`;
      return group({ label: t.name, count: t.members.length, rowsHtml: `${limits}${people || empty}${tools}` });
    })
    .join("");
  const newTeam = opts.canManageTeams
    ? formRow({
        action: `${base}/teams/create`,
        label: "New team",
        fieldsHtml: input({ id: "team-name", label: "New team", attrs: `name="name" maxlength="80" autocomplete="off" placeholder="Design, Finance approvals" required` }),
        buttonHtml: button("Create"),
      })
    : "";
  const teams =
    teamGroups || newTeam
      ? panel({ id: "teams", label: "Teams", ...(teamGroups ? { note: String(opts.teams?.length ?? 0) } : {}), bodyHtml: teamGroups, ...(newTeam ? { footHtml: newTeam } : {}) })
      : "";
  const settings = manager
    ? panel({
        id: "settings",
        label: "Settings",
        bodyHtml: rows(
          `<li class="ui-row ui-row-form"><span class="ui-row-main">${formRow({ action: `${base}/rename`, fieldsHtml: input({ id: "org-name", label: "Name", attrs: `name="name" value="${esc(opts.org.name)}" required` }), buttonHtml: button("Save") })}</span></li>`,
        ),
      })
    : "";
  const leave = opts.canLeave
    ? row({
        title: "Leave this workspace",
        metaHtml: ["You lose access to its apps and agents"],
        actionsHtml: `<form method="post" action="${base}/leave">${button("Leave", "data-destructive")}</form>`,
      })
    : "";
  const remove = opts.canDelete
    ? `<li class="ui-row ui-row-form"><span class="ui-row-main">${formRow({
        action: `${base}/delete`,
        fieldsHtml: input({ id: "delete-confirm", label: `Type ${opts.org.slug} to delete this workspace`, attrs: `name="confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required` }),
        buttonHtml: button("Delete workspace", "data-destructive"),
      })}</span></li>`
    : "";
  const exit = leave || remove ? panel({ id: "leave", label: remove ? "Leave or delete" : "Leave", bodyHtml: rows(`${leave}${remove}`) }) : "";
  const nav = workspaceNav(base, { current: "overview", manager, connections: opts.connections, wallet: opts.wallet, cards: opts.cards });
  const body = [
    error(opts.error),
    `<nav class="account-links" aria-label="Assistant access">
      <a href="/connect?org=${esc(encodeURIComponent(opts.org.slug))}">AI connections</a>
      <a href="/mcp-permissions?org=${esc(encodeURIComponent(opts.org.slug))}">Permissions</a>
      ${manager ? `<a href="/mcp-clients?org=${esc(encodeURIComponent(opts.org.slug))}">Client rules</a>` : ""}
      <a href="#apps">Installed apps</a>
    </nav>`,
    panel({ id: "members", label: "Members", note: peopleCount(opts.members.length, opts.invitations.length), bodyHtml: members, bare: true, ...(manager && !opts.org.personal ? { footHtml: invite } : {}) }),
    teams,
    panel({ id: "apps", label: "Installed apps", note: String(opts.apps.length),
      bodyHtml: apps ? rows(apps) : emptyState("No apps installed"),
      footHtml: `<a href="${esc(workspaceLink(opts.org.slug, "apps"))}">Browse apps in ${esc(opts.org.name)} →</a>` }),
    agents ? panel({ id: "agents", label: "Agents", bodyHtml: rows(agents) }) : "",
    settings,
    exit,
  ]
    .filter(Boolean)
    .join("\n");
  return page(
    opts.org.name,
    view({ title: opts.org.name, answer: (opts.org.personal ? "Personal workspace · " : "") + opts.org.slug,
      back: { href: "/", label: "Your account" }, actionHtml: primaryLink("Open workspace", workspaceLink(opts.org.slug)),
      toolsHtml: nav, bodyHtml: body, stack: true }),
    status,
    { layout: "console" },
  );
}

/**
 * A workspace's pages, as one row of tabs. Owners and admins also see the
 * pages only they may open; the rest appear when their service is connected.
 */
export function workspaceNav(
  base: string,
  o: { current: "overview" | "activity" | "approvals" | "connections" | "audit" | "autonomy" | "wallet" | "cards"; manager: boolean; connections?: boolean; wallet?: boolean; cards?: boolean },
): string {
  const items: { key: typeof o.current; label: string; href: string; show: boolean }[] = [
    { key: "overview", label: "Overview", href: base, show: true },
    { key: "activity", label: "Activity", href: `${base}/activity`, show: true },
    { key: "approvals", label: "Approvals", href: `${base}/approvals`, show: true },
    { key: "connections", label: "Integrations", href: `${base}/connections`, show: Boolean(o.connections) },
    { key: "audit", label: "Audit", href: `${base}/audit`, show: o.manager },
    { key: "autonomy", label: "Autonomy", href: `${base}/autonomy`, show: o.manager },
    { key: "wallet", label: "Wallet", href: `${base}/wallet`, show: o.manager && Boolean(o.wallet) },
    { key: "cards", label: "Cards", href: `${base}/cards`, show: Boolean(o.cards) },
  ];
  return tabs(
    items.filter((i) => i.show).map((i) => ({ label: i.label, href: i.href, current: i.key === o.current })),
    "Workspace",
  );
}

/** One connection, already in words. */
export interface ConnectionRow {
  id: string;
  /** The toolkit's slug, for its brand mark. */
  toolkit: string;
  name: string;
  /** What was connected, when the platform names it (a GitHub account, a Vercel team). */
  account?: string;
  /** "Workspace", "You", or the member's name. */
  owner: string;
  /** Whose it is, for the Admetos app's Worker: the viewer's, the workspace's, or a member's. */
  ownerKind: "me" | "workspace" | "member";
  /** Linked directly with the platform rather than through the provider. */
  direct: boolean;
  createdAt: number;
  status: "pending" | "active" | "failed" | "revoked";
  /** What an agent's call through it carries (contracts `TokenLifetime`). */
  token: "per_call" | "renewing" | "long_lived" | "provider";
  lastUsedAt?: number;
  /** The viewer may disconnect it and change who uses it. */
  manageable: boolean;
  grants: { key: string; label: string }[];
  /** Who it may still be granted to. */
  options: { key: string; label: string }[];
}

const CONNECTION_STATUS: Record<ConnectionRow["status"], string> = { pending: "Waiting", active: "Active", failed: "Failed", revoked: "Removed" };
const STATUS_TONE: Record<ConnectionRow["status"], string> = { pending: "warn", active: "ok", failed: "bad", revoked: "muted" };
const TOKEN_WORDS: Record<ConnectionRow["token"], string> = { per_call: "New each call", renewing: "Renews hourly", long_lived: "Long-lived", provider: "Held by provider" };

const shortLived = (c: ConnectionRow) => c.token === "per_call" || c.token === "renewing";

function connectionLine(c: ConnectionRow): string {
  return [c.owner, c.status === "active" ? "" : CONNECTION_STATUS[c.status]].filter(Boolean).join(" · ");
}

/** How long ago, in the words a table cell has room for, with the exact time for a screen reader and a hover. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  const words = s < 60 ? "Just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
  const iso = new Date(at).toISOString();
  return `<time datetime="${iso}" title="${iso.slice(0, 16).replace("T", " ")} UTC">${words}</time>`;
}

/** `?return_to=` for links that keep the way back to a product. */
function backQuery(back: { url: string } | undefined): string {
  return back ? `?return_to=${encodeURIComponent(back.url)}` : "";
}

function backLink(back: { url: string; name: string } | undefined): string {
  return back ? `<p><a href="${esc(back.url)}">Back to ${esc(back.name)}</a></p>` : "";
}

/**
 * The health line: how much of the access agents hold through this
 * account is short-lived, against the target, with the long-lived ones one
 * link away. Only connections that work count; a meter, never a knob.
 */
const SHORT_LIVED_TARGET = 0.9;

function connectionHealth(rows: ConnectionRow[], base: string, filtered: boolean): string {
  const live = rows.filter((c) => c.status === "active" && c.token !== "provider");
  if (!live.length) return "";
  const short = live.filter(shortLived).length;
  const long = live.length - short;
  const met = short / live.length >= SHORT_LIVED_TARGET;
  const link = filtered
    ? ` · <a href="${base}">Show all</a>`
    : long
      ? ` · <a href="${base}?lifetime=long">Show the long-lived ${long === 1 ? "one" : long}</a>`
      : "";
  return `<p class="health"><span data-figure>${short} of ${live.length}</span> connections give agents short-lived tokens · target ${Math.round(SHORT_LIVED_TARGET * 100)}%${link}<br>
<meter min="0" max="${live.length}" value="${short}" low="${Math.ceil(live.length * SHORT_LIVED_TARGET) - 0.5}" optimum="${live.length}" aria-label="Short-lived connections${met ? ", target met" : ", below target"}">${short} of ${live.length}</meter></p>`;
}

/**
 * The account's connections (ADR 0035, 0045): connect an app once, and see
 * who uses each, what it hands agents, and when it was last used. Products
 * link here with `toolkit` and `return_to`.
 */
export function connectionsPage(
  opts: {
    org: { slug: string; name: string };
    admin: boolean;
    unavailable: boolean;
    toolkits: { slug: string; name: string }[];
    selected?: string;
    connections: ConnectionRow[];
    /** Only the long-lived ones (the health line's link). */
    longLivedOnly?: boolean;
    /** Owners and admins: the workspace's paid tools. */
    instant?: { enabled: boolean; names: string[] };
    back?: { url: string; name: string };
    error?: string;
    now?: number;
  },
  status = 200,
): Response {
  const base = `/orgs/${esc(opts.org.slug)}/connections`;
  const back = hidden("return_to", opts.back?.url);
  const now = opts.now ?? Date.now();
  const shown = opts.longLivedOnly ? opts.connections.filter((c) => c.status === "active" && c.token === "long_lived") : opts.connections;
  const rows = shown
    .map((c) => {
      const users = c.grants.map((g) => g.label).join(", ");
      return `<tr>
<th scope="row"><span class="cred">${brandLogo(c.toolkit)}<span><a href="${base}/${esc(c.id)}${esc(backQuery(opts.back))}">${esc(c.name)}</a>${c.account ? `<small>${esc(c.account)}</small>` : ""}</span></span></th>
<td data-label="Owner">${esc(c.owner)}</td>
<td data-label="Used by">${users ? esc(users) : `<small>${c.owner === "Workspace" ? "No one yet" : "Only the owner"}</small>`}</td>
<td data-label="Token">${c.token === "long_lived" ? `<span class="chip" data-tone="warn">${TOKEN_WORDS[c.token]}</span>` : esc(TOKEN_WORDS[c.token])}</td>
<td data-label="Last used">${c.lastUsedAt !== undefined ? ago(c.lastUsedAt, now) : "<small>Never</small>"}</td>
<td data-label="Status"><span class="chip" data-tone="${STATUS_TONE[c.status]}">${CONNECTION_STATUS[c.status]}</span></td>
</tr>`;
    })
    .join("");
  const table = rows
    ? `<div class="table-wrap"><table class="creds">
<caption class="visually-hidden">${opts.longLivedOnly ? "Long-lived connections" : "Connections"}</caption>
<thead><tr><th scope="col">Connection</th><th scope="col">Owner</th><th scope="col">Used by</th><th scope="col">Token</th><th scope="col">Last used</th><th scope="col">Status</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>`
    : `<p>${opts.longLivedOnly ? "None are long-lived" : "Nothing connected yet"}</p>`;
  const connect = `<form method="post" action="${base}/connect" class="connect">${back}
<p><label for="toolkit">App</label><br><select id="toolkit" name="toolkit">${opts.toolkits
    .map((t) => `<option value="${esc(t.slug)}"${t.slug === opts.selected ? " selected" : ""}>${esc(t.name)}</option>`)
    .join("")}</select></p>
${opts.admin ? `<p><label for="owner">For</label><br><select id="owner" name="owner"><option value="person">Just me</option><option value="org">The workspace</option></select></p>` : hidden("owner", "person")}
<p><button type="submit">Connect</button></p>
</form>`;
  const instant = opts.instant
    ? `<h2>Instant tools</h2>
<ul><li><span>${esc(opts.instant.names.join(", "))} <small>Paid per call from the workspace wallet</small></span><form method="post" action="${base}/instant">${hidden("enabled", opts.instant.enabled ? "false" : "true")}${back}<button type="submit">${opts.instant.enabled ? "Turn off" : "Turn on"}</button></form></li></ul>`
    : "";
  return page(
    `${opts.org.name} connections`,
    `<p><a href="/orgs/${esc(opts.org.slug)}">${esc(opts.org.name)}</a></p>
<h1>Connections</h1>
${error(opts.error)}
${
  opts.unavailable
    ? `<p role="alert">Connections are unavailable right now</p>`
    : `${connectionHealth(opts.connections, base, Boolean(opts.longLivedOnly))}
${table}
<h2>Connect an app</h2>
${connect}
${instant}`
}
${opts.back ? `<section>${backLink(opts.back)}</section>` : ""}`,
    status,
    { layout: "console" },
  );
}

/** One connection: who uses it, and for its owner or an admin, the controls. */
export function connectionPage(
  opts: {
    org: { slug: string; name: string };
    connection: ConnectionRow;
    back?: { url: string; name: string };
    error?: string;
    /** Admins, a workspace Cloudflare connection: where its alerts are sent (ADR 0046). */
    webhook?: { url: string; secret: string };
    now?: number;
  },
  status = 200,
): Response {
  const c = opts.connection;
  const now = opts.now ?? Date.now();
  const base = `/orgs/${esc(opts.org.slug)}/connections`;
  const back = hidden("return_to", opts.back?.url);
  const self = hidden("connection", c.id);
  const users = c.grants
    .map(
      (g) =>
        `<li><span>${esc(g.label)}</span>${
          c.manageable
            ? `<form method="post" action="${base}/ungrant">${self}${hidden("grantee", g.key)}${back}<button type="submit" aria-label="Remove ${esc(g.label)}">Remove</button></form>`
            : ""
        }</li>`,
    )
    .join("");
  const allow =
    c.manageable && c.options.length && c.status !== "failed"
      ? `<form method="post" action="${base}/grant">${self}${back}
<p><label for="grantee">Add</label><br><select id="grantee" name="grantee">${c.options.map((o) => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join("")}</select></p>
<p><button type="submit">Allow</button></p>
</form>`
      : "";
  // Destructive, so it stands apart at the end of the page, away from the links back.
  const disconnect = c.manageable
    ? `<section><form method="post" action="${base}/disconnect">${self}${back}<button type="submit" data-destructive>Disconnect</button></form></section>`
    : "";
  return page(
    `${c.name} connection`,
    `<p><a href="${base}${esc(backQuery(opts.back))}">Connections</a>${opts.back ? ` · <a href="${esc(opts.back.url)}">Back to ${esc(opts.back.name)}</a>` : ""}</p>
<h1 class="cred">${brandLogo(c.toolkit)}<span>${esc(c.name)}</span></h1>
<p>${esc([c.account, connectionLine(c)].filter(Boolean).join(" · "))}</p>
${error(opts.error)}
<dl>
<dt>Token</dt><dd>${esc(TOKEN_WORDS[c.token])}</dd>
<dt>Last used</dt><dd>${c.lastUsedAt !== undefined ? ago(c.lastUsedAt, now) : "Never"}</dd>
</dl>
<h2>Used by</h2>
${users ? `<ul>${users}</ul>` : `<p>${c.owner === "Workspace" ? "No one yet" : `Only ${c.owner === "You" ? "you" : esc(c.owner)}`}</p>`}
${allow}
${
  opts.webhook
    ? `<h2>Alerts</h2>
<p>In Cloudflare, add a webhook notification destination with this address and secret, then pick it in the notifications you want here.</p>
<dl>
<dt>Address</dt><dd><code class="trace">${esc(opts.webhook.url)}</code></dd>
<dt>Secret</dt><dd><code class="trace">${esc(opts.webhook.secret)}</code></dd>
</dl>`
    : ""
}
${disconnect}`,
    status,
    { layout: "console" },
  );
}

/** An invitation, opened by the signed-in, verified recipient. */
export function invitePage(opts: {
  id: string; orgName: string; slug: string; email: string; role: string | null; expiresAt: Date;
}): Response {
  const role = opts.role ?? "member";
  const name = role === "admin" || role === "owner" || role === "member" ? ROLE_LABEL[role] : role;
  const expires = new Intl.DateTimeFormat("en", {
    timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(new Date(opts.expiresAt));
  const details = rows(
    consentRow({ title: opts.email, detail: "Verified account" }) +
    consentRow({ title: name, detail: role === "owner" || role === "admin"
      ? "Manage workspace members and apps" : "Use the apps and files shared with you" }) +
    consentRow({ title: expires, detail: "Invitation expires" }),
    "Invitation details",
  );
  return page(
    `Join ${opts.orgName}`,
    `<h1>Join <bdi>${esc(opts.orgName)}</bdi></h1>
<p>Check the workspace and your role before joining <strong><bdi>${esc(opts.slug)}</bdi></strong>.</p>
<div class="invitation-facts">${details}</div>
<form method="post" action="/invite/${encodeURIComponent(opts.id)}"><button type="submit">Join workspace</button></form>
<p>If you don’t recognize this invitation, <a href="/">return to your account</a>.</p>`,
  );
}

/** Never reveal the invited address or organization to a different person. */
export function inviteRefusedPage(message: string, status: number): Response {
  const mismatch = status === 403;
  const title = mismatch ? "Use your invited account" : "Invitation unavailable";
  return page(title, `<h1>${title}</h1>${error(message)}
<p>${mismatch ? "Sign out, then reopen the invitation using the email address it was sent to."
    : "Ask a workspace administrator for a new invitation."}</p>
${mismatch ? signOut() : ""}<p><a href="/">Return to your account</a></p>`, status);
}

/** Signed in, address not yet confirmed: the emailed code confirms it, then carries on to `next`. */
export function checkEmailPage(opts: { email: string; next: string; sent?: boolean; error?: string }, status = 200): Response {
  const next = hidden("next", opts.next);
  return page(
    "Confirm your email",
    `<h1>Confirm your email</h1>
<p>Enter the code we sent to <strong>${esc(opts.email)}</strong></p>
<form method="post" action="/verify">${next}
${codeInput("code", "code", "Code", opts.error)}
${error(opts.error)}${notice(opts.sent ? "New code sent" : undefined)}<p><button type="submit">Continue</button></p>
</form>
<form method="post" action="/verify/resend">${next}<button type="submit">Send a new code</button></form>`,
    status,
  );
}

/** Asks only for the address. What happens next is the same whether or not it has an account. */
export function forgotPage(opts: { email?: string; error?: string } = {}, status = 200): Response {
  return page(
    "Reset your password",
    `<h1>Reset your password</h1>
<p>We&#39;ll email you a code.</p>
<form method="post" action="/forgot">
<p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" value="${esc(opts.email ?? "")}"${invalid(opts.error)} required></p>
${error(opts.error)}<p><button type="submit">Continue</button></p>
</form>`,
    status,
    { step: { at: 0, of: 2 }, back: "/login" },
  );
}

/** The emailed code and a new password. Shown for every address, with or without an account. */
export function resetPage(opts: { email: string; error?: string; sent?: boolean }, status = 200): Response {
  const email = hidden("email", opts.email);
  return page(
    "Reset your password",
    `<h1>Reset your password</h1>
<p>Enter the code we sent to <strong>${esc(opts.email)}</strong></p>
<form method="post" action="/reset">${email}
${codeInput("code", "code", "Code")}
<p><label for="password">New password</label><br><input id="password" name="password" type="password" autocomplete="new-password" minlength="10" required></p>
${error(opts.error)}${notice(opts.sent ? "New code sent" : undefined)}<p><button type="submit">Set password</button></p>
</form>
<form method="post" action="/forgot/resend">${email}<button type="submit">Send a new code</button></form>`,
    status,
    { step: { at: 1, of: 2 }, back: "/forgot" },
  );
}

/** A reset link from before resets were by code. */
export function resetLinkGonePage(): Response {
  return page("Reset your password", `<h1>Reset your password</h1>${error("This link no longer works")}<p><a href="/forgot">Send a new code</a></p>`, 410);
}

export function resetDonePage(): Response {
  return page("Password changed", `<h1>Password changed</h1><p><a href="/login">Sign in</a></p>`);
}

export function deviceEntryPage(opts: { error?: string } = {}, status = 200): Response {
  return page(
    "Connect a device",
    `<h1>Connect a device</h1>
<form method="get" action="/device">
<p><label for="user_code">Code</label><br><input id="user_code" name="user_code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"${invalid(opts.error)} required></p>
${error(opts.error)}<p><button type="submit">Continue</button></p>
</form>`,
    status,
  );
}

export function deviceConfirmPage(
  opts: { userCode: string; appName: string; scope: string | null | undefined; orgs: { id: string; name: string; personal?: boolean; slug?: string }[]; error?: string },
  status = 200,
): Response {
  const code = hidden("user_code", opts.userCode);
  const orgChoice = opts.orgs.map(o =>
    `<label class="ui-choice"><input type="radio" name="organizationId" value="${esc(o.id)}" required${opts.orgs.length === 1 ? " checked" : ""}>
      <span class="ui-row-main"><span class="ui-row-title">${workspaceName(o)}</span>${o.slug ? `<span class="ui-row-meta">${esc(o.slug)}</span>` : ""}</span></label>`,
  ).join("");
  const approve = orgChoice
    ? `<form method="post" action="/device">${code}
      <fieldset class="device-spaces"><legend>Choose a workspace</legend>${orgChoice}</fieldset>
      <button type="submit" name="accept" value="true">Allow</button></form>`
    : `<p><a href="/#workspaces">Create a workspace in your account</a>, then request a new code from your device.</p>`;
  return page(
    "Connect a device",
    `<h1>Connect a device</h1>
<h2><bdi>${esc(opts.appName)}</bdi></h2>
<p>Only approve if you started this sign-in and this code matches the one on your device. If someone sent you a code, deny the request.</p>
<p class="device-match"><code>${esc(opts.userCode)}</code></p>
${error(opts.error)}
${scopeList(opts.scope)}
${approve}
<form method="post" action="/device">${code}<button type="submit" name="accept" value="false">Deny</button></form>`,
    status,
    { app: opts.appName },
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
  opts: {
    appId: string;
    appName: string;
    scopes: readonly string[];
    /** The event types the workspace grants it, as its manifest declares them. */
    events?: readonly string[];
    mcpUrl?: string;
    mcpProtocolVersion?: string;
    agents?: readonly string[];
    digest?: string;
    tools?: readonly {
      name: string; effect: string; detail?: string; irreversible?: boolean;
      areas?: readonly string[]; scopes?: readonly string[]; principals?: readonly string[]; roles?: readonly string[];
    }[];
    orgs: { id: string; name: string; personal?: boolean; slug?: string }[];
    error?: string;
  },
  status = 200,
): Response {
  const selected = opts.orgs.length === 1 ? opts.orgs[0] : undefined;
  const back = selected?.slug ? { href: workspaceLink(selected.slug, "apps", opts.appId), label: "Back to apps" }
    : { href: "/", label: "Your account" };
  const workspace = `<form method="post" action="/install">
    ${hidden("app", opts.appId)}${opts.digest ? hidden("digest", opts.digest) : ""}
    <fieldset><legend class="ui-sec-h">Install in</legend>
      <ul class="ui-choices" role="list">${opts.orgs.map(o => `<li>
        <label class="ui-choice ui-consent" data-control>
          <input type="radio" name="organizationId" value="${esc(o.id)}" required${selected ? " checked" : ""}>
          <span class="ui-row-main"><span class="ui-row-title">${workspaceName(o)}</span>
            ${o.slug ? `<small>${esc(o.slug)}</small>` : ""}</span>
        </label></li>`).join("")}</ul>
    </fieldset>
    <div class="ui-pad"><p>Only install apps you trust. You can remove this app in workspace settings. Removing it won’t undo actions it has already taken.</p>
      ${button("Install " + opts.appName, "data-primary")}<a href="${esc(back.href)}">Cancel</a>
    </div></form>`;
  const tools = opts.tools ?? [];
  const groups = [
    ["external", "Send outside the workspace", "Messages, payments or calls to other services."],
    ["destructive", "Take irreversible actions", "These changes cannot be undone inside the app."],
    ["write", "Make changes", "Update workspace data."],
    ["read", "Read information", "Look up information without changing it."],
  ] as const;
  const policies = groups.map(([effect, title, summary]) => {
    const list = tools.filter(t => t.effect === effect);
    if (!list.length) return "";
    return `<section class="ui-sec install-effect" data-effect="${effect}">
      <h3 class="ui-sec-h">${title} <span class="ui-count">${list.length}</span></h3><p>${summary}</p>
      ${list.map(t => {
        const facts = [
          t.irreversible && effect === "write" && "Cannot be undone",
          t.areas?.length && "Touches " + t.areas.join(", "),
          t.principals?.length && "For " + t.principals.map(a => a === "person" ? "people" : "agents").join(" and "),
          t.roles?.length && "Roles · " + t.roles.join(", "),
          t.scopes?.length && "Requires " + t.scopes.join(" + "),
        ].filter(Boolean);
        const name = `<code>${esc(t.name)}</code>${facts.length ? `<small>${esc(facts.join(" · "))}</small>` : ""}`;
        return t.detail ? `<details><summary>${name}</summary><pre>${esc(t.detail)}</pre></details>` : `<div>${name}</div>`;
      }).join("")}
    </section>`;
  }).join("");
  const permissions = panel({ id: "install-permissions", label: "Workspace permissions", note: String(opts.scopes.length),
    bodyHtml: opts.scopes.length ? scopeList(opts.scopes.join(" ")) : emptyState("No workspace scopes requested") });
  const events = opts.events?.length ? panel({ id: "install-events", label: "Events it receives",
    bodyHtml: rows(opts.events.map(e => row({ title: e })).join("")) }) : "";
  const delegate = opts.mcpUrl ? panel({ id: "install-delegate", label: "Delegated access",
    bodyHtml: `<div class="ui-pad"><p>Admetos sends workspace tokens for this app to</p>
      <code>${esc(opts.mcpUrl)}</code><p>Protocol · ${esc(opts.mcpProtocolVersion ?? "Initialize")}</p>
      <p>Agent scopes · ${esc(opts.agents?.join(", ") || "None")}</p></div>` }) : "";
  const effects = policies ? panel({ id: "install-effects", label: "Tools and effects", note: String(tools.length), bodyHtml: policies }) : "";
  const body = `${error(opts.error)}<div class="install-layout">
    <div class="ui-stack">${permissions}${events}${delegate}${effects}</div>
    <aside>${panel({ id: "install-choice", label: "Workspace", bodyHtml: workspace })}</aside>
  </div>`;
  return page("Install an app", view({
    title: "Install " + opts.appName, back, wide: true, stack: true,
    answer: "Review what this app can do in your workspace. Personal and assistant permissions still apply.",
    bodyHtml: body,
  }), status, { layout: "console", localReview: true });
}

/** A link (`/l/<urn>`) no app opens: an unknown app, an undeclared kind, or not a link at all. */
export function linkNotFoundPage(): Response {
  return page("Link not found", `<h1>Link not found</h1><p>No app opens this link.</p><p><a href="/">Your account</a></p>`, 404);
}

export function forbiddenPage(message: string): Response {
  return page("Admetos", `<h1>Admetos</h1>${error(message)}`, 403);
}

const ACTOR_LABEL = { user: "Person", agent: "Agent", system: "App" } as const;

export interface ActivityRow {
  id: string;
  /** The type without `com.admetos.<app>.`, e.g. `task.completed`. */
  what: string;
  subject: string | null;
  /** The publishing app's name, or its id when it is not installed. */
  app: string;
  time: string;
  actortype: keyof typeof ACTOR_LABEL;
  /** The trace the event and its webhook deliveries share, for finding them in a trace viewer. */
  traceId?: string | null;
}

/** One `<li>` per event, newest first. Also what the page's script refetches and merges. */
export function activityRows(rows: ActivityRow[]): string {
  return rows
    .map(
      (r) =>
        `<li data-id="${esc(r.id)}"><span>${esc(r.app)} ${esc(r.what)} <small>${when(new Date(r.time))}${r.subject ? ` <code>${esc(r.subject)}</code>` : ""}${r.traceId ? ` <code class="trace" title="Trace">${esc(r.traceId)}</code>` : ""}</small></span> <span>${ACTOR_LABEL[r.actortype]}</span></li>`,
    )
    .join("");
}

export function activityFragment(rows: ActivityRow[]): Response {
  return new Response(activityRows(rows), { headers: securityHeaders() });
}

/**
 * The org's activity, live. The list carries where to refetch (`data-feed`)
 * and, when realtime is on, the subscribe URL (`data-live`); the CSP lets the
 * page reach exactly this origin and that URL's origin.
 */
export function activityPage(opts: {
  org: { slug: string; name: string };
  rows: ActivityRow[];
  unavailable: boolean;
  live?: { url: string; origin: string };
  max: number;
  pollMs: number;
}): Response {
  const base = `/orgs/${esc(opts.org.slug)}`;
  const live = opts.live ? ` data-live="${esc(opts.live.url)}"` : "";
  const csp = `default-src 'none'; ${CONSOLE_ASSET_SOURCES}; script-src 'self'; connect-src 'self'${opts.live ? ` ${opts.live.origin}` : ""}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return page(
    `${opts.org.name} activity`,
    `<p><a href="${base}">${esc(opts.org.name)}</a></p>
<h1>Activity</h1>
${opts.unavailable ? `<p role="alert" id="activity-error">Activity is unavailable right now</p>` : ""}
<p id="activity-empty"${opts.rows.length || opts.unavailable ? " hidden" : ""}>Nothing yet</p>
<ol id="activity" role="log" aria-label="Activity" data-feed="${base}/activity/feed" data-max="${opts.max}" data-poll="${opts.pollMs}"${live}>${activityRows(opts.rows)}</ol>`,
    200,
    { csp, head: `<script src="/assets/activity.js" referrerpolicy="no-referrer" defer></script>`, layout: "console" },
  );
}

const AUDIT_LABEL: Record<AuditAction, string> = {
  sign_in: "Signed in",
  "sign_in.failed": "Sign-in failed",
  "sign_in.locked": "Sign-in refused, too many tries",
  "password.set": "Password set",
  "password.changed": "Password changed",
  "password.reset": "Password reset",
  "two_factor.enabled": "Two-step verification on",
  "two_factor.disabled": "Two-step verification off",
  "member.invited": "Invited",
  "member.added": "Added",
  "member.joined": "Joined",
  "member.role_changed": "Role changed",
  "member.role_read": "Role read by an app",
  "member.removed": "Removed",
  "member.left": "Left",
  "organization.created": "Workspace created",
  "organization.deleted": "Workspace deleted",
  "organization.renamed": "Workspace renamed",
  "workspace.setup": "Workspace set up",
  "installation.created": "App installed",
  "installation.removed": "App removed",
  "operator.app_registered": "App registered",
  "installation.tools_changed": "App tools changed",
  "installation.tools_approved": "App tool changes approved",
  "token.exchanged": "Token issued through the gateway",
  "mcp_key.created": "MCP access key created",
  "mcp_key.used": "MCP access key used",
  "mcp_key.refused": "MCP access key refused",
  "mcp_key.revoked": "MCP access key revoked",
  "mcp_permissions.changed": "MCP permissions changed",
  "mcp_consent.granted": "MCP client authorized",
  "mcp_consent.changed": "MCP consent changed",
  "mcp_consent.disconnected": "MCP client disconnected",
  "mcp_receipt.exported": "MCP receipt exported",
  "mcp_clients.changed": "MCP client rules changed",
  "token.exchange_refused": "Gateway token refused",
  "agent.created": "Agent made",
  "agent.revoked": "Agent revoked",
  "agent.updated": "Agent colour changed",
  "agent.mcp_reads": "Agent read token requested",
  "agent.reactivated": "Agent reactivated",
  "account.exported": "Data downloaded",
  "account.erased": "Account deleted",
  "consent.revoked": "App access revoked",
  "session.revoked": "Signed out elsewhere",
  "signing_key.rotated": "Signing key rotated",
  "signing_key.retired": "Signing key retired",
  "team.created": "Team created",
  "team.renamed": "Team renamed",
  "team.deleted": "Team deleted",
  "team.member_added": "Added to a team",
  "team.member_removed": "Removed from a team",
};

/** What an audit entry is about, for the filter: the action's first word decides. */
export const AUDIT_KINDS = [
  { id: "sign-in", label: "Sign-in", prefixes: ["sign_in", "password", "two_factor", "session"] },
  { id: "people", label: "People", prefixes: ["member", "organization", "team", "workspace"] },
  { id: "apps", label: "Apps", prefixes: ["installation", "consent", "operator", "token"] },
  { id: "agents", label: "Agents", prefixes: ["agent"] },
  { id: "mcp", label: "MCP settings", prefixes: ["mcp_permissions", "mcp_clients", "mcp_consent"] },
  { id: "keys", label: "Keys and data", prefixes: ["signing_key", "account", "mcp_receipt", "mcp_key"] },
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number]["id"];
export const auditKind = (raw: string | undefined): AuditKind | undefined => AUDIT_KINDS.find((k) => k.id === raw)?.id;
const kindOf = (action: string) => AUDIT_KINDS.find((k) => (k.prefixes as readonly string[]).includes(action.split(".")[0]!))?.id;

/** Only project the allowed MCP settings fields. Selections and opaque
 * identifiers never appear on this page. Ignore malformed old details. */
function mcpSettingsMeta(e: AuditEntry, showFiles: boolean): string[] {
  const d = e.detail;
  const together = d?.issueTogether === true ? ["All tickets required together"] : [];
  if (d && e.outcome === "success") {
    if (e.action === "agent.mcp_reads" && d.fixed === true && d.oncePerTool === true) return ["One ticket per tool", ...together];
    if (e.action === "token.exchanged" && d.purpose === "call" && typeof d.agentReadNumber === "number" &&
        Number.isSafeInteger(d.agentReadNumber) && d.agentReadNumber > 0 && d.agentReadNumber <= MCP_FIXED_INPUT_TOOLS) {
      return ["One-time ticket for read " + d.agentReadNumber, ...together];
    }
  }
  if (d && e.outcome === "success" && typeof d.readGrantLimit === "number" && Number.isSafeInteger(d.readGrantLimit) &&
      d.readGrantLimit > 0 && d.readGrantLimit <= MCP_READ_GRANT_MAX) {
    if (e.action === "mcp_key.created" && d.fixedRead === true) {
      return ["Lifetime read grant limit " + d.readGrantLimit, ...(d.oncePerTool === true ? ["One ticket per tool"] : [])];
    }
    if (e.action === "token.exchanged" && d.purpose === "call" && typeof d.readGrantNumber === "number" &&
        Number.isSafeInteger(d.readGrantNumber) && d.readGrantNumber > 0 && d.readGrantNumber <= d.readGrantLimit) {
      const slot = d.oncePerTool === true && typeof d.readGrantSlot === "number" && Number.isSafeInteger(d.readGrantSlot) &&
        d.readGrantSlot > 0 && d.readGrantSlot <= d.readGrantLimit && d.readGrantLimit <= MCP_FIXED_INPUT_TOOLS;
      return [`Read grant ${d.readGrantNumber} of ${d.readGrantLimit}`, ...(slot ? ["Ticket for read " + d.readGrantSlot, ...together] : [])];
    }
  }
  if (d && e.action === "mcp_consent.disconnected") {
    return [d.oncePerTool === 1 ? "One-time OAuth task ended" : d.firstReads === 1 ? "First read approval ended" : "OAuth access ended"];
  }
  if (d && (e.action === "mcp_consent.granted" || e.action === "mcp_consent.changed")) {
    if (d.futureSignIns === "current") return ["First read limit removed for new sign-ins"];
    if (typeof d.optional !== "number" || !Number.isSafeInteger(d.optional) || d.optional < 0 || d.optional > 100 ||
        (d.offline !== 0 && d.offline !== 1) || (d.graph !== 0 && d.graph !== 1)) return [];
    return [d.optional + " optional scopes", d.offline ? "Refresh allowed" : "No refresh", d.graph ? "Graph scope allowed" : "No graph scope"];
  }
  if (!d || (e.action !== "mcp_permissions.changed" && e.action !== "mcp_clients.changed") ||
      !Number.isSafeInteger(d.revision)) return [];
  const parts = ["Revision " + d.revision];
  if (e.target === "consent" && d.oncePerTool === true) parts.push("One OAuth ticket per selected tool");
  if (e.action === "mcp_clients.changed") {
    if (d.oauthTickets === 1) parts.push("OAuth requires one ticket per tool");
    if (d.oauthTickets === 0) parts.push("Regular OAuth consent allowed");
    if (d.keyTickets === 1) parts.push("Keys require one ticket per tool");
    if (d.keyTickets === 0 && d.keys === 1) parts.push("Regular keys allowed");
    if (d.dpop === 1) parts.push("DPoP required for OAuth");
    if (d.dpop === 0) parts.push("DPoP optional for OAuth");
    if (d.agentReads === "once") parts.push("Agents require one ticket per tool");
    if (d.agentReads === "fixed") parts.push("Agents require exact read inputs");
    if (d.agentReads === "selected") parts.push("Agents require selected reads");
    if (d.agentReads === "off") parts.push("Agents blocked");
    if (d.agentReads === "general") parts.push("General agent access allowed");
    if (d.oauth === "all") parts.push("All OAuth registrations");
    if (d.oauth === "approved" && Number.isSafeInteger(d.approved)) parts.push(d.approved + " reviewed registrations");
    return parts;
  }
  const mode = (s: unknown) => s === "inherit" ? "Inherit" : s === "off" ? "Off" : s === "custom" ? "Selected tools" : "";
  if (mode(d.mode)) parts.push((mode(d.previous) ? mode(d.previous) + " → " : "") + mode(d.mode));
  if (d.agentReads || d.previousAgentReads) {
    const rule = (s: unknown) => s === "once" ? "One ticket per tool" : s === "fixed" ? "Exact inputs"
      : s === "selected" ? "Selected reads" : s === undefined ? "Workspace rule" : "Unknown";
    parts.push("Agent credentials · " + rule(d.previousAgentReads) + " → " + rule(d.agentReads));
  }
  if (d.safety || d.previousSafety) {
    const safety = (s: unknown) => s === "paused" ? "Paused" : s === "reads" ? "Product reads only"
      : s === "basic" ? "Basic reads only" : s === undefined ? "Saved permissions" : "Unknown limit";
    parts.push("Safety limit · " + safety(d.previousSafety) + " → " + safety(d.safety));
  }
  if (d.requireSelection === 1) parts.push("Individual selections required");
  if (d.inputRules || d.previousInputRules) {
    parts.push("Change input limits · " + (d.previousInputRules ?? 0) + " → " + (d.inputRules ?? 0));
  }
  if (d.changeApproval || d.previousChangeApproval) {
    parts.push("Independent approvals · " + auditApproval(d.previousChangeApproval) + " → " + auditApproval(d.changeApproval));
  }
  if (d.changeReview === 1) parts.push("Matching preview required");
  else if (d.previousChangeReview === 1) parts.push("Preview requirement removed at this level");
  if (typeof d.expiresAt === "number" && Number.isSafeInteger(d.expiresAt) && d.expiresAt > 0 && d.expiresAt <= 253402300799)
    parts.push("Ends " + new Date(d.expiresAt * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC");
  if (showFiles) {
    const hash = (value: unknown) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value)
      ? `<code class="ui-fingerprint">${esc(value)}</code>` : "";
    const current = hash(d.receipt);
    const previous = hash(d.previousReceipt);
    parts.push(current ? "Receipt " + current : "No receipt recorded");
    if (previous) parts.push("Previous " + previous);
  }
  return parts;
}

/**
 * A workspace's audit log, newest first, for its owners and admins: grouped
 * by day, filtered by what it is about. People are named when they are
 * members; anything else by id. Addresses are kept in the log but not shown.
 */
export function auditPage(opts: { org: { slug: string; name: string }; entries: readonly AuditEntry[]; names: ReadonlyMap<string, string>; next?: number; kind?: AuditKind }): Response {
  const base = `/orgs/${encodeURIComponent(opts.org.slug)}`;
  // People by name; someone no longer in the workspace has no name here. Internal ids are never shown.
  const who = (id: string | null) => (id ? esc(opts.names.get(id) ?? "Former member") : "");
  const internal = /^(mem|org|inv|usr|aud|mak)_/;
  // Match the short identifier used by the agent picker. Only people
  // are resolved against the current workspace membership directory.
  const agent = (id: string | null) => id && AgentId.safeParse(id).success ? "Agent · " + esc(id.slice(-6)) : "Agent";
  const by = (e: AuditEntry) => {
    switch (e.actorType) {
      case "user": return who(e.actorId);
      case "agent": return agent(e.actorId);
      case "app": return e.actorId === AGENT_AUTHORITY_APP ? "Govern" : "App";
      case "operator": return "Operator";
      case "system": return "Admetos";
      default: return "Unknown";
    }
  };
  const shown = opts.kind ? opts.entries.filter((e) => kindOf(e.action) === opts.kind) : opts.entries;
  const days = new Map<string, AuditEntry[]>();
  for (const e of shown) {
    const d = new Date(e.at).toISOString().slice(0, 10);
    days.set(d, [...(days.get(d) ?? []), e]);
  }
  const groups = [...days]
    .map(([d, es]) =>
      group({
        label: d,
        count: es.length,
        rowsHtml: es
          .map((e) => {
            const setting = e.action.startsWith("mcp_consent.") || e.action === "mcp_permissions.changed" || e.action === "mcp_clients.changed" || e.action === "mcp_receipt.exported";
            const about = e.action === "agent.mcp_reads" ? "· " + agent(e.target) : setting ? ({
              workspace: "· Workspace", team: "· Team", person: "· Personal", agent: "· Agent", key: "· Access key", client: "· AI connection",
              consent: "· OAuth read task",
            } as Record<string, string>)[e.target ?? ""] ?? "" :
              e.userId && e.userId !== e.actorId ? who(e.userId) : e.target && e.target !== e.userId && !internal.test(e.target) ? `<code>${esc(e.target)}</code>` : "";
            return row({
              title: "",
              titleHtml: `${esc(AUDIT_LABEL[e.action] ?? e.action)}${about ? ` ${about}` : ""}`,
              metaHtml: [by(e), when(new Date(e.at)), ...mcpSettingsMeta(e, opts.kind === "mcp")],
              ...(e.outcome === "failure" ? { valueHtml: stateWord("Refused", "bad") } : {}),
            });
          })
          .join(""),
      }),
    )
    .join("");
  const filter = segmented(
    [{ label: "All", href: `${base}/audit`, current: !opts.kind }, ...AUDIT_KINDS.map((k) => ({ label: k.label, href: `${base}/audit?kind=${k.id}`, current: opts.kind === k.id }))],
    "Show",
  );
  const older = opts.next ? `<p class="ui-more"><a class="ui-btn orbit-button" href="${esc(base)}/audit?before=${opts.next}${opts.kind ? `&amp;kind=${opts.kind}` : ""}">Older</a></p>` : "";
  return page(
    `${opts.org.name} audit`,
    view({
      title: "Audit",
      back: { href: base, label: opts.org.name },
      toolsHtml: filter,
      bodyHtml: (groups || emptyState(opts.kind && opts.entries.length ? "Nothing of this kind on this page." : "Nothing yet")) + older,
    }),
    200,
    { layout: "console" },
  );
}

// ---- operators: register an app from its manifest (specs/console.md, "Operators")

function problemList(problems: readonly string[]): string {
  return problems.length ? `<ul role="alert">${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : "";
}

/** Fetch a manifest from an app's origin, or paste one. */
export function operatorAppsPage(opts: { origin?: string; manifest?: string; problems?: readonly string[] } = {}, status = 200): Response {
  return page(
    "Register an app",
    `
<h1>Register an app</h1>
${problemList(opts.problems ?? [])}
<form method="post" action="/operator/apps/review">
<p><label for="origin">Origin</label><br><input id="origin" name="origin" type="url" value="${esc(opts.origin ?? "")}" required></p>
<p><button type="submit">Fetch</button></p>
</form>
<details${opts.manifest ? " open" : ""}><summary>Paste a manifest</summary>
<form method="post" action="/operator/apps/review">
<p><label for="manifest">Manifest</label><br><textarea id="manifest" name="manifest" rows="16" cols="60" spellcheck="false" required>${esc(opts.manifest ?? "")}</textarea></p>
<p><button type="submit">Review</button></p>
</form>
</details>`,
    status,
    { layout: "console" },
  );
}

/** The operator kill switch (ADR 0011): stop or allow new tokens for one agent id, in every workspace. */
export function operatorAgentsPage(opts: { agentId?: string; done?: string; error?: string } = {}, status = 200): Response {
  return page(
    "Agents",
    `
<h1>Agents</h1>
${error(opts.error)}${notice(opts.done)}
<form method="post" action="/operator/agents">
<p><label for="agent-id">Agent id</label><br><input id="agent-id" name="agentId" value="${esc(opts.agentId ?? "")}" autocomplete="off" autocapitalize="none" spellcheck="false"${invalid(opts.error)} required></p>
<p><button type="submit" name="status" value="revoked">Revoke</button> <button type="submit" name="status" value="active">Reactivate</button></p>
</form>`,
    status,
    { layout: "console" },
  );
}

/** The issuer's published signing keys, newest first, and the actions that change them (keys.ts). */
export function operatorKeysPage(
  keys: readonly { kid: string; createdAt: Date; retiresAt?: Date }[],
  opts: { done?: string; retirements?: readonly { kid: string; sessions: number; ended: number; done: boolean }[] } = {},
): Response {
  const rows = keys
    .map((k) => {
      const state = k.retiresAt ? `, published until ${when(k.retiresAt)}` : ", current";
      const retire = k.retiresAt ? ` <a href="/operator/keys/retire?kid=${encodeURIComponent(k.kid)}" aria-label="Retire ${esc(k.kid)} immediately">Retire immediately</a>` : "";
      return `<li><span><code>${esc(k.kid)}</code> <small>added ${when(k.createdAt)}${state}</small></span>${retire}</li>`;
    })
    .join("");
  // A retirement signs people out in steps after the request; a reload shows how far it has got.
  const retiring = (opts.retirements ?? [])
    .map((r) => `<p>${r.done ? "Retired" : "Retiring"} <code>${esc(r.kid)}</code>: ${r.ended} of ${r.sessions} signed out</p>`)
    .join("");
  return page(
    "Signing keys",
    `
<h1>Signing keys</h1>
${notice(opts.done)}
${retiring}
<ul>${rows}</ul>
<form method="post" action="/operator/keys">
<p><button type="submit">Rotate</button></p>
</form>`,
    200,
    { layout: "console" },
  );
}

/** Retiring a rotated-out key at once, for a key that may be stolen. Nothing happens until it is posted. */
export function operatorRetireKeyPage(opts: { kid: string; error?: string }, status = 200): Response {
  return page(
    "Retire signing key",
    `<h1>Retire <code>${esc(opts.kid)}</code></h1>
<p>Everyone who was signed in while this key was current is signed out, you included, and their apps must ask them to sign in again.</p>
${error(opts.error)}
<form method="post" action="/operator/keys/retire">${hidden("kid", opts.kid)}
<p><label for="retire-reason">Reason</label><br><input id="retire-reason" name="reason" maxlength="200" autocomplete="off"${invalid(opts.error)} required></p>
<p><button type="submit">Retire immediately</button></p>
</form>
<form method="get" action="/operator/keys"><button type="submit">Keep it</button></form>`,
    status,
    { layout: "console" },
  );
}

export interface ManifestSummary {
  id: string;
  name: string;
  homepage: string;
  firstParty: boolean;
  redirectUris: string[];
  nativeRedirectUris: string[];
  backchannelLogoutUri?: string;
  scopes: string[];
  agentScopes: string[];
  mcpUrl?: string;
  publishes: string[];
  subscribes: string[];
  /** `<kind> is <universal kind> <url template>` per declared object. */
  objects: string[];
}

function field(label: string, values: readonly string[]): string {
  if (!values.length) return "";
  const body = values.length === 1 ? `<code>${esc(values[0]!)}</code>` : `<ul>${values.map((v) => `<li><code>${esc(v)}</code></li>`).join("")}</ul>`;
  return `<dt>${esc(label)}</dt><dd>${body}</dd>`;
}

/** What will be registered, and the one post that registers it. */
export function operatorReviewPage(opts: { manifest: string; summary: ManifestSummary; existing: boolean; movedFrom?: string }): Response {
  const s = opts.summary;
  return page(
    `Register ${s.name}`,
    `<p><a href="/operator/apps">Register an app</a></p>
<h1>${esc(s.name)}</h1>
<dl>
${field("Id", [s.id])}
<dt>First party</dt><dd>${s.firstParty ? "Yes" : "No"}</dd>
${field("Homepage", [s.homepage])}
${field("Redirect URIs", s.redirectUris)}
${field("Native redirect URIs", s.nativeRedirectUris)}
${field("Back-channel logout", s.backchannelLogoutUri ? [s.backchannelLogoutUri] : [])}
${field("Scopes", s.scopes)}
${field("Agent scopes", s.agentScopes)}
${field("MCP", s.mcpUrl ? [s.mcpUrl] : [])}
${field("Publishes", s.publishes)}
${field("Subscribes", s.subscribes)}
${field("Objects", s.objects)}
</dl>
<form method="post" action="/operator/apps">${hidden("manifest", opts.manifest)}
${opts.movedFrom ? `<p><label><input type="checkbox" name="move" value="true" required> Move from ${esc(opts.movedFrom)}</label></p>` : ""}
${opts.existing ? `<p><label><input type="checkbox" name="rotate" value="true"> Rotate secret</label></p>` : ""}
<p><button type="submit">${opts.existing ? "Update" : "Register"}</button></p>
</form>`,
    200,
    { layout: "console" },
  );
}

/** The result. A client secret appears here once and nowhere else. */
export function operatorDonePage(opts: { name: string; created: boolean; clientId: string; clientSecret?: string; nativeClientId?: string }): Response {
  return page(
    opts.name,
    `<p><a href="/operator/apps">Register an app</a></p>
<h1>${esc(opts.name)} ${opts.created ? "registered" : "updated"}</h1>
<dl>
<dt>Client id</dt><dd><code id="client-id">${esc(opts.clientId)}</code></dd>
${opts.clientSecret ? `<dt>Client secret</dt><dd><code id="client-secret">${esc(opts.clientSecret)}</code></dd>` : ""}
${opts.nativeClientId ? `<dt>Native client id</dt><dd><code id="native-client-id">${esc(opts.nativeClientId)}</code></dd>` : ""}
</dl>
${opts.clientSecret ? notice("Shown once.") : ""}`,
    200,
    { layout: "console" },
  );
}

const CHANNEL_LABEL: Record<MessagingChannel, string> = { imessage: "iMessage", whatsapp: "WhatsApp", telegram: "Telegram", sms: "SMS", email: "Email", slack: "Slack" };

/**
 * Messaging (ADR 0037): the handles a person texts from, where their messages
 * go in each workspace, and when nothing is sent. Every change is a form post;
 * the page has no script.
 */
export function messagingPage(
  opts: {
    unavailable: boolean;
    channels: readonly MessagingChannel[];
    handles: readonly HandleView[];
    workspaces: readonly { slug: string; name: string; personal: boolean; agents: readonly { id: string; name: string }[]; agent?: string; approvals: boolean; isDefault: boolean; slack?: { name?: string; id?: string } }[];
    quietHours?: QuietHours;
    error?: string;
    notice?: string;
  },
  status = 200,
): Response {
  const back = { label: "Account", href: "/" };
  if (opts.unavailable) return page("Messaging", view({
    back, title: "Messaging", bodyHtml: `<div class="ui-pad">${error(opts.error ?? "Messaging is unavailable right now")}</div>`,
  }), status, { layout: "console" });
  const destinations = opts.workspaces.filter(w => !!w.agent);
  const primary = opts.handles.find(h => h.status === "verified" && h.primary && !h.stopped);
  const handle = (h: HandleView) => {
    const label = CHANNEL_LABEL[h.channel];
    const name = `<span><strong>${esc(label)}</strong> ${h.address ? `<bdi>${esc(h.address)}</bdi>` : ""}</span>`;
    const id = hidden("handle", h.id);
    const remove = `<details><summary>Remove</summary>
      <form method="post" action="/messaging/remove">${id}<p>Remove ${esc(label)} ${esc(h.address)} from this account? You’ll need to verify it again to reconnect.</p>
        ${button("Remove channel", "data-destructive")}</form></details>`;
    if (h.status === "pending") {
      const send = h.verify ? `<div class="channel-verify">
        <p>From ${esc(label)}, send this code to <bdi><strong>${esc(h.verify.to)}</strong></bdi>.</p>
        <code>${esc(h.verify.code)}</code><small>Expires ${when(new Date(h.verify.expiresAt))} UTC</small>
        </div>` : "<p>Enter the code sent to your channel to finish linking.</p>";
      return `<section class="ui-sec ui-pad channel-row">
        <header>${name}${stateWord("Awaiting verification", "warn")}</header>
        ${send}
        <form class="ui-form-row" method="post" action="/messaging/confirm">${id}
          ${input({ id: "code-" + h.id, label: "Reply code", attrs: 'name="code" autocomplete="one-time-code" autocapitalize="characters" maxlength="9" required' })}
          ${button("Verify channel", "data-primary")}
        </form>${remove}
      </section>`;
    }
    const state = h.stopped ? stateWord("Stopped", "warn") : h.primary ? stateWord("Primary", "good") : stateWord("Verified");
    const makePrimary = h.primary || h.stopped ? "" : `<form method="post" action="/messaging/primary">${id}${button("Make primary")}</form>`;
    const approvals = `<form method="post" action="/messaging/approvals">${id}${hidden("approvals", h.approvals ? "" : "on")}
      ${button(h.approvals ? "Stop approval requests" : "Allow approval requests")}</form>`;
    return `<section class="ui-sec ui-pad channel-row">
      <header>${name}${state}</header>
      <p>${h.stopped ? "Send START from this channel to resume messages." :
        h.approvals ? "Approval requests allowed on this channel when it is primary." : "Approval requests are off for this channel."}</p>
      <div class="ui-form-row">${makePrimary}${approvals}</div>${remove}
    </section>`;
  };
  const automatic = opts.channels.filter(c => c === "telegram" || c === "slack").map(c => CHANNEL_LABEL[c]);
  const add = opts.channels.length ? `<details class="ui-sec ui-pad channel-add"${opts.handles.length ? "" : " open"}>
    <summary>Add a channel</summary>
    <form method="post" action="/messaging/handles">
      ${select({ id: "channel", attrs: 'name="channel"', label: "Channel",
        optionsHtml: opts.channels.map(c => `<option value="${esc(c)}">${esc(CHANNEL_LABEL[c])}</option>`).join("") })}
      ${input({ id: "address", label: "Number or address", attrs: 'name="address" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="254"' })}
      <p>Include the country code for phone numbers.${automatic.length
        ? " For " + automatic.join(" or ") + ", leave the address blank to link from the first message." : ""}</p>
      ${button("Get a verification code", "data-primary")}
    </form>
  </details>` : !opts.handles.length ? emptyState("No channels are available to link.") : "";
  const workspace = (w: (typeof opts.workspaces)[number]) => {
    const org = hidden("org", w.slug);
    const choices = `<option value="">Nobody</option>` + w.agents.map(a =>
      `<option value="${esc(a.id)}"${a.id === w.agent ? " selected" : ""}>${esc(a.name)}</option>`).join("");
    const state = !w.agent ? stateWord("Off") : destinations.length > 1 && w.isDefault ? stateWord("Default", "good") : stateWord("Routed", "good");
    const makeDefault = destinations.length > 1 && w.agent && !w.isDefault
      ? `<form method="post" action="/messaging/default">${org}${button("Make default")}</form>` : "";
    const slack = !w.slack ? "" : w.slack.name
      ? `<div class="channel-slack"><strong>Slack · ${esc(w.slack.name)}</strong>${w.slack.id
        ? `<details><summary>Disconnect Slack</summary><form method="post" action="/messaging/slack/remove">
          ${org}${hidden("install", w.slack.id)}<p>Messages in ${esc(w.slack.name)} stop reaching ${esc(w.name)}.</p>
          ${button("Disconnect", "data-destructive")}</form></details>` : ""}</div>`
      : `<form method="post" action="/messaging/slack">${org}${button("Add to Slack")}</form>`;
    return `<section class="ui-sec ui-pad channel-row" id="route-${esc(w.slug)}">
      <header><h3>${workspaceName(w)}</h3>${state}</header>
      ${w.agents.length || w.agent ? `<form class="channel-route" method="post" action="/messaging/route">${org}
        ${select({ id: "agent-" + w.slug, attrs: 'name="agent"', label: "Send my messages to", optionsHtml: choices })}
        <label><input type="checkbox" name="approvals"${w.approvals ? " checked" : ""}> Approval requests</label>
        ${button("Save routing", "data-primary")}
      </form>` : "<p>No active agent in this workspace. Ask a workspace manager to set one up.</p>"}
      ${makeDefault}${slack}
      <a class="orbit-link" href="${esc(workspaceLink(w.slug, "tools", "messaging"))}">Review messaging tools →</a>
    </section>`;
  };
  const q = opts.quietHours;
  const quiet = `<form class="ui-pad channel-quiet" method="post" action="/messaging/quiet">
    <p>Choose when to pause proactive messages. Direct replies may still arrive.</p>
    <div>${input({ id: "quiet-start", label: "From", attrs: `name="start" type="time" value="${esc(q?.start ?? "22:00")}" required` })}
      ${input({ id: "quiet-end", label: "Until", attrs: `name="end" type="time" value="${esc(q?.end ?? "07:00")}" required` })}
    </div>
    ${input({ id: "quiet-zone", label: "Time zone", attrs: `name="timeZone" value="${esc(q?.timeZone ?? "UTC")}" autocomplete="off" spellcheck="false" maxlength="64" required` })}
    <p>Use a time zone such as Europe/London or America/New_York.</p>
    ${button(q ? "Save hours" : "Turn on quiet hours", "data-primary")}
  </form>${q ? `<form method="post" class="ui-foot" action="/messaging/quiet">${hidden("off", "1")}${button("Turn off quiet hours")}</form>` : ""}`;
  const routing = panel({ id: "routing", label: "Where messages go", note: destinations.length + " routed", bodyHtml:
    `<div class="ui-pad channel-instructions"><p>Choose one agent in each workspace. Select Nobody to stop routing messages there.</p>
      <p>Approval prompts require both the workspace setting and an active primary channel that accepts them.</p></div>` +
    (opts.workspaces.map(workspace).join("") || emptyState("Join a workspace to route messages.")) });
  const channels = panel({ id: "channels", label: "Your channels", note: primary ? CHANNEL_LABEL[primary.channel] + " primary" : "No active primary",
    bodyHtml: opts.handles.map(handle).join("") + add });
  return page("Messaging", view({
    title: "Messaging", back, stack: true, wide: true, answer: "Link a channel, choose an agent and set quiet hours.",
    toolsHtml: `<nav class="client-jumps" aria-label="Messaging settings"><a href="#channels">Channels</a><a href="#routing">Routing</a><a href="#quiet-hours">Quiet hours</a></nav>`,
    bodyHtml: error(opts.error) + notice(opts.notice) + `<div class="channel-layout"><div>${channels}${panel({ id: "quiet-hours", label: "Quiet hours",
      note: q ? "On" : "Off", bodyHtml: quiet })}</div>${routing}</div>`,
  }), status, { layout: "console" });
}
