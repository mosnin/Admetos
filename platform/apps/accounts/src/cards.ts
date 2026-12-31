import type { Context, Hono } from "hono";
import {
  CARDS_CONSUMED_EVENTS,
  GRANT_PERIODS,
  MAX_GRANT_DAYS,
  MemberRole,
  currencyExponent,
  formatMinor,
  toMinorUnits,
  type CardOwner,
  type CardsVaultService,
  type EventEnvelope,
  type GrantLimits,
  type GrantPeriod,
  type PaymentStatus,
  type VaultView,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { listOrgAgents } from "./agents.js";
import { isManager } from "./members.js";
import { findOrgClaim, isPersonal, listUserOrgs, type Db } from "./org.js";
import type { BusPublisher } from "./outbox.js";
import { error, esc, forbiddenPage, hidden, notice, page, when } from "./pages.js";
import { emptyState, group, meter, row, rows, section, stateWord, view as consoleView, type Tone } from "./ui.js";

const log = createLogger("accounts");

/**
 * Cards (ADR 0036): the pages where a person keeps the cards their agents may
 * pay with, and where a workspace's owners and admins keep the workspace's.
 * The card vault (apps/cards) holds the references and does the work over its
 * service binding; this file checks who the person is and what they may do,
 * and draws the page. A card is added on the provider's hosted page, never
 * here: no card number is typed into, or passes through, Admetos.
 */

// ---- the page ------------------------------------------------------------------

/** An agent a card may be granted to: in a workspace the person (or the workspace) can grant in. */
export interface GrantableAgent {
  orgId: string;
  orgName: string;
  agentId: string;
  name: string;
}

const STATUS: Record<PaymentStatus, string> = {
  authorized: "Reserved",
  awaiting_approval: "Waiting for approval",
  approved: "Approved",
  settled: "Paid",
  declined: "Declined",
  expired: "Expired",
  canceled: "Canceled",
  unconfirmed: "Unconfirmed",
};

const PERIOD_LABEL: Record<GrantPeriod, string> = { day: "day", week: "week", month: "30 days" };
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"] as const;
const DAY_MS = 24 * 3600_000;

const brandName = (brand: string) => (brand.length <= 4 ? brand.toUpperCase() : brand[0]!.toUpperCase() + brand.slice(1));
const cardName = (c: { brand: string; last4: string; nickname: string | null }) => `${c.nickname ? `${c.nickname} · ` : ""}${brandName(c.brand)} ·· ${c.last4}`;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * An amount as money ("$1,234.50", "€12.00"), from the exact decimal string:
 * the minor units never pass through a float. An unknown code reads "12.00 XYZ".
 */
export function money(minor: number, currency: string): string {
  const exp = currencyExponent(currency);
  const abs = Math.abs(minor);
  const decimal = `${minor < 0 ? "-" : ""}${Math.floor(abs / 10 ** exp)}${exp ? `.${String(abs % 10 ** exp).padStart(exp, "0")}` : ""}`;
  try {
    // Intl reads a decimal string exactly (ES2023), so no rounding happens here.
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: exp, maximumFractionDigits: exp }).format(decimal as unknown as number);
  } catch {
    return formatMinor(minor, currency);
  }
}

/** A figure: tabular digits, kept on one line. */
const figure = (text: string, note?: string) => `<span class="ui-fig" data-figure>${esc(text)}${note ? ` <small>${note}</small>` : ""}</span>`;

/** How a payment's state reads at a glance. */
const STATUS_TONE: Record<PaymentStatus, Tone> = {
  authorized: "neutral",
  awaiting_approval: "warn",
  approved: "neutral",
  settled: "good",
  declined: "bad",
  expired: "neutral",
  canceled: "neutral",
  unconfirmed: "warn",
};

/**
 * One owner's cards: each card as a group of rows (the agents that may pay
 * with it, each with its limits and a Stop), the grant form folded until
 * asked for, Remove card set apart at the end of the group, then the latest
 * payments. `base` is where the page's forms post: `/cards` for a person's
 * own, `/orgs/<slug>/cards` for a workspace's.
 */
export function cardsPage(
  opts: {
    title: string;
    base: string;
    /** Above the title: the way back. */
    back: { href: string; label: string };
    view: VaultView;
    agents: readonly GrantableAgent[];
    /** Agent names by id, for grants and payments, in every workspace the page can show. */
    names: ReadonlyMap<string, string>;
    /** Workspace names by id: shown beside an agent when the page spans more than one. */
    orgNames?: ReadonlyMap<string, string>;
    now: number;
    error?: string;
    notice?: string;
  },
  status = 200,
): Response {
  const { view, base } = opts;
  const name = (agentId: string) => opts.names.get(agentId) ?? agentId;
  /** The workspace, first on an agent's second line, when the page spans more than one. */
  const where = (orgId: string) => {
    const org = opts.orgNames?.get(orgId);
    return org ? [org] : [];
  };
  const today = date(opts.now);
  const cards = view.cards
    .map((card) => {
      const label = esc(cardName(card));
      const expiry = card.expMonth && card.expYear ? ` <small>${String(card.expMonth).padStart(2, "0")}/${card.expYear}</small>` : "";
      const grants = view.grants
        .filter((g) => g.cardId === card.id)
        .map((g) => {
          const l = g.limits;
          const line = [...where(g.orgId), `${money(l.perPayment, l.currency)} a payment`, ...(l.merchants.length ? [l.merchants.join(", ")] : []), `until ${l.expiresAt.slice(0, 10)}`];
          return row({
            title: name(g.agentId),
            metaHtml: [esc(line.join(" · "))],
            valueHtml: `${figure(money(g.periodUsed, l.currency), `of ${esc(money(l.periodLimit, l.currency))} a ${PERIOD_LABEL[l.period]}`)}${meter({ value: g.periodUsed, max: l.periodLimit, label: `${money(g.periodUsed, l.currency)} of ${money(l.periodLimit, l.currency)} a ${PERIOD_LABEL[l.period]}` })}`,
            actionsHtml: `<form method="post" action="${base}/revoke">${hidden("grant", g.id)}<button type="submit" class="ui-btn orbit-button" data-destructive aria-label="Stop ${esc(name(g.agentId))} paying with ${label}">Stop</button></form>`,
          });
        })
        .join("");
      const options = opts.agents.map((a) => `<option value="${esc(`${a.orgId}/${a.agentId}`)}">${esc(a.name)}${opts.orgNames ? ` (${esc(a.orgName)})` : ""}</option>`).join("");
      const id = esc(card.id);
      const grant = opts.agents.length
        ? `<details class="vault-grant"><summary>Let an agent pay with this card</summary>
<form method="post" action="${base}/grant">${hidden("card", card.id)}
  <p class="vault-note">Choose who can spend and how much. You can stop future payments at any time.</p>
  <div class="vault-fields">
    <label for="agent-${id}">Agent<select id="agent-${id}" name="agent" required><option value="">Choose an agent</option>${options}</select></label>
    <label for="currency-${id}">Currency<select id="currency-${id}" name="currency">${CURRENCIES.map(c => `<option>${c}</option>`).join("")}</select></label>
    <label for="per-${id}">Most per payment<input id="per-${id}" name="perPayment" inputmode="decimal" pattern="[0-9]+(\\.[0-9]{1,3})?" placeholder="50.00" autocomplete="off" required></label>
    <label for="limit-${id}">Most per period<input id="limit-${id}" name="periodLimit" inputmode="decimal" pattern="[0-9]+(\\.[0-9]{1,3})?" placeholder="200.00" autocomplete="off" required></label>
    <label for="period-${id}">Period<select id="period-${id}" name="period">${GRANT_PERIODS.map(p => `<option value="${p}"${p === "week" ? " selected" : ""}>${p === "month" ? "30 days" : p === "day" ? "Day" : "Week"}</option>`).join("")}</select></label>
    <label for="ends-${id}">Until (UTC)<input id="ends-${id}" name="ends" type="date" min="${today}" max="${date(opts.now + MAX_GRANT_DAYS * DAY_MS)}" value="${date(opts.now + 30 * DAY_MS)}" required></label>
    <label for="merchants-${id}">Only these sites
      <input id="merchants-${id}" name="merchants" placeholder="shop.example.com" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="stores-${id}">
      <small id="stores-${id}">Up to 20 domains separated by commas. Leave blank to allow any site within the limits.</small>
    </label>
  </div>
  <button class="ui-btn orbit-button" data-primary type="submit">Allow payments</button>
</form></details>`
        : `<p class="vault-note">An active workspace agent is needed to set a spending limit.</p>`;
      return `<section class="vault-item" aria-labelledby="card-${id}">
  <div class="vault-identity">
    <h2 id="card-${id}">${label}${expiry}</h2>
    <span aria-hidden="true">•••• &nbsp; •••• &nbsp; •••• &nbsp; ${esc(card.last4)}</span>
  </div>
  <div class="vault-access">
    <h3>Payment access</h3>
    ${grants ? rows(grants, `Agents that may pay with ${cardName(card)}`) : emptyState("No agent may pay with it yet.")}
    ${grant}
    <details class="vault-remove"><summary>Remove card</summary>
      <form method="post" action="${base}/remove">${hidden("card", card.id)}
        <p>Remove ${label} from this vault?</p>
        <button type="submit" class="ui-btn orbit-button" data-destructive aria-label="Remove ${label}">Remove card</button>
      </form>
    </details>
  </div>
</section>`;
    })
    .join("\n");
  const cardOf = new Map(view.cards.map((c) => [c.id, c]));
  const payments = view.payments
    .map((p) => {
      const card = cardOf.get(p.cardId);
      const line = [...where(p.orgId), p.merchant, ...(card ? [cardName(card)] : [])];
      return row({ title: name(p.agentId), metaHtml: [esc(line.join(" · ")), when(new Date(p.createdAt))], valueHtml: `${figure(money(p.amount, p.currency))} ${stateWord(STATUS[p.status], STATUS_TONE[p.status])}` });
    })
    .join("");
  return page(
    opts.title,
    consoleView({
      title: opts.title,
      back: opts.back,
      wide: true, stack: true,
      answer: base === "/cards" ? "Your personal cards and the agents you allow to spend." : "Workspace cards and spending limits for agents.",
      actionHtml: status === 503 ? "" : `<form method="post" action="${base}/add"><button type="submit" class="ui-btn orbit-button" data-primary>Add a card</button></form>`,
      bodyHtml: error(opts.error) + notice(opts.notice) +
        (cards || (status === 503 ? "" : `<div class="ui-card">${emptyState("No cards yet")}<p>Add a card through the payment provider. You can choose whether to allow any agents to spend.</p></div>`)) +
        (payments ? `<div class="ui-card">${section("Payments", rows(payments, "Payments"), { id: "payments" })}</div>` : ""),
    }),
    status,
    { layout: "console" },
  );
}

// ---- reading the grant form ----------------------------------------------------------

/** The grant form, read into the vault's limits, or a message for the page. */
export function readGrantForm(f: Record<string, string>, now: number): { cardId: string; orgId: string; agentId: string; limits: GrantLimits } | string {
  const [orgId, agentId] = (f.agent ?? "").split("/");
  if (!orgId || !agentId || !f.card) return "Choose an agent";
  const currency = f.currency ?? "";
  if (!(CURRENCIES as readonly string[]).includes(currency)) return "Choose a currency";
  let perPayment: number;
  let periodLimit: number;
  try {
    perPayment = toMinorUnits(f.perPayment ?? "", currency);
    periodLimit = toMinorUnits(f.periodLimit ?? "", currency);
  } catch {
    return `Enter amounts like 50.00`;
  }
  if (perPayment <= 0 || periodLimit <= 0) return "Enter amounts above zero";
  if (perPayment > periodLimit) return "A payment can't be more than the period allows";
  const period = f.period as GrantPeriod;
  if (!(GRANT_PERIODS as readonly string[]).includes(period)) return "Choose a period";
  const merchants = [...new Set((f.merchants ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean))];
  if (merchants.length > 20) return "At most 20 sites";
  if (merchants.some((m) => !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(m))) return "Enter sites like shop.example.com";
  // The end of the chosen day, UTC.
  const ends = Date.parse(`${f.ends ?? ""}T23:59:59Z`);
  if (!Number.isFinite(ends) || ends <= now) return "Pick an end date in the future";
  if (ends > now + (MAX_GRANT_DAYS + 1) * DAY_MS) return `A card can be shared for at most ${MAX_GRANT_DAYS} days`;
  return { cardId: f.card, orgId, agentId, limits: { currency, perPayment, periodLimit, period, merchants, categories: [], expiresAt: new Date(Math.min(ends, now + MAX_GRANT_DAYS * DAY_MS)).toISOString() } };
}

// ---- routes ----------------------------------------------------------------------

interface SignedIn {
  id: string;
}

interface OrgViewer {
  db: Db;
  user: SignedIn;
  org: { id: string; slug: string; name: string; metadata?: unknown };
  role: string;
}

export interface CardRoutesDeps {
  vault: CardsVaultService;
  db(): Promise<Db>;
  verifiedUser(c: Context, here: string): Promise<SignedIn | Response>;
  orgViewer(c: Context, then: string): Promise<OrgViewer | Response>;
  sameOrigin(c: Context): boolean;
  form(c: Context): Promise<Record<string, string>>;
  seeOther(url: string): Response;
  now?: () => number;
}

const NOT_MANAGER = "Only owners and admins can do that";

/** The workspaces a person is in, and the live agents in each: who their own cards may be granted to. */
async function personScope(db: Db, userId: string) {
  const orgs = [];
  for (const o of await listUserOrgs(db, userId)) {
    const claim = await findOrgClaim(db, o.id, userId);
    if (claim && MemberRole.safeParse(claim.role).success) orgs.push(o);
  }
  const agents: GrantableAgent[] = [];
  const names = new Map<string, string>();
  for (const o of orgs) {
    for (const a of await listOrgAgents(db, o.id)) {
      names.set(a.agentId, a.name);
      if (!a.revoked) agents.push({ orgId: o.id, orgName: o.name, agentId: a.agentId, name: a.name });
    }
  }
  return { orgs, agents, names, orgNames: new Map(orgs.map((o) => [o.id, o.name])) };
}

/** Only an https page of the provider's: a redirect never goes anywhere else. */
function providerPage(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

export function registerCardRoutes(app: Hono, deps: CardRoutesDeps): void {
  const now = deps.now ?? Date.now;

  /** The owner's cards, or an empty page that says the vault could not be read. */
  async function viewOf(owner: CardOwner): Promise<{ view: VaultView; error?: string }> {
    try {
      return { view: await deps.vault.view(owner) };
    } catch (err) {
      log.error("reading the card vault failed", errorFields(err));
      return { view: { cards: [], grants: [], payments: [], categoryLocks: false }, error: "Cards are unavailable right now. Try again." };
    }
  }

  // ---- a person's own cards ----------------------------------------------------

  async function renderPersonal(c: Context, user: SignedIn, msg: { error?: string; notice?: string } = {}, status = 200) {
    const db = await deps.db();
    const scope = await personScope(db, user.id);
    const read = await viewOf({ kind: "person", userId: user.id });
    return cardsPage({ title: "Cards", base: "/cards", back: { href: "/", label: "Your account" }, view: read.view, agents: scope.agents, names: scope.names, orgNames: scope.orgNames, now: now(), ...msg, ...(read.error ? { error: read.error } : {}) }, read.error ? 503 : status);
  }

  app.get("/cards", async (c) => {
    const user = await deps.verifiedUser(c, "/cards");
    if (user instanceof Response) return user;
    return renderPersonal(c, user);
  });

  /** A post on the person's own cards: same origin, signed in, then `act`. A string is the page's error. */
  function personalPost(path: string, act: (user: SignedIn, f: Record<string, string>, owner: CardOwner) => Promise<Response | string | undefined>) {
    app.post(`/cards/${path}`, async (c) => {
      if (!deps.sameOrigin(c)) return c.text("forbidden", 403);
      const user = await deps.verifiedUser(c, "/cards");
      if (user instanceof Response) return user;
      const result = await act(user, await deps.form(c), { kind: "person", userId: user.id });
      if (result instanceof Response) return result;
      if (typeof result === "string") return renderPersonal(c, user, { error: result }, 400);
      return deps.seeOther("/cards");
    });
  }

  personalPost("add", async (user, _f, owner) => {
    const db = await deps.db();
    // The card's events go to the person's own workspace.
    const home = (await listUserOrgs(db, user.id))[0];
    if (!home) return "Create a workspace first";
    const r = await deps.vault.startEnrollment(owner, home.id, user.id);
    if (!r.ok) return r.message;
    const url = providerPage(r.value.url);
    return url ? deps.seeOther(url) : "Cards are unavailable right now. Try again.";
  });

  personalPost("grant", async (user, f, owner) => {
    const input = readGrantForm(f, now());
    if (typeof input === "string") return input;
    // Only an agent in a workspace the person is in, as Accounts sees it now.
    const scope = await personScope(await deps.db(), user.id);
    if (!scope.agents.some((a) => a.orgId === input.orgId && a.agentId === input.agentId)) return "Choose an agent";
    const r = await deps.vault.grant(owner, input, user.id);
    return r.ok ? undefined : r.message;
  });

  personalPost("revoke", async (user, f, owner) => {
    const r = await deps.vault.revokeGrant(owner, f.grant ?? "", user.id);
    return r.ok ? undefined : r.message;
  });

  personalPost("remove", async (user, f, owner) => {
    const db = await deps.db();
    const home = (await listUserOrgs(db, user.id))[0];
    const r = await deps.vault.removeCard(owner, f.card ?? "", home?.id ?? "", user.id);
    return r.ok ? undefined : r.message;
  });

  // ---- a workspace's cards: owners and admins -----------------------------------------

  async function renderOrgCards(v: OrgViewer, msg: { error?: string; notice?: string } = {}, status = 200) {
    const all = await listOrgAgents(v.db, v.org.id);
    const agents = all.filter((a) => !a.revoked).map((a) => ({ orgId: v.org.id, orgName: v.org.name, agentId: a.agentId, name: a.name }));
    const read = await viewOf({ kind: "org", orgId: v.org.id });
    const base = `/orgs/${encodeURIComponent(v.org.slug)}`;
    return cardsPage(
      { title: `${v.org.name} cards`, base: `${base}/cards`, back: { href: base, label: v.org.name }, view: read.view, agents, names: new Map(all.map((a) => [a.agentId, a.name])), now: now(), ...msg, ...(read.error ? { error: read.error } : {}) },
      read.error ? 503 : status,
    );
  }

  /** The workspace's own cards. A personal workspace has none: its owner's cards are their own. */
  async function managerOf(c: Context): Promise<OrgViewer | Response> {
    const v = await deps.orgViewer(c, "/cards");
    if (v instanceof Response) return v;
    if (isPersonal(v.org.metadata)) return deps.seeOther("/cards");
    if (!isManager(v.role as MemberRole)) return forbiddenPage(NOT_MANAGER);
    return v;
  }

  app.get("/orgs/:org/cards", async (c) => {
    const v = await managerOf(c);
    return v instanceof Response ? v : renderOrgCards(v);
  });

  function orgPost(path: string, act: (v: OrgViewer, f: Record<string, string>, owner: CardOwner) => Promise<Response | string | undefined>) {
    app.post(`/orgs/:org/cards/${path}`, async (c) => {
      if (!deps.sameOrigin(c)) return c.text("forbidden", 403);
      const v = await managerOf(c);
      if (v instanceof Response) return v;
      const result = await act(v, await deps.form(c), { kind: "org", orgId: v.org.id });
      if (result instanceof Response) return result;
      if (typeof result === "string") return renderOrgCards(v, { error: result }, 400);
      return deps.seeOther(`/orgs/${encodeURIComponent(v.org.slug)}/cards`);
    });
  }

  orgPost("add", async (v, _f, owner) => {
    const r = await deps.vault.startEnrollment(owner, v.org.id, v.user.id);
    if (!r.ok) return r.message;
    const url = providerPage(r.value.url);
    return url ? deps.seeOther(url) : "Cards are unavailable right now. Try again.";
  });

  orgPost("grant", async (v, f, owner) => {
    const input = readGrantForm(f, now());
    if (typeof input === "string") return input;
    // A workspace's card pays for that workspace's live agents only.
    const live = (await listOrgAgents(v.db, v.org.id)).some((a) => a.agentId === input.agentId && !a.revoked);
    if (input.orgId !== v.org.id || !live) return "Choose an agent";
    const r = await deps.vault.grant(owner, input, v.user.id);
    return r.ok ? undefined : r.message;
  });

  orgPost("revoke", async (v, f, owner) => {
    const r = await deps.vault.revokeGrant(owner, f.grant ?? "", v.user.id);
    return r.ok ? undefined : r.message;
  });

  orgPost("remove", async (v, f, owner) => {
    const r = await deps.vault.removeCard(owner, f.card ?? "", v.org.id, v.user.id);
    return r.ok ? undefined : r.message;
  });
}

// ---- lifecycle events ----------------------------------------------------------------

/**
 * Accounts' events, also handed to the card vault (ADR 0036): a member who
 * leaves, an agent revoked, the vault or Govern removed, a workspace deleted,
 * an account erased, each ends the grants it should at once, without waiting
 * on the bus or a subscription. The bus goes first; a batch counts as sent only
 * when the vault took it too, so a vault that is down gets it again (it
 * deduplicates by event id, as the bus does). With no bus, the vault alone.
 */
export function withCardVault(bus: BusPublisher | undefined, vault: Pick<CardsVaultService, "accountsEvent"> | undefined): BusPublisher | undefined {
  return handOver(bus, vault, CARDS_CONSUMED_EVENTS, "the card vault");
}

/**
 * After the bus, hand `consumed` events to a platform service bound to
 * Accounts (the card vault, Drive). A batch counts as sent only when the
 * service took it too; it deduplicates by event id.
 */
export function handOver(bus: BusPublisher | undefined, target: { accountsEvent(e: unknown): Promise<unknown> } | undefined, consumed: readonly string[], name: string): BusPublisher | undefined {
  if (!target) return bus;
  const types = new Set<string>(consumed);
  return {
    async publish(org, events: EventEnvelope[]) {
      if (bus) await bus.publish(org, events);
      for (const e of events) {
        if (!types.has(e.type)) continue;
        try {
          await target.accountsEvent(e);
        } catch (err) {
          log.error(`${name} did not take a lifecycle event`, { type: e.type, orgId: org.id, ...errorFields(err) });
          throw err;
        }
      }
    },
  };
}
