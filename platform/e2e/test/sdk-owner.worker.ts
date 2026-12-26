// Fixture for Miniflare. The deployment injects a two-principal grant so a
// restart can remove access without changing the token. Never deploy this fixture.
import { DurableObject } from "cloudflare:workers";
import { createLocalJWKSet } from "jose";
import { routeApp, serveApp, withEtag, type AccessRequest } from "@admetos/sdk/app";
import { admission, geometry } from "@admetos/sdk/geometry";
import { records } from "@admetos/sdk/records";
import { durableObjectStore } from "@admetos/sdk/storage";
import { Note, notes } from "../../packages/conformance/templates/notes/src/contract.js";

interface Env {
  RECORDS: DurableObjectNamespace;
  PUBLIC_KEYS: string;
  MODE: string;
}
const issuer = "https://issuer.example.com";
function authorization(env: Env, side: "ingress" | "owner") {
  const jwks = createLocalJWKSet(JSON.parse(env.PUBLIC_KEYS));
  const authorize = ({ principal }: AccessRequest) => {
    if (principal.org.id !== "org_test0001" || principal.id !== (principal.kind === "person" ? "user_owner" : "agt_test0001")) return null;
    if (env.MODE === "revoked" && principal.kind === "agent" && side === "owner") return null;
    return {
      installationId: "test_lifetime",
      revision: side === "owner" && env.MODE === "stale" ? 2 : 1,
    };
  };
  return { issuer, jwks, authorize };
}

function ingress(env: Env) {
  const cut = geometry();
  const split = cut.split("");
  const layout = env.MODE === "split" ? split : env.MODE === "merge" ? split.merge("") : cut;
  return routeApp(notes, {
    ...authorization(env, "ingress"),
    admission: admission({ total: 24, perWorkspace: 16, perCell: 12 }, layout),
    owner: (name) => env.RECORDS.getByName(env.MODE === "misroute" ? "wrong-home" : name),
  });
}

let edge: ReturnType<typeof ingress> | undefined;
export default {
  fetch(request: Request, env: Env) {
    edge ??= ingress(env);
    return edge.fetch(request);
  },
};

export class RecordHome extends DurableObject<Env> {
  private readonly service;
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    const store = durableObjectStore(state.storage);
    const auth = authorization(env, "owner");
    const db = records({
      app: notes, kind: "note", schema: Note, schemaVersion: 1, store,
      current: (_, request) => auth.authorize(request), event: "changed",
    });
    this.service = serveApp(notes, {
      ...auth,
      owns: (name) => state.id.equals(env.RECORDS.idFromName(name)),
      handlers: {
        get(ctx) {
          const { value, version, etag } = db.read(ctx);
          return withEtag({ value, version }, etag);
        },
        save: (ctx, { version, value }) => db.change(ctx, version, value),
        receipt: (ctx, { requestId }) => ({ receipt: db.receipt(ctx, requestId) }),
      },
    });
  }

  override fetch(request: Request) {
    return this.service.fetch(request);
  }
}
