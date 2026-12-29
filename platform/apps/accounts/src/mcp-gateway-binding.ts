// @ts-ignore: Workers expose this through nodejs_compat, as in queries.ts.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";

// Only the named Worker entrypoint opens this context. A public client
// cannot attest to verification via a forwarded header or an audience.
interface Context {
  getStore(): true | undefined;
  run<T>(flag: true, callback: () => T): T;
}
const gateway: Context = new NodeAsyncLocalStorage();
export const delegatedSubject = () => gateway.getStore() === true;

/** The trusted gateway validates sender proofs, including replay, at the
 * actual public URL. Accounts sees a delegated subject over the binding.
 * The exchange endpoint additionally authenticates the gateway client. */
export function gatewayRequest(
  req: Request, issuer: string, handle: () => Promise<Response>,
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (url.origin === new URL(issuer).origin && !url.username && !url.password) {
    if (req.method === "GET" && path === "/.well-known/jwks.json") return handle();
    if ((req.method === "GET" || (req.method === "POST" && !url.search &&
        req.headers.get("content-type") === "application/json")) && path === "/mcp/apps" &&
        req.headers.get("authorization")?.startsWith("Admetos-Subject ")) {
      return gateway.run(true, handle);
    }
    if (req.method === "POST" && path === "/oauth2/token") return gateway.run(true, handle);
  }
  return Promise.resolve(new Response(null, { status: 404, headers: { "cache-control": "no-store" } }));
}
