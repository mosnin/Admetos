import { poggleReader } from "./poggle.js";
import { WorkerEntrypoint } from "cloudflare:workers";
import { D1Dialect } from "kysely-d1";
import { DRIVE_CONSUMED_EVENTS, type CallApprovalReactor, type CardsVaultService, type DriveService, type InstallationGrant, type RemovedInstallationGrant } from "@admetos/contracts";
import type { Hono } from "hono";
import { ablyBrowserFeed } from "@admetos/sdk/realtime";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import type { ActivityOptions } from "./activity.js";
import type { AutonomySource } from "./autonomy.js";
import type { WalletSource } from "./wallet.js";
import { createApp } from "./app.js";
import { applyCallApproval, type NoticeSink } from "./approval-notices.js";
import { createAuth, type Auth } from "./auth.js";
import { handOver, withCardVault } from "./cards.js";
import { googleFromEnv } from "./google.js";
import { turnstile, turnstileFromEnv } from "./turnstile.js";
import { filesPrincipal } from "./files-authority.js";
import type { FilesAuthorityBinding, FilesAuthorityQuery } from "@admetos/contracts";
import { filesIdentity } from "./files-identity.js";
import type { FilesIdentityBinding, FilesIdentityRequest } from "@admetos/contracts";
import { fileInstallation,fileTarget,fileTemplates } from "./files.js";
import { installationGrant, removedInstallationGrant } from "./installations.js";
import { driveRetirements } from "./keys.js";
import { mailerFromEnv } from "./mailer.js";
import { withConnectionsLifecycle } from "./connections.js";
import { withMessagingLifecycle } from "./messaging.js";
import { httpBusPublisher, type BusPublisher } from "./outbox.js";
import { withQueryMeter } from "./queries.js";
import { drainToolReleases, expireToolReviews } from "./tool-release.js";
import { AUDIT_RETENTION_DAYS, AUDIT_RETENTION_MIN_DAYS, OUTBOX_RETENTION_DAYS, days, runRetention } from "./retention.js";

const log = createLogger("accounts");

export interface Env extends TracingEnv {
  /**
   * Service binding to collab's `CollabService` entrypoint (RPC; apps/collab, ADR 0064): Govern's held calls
   * become inbox items for whoever may decide them (approval-notices.ts). Unset: nobody is notified there.
   */
  COLLAB?: NoticeSink;
  DB: D1Database;
  /** Dedicated Poggle build box. The personal owner can add checkpoints to their own snapshot. */
  POGGLE_CONTEXT?: D1Database;
  COMPANY_HOME?: string;
  CLOUD_AGENTS?: string;
  /** Optional read path for the opt-in cloud console only. */
  CLOUD_EVENTS?: Fetcher;
  COMPOSIO_API_KEY?: string;
  ISSUER: string;
  BETTER_AUTH_SECRET: string;
  OPERATOR_USER_IDS?: string;
  PLATFORM_OWNER_IDS?: string;
  /** Postmark server token (secret). With MAIL_FROM, enables email. */
  POSTMARK_TOKEN?: string;
  EMAIL?: SendEmail;
  MAIL_FROM?: string;
  /** The MCP gateway's public origin; defaults to https://mcp.admetos.org. */
  MCP_ORIGIN?: string;
  /** The event bus's origin; with it the console's activity page reads the org's events. */
  EVENTS_URL?: string;
  /** How browsers listen for live activity: "ably", or empty to poll. Match the bus's realtime provider. */
  REALTIME_FEED?: string;
  /** Sign in with Google (secrets, both or neither). Without them there is no Google button. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Turnstile on sign-in (infra/cloudflare): the widget's site key (var) and secret (secret). Both or
   * neither; without them the sign-in pages carry no widget and nothing is verified.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Days the audit log keeps a row (retention.ts). Default 400; never under 365. */
  AUDIT_RETENTION_DAYS?: string;
  /** The connections service's origin (ADR 0035); with it the console has a Connections page and lifecycle events reach the service. */
  CONNECTIONS_URL?: string;
  /** Days a sent platform event stays in the outbox (retention.ts). Default 7. */
  OUTBOX_RETENTION_DAYS?: string;
  /** The messaging service's origin (ADR 0037); with it the console has a Messaging page and lifecycle events reach the service. */
  MESSAGING_URL?: string;
  /**
   * Service binding to the gateway's `AutonomyReports` entrypoint (RPC; apps/mcp),
   * for the console's Autonomy report. Unset: the page says the meters are not connected.
   */
  GATEWAY_METERS?: AutonomySource;
  /**
   * Service binding to the card vault's `CardVault` entrypoint (RPC; apps/cards, ADR 0036):
   * the Cards pages, and Accounts' lifecycle events handed to it directly. Unset: no Cards pages.
   */
  CARDS?: CardsVaultService;
  /** Service binding to billing's `WalletConsole` entrypoint (RPC; apps/billing): the Wallet page. Unset: it says billing is not connected. */
  WALLET?: WalletSource;
  /**
   * Service binding to Drive's `DriveStore` entrypoint (RPC; apps/drive, ADR 0053): Accounts'
   * lifecycle events handed to it as they are published, so a departed member's shares end at once.
   */
  DRIVE?: Pick<DriveService, "accountsEvent" | "usage" | "library">;
}

/** The only place that names the realtime vendor the browser talks to. */
function activityFor(env: Env): ActivityOptions | undefined {
  if (!env.EVENTS_URL) return undefined;
  return { eventsUrl: env.EVENTS_URL, ...(env.REALTIME_FEED === "ably" ? { feed: ablyBrowserFeed() } : {}) };
}

/**
 * Accounts' platform events go to the bus with a token Accounts signs itself (outbox.ts), and the
 * lifecycle ones to the connections and messaging services too (connections.ts, messaging.ts).
 * Without EVENTS_URL they wait.
 */
function busFor(env: Env, auth: Auth): BusPublisher | undefined {
  if (!env.EVENTS_URL) return undefined;
  const bus = httpBusPublisher({
    eventsUrl: env.EVENTS_URL,
    token: async (org) => (await auth.api.platformBusToken({ body: { org } })).token,
    fetch: tracedFetch(fetch),
  });
  const connections = env.CONNECTIONS_URL
    ? withConnectionsLifecycle(bus, {
        url: env.CONNECTIONS_URL,
        token: async (org) => (await auth.api.connectionsLifecycleToken({ body: { org } })).token,
        fetch: tracedFetch(fetch),
      })
    : bus;
  if (!env.MESSAGING_URL) return connections;
  return withMessagingLifecycle(connections, {
    url: env.MESSAGING_URL,
    token: async (org) => (await auth.api.messagingLifecycleToken({ body: { org } })).token,
    fetch: tracedFetch(fetch),
  });
}

/** Better Auth starts asynchronous initialization. Keep it in the request, RPC call or
 * scheduled event that owns that work, including after a static login or health response. */
function appFor(env: Env): Hono {
  return instanceFor(env).app;
}

function instanceFor(env: Env): { app: Hono; auth: Auth; bus: BusPublisher | undefined } {
  const mailer = mailerFromEnv(env);
  const activity = activityFor(env);
  const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }), mailer });
  // Lifecycle events also go straight to the card vault and Drive, so a grant ends without waiting on the bus.
  const bus = handOver(withCardVault(busFor(env, auth), env.CARDS), env.DRIVE, DRIVE_CONSUMED_EVENTS, "Drive");
  const google = googleFromEnv(env);
  const human = turnstileFromEnv(env, env.ISSUER);
  if (!human && (env.TURNSTILE_SITE_KEY?.trim() || env.TURNSTILE_SECRET_KEY?.trim())) log.warn("turnstile is off: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY");
  return {
    auth,
    bus,
    app: createApp(auth, env.ISSUER, {
      cloudEvents:env.CLOUD_EVENTS ? {eventsUrl:"https://events.admetos.org",fetch:(input,init)=>env.CLOUD_EVENTS!.fetch(input,init)} : undefined,
      ...(env.DRIVE ? { dashboardFiles: env.DRIVE } : {}),
      companyHome:env.COMPANY_HOME==="true",cloudAgents:env.CLOUD_AGENTS==="true",composioKey:env.COMPOSIO_API_KEY,
      mailer,
      operators: env,
      ...(env.POGGLE_CONTEXT ? { poggle: poggleReader(env.POGGLE_CONTEXT), library: env.POGGLE_CONTEXT } : {}),
      ...(env.MCP_ORIGIN ? { mcpOrigin: env.MCP_ORIGIN } : {}),
      ...(activity ? { activity: { ...activity, fetch: tracedFetch(fetch) } } : {}),
      ...(env.GATEWAY_METERS ? { autonomy: env.GATEWAY_METERS } : {}),
      ...(env.CARDS ? { cards: env.CARDS } : {}),
      ...(env.WALLET ? { wallet: env.WALLET } : {}),
      ...(bus ? { bus } : {}),
      ...(google ? { google: { ...google, fetch: tracedFetch(fetch) } } : {}),
      ...(human ? { humanCheck: turnstile({ ...human, fetch: tracedFetch(fetch) }) } : {}),
      ...(env.CONNECTIONS_URL ? { connections: { url: env.CONNECTIONS_URL, fetch: tracedFetch(fetch) } } : {}),
      ...(env.MESSAGING_URL ? { messaging: { url: env.MESSAGING_URL, fetch: tracedFetch(fetch) } } : {}),
    }),
  };
}

/**
 * The cron: carry on any signing-key retirement a request left unfinished (keys.ts), send what the
 * outbox still holds, then delete what is past its retention (retention.ts).
 */
async function scheduled(env: Env): Promise<void> {
  const { auth, bus } = instanceFor(env);
  try {
    const retired = await driveRetirements((await auth.$context).adapter, auth.security, { endSessions: auth.endSessions, ...(bus ? { bus } : {}) });
    if (retired.length) log.info("signing key retirements finished", { kids: retired });
  } catch (err) {
    log.error("signing key retirement failed", errorFields(err));
  }
  try {
    await expireToolReviews(auth.security.db);
    const groups = await drainToolReleases(auth.security.db);
    if (groups) log.info("workspace audits delivered", { groups });
  } catch {
    log.error("workspace audit delivery failed", {});
  }
  try {
    const sent = bus ? await auth.security.outbox.drain(bus) : 0;
    const pruned = await runRetention((await auth.$context).adapter, auth.security, {
      auditRetentionDays: days(env.AUDIT_RETENTION_DAYS, AUDIT_RETENTION_DAYS, AUDIT_RETENTION_MIN_DAYS),
      outboxRetentionDays: days(env.OUTBOX_RETENTION_DAYS, OUTBOX_RETENTION_DAYS),
    });
    log.info("cron", { sent, ...pruned });
  } catch (err) {
    log.error("cron failed", errorFields(err));
  }
}

/**
 * The event bus's question, over a service binding (RPC; specs/events.md
 * "Installations"): is this app installed in this org, and what does that
 * grant on the bus. A named entrypoint, so it has no URL and only a Worker
 * bound to it can ask.
 */
export class InstallationDirectory extends WorkerEntrypoint<Env> {
  // Retained for the previous Files Worker while migrating this binding.
  async fileTemplates(orgId:string) {
    return withQueryMeter(async () => fileTemplates((await instanceFor(this.env).auth.$context).adapter,orgId));
  }
  async fileTarget(orgId:string,urn:string) {
    return withQueryMeter(async () => fileTarget((await instanceFor(this.env).auth.$context).adapter,orgId,urn));
  }

  async fileInstallation(orgId:string,app:string,origin:string) {
    return withQueryMeter(async () => fileInstallation((await instanceFor(this.env).auth.$context).adapter,orgId,app,origin));
  }

  async grant(orgId: string, app: string): Promise<InstallationGrant | null> {
    return withQueryMeter(async () => installationGrant((await instanceFor(this.env).auth.$context).adapter, orgId, app));
  }

  /** What a removed installation granted, for the bus's one final delivery of its `installation.removed`. */
  async removedGrant(orgId: string, app: string, installationId: string): Promise<RemovedInstallationGrant | null> {
    return withQueryMeter(async () => removedInstallationGrant((await instanceFor(this.env).auth.$context).adapter, orgId, app, installationId));
  }
}

/**
 * The bus's hand-off of Govern's approval events, over a service binding (RPC): Accounts knows who may decide
 * a held call, and tells them through collab's inbox. Throws when collab cannot be reached, so the bus retries.
 */
export class ApprovalNotices extends WorkerEntrypoint<Env> implements CallApprovalReactor {
  async apply(orgId: string, event: { id: string; type: string; subject?: string; data?: unknown }): Promise<void> {
    const collab = this.env.COLLAB;
    if (!collab) return;
    await withQueryMeter(async () => {
      const n = await applyCallApproval(instanceFor(this.env).auth.security.db, collab, orgId, event);
      log.info("approval notices", { orgId, type: event.type, notices: n });
    });
  }
}

/** Private to the Files store. This entrypoint has no public route, no
 * ticket issuer, and no linked workspace discovery. */
export class FilesAuthority extends WorkerEntrypoint<Env> implements FilesAuthorityBinding {
  async principal(input: FilesAuthorityQuery) {
    return withQueryMeter(async () => filesPrincipal((await instanceFor(this.env).auth.$context).adapter, input));
  }
  async fileTemplates(orgId:string) {
    return withQueryMeter(async () => fileTemplates((await instanceFor(this.env).auth.$context).adapter,orgId));
  }
  async fileTarget(orgId:string,urn:string) {
    return withQueryMeter(async () => fileTarget((await instanceFor(this.env).auth.$context).adapter,orgId,urn));
  }

  async fileInstallation(orgId:string,app:string,origin:string) {
    return withQueryMeter(async () => fileInstallation((await instanceFor(this.env).auth.$context).adapter,orgId,app,origin));
  }
}

/** Web-only RPC. Never expose linked memberships through the public OAuth
 * app directory or the worker shared with installed products. */
export class FilesIdentity extends WorkerEntrypoint<Env> implements FilesIdentityBinding {
  resolve(request: FilesIdentityRequest) {
    return withQueryMeter(() => filesIdentity(instanceFor(this.env).auth.security.db, request));
  }
}

const handle = withTrace("accounts", (request: Request, env: Env, ctx: ExecutionContext) => appFor(env).fetch(request, env, ctx));

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); withTrace sends
  // the spans through ctx.waitUntil after the response.
  // Each invocation counts its D1 queries from zero (queries.ts), work after the response included.
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return withQueryMeter(() => handle(request, env, ctx));
  },
  scheduled(_controller, env, ctx) {
    tracingFromEnv(env);
    ctx.waitUntil(withQueryMeter(() => inTrace("accounts", () => scheduled(env), undefined, { name: "accounts.scheduled" })).finally(flushSpans));
  },
} satisfies ExportedHandler<Env>;
