// Disposable test fixture only. This Worker has no routes, production
// credentials, network access or durable approval ledger. Never deploy it.
import { WorkerEntrypoint } from "cloudflare:workers";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { POLICY_AUDIENCE, POLICY_SCOPE, PolicyRequest } from "@admetos/contracts";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

interface Env {
  BASE: "https://govern.sh" | "https://policy.admetos.invalid";
  ISSUER: string;
  CLIENT: string;
  KEYS: string;
  // Only in the full assertions suite. The local driver records decisions,
  // issues votes and simulates outages. Load runs have no driver port.
  CONTROLS?: Fetcher;
}

let current: { keys: string; verify: ReturnType<typeof createLocalJWKSet> } | undefined;
const reject = (status: number) => new Response(null, { status });
const floor = memoryPolicy();

export class McpPolicy extends WorkerEntrypoint<Env> {
  async fetch(req: Request) {
    if (!req.url.startsWith(this.env.BASE + "/api/v2/")) return reject(404);
    const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) return reject(401);
    if (current?.keys !== this.env.KEYS) current = {
      keys: this.env.KEYS, verify: createLocalJWKSet(JSON.parse(this.env.KEYS) as JSONWebKeySet),
    };
    const result = await jwtVerify(token, current.verify, {
      issuer: this.env.ISSUER, audience: POLICY_AUDIENCE, requiredClaims: ["exp"],
    }).catch(() => null);
    if (!result || result.payload.scope !== POLICY_SCOPE || result.payload.client_id !== this.env.CLIENT) return reject(403);
    if (this.env.CONTROLS) return this.env.CONTROLS.fetch(req);
    if (req.method !== "POST" || req.url !== this.env.BASE + "/api/v2/enforce") return reject(404);
    const request = PolicyRequest.parse(await req.json());
    const trace = /^00-([0-9a-f]{32})-[0-9a-f]{16}-0[01]$/.exec(req.headers.get("traceparent") ?? "");
    if (!trace || trace[1] !== request.context.traceId) return reject(400);
    const answer = await floor.decide(request, AbortSignal.timeout(1000));
    floor.requests.length = 0;
    return Response.json(answer);
  }
}

export default { fetch: () => reject(404) };
