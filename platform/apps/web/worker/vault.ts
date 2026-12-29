// The session vault (ADR 0050): where a person's tokens live, never in the browser. One vault per Accounts
// session (`sid`), so the back-channel logout for that sid finds exactly one place to empty. Refresh tokens
// rotate on every use and a replayed one ends the family (Accounts bus.ts), so every refresh for a session
// is single-flight here: two tabs asking for the bus token at once share one refresh, never race two.
// Storage is a port: a Durable Object's storage in production (strongly consistent, one instance per sid),
// a Map in tests.

export interface VaultStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
}

export interface SessionRecord {
  sub: string;
  sid: string;
  name: string;
  email: string;
  emailVerified?:boolean;
  /** Set only on the request-local copy after the live Accounts check. */
  filesChecked?: boolean;
  org: { id: string; slug: string; name: string; role: string; personal: boolean } | null;
  refreshToken: string;
  createdAt: number;
}

export interface Grant {
  token: string;
  expiresAt: number;
}

/** What the vault needs from the issuer: one refresh with RFC 8707 `resource`. */
export type Refresher = (refreshToken: string, resource: string) => Promise<{ accessToken: string; expiresIn: number; refreshToken: string | null } | { error: "invalid_grant" | "unavailable" }>;

const SKEW_MS = 30_000;

export class Vault {
  private inflight = new Map<string, Promise<Grant | null>>();

  constructor(
    private readonly storage: VaultStorage,
    private readonly refresh: Refresher,
    private readonly now: () => number = Date.now,
  ) {}

  async create(record: SessionRecord): Promise<void> {
    await this.storage.deleteAll();
    await this.storage.put("session", record);
  }

  session(): Promise<SessionRecord | undefined> {
    return this.storage.get<SessionRecord>("session");
  }

  /** Ends the session: the record and every token go. Back-channel logout and sign-out both land here. */
  async end(): Promise<string | null> {
    const s = await this.session();
    await this.storage.deleteAll();
    this.inflight.clear();
    this.lock = Promise.resolve();
    return s?.refreshToken ?? null;
  }

  /**
   * An access token for one audience, from the cache or one refresh. null: the session is gone or the
   * issuer refused the refresh token (revoked, replayed, expired), which ends the session here too.
   * Throws only when the issuer could not be reached, so a network blip never signs anyone out.
   */
  token(resource: string): Promise<Grant | null> {
    const running = this.inflight.get(resource);
    if (running) return running;
    const p = this.mint(resource).finally(() => this.inflight.delete(resource));
    this.inflight.set(resource, p);
    return p;
  }

  private async mint(resource: string): Promise<Grant | null> {
    const cached = await this.storage.get<Grant>(`grant:${resource}`);
    if (cached && cached.expiresAt - SKEW_MS > this.now()) return cached;
    // Rotation means one refresh at a time for the whole vault, whatever the audience: queue behind the last.
    const step = this.lock.then(() => this.refreshFor(resource));
    this.lock = step.catch(() => undefined);
    return step;
  }

  private lock: Promise<unknown> = Promise.resolve();

  private async refreshFor(resource: string): Promise<Grant | null> {
    // Read the session inside the lock: the refresh token may have rotated while this call waited.
    const s = await this.session();
    if (!s) return null;
    const out = await this.refresh(s.refreshToken, resource);
    if ("error" in out) {
      if (out.error === "invalid_grant") {
        await this.storage.deleteAll();
        return null;
      }
      throw new Error("issuer unavailable");
    }
    if (out.refreshToken) await this.storage.put("session", { ...s, refreshToken: out.refreshToken });
    const grant = { token: out.accessToken, expiresAt: this.now() + out.expiresIn * 1000 };
    await this.storage.put(`grant:${resource}`, grant);
    return grant;
  }
}

export function memoryStorage(): VaultStorage & { size(): number } {
  const m = new Map<string, unknown>();
  return {
    get: async <T,>(k: string) => m.get(k) as T | undefined,
    put: async (k, v) => void m.set(k, structuredClone(v)),
    deleteAll: async () => m.clear(),
    size: () => m.size,
  };
}
