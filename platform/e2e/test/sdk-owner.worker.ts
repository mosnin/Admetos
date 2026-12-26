// Fixture for Miniflare. The deployment injects a two-principal grant so a
// restart can remove access without changing the token. Never deploy this fixture.
import { DurableObject } from "cloudflare:workers";
import { createLocalJWKSet } from "jose";
import { routeApp, serveApp, withEtag, type AccessRequest } from "@admetos/sdk/app";
import { admission, geometry } from "@admetos/sdk/geometry";
import { records } from "@admetos/sdk/records";
import { lifecycle, InstallationSnapshot } from "@admetos/sdk/lifecycle";
import { durableObjectStore, memoryStore, type AtomicStore, type StoreReader } from "@admetos/sdk/storage";
import { Note, notes } from "../../packages/conformance/templates/notes/src/contract.js";

interface Env {
  RECORDS: DurableObjectNamespace;
  PUBLIC_KEYS: string;
  INSTALLATION: string;
  MODE: string;
}
const issuer = "https://issuer.example.com";
function authorization(env: Env, side: "ingress" | "owner", store: AtomicStore = memoryStore()) {
  const jwks = createLocalJWKSet(JSON.parse(env.PUBLIC_KEYS));
  const registry = lifecycle(notes);
  const orgId = "org_test0001";
  // A trusted fixture supplies this bootstrap, independently from the incoming request.
  const snapshot = InstallationSnapshot.parse(JSON.parse(env.INSTALLATION));
  const ready = store.transaction((tx) => {
    if (!registry.applySnapshot(tx, orgId, snapshot)) return false;
    return registry.enroll(tx, { orgId, userId: "user_owner", role: "admin" }) &&
      registry.admitAgent(tx, orgId, "agt_test0001");
  });
  const current = (tx: StoreReader, request: AccessRequest) => {
    if (!ready) return null;
    if (env.MODE === "revoked" && request.principal.kind === "agent" && side === "owner") return null;
    const stamp = registry.authorize(tx, request);
    if (stamp && env.MODE === "stale" && side === "ingress") return { ...stamp, revision: stamp.revision + 1 };
    return stamp;
  };
  const authorize = (request: AccessRequest) => store.transaction((tx) => current(tx, request));
  return { issuer, jwks, authorize, current };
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
