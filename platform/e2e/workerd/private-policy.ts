// Disposable test fixture only. This Worker has no routes, production
// credentials, network access or durable approval ledger. Never deploy it.
import { WorkerEntrypoint } from "cloudflare:workers";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { createMcpPolicyHandler, type McpPolicyAuthority } from "@admetos/sdk/mcp-policy";

interface Env {
  BASE: "https://govern.sh" | "https://policy.admetos.invalid";
  ISSUER: string;
  CLIENT: string;
  KEYS: string;
  // Only in the full assertions suite. The local driver records decisions,
  // issues votes and simulates outages. Load runs have no driver port.
  CONTROLS?: Fetcher;
}

function controlled(port: Fetcher): McpPolicyAuthority {
  // The observer gets only validated operation parameters. It cannot see
  // the HTTP headers or the credential handled by the service boundary.
  async function call<T>(body: unknown, signal: AbortSignal): Promise<T> {
    const result = await port.fetch("https://fixture.invalid/control", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      redirect: "manual", signal,
    });
    if (result.status !== 200) throw Error("Local fixture unavailable");
    return result.json<T>();
  }
  return {
    policy: { decide: (request, signal) => call({ type: "decide", request }, signal) },
    approvals: {
      open: (request, signal) => call({ type: "open", request }, signal),
      state: (org, handle, signal) => call({ type: "state", org, handle }, signal),
      report: async (org, handle, request, signal) => { await call({ type: "report", org, handle, request }, signal); },
    },
  };
}

function local(): McpPolicyAuthority {
  const floor = memoryPolicy();
  const unavailable = async (): Promise<never> => { throw Error("Read load fixture"); };
  return {
    policy: {
      async decide(question, signal) {
        try { return await floor.decide(question, signal); }
        finally { floor.requests.length = 0; }
      },
    },
    approvals: { open: unavailable, state: unavailable, report: unavailable },
  };
}

const handlers = new WeakMap<Env, ReturnType<typeof createMcpPolicyHandler>>();
export class McpPolicy extends WorkerEntrypoint<Env> {
  fetch(req: Request) {
    let handle = handlers.get(this.env);
    if (!handle) {
      handle = createMcpPolicyHandler({
        base: this.env.BASE, issuer: this.env.ISSUER, clientId: this.env.CLIENT,
        jwks: createLocalJWKSet(JSON.parse(this.env.KEYS) as JSONWebKeySet),
        ...(this.env.CONTROLS ? controlled(this.env.CONTROLS) : local()),
      });
      handlers.set(this.env, handle);
    }
    return handle(req);
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
