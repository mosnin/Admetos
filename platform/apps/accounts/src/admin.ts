import { sql } from "kysely";
import { generateRandomString } from "better-auth/crypto";
import { isOperator, type Auth, type AuthEnv } from "./auth.js";
import type { Sql } from "./limits.js";
import { shell } from "./dashboard.js";
import { esc, hidden } from "./pages.js";
import { at, button, callout, emptyState, facts, formRow, input, kpis, panel, primaryLink, row, rows, select, stateWord, timeline, view } from "./ui.js";

type Grants = Pick<AuthEnv, "OPERATOR_USER_IDS" | "PLATFORM_OWNER_IDS">;
type Actor = { id: string; userId: string; verified: boolean };
type Fields = Record<string, string>;
const PER_PAGE = 25;
const FRESH_MS = 10 * 60_000;

export function isPlatformOwner(grants: Grants | undefined, id: string): boolean {
  return !!id && !!grants?.PLATFORM_OWNER_IDS?.split(",").some(entry => entry.trim() === id);
}

function privileged(grants: Grants, id: string) {
  return isPlatformOwner(grants, id) || isOperator(grants, id);
}

const actions = {
  end: { code: "account.sessions_ended", label: "End sessions", past: "Sessions ended" },
  suspend: { code: "account.suspended", label: "Suspend account", past: "Account suspended" },
  restore: { code: "account.restored", label: "Restore access", past: "Access restored" },
} as const;
const reasons = { request: "User request", security: "Security incident", policy: "Policy review", resolved: "Review complete" };
type Action = keyof typeof actions;

type Person = {
  id: string; name: string; email: string; emailVerified: number; createdAt: string;
  sessions: number; memberships: number; suspended: number; revision: string;
};
const projection = (now: string) => sql`
  select u.id, u.name, u.email, u.emailVerified, u.createdAt,
    (select count(*) from session s where s.userId=u.id and s.expiresAt > ${now}) as sessions,
    (select count(*) from member m where m.userId=u.id) as memberships,
    coalesce(pc.action='account.suspended',0) as suspended, coalesce(pc.revision,'initial') as revision
    from user u left join platformControl pc on pc.userId=u.id`;
const userPath = (id: string) => "/admin/users/" + encodeURIComponent(id);

const status = (u: Person) => u.suspended ? stateWord("Suspended", "bad")
  : u.emailVerified ? stateWord("Verified", "good") : stateWord("Unverified", "warn");

function screen(title: string, contents: Parameters<typeof view>[0], code = 200) {
  return shell(title, view({ ...contents, stack: true, wide: true }), { admin: true, status: code });
}
function problem(message: string, code: number, href = "/admin") {
  return screen("Platform administration", { title: "Account unchanged", back: { label: "Go back", href }, bodyHtml: callout(esc(message), "bad") }, code);
}

async function directory(db: Sql, grants: Grants, actor: Actor, index: number, fields?: Fields) {
  const query = fields?.q?.trim();
  if (fields && (!query || query.length > 320)) return problem("Enter an email address or user ID.", 400);
  const now = new Date().toISOString();
  const { rows: [totals] } = await sql<{ users: number; verified: number; suspended: number; sessions: number }>`
    select count(*) as users, count(case when emailVerified=1 then 1 end) as verified,
    (select count(*) from platformControl where action='account.suspended') as suspended,
    (select count(*) from session where expiresAt>${now}) as sessions from user`.execute(db);
  const filter = query ? sql`where u.id=${query} or u.email=${query.toLowerCase()}` : sql``;
  const { rows: people } = await sql<Person>`${projection(now)} ${filter}
    order by u.createdAt desc, u.id desc limit ${PER_PAGE + 1} offset ${index * PER_PAGE}`.execute(db);
  const search = formRow({ action: "/admin/search", label: "Find an account", fieldsHtml: input({
    id: "query", label: "Email address or user ID", attrs: 'name="q" type="search" autocomplete="off" maxlength="320" required placeholder="Exact email or user ID"',
  }), buttonHtml: button("Search", "data-primary") });
  const items = people.slice(0, PER_PAGE).map(u => row({
    title: u.name || u.email, href: userPath(u.id),
    metaHtml: [esc(u.email), u.sessions + (u.sessions === 1 ? " session" : " sessions"),
      ...(isPlatformOwner(grants, u.id) ? ["Platform owner"] : [])],
    valueHtml: status(u),
  })).join("");
  const nav = [
    query ? '<a href="/admin">Show all accounts</a>' : "",
    index > 0 ? `<a href="/admin?page=${index - 1}">Previous</a>` : "",
    people.length > PER_PAGE ? `<a href="/admin?page=${index + 1}">Next</a>` : "",
  ].filter(Boolean).join(" · ");
  return screen("Accounts · Platform administration", {
    title: "User accounts", answer: "Platform administration", back: { label: "My account", href: "/account" },
    actionHtml: isOperator(grants, actor.userId) ? primaryLink("Register app", "/operator/apps") : "",
    toolsHtml: kpis([
      { label: "Accounts", value: String(totals!.users) }, { label: "Verified", value: String(totals!.verified) },
      { label: "Active sessions", value: String(totals!.sessions) },
      { label: "Suspended", value: String(totals!.suspended), tone: totals!.suspended ? "warn" : "neutral" },
    ]),
    bodyHtml: (isOperator(grants, actor.userId) ? rows(row({
      title: "Application sign in", href: "/operator/apps/sign-in", metaHtml: ["Manage sign in with Admetos"],
    })) : "") + panel({ id: "directory", label: query ? "Search results" : "Newest accounts", note: query ? String(people.length) : "Page " + (index + 1),
      bodyHtml: `<div class="ui-foot">${search}</div>` + (items ? rows(items) : emptyState(query ? "No matching account" : "No accounts on this page")), footHtml: nav }),
  });
}

function controls(u: Person, actor: Actor, grants: Grants) {
  if (privileged(grants, u.id)) return callout("Platform owners and app operators are protected from account changes here.");
  if (!actor.verified) return callout("Verify your identity again to make changes.", "warn", primaryLink("My account", "/account"));
  const choices: Action[] = u.suspended ? ["restore"] : ["end", "suspend"];
  const options = (entries: [string, string][]) => '<option value="">Choose</option>' +
    entries.map(([key, label]) => `<option value="${esc(key)}">${esc(label)}</option>`).join("");
  const text = u.suspended ? "Restoring access allows a new sign in. Old sessions, tokens and keys stay revoked."
    : "Ending sessions signs the user out and revokes stored app tokens. Suspension also blocks sign in and revokes AI client keys. Already issued signed tokens can remain valid until expiry.";
  return callout(text, "warn") + formRow({
    action: userPath(u.id), label: "Confirm account change", hiddenHtml: hidden("revision", u.revision),
    fieldsHtml: select({ id: "action", label: "Action", attrs: 'name="action" required',
      optionsHtml: options(choices.map(a => [a, actions[a].label])) }) +
      select({ id: "reason", label: "Reason", attrs: 'name="reason" required', optionsHtml: options(Object.entries(reasons)) }) +
      input({ id: "confirm", label: "Type the account email to confirm", attrs: 'name="confirm" type="email" autocomplete="off" required maxlength="320"' }),
    buttonHtml: button("Confirm change", "data-destructive"),
  });
}
async function detail(db: Sql, grants: Grants, actor: Actor, u: Person, index: number) {
  const groups = await sql<{name: string; role: string; personal: number}>`
    select o.name, m.role, case when json_valid(o.metadata) then json_extract(o.metadata,'$.personal') else 0 end as personal
    from member m join organization o on o.id=m.organizationId where m.userId=${u.id}
    order by o.name, o.id limit ${PER_PAGE} offset ${PER_PAGE * index}`.execute(db);
  const history = await sql<{ at: number; action: string; reason: string; actorId: string }>`
    select at, action, actorId, json_extract(detail,'$.reason') as reason from auditLog where userId=${u.id}
    and action in ('account.sessions_ended','account.suspended','account.restored') order by seq desc limit 10`.execute(db);
  const path = userPath(u.id);
  const links = [index > 0 ? `<a href="${path}?page=${index - 1}">Previous</a>` : "",
    u.memberships > (index + 1) * PER_PAGE ? `<a href="${path}?page=${index + 1}">Next</a>` : ""].filter(Boolean).join(" · ");
  return screen("Account details", {
    title: u.name || "User account", answer: u.email, back: { label: "All accounts", href: "/admin" },
    bodyHtml: panel({ id: "identity", label: "Account details", bodyHtml: facts([
      { label: "Access", valueHtml: u.suspended ? stateWord("Suspended", "bad") : stateWord("Active", "good") },
      { label: "Email", valueHtml: u.emailVerified ? "Verified" : "Unverified" },
      { label: "Active sessions", valueHtml: String(u.sessions) },
      { label: "Created in UTC", valueHtml: at(u.createdAt) }, { label: "User ID", valueHtml: esc(u.id) },
    ]) }) + panel({ id: "workspaces", label: "Workspaces", note: String(u.memberships),
      bodyHtml: groups.rows.length ? rows(groups.rows.map(m => row({ title: m.name, valueHtml: stateWord(m.role),
        metaHtml: [m.personal ? "Personal" : "Organization"] })).join("")) : emptyState("No memberships"), footHtml: links }) +
      panel({ id: "access", label: "Account controls", bodyHtml: controls(u, actor, grants) }) +
      panel({ id: "history", label: "Recent account changes", note: "UTC", bodyHtml: history.rows.length ? timeline(history.rows.map(h => ({
        title: Object.values(actions).find(a => a.code === h.action)?.past ?? "Account changed", timeHtml: at(h.at),
        detailHtml: esc(reasons[h.reason as keyof typeof reasons] ?? "") + " · " + (actor.userId === h.actorId ? "You" : esc(h.actorId)),
      })), "Latest ten changes") : emptyState("No platform owner changes") }),
  });
}

async function change(auth: Auth, grants: Grants, actor: Actor, u: Person, f: Fields) {
  const db = auth.security.db;
  const path = userPath(u.id);
  if (!actor.verified || actor.userId === u.id || privileged(grants, u.id)) return problem("This action is unavailable.", 403, path);
  if (!f.action || !Object.hasOwn(actions, f.action) || !f.reason || !Object.hasOwn(reasons, f.reason)
    || f.confirm?.trim().toLowerCase() !== u.email.toLowerCase()) return problem("Choose an action and reason, then type the exact account email.", 400, path);
  const conflict = () => problem("The account has changed. Review its current state before trying again.", 409, path);
  if (u.revision !== f.revision || !!u.suspended !== (f.action === "restore")) return conflict();
  const action = actions[f.action as Action].code;
  // Keep only opaque references for the existing logout service. No credentials leave Accounts.
  const sessions = f.action === "restore" ? [] : (await sql<{ id: string; userId: string }>`
    select id, userId from session where userId=${u.id}`.execute(db)).rows;
  const now = Date.now();
  const revision = "aud_" + generateRandomString(24, "a-z", "A-Z", "0-9");
  // Recheck the live session, second factor, email and revision inside the same write as the audit trigger.
  const result = await sql<{revision: string}>`
    insert into platformControl (userId, revision, action, actorId, reason, at)
    select u.id, ${revision}, ${action}, ${actor.userId}, ${f.reason}, ${now}
    from user u left join platformControl p on p.userId=u.id
    where u.id=${u.id} and u.email=${u.email} and coalesce(p.revision,'initial')=${f.revision}
    and exists (select 1 from platformProof g join session s on s.id=g.sessionId join user a on a.id=s.userId
      where s.id=${actor.id} and s.userId=${actor.userId} and s.expiresAt>${new Date(now).toISOString()}
      and a.twoFactorEnabled=1 and a.emailVerified=1 and g.at>${now-FRESH_MS} and g.at<=${now})
    returning revision`.execute(db);
  if (result.rows[0]?.revision !== revision) return conflict();
  if (sessions.length) {
    try { await auth.endSessions(sessions); }
    catch { console.warn("Account sessions ended. App logout delivery was incomplete."); }
  }
  return new Response(null, { status: 303, headers: { location: path, "cache-control": "no-store" } });
}

export async function adminConsole(auth: Auth, grants: Grants, actor: Actor, id: string | undefined, pageNumber?: string, fields?: Fields) {
  const db = auth.security.db;
  if (pageNumber && !/^\d{1,6}$/.test(pageNumber)) return problem("Invalid page.", 400);
  const index = Number(pageNumber || 0);
  if (!id) return directory(db, grants, actor, index, fields);
  const { rows: [u] } = await sql<Person>`${projection(new Date().toISOString())} where u.id=${id}`.execute(db);
  if (!u) return problem("Account unavailable.", 404);
  return fields ? change(auth, grants, actor, u, fields) : detail(db, grants, actor, u, index);
}

export async function hasProof(db: Sql, sessionId: string) {
  const now = Date.now();
  const proof = await sql`select 1 from platformProof where sessionId=${sessionId} and at>${now - FRESH_MS} and at<=${now}`.execute(db);
  return !!proof.rows.length;
}

export async function grantProof(db: Sql, sessionId: string, userId: string) {
  const now = Date.now();
  const proof = await sql`insert into platformProof (sessionId, userId, at)
    select s.id, s.userId, ${now} from session s join user u on u.id=s.userId
    where s.id=${sessionId} and s.userId=${userId} and u.emailVerified=1 and u.twoFactorEnabled=1
      and s.expiresAt>${new Date(now).toISOString()}
    on conflict(userId) do update set sessionId=excluded.sessionId, at=excluded.at
      where platformProof.at <= ${now - 90_000}
    returning at`.execute(db);
  return !!proof.rows.length;
}

export function renewEnrollment() {
  return screen("Platform verification", {
    title: "Sign in again to set up Google Authenticator",
    answer: "For your protection, start setup within ten minutes of signing in.",
    back: { label: "Overview", href: "/dashboard" },
    bodyHtml: panel({ id: "renew", label: "Refresh your sign in",
      bodyHtml: formRow({ action: "/logout", fieldsHtml: "", buttonHtml: button("Sign out", "data-primary") }) }),
  }, 403);
}

export function challenge(enrolled: boolean, error = false, statusCode = 200) {
  return screen("Platform verification", {
    title: enrolled ? "Verify your identity" : "Set up Google Authenticator",
    answer: "Platform administration", back: { label: "Overview", href: "/dashboard" },
    bodyHtml: panel({ id: "verify", label: enrolled ? "Authenticator code" : "Two step verification",
      bodyHtml: (error ? callout("Verification failed. Wait for a fresh code and try again.", "bad") : "") +
        callout(enrolled ? "Enter the six digit code for Admetos. Access lasts ten minutes in this browser."
          : "Add Admetos in Google Authenticator using the setup key on the next screen. Confirm the code and store your recovery codes privately. Then return here to unlock administration.") +
        formRow({ action: enrolled ? "/admin/verify" : "/two-step/setup", fieldsHtml: enrolled
          ? input({ id: "code", label: "Six digit code", attrs: 'name="code" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" maxlength="6"' })
          : input({ id: "password", label: "Password if you set one", attrs: 'name="password" type="password" autocomplete="current-password"' }),
          buttonHtml: button(enrolled ? "Verify" : "Set up authenticator", "data-primary") }) }),
  }, statusCode);
}
