// The collab service (ADR 0064): one Durable Object per room over D1, served two ways. Publicly at
// collab.admetos.org for person and agent tokens (the REST routes in @admetos/collab's `http.ts`), and over
// RPC to bound Workers that verified the caller themselves: the dashboard's Worker passes the signed-in
// person as a principal, the way it calls Drive (ADR 0053). Nothing here names a vendor but the realtime
// key, which is optional: without it rooms work by request and clients refetch.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Principal } from "@admetos/collab";
import { type CollabEnv, collabWorker, forwardToRoom } from "@admetos/collab/cloudflare";
import { principalVerifier } from "./verify.js";

export { CollabRoom } from "@admetos/collab/cloudflare";

export interface Env extends CollabEnv {
  ISSUER: string;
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
}

export default collabWorker({ verify: (req, env) => verify(req, env as Env) });
