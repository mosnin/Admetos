import { enforceDpopBinding, type DpopReplayStore } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import { MCP_DPOP_AGE_SECONDS, MCP_DPOP_ALGORITHMS } from "@admetos/contracts";

export interface Presentation {
  method: "GET" | "POST";
  url: string;
  proof: string;
  store: DpopReplayStore;
}

export type ProofStore = DpopReplayStore;
export class ProofStoreUnavailable extends Error {
  constructor() { super("Proof registration unavailable"); }
}

export async function verifyPresentation(payload: JWTPayload, token: string, req: Presentation) {
  const { proof, method, url, store } = req;
  if (!payload.cnf || typeof payload.cnf !== "object" || Array.isArray(payload.cnf) ||
      Object.keys(payload.cnf).length !== 1 || !("jkt" in payload.cnf) ||
      typeof payload.cnf.jkt !== "string" || !hash.test(payload.cnf.jkt) ||
      !proof || proof.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(proof)) {
    throw new Error("Invalid proof binding");
  }
  await enforceDpopBinding({
    payload, authorization: { scheme: "DPoP", token }, proofJwt: proof, method, url,
    proofMaxAgeSeconds: MCP_DPOP_AGE_SECONDS,
    signingAlgorithms: MCP_DPOP_ALGORITHMS,
    replayStore: {
      async reserve(reservation) {
        try {
          const stored = await store.reserve(reservation);
          if (typeof stored !== "boolean") throw new Error();
          return stored;
        } catch { throw new ProofStoreUnavailable(); }
      },
    },
  });
}

// The library hashes the public key thumbprint, method, target and jti
// into a base64url SHA-256 key. Persist only that digest and a deadline.
// One extra half-minute covers the allowed +5 s and clock differences.
const hash = /^[A-Za-z0-9_-]{43}$/;
export const PROOF_TTL_MS = (MCP_DPOP_AGE_SECONDS + 30) * 1000;
const BATCH = 512;
interface ProofStorage {
  sql: { exec(query: string, ...values: (string | number)[]): { toArray(): Record<string, unknown>[] } };
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

/** A fixed set of SQLite-backed Durable Objects. Each admission is a
 * single conditional write. Eviction, restart and concurrent requests
 * must never clear an unexpired claim. Alarms affect storage only. */
export class McpProofStore {
  private readonly storage: ProofStorage;
  constructor(state: { storage: ProofStorage }) {
    this.storage = state.storage;
    this.storage.sql.exec("create table if not exists proof (digest text primary key, expires integer not null)");
    this.storage.sql.exec("create index if not exists proof_expiry on proof(expires)");
  }
  async fetch(req: Request): Promise<Response> {
    if (req.method !== "POST" || req.url !== "https://proof.invalid/reserve") return new Response(null, { status: 404 });
    const digest = await req.text();
    if (!hash.test(digest)) return new Response(null, { status: 400 });
    const at = Date.now();
    const claimed = this.storage.sql.exec(
      `insert into proof(digest,expires) values (?,?)
       on conflict(digest) do update set expires=excluded.expires where proof.expires<=? returning 1`,
      digest, at + PROOF_TTL_MS, at,
    ).toArray().length === 1;
    if (await this.storage.getAlarm() === null) await this.storage.setAlarm(at + PROOF_TTL_MS + 1000);
    return new Response(null, { status: claimed ? 204 : 409 });
  }
  async alarm() {
    const at = Date.now();
    this.storage.sql.exec(
      `delete from proof where rowid in (select rowid from proof where expires<=? order by expires limit ${BATCH})`, at,
    );
    const next = this.storage.sql.exec("select expires from proof order by expires limit 1").toArray()[0]?.expires;
    // Drain an existing backlog promptly. Batch active shards to avoid
    // scheduling a new alarm for every request at sustained load.
    if (typeof next === "number") await this.storage.setAlarm(next <= at ? at + 1000 : next + 10_000);
  }
}

type Namespace = {
  idFromName(name: string): unknown;
  get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> };
};
export function durableProofs(namespace: Namespace, timeoutMs = 1500): ProofStore {
  return {
    async reserve({ key }) {
      if (!hash.test(key)) throw new ProofStoreUnavailable();
      // The first base64url character gives 64 independent shards. Keep
      // this routing stable across releases through the full proof window.
      const stub = namespace.get(namespace.idFromName("mcp-proof-v1:" + key[0]) as never);
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const response = await Promise.race([
          stub.fetch("https://proof.invalid/reserve", { method: "POST", body: key, signal: controller.signal }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new ProofStoreUnavailable()); }, timeoutMs);
          }),
        ]);
        if (response.status === 204) return true;
        if (response.status === 409) return false;
        throw new ProofStoreUnavailable();
      } finally { clearTimeout(timer); }
    },
  };
}
