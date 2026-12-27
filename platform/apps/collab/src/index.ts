// The collab service (ADR 0064): one Durable Object per room over D1, served two ways. Publicly at
// collab.admetos.org for person and agent tokens (the REST routes in @admetos/collab's `http.ts`), and over
// RPC to bound Workers that verified the caller themselves: the dashboard's Worker passes the signed-in
// person as a principal, the way it calls Drive (ADR 0053). Nothing here names a vendor but the realtime
// key, which is optional: without it rooms work by request and clients refetch.
import { WorkerEntrypoint } from "cloudflare:workers";
import { driveFileRooms, type Principal } from "@admetos/collab";
import { durableObjectLimiter } from "@admetos/sdk/ratelimit";
import { collabProduct } from "./mcp.js";
export { RateLimitCounter } from "@admetos/sdk/ratelimit";
import { type CollabEnv, collabServerFor, collabWorker, forwardToRoom } from "@admetos/collab/cloudflare";
import { principalVerifier } from "./verify.js";

export { CollabRoom } from "@admetos/collab/cloudflare";

export interface Env extends CollabEnv {
  ISSUER: string;
  PUBLIC_URL: string;
  RATE_LIMITER: DurableObjectNamespace;
}

let verifier: { issuer: string; v: ReturnType<typeof principalVerifier> } | undefined;
function verify(req: Request, env: Env) {
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: principalVerifier({ issuer: env.ISSUER }) };
  return verifier.v(req);
}

/** What a bound Worker gets back: the status and the JSON body, never a raw upstream response. */
export interface CollabReply {
  status: number;
  body: unknown;
}

/**
 * RPC for bound Workers. `request` runs one REST route (`/v1/...`) as `principal`. The caller vouches for the
 * principal; only Workers with a service binding to this one can call it.
 */
export class CollabService extends WorkerEntrypoint<Env> {
  async request(principal: Principal, method: string, path: string, body?: unknown): Promise<CollabReply> {
    if (!path.startsWith("/v1/")) return { status: 404, body: { error: { code: "not_found", message: "no such route" } } };
    const req = new Request(`https://collab.internal${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await forwardToRoom(this.env, principal, req);
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  /**
   * A product's own notification for one person (`$approval.requested`, ...). The caller vouches for the
   * recipient. With `id` it is idempotent: the same id notifies once. Nothing of it reaches a room.
   */
  async notify(orgId: string, input: { recipientId: string; kind: string; id: string; data?: Record<string, string>; by?: string }): Promise<{ id: string }> {
    const n = await collabServerFor(this.env).triggerNotification({ orgId, ...input });
    return { id: n.id };
  }

  /** That notification no longer asks anything: marked read, with how it ended. Idempotent. */
  async settle(orgId: string, id: string, state: string): Promise<boolean> {
    return collabServerFor(this.env).settleNotification({ orgId, id, state });
  }
}

const rest = collabWorker({ verify: (req, env) => verify(req, env as Env) });
const servers = new WeakMap<Env, ReturnType<typeof collabProduct>>();
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname !== "/mcp" && pathname !== "/.well-known/admetos-app.json") return rest.fetch(req, env);
    if (!env.PUBLIC_URL || !env.ISSUER || !env.RATE_LIMITER || !env.COLLAB_DB) return new Response(null, { status: 503 });
    let product = servers.get(env);
    if (!product) {
      product = collabProduct({
        issuer: env.ISSUER, base: env.PUBLIC_URL, db: env.COLLAB_DB, limiter: durableObjectLimiter(env.RATE_LIMITER),
        files: env.DRIVE ? driveFileRooms(env.DRIVE) : undefined,
      });
      servers.set(env, product);
    }
    if (pathname === "/.well-known/admetos-app.json") {
      return req.method === "GET" ? Response.json(product.manifest) : new Response(null, { status: 405, headers: { allow: "GET" } });
    }
    return product.fetch(req);
  },
};
