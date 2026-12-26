// Fixture for Miniflare. The deployment injects a two-principal grant so a
// restart can remove access without changing the token. Never deploy this fixture.
import { DurableObject } from "cloudflare:workers";
import { createLocalJWKSet } from "jose";
import { routeApp, serveApp, withEtag, type AccessRequest } from "@admetos/sdk/app";
import { admission, geometry } from "@admetos/sdk/geometry";
import { records } from "@admetos/sdk/records";
import { lifecycle, InstallationSnapshot, PrincipalQuery, PrincipalDecision, principalHome } from "@admetos/sdk/lifecycle";
import { durableObjectStore, memoryStore, type AtomicStore } from "@admetos/sdk/storage";
import { Note, notes } from "../../packages/conformance/templates/notes/src/contract.js";

interface Env {
  RECORDS: DurableObjectNamespace;
  PRINCIPALS: DurableObjectNamespace;
  PUBLIC_KEYS: string;
  INSTALLATION: string;
  MODE: string;
}
const issuer = "https://issuer.example.com";
function authorization(env: Env, side: "ingress" | "owner", store: AtomicStore = memoryStore()) {
  const jwks = createLocalJWKSet(JSON.parse(env.PUBLIC_KEYS));
  const registry = lifecycle(notes);
  const orgId = "org_test0001";
  const snapshot = InstallationSnapshot.parse(JSON.parse(env.INSTALLATION));
  const ready = store.transaction((tx) => registry.applySnapshot(tx, orgId, snapshot));
  const access = registry.directory({
    store, maxAgeMs: 5000,
    permit: (_tx, request) => ready && !(env.MODE === "revoked" && request.principal.kind === "agent" && side === "owner"),
    async check(name, query, signal) {
      const binding = env.PRINCIPALS.getByName(env.MODE === "wrong-directory" ? "other" : name);
      const result = await binding.fetch("https://private.invalid/" + name, {
        method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(query),
      });
      return result.ok ? PrincipalDecision.parse(await result.json()) : null;
    },
  });
  const authorize = async (request: AccessRequest) => {
    const stamp = await access.authorize(request);
    if (stamp && env.MODE === "stale" && side === "ingress") return { ...stamp, revision: stamp.revision + 1 };
    return stamp;
  };
  return { issuer, jwks, authorize, current: access.current };
}

// Two explicit fixture principals live only at their own roster binding.
// The public Worker does not expose the private query endpoint.
export class DirectoryHome extends DurableObject<Env> {
  private readonly store;
  private readonly registry = lifecycle(notes);
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.store = durableObjectStore(state.storage);
    const orgId = "org_test0001";
    const bound = (kind: "agent" | "person", id: string) =>
      state.id.equals(env.PRINCIPALS.idFromName(principalHome(notes.manifest.id, orgId, { kind, id })));
    this.store.transaction((tx) => {
      if (!this.registry.applySnapshot(tx, orgId, InstallationSnapshot.parse(JSON.parse(env.INSTALLATION)))) {
        throw new Error("Unexpected installation");
      }
      if (bound("person", "user_owner")) this.registry.enroll(tx, { orgId, userId: "user_owner", role: "admin" });
      if (bound("agent", "agt_test0001")) this.registry.admitAgent(tx, orgId, "agt_test0001");
    });
  }
  override async fetch(request: Request) {
    const name = new URL(request.url).pathname.slice(1);
    if (!this.ctx.id.equals(this.env.PRINCIPALS.idFromName(name))) return new Response(null, { status: 403 });
    const input = PrincipalQuery.parse(await request.json());
    const result = await this.registry.checkPrincipal(this.store, name, input, request.signal);
    return result ? Response.json(result) : new Response(null, { status: 403 });
  }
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
    const auth = authorization(env, "owner", store);
    const db = records({
      app: notes, kind: "note", schema: Note, schemaVersion: 1, store,
      current: auth.current, event: "changed",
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
