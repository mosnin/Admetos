import type { Context, Hono } from "hono";
import {
  AGENT_TOKEN_HEADER, APP_ROLE, canonicalJson, WebhookBinding, WebhookId, WebhookRequest, WEBHOOK_LIMITS,
  type InstallationGrant, type InstallationLifetime,
} from "@admetos/contracts";
import { readUtf8 } from "@admetos/sdk/http";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import type { BusClaims, Deps } from "./app.js";
import type { ConsumerRouteDeps } from "./consumers.js";
import { grantCovers, installationRef } from "./installations.js";
import { disarmQuietly } from "./quiet.js";
import { issueSecret } from "./secrets.js";
import { activateWebhook, inspectWebhook, prepareWebhook, retireWebhook } from "./webhook-store.js";

type Dependencies = Pick<ConsumerRouteDeps, "clock" | "requires" | "managing" | "installed"> &
  Pick<Deps, "db" | "secretKey" | "quietTimers">;
type Env = { Variables: { claims: BusClaims } };
const unavailable = (c: Context<Env>) => c.json({ error: "webhook registration unavailable" }, 503);
const absent = (c: Context<Env>) => c.json({ error: "webhook not found" }, 404);
const denied = (c: Context<Env>) => c.json({ error: "webhook not granted" }, 403);

async function body(c: Context<Env>): Promise<unknown> {
  if (!/^application\/json\s*(?:;|$)/i.test(c.req.header("content-type") ?? "")) return;
  try { return JSON.parse(await readUtf8(c.req.raw, 16 * 1024)); }
  catch { return; }
}

/** Client credentials for a particular installation, with no attached actor. */
export function machineLifetime(c: Context<Env>): InstallationLifetime | undefined {
  const claims = c.get("claims");
  if (claims.org.role !== APP_ROLE || claims.sub !== claims.client_id || claims.act || claims.sid ||
      c.req.header(AGENT_TOKEN_HEADER) !== undefined) return;
  return claims.org.installation;
}

function permits(grant: InstallationGrant, lifetime: InstallationLifetime, filter: string) {
  return grant.scopes.includes("events:subscribe") && grantCovers(grant, filter) &&
    installationRef(grant.installation) === installationRef(lifetime);
}

/** An opt-in, machine-only path. The original subscriptions API remains
 * available for callers that explicitly choose immediate registration. */
export function webhookRoutes(app: Hono<Env>, deps: Dependencies) {
  const { db, clock, requires, managing, installed } = deps;

  app.use("/v1/webhooks/*", requires("events:subscribe"), managing, async (c, next) => {
    c.header("cache-control", "no-store");
    if (!machineLifetime(c)) return denied(c);
    await next();
  });

  app.post("/v1/webhooks/prepare", async c => {
    const { org, app: appId } = c.get("claims");
    const input = WebhookRequest.safeParse(await body(c));
    if (!input.success) return c.json({ error: "invalid webhook request" }, 400);
    const config = input.data;
    if (config.orgId !== org.id || config.appId !== appId) return denied(c);
    if (!checkWebhookEndpoint(config.endpoint).ok) return c.json({ error: "invalid webhook endpoint" }, 400);
    if (config.quiet && !deps.quietTimers) return unavailable(c);
    const grant = await installed(c);
    if (grant instanceof Response) return grant;
    const installation = org.installation!;
    if (!permits(grant, installation, config.filter)) return denied(c);
    let key;
    try { key = await issueSecret(await deps.secretKey(), org.id); }
    catch { return unavailable(c); }
    const binding: WebhookBinding = { ...config, id: key.id, installation, createdAt: clock() };
    if (!await prepareWebhook(db, binding, key.sealed)) {
      return c.json({ error: "webhook preparation unavailable for this workspace" }, 409);
    }
    return c.json({ binding, state: "prepared", expiresAt: binding.createdAt + WEBHOOK_LIMITS.preparationMs, secret: key.secret }, 201);
  });

  app.get("/v1/webhooks/:id", async c => {
    const { org, app: appId } = c.get("claims");
    const id = WebhookId.safeParse(c.req.param("id"));
    if (!id.success) return absent(c);
    const result = await inspectWebhook(db, org.id, appId, id.data, clock());
    if (!result || installationRef(result.binding.installation) !== installationRef(org.installation)) return absent(c);
    return c.json(result);
  });

  app.post("/v1/webhooks/:id/:action", async c => {
    const { org, app: appId } = c.get("claims");
    const { id, action } = c.req.param();
    if (action !== "activate" && action !== "retire") return absent(c);
    const parsed = WebhookBinding.safeParse(await body(c));
    if (!parsed.success || parsed.data.id !== id) return c.json({ error: "invalid webhook binding" }, 400);
    const binding = parsed.data;
    if (binding.orgId !== org.id || binding.appId !== appId ||
        installationRef(binding.installation) !== installationRef(org.installation)) return denied(c);
    const prior = await inspectWebhook(db, org.id, appId, id, clock());
    if (!prior) return absent(c);
    if (canonicalJson(prior.binding) !== canonicalJson(binding)) return c.json({ error: "webhook binding changed" }, 412);

    // The same app can still clean up a revoked grant while its credential
    // remains valid. Neither cleanup nor inspection can disclose a key.
    if (action === "retire") {
      if (!await retireWebhook(db, binding, clock())) return absent(c);
      await disarmQuietly(deps.quietTimers, org.id, id);
      return c.json({ retired: binding });
    }

    // For a new activation, check the key service before the last grant
    // read. Only delivery opens the sealed key.
    if (prior.state === "prepared") {
      try { await deps.secretKey(); }
      catch { return unavailable(c); }
    }
    const grant = await installed(c);
    if (grant instanceof Response) return grant;
    if (!permits(grant, binding.installation, binding.filter)) return denied(c);
    if (!checkWebhookEndpoint(binding.endpoint).ok) return c.json({ error: "invalid webhook endpoint" }, 400);
    if (prior.state === "disabled") return c.json({ error: "webhook is disabled" }, 409);
    // Restating an activation does not enable a disabled endpoint, unpause
    // a backlog or restart a live quiet timer.
    if (prior.state !== "prepared") return c.json(prior);
    if (binding.quiet) {
      if (!deps.quietTimers) return unavailable(c);
      const at = clock();
      // A slow directory or key lookup may have overlapped another activation.
      // Sample time before the new read, so a late repeat cannot start a new window.
      const fresh = await inspectWebhook(db, org.id, appId, id, at);
      if (!fresh) return absent(c);
      if (fresh.state === "disabled") return c.json({ error: "webhook is disabled" }, 409);
      if (fresh.state !== "prepared") return c.json(fresh);
      await deps.quietTimers.arm({ orgid: org.id, subscriptionId: id, at, afterSeconds: binding.quiet.after_seconds });
      // If the timer could already have fired while pending, keep the
      // preparation inactive. A later explicit retry can arm a fresh window.
      const current = await installed(c);
      if (current instanceof Response) return current;
      if (!permits(current, binding.installation, binding.filter)) return denied(c);
      const returned = clock();
      if (returned >= prior.expiresAt) return absent(c);
      if (returned - at >= 1000 * binding.quiet.after_seconds) return unavailable(c);
    }
    const result = await activateWebhook(db, binding, clock());
    if (!result) return absent(c);
    if (result.state === "prepared") return c.json({ error: "webhook activation unavailable for this workspace" }, 409);
    if (result.state === "disabled") return c.json({ error: "webhook is disabled" }, 409);
    return c.json(result);
  });
}
