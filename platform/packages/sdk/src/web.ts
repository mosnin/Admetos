import { decodeProtectedHeader } from "jose";
import * as z from "zod";
import {
  ADMETOS_ISSUER, AppManifest, GrantRevision, MemberRole, MembershipVersion, PolicyPrincipal,
} from "@admetos/contracts";
import type { AccessRequest } from "./app.js";
import { freezeJson } from "./json.js";
import type { SignInOptions, SignInStart } from "./signin.js";
import { authorization, webExpiry } from "./signin-flow.js";
import type { AtomicStore, StoreReader, Transaction } from "./storage.js";
import { AdmetosError, boundedInteger, deadline, serviceBase } from "./transport.js";
import { endKey, headers, identifier, logoutNotice, pendingHome, webBinding, webSessionHome } from "./web-binding.js";

export { webSessionHome, type WebSessionAddress } from "./web-binding.js";

const LIFETIME = 900_000;
const SKEW = 30_000;
const Person = PolicyPrincipal.extend({
  kind: z.literal("person"), role: MemberRole, scopes: z.tuple([z.literal("openid")]), delegation: z.tuple([]),
  id: z.string().refine(identifier), keyId: z.string().refine(identifier),
  issuedAt: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
  membershipVersion: MembershipVersion.optional(),
}).strict();
const Session = z.strictObject({
  webVersion: z.literal(1), sessionId: z.string().refine(identifier), principal: Person,
  expiresAtMs: z.number().int().positive(), grant: GrantRevision,
});
type Session = z.infer<typeof Session>;

export interface WebSessionOptions extends Omit<SignInOptions, "store" | "scopes"> {
  /** Host-controlled, same-origin destination after establishing or ending a session. */
  returnTo: string;
  /** One serializable store, or its authoritative local partition by private web home. */
  store: AtomicStore | ((home: string) => AtomicStore);
  /** Current installation, membership, signing key and product permission. A missing grant closes access. */
  current(tx: StoreReader, request: AccessRequest): GrantRevision | null;
  /** Shorten the non-renewable lifetime. 1,000–900,000 ms, capped by both tokens. */
  maxAgeMs?: number;
}

export interface WebViewer {
  readonly principal: Extract<AccessRequest["principal"], { kind: "person" }>;
  readonly expiresAtMs: number;
  /** Render only in the same-origin, private form. Excluded from JSON. */
  csrf(): string;
}

function active(signal: AbortSignal) {
  if (signal.aborted) throw new AdmetosError("aborted");
}

function synchronous<T>(result: T): T {
  if (result && typeof (result as { then?: unknown }).then === "function") {
    void Promise.resolve(result).catch(() => {});
    throw new TypeError("Web session callbacks must be synchronous");
  }
  return result;
}

/**
 * One confidential product on one trusted HTTPS origin. Uses only openid.
 * Bind begin, finish, read, change, end and backchannel to distinct host routes.
 * Use read for display. Perform local writes through change with product authorization.
 */
export function webSessions(options: WebSessionOptions) {
  const { current, store, redirectUri, returnTo, clientId } = options;
  const { id: appId, auth } = AppManifest.parse(options.manifest);
  const issuer = serviceBase(options.issuer ?? ADMETOS_ISSUER);
  const timeout = boundedInteger(options.timeoutMs ?? 10_000, 120_000);
  const lifetime = boundedInteger(options.maxAgeMs ?? LIFETIME, LIFETIME);
  const noticeUri = auth.backchannelLogoutUri;
  const origin = new URL(redirectUri).origin;
  if (!identifier(clientId) || !noticeUri || !current || !store || lifetime < 1_000 ||
      new Set([redirectUri, returnTo, noticeUri]).size !== 3 || [noticeUri, returnTo].some(uri => {
        serviceBase(uri);
        return new URL(uri).origin !== origin || new URL(uri).href !== uri;
      })) throw new TypeError("Expected a web client with distinct registered routes on one HTTPS origin");
  const owner = typeof store === "function" ? store : () => store;
  const app = { appId, issuer, clientId };
  const browser = webBinding(appId, issuer, clientId, redirectUri, returnTo);
  const flow = authorization({ ...options, issuer, scopes: ["openid"] }, state => owner(pendingHome(appId, state)), true);
  const queue = webExpiry(appId, issuer, clientId);

  function grant(tx: StoreReader, principal: Session["principal"], signal: AbortSignal) {
    active(signal);
    const result = synchronous(current(tx, Object.freeze({ appId, principal, signal })));
    active(signal);
    return GrantRevision.safeParse(result).data;
  }

  async function begin(request: Request, start?: SignInStart) {
    browser.check(request, "POST");
    return flow.begin(start);
  }

  /** Consume the callback once. A browser replacing an older session can touch two distinct owners. */
  async function finish(request: Request) {
    return deadline(timeout, request.signal, async signal => {
      const { access, identity, credentials } = await flow.finish(request, { signal });
      const { org, sub: subject, sid: sessionId } = access;
      if (!identifier(sessionId) || !identifier(subject) || org.id.length > 128) throw new AdmetosError("unauthenticated");
      const parsed = Person.safeParse({
        kind: "person", id: subject, role: org.role, org: { id: org.id, slug: org.slug }, teams: org.teams,
        scopes: ["openid"], delegation: [], issuedAt: access.iat, expiresAt: access.exp,
        keyId: decodeProtectedHeader(credentials().accessToken).kid, membershipVersion: org.membershipVersion,
      });
      if (!parsed.success) throw new AdmetosError("unauthenticated");
      const principal = freezeJson(parsed.data);
      const address = { ...app, subject, sessionId };
      const home = webSessionHome(address);
      const [previous, next] = await Promise.all([browser.lookup(request), browser.create(home)]);
      active(signal);
      const target = owner(home);
      const prior = previous && previous.home !== home ? owner(previous.home) : target;
      if (previous && prior !== target) prior.transaction(tx => tx.delete(previous.key));
      return target.transaction(tx => {
        if (tx.get(endKey(address)) !== undefined || tx.get(next.key) !== undefined) throw new AdmetosError("unauthenticated");
        const allowed = grant(tx, principal, signal);
        if (!allowed) throw new AdmetosError("forbidden");
        const now = Date.now();
        const expiresAtMs = Math.min(now + lifetime, access.iat * 1000 + LIFETIME, access.exp * 1000, identity.exp * 1000);
        const age = Math.floor((expiresAtMs - now) / 1000);
        if (age < 1) throw new AdmetosError("unauthenticated");
        const row: Session = { webVersion: 1, sessionId, principal, expiresAtMs, grant: allowed };
        if (previous && prior === target) tx.delete(previous.key);
        tx.put(next.key, JSON.stringify(row), { queue, at: expiresAtMs });
        active(signal);
        return browser.redirect(flow.clearCookie, next.value, age);
      });
    });
  }

  type Reference = NonNullable<Awaited<ReturnType<typeof browser.lookup>>>;
  function inspect(tx: StoreReader, ref: Reference, signal: AbortSignal): WebViewer | null {
    active(signal);
    const raw = tx.get(ref.key);
    if (raw === undefined) return null;
    let row: Session;
    try { row = freezeJson(Session.parse(JSON.parse(raw))); }
    catch { throw new AdmetosError("unavailable"); }
    const { principal, expiresAtMs, sessionId } = row;
    const address = { ...app, subject: principal.id, sessionId };
    if (expiresAtMs <= Date.now() || expiresAtMs > Math.min(principal.expiresAt * 1000, principal.issuedAt * 1000 + LIFETIME) ||
        webSessionHome(address) !== ref.home || tx.get(endKey(address)) !== undefined) return null;
    const live = grant(tx, principal, signal);
    if (!live || live.revision !== row.grant.revision || live.installationId !== row.grant.installationId ||
        expiresAtMs <= Date.now()) return null;
    return Object.freeze({ principal, expiresAtMs, csrf: () => ref.csrf });
  }

  /** Observe local product data and the viewer in the same authorized snapshot. */
  async function read(request: Request): Promise<WebViewer | null>;
  async function read<T>(request: Request, present: (tx: StoreReader, viewer: WebViewer) => T): Promise<T | null>;
  async function read<T>(request: Request, present?: (tx: StoreReader, viewer: WebViewer) => T) {
    browser.check(request, "GET");
    const ref = await browser.lookup(request);
    return ref && owner(ref.home).transaction(tx => {
      const viewer = inspect(tx, ref, request.signal);
      if (!viewer || !present) return viewer;
      const view = Object.freeze({ get: tx.get.bind(tx), due: tx.due.bind(tx) });
      const result = synchronous(present(view, viewer));
      active(request.signal);
      return viewer.expiresAtMs > Date.now() ? result : null;
    });
  }

  /** One synchronous transaction. The host must also authorize the specific operation and record. */
  async function change<T>(request: Request, csrf: string, work: (tx: Transaction, viewer: WebViewer) => T): Promise<T> {
    const ref = await browser.form(request, csrf);
    if (!ref) throw new AdmetosError("unauthenticated");
    return owner(ref.home).transaction(tx => {
      const viewer = inspect(tx, ref, request.signal);
      if (!viewer) throw new AdmetosError("unauthenticated");
      const result = synchronous(work(tx, viewer));
      if (!inspect(tx, ref, request.signal)) throw new AdmetosError("forbidden");
      return result;
    });
  }

  /** Local sign-out. It does not end another browser or the Accounts session. */
  async function end(request: Request, csrf: string) {
    const ref = await browser.form(request, csrf);
    active(request.signal);
    if (ref) owner(ref.home).transaction(tx => tx.delete(ref.key));
    return browser.redirect(flow.clearCookie);
  }

  /** An Accounts end can arrive before the callback. Hold its one exact marker through the last possible expiry. */
  async function backchannel(request: Request): Promise<Response> {
    const reply = (status: number) => new Response(null, { status, headers });
    if (request.url !== noticeUri) return reply(404);
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...headers, allow: "POST" } });
    try {
      return await deadline(timeout, request.signal, async signal => {
        const notice = await logoutNotice(request, signal, clientId, flow.verifyLogoutToken).catch(() => null);
        if (!notice) return reply(400);
        active(signal);
        const address = { ...app, ...notice };
        const marker = endKey(address);
        owner(webSessionHome(address)).transaction(tx => {
          if (tx.get(marker) === undefined) tx.put(marker, "1", { queue, at: Date.now() + LIFETIME + SKEW });
        });
        return reply(200);
      });
    } catch { return reply(503); }
  }

  return {
    begin, finish, read, change, end, backchannel, forget: flow.forget, nextExpiry: flow.nextExpiry,
    clearExpired: (local: AtomicStore, limit = 100) => local.transaction(tx => flow.clearExpired(tx, limit)),
  };
}
