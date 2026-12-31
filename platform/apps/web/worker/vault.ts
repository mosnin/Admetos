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
  /** Random per authorization. Distinguishes tabs after an Accounts session switches org. */
  context?: string;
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

  // A refresh may still be in flight at logout or when reusing a sid for
  // another workspace. Serialize replacement with refresh and invalidate grants.
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const step = this.lock.then(run);
    this.lock = step.then(() => undefined, () => undefined);
    return step;
  }

  create(record: SessionRecord): Promise<void> {
    return this.serial(async () => {
      await this.storage.deleteAll();
      await this.storage.put("session", record);
    });
  }

  session(): Promise<SessionRecord | undefined> {
    return this.storage.get<SessionRecord>("session");
  }

  /** Ends the session: the record and every token go. Back-channel logout and sign-out both land here. */
  end(): Promise<string | null> {
    return this.serial(async () => {
      const s = await this.session();
      await this.storage.deleteAll();
      return s?.refreshToken ?? null;
    });
  }

  /** One rotation per audience and authorization. Never reuse another
   * workspace's grant even when both tabs share a browser session. */
  token(resource: string, context?: string): Promise<Grant | null> {
    const key = JSON.stringify([resource, context]);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.serial(() => this.refreshFor(resource, context)).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private lock: Promise<unknown> = Promise.resolve();

  private async refreshFor(resource: string, context?: string): Promise<Grant | null> {
    const s = await this.session();
    if (!s || s.context !== context) return null;
    const cached = await this.storage.get<Grant>(`grant:${resource}`);
    if (cached && cached.expiresAt - SKEW_MS > this.now()) return cached;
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
