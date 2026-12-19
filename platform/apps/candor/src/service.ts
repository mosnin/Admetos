import { SlugSchema } from "@admetos/contracts";
import { z } from "zod";
import type { MemberRole, Principal } from "./auth.js";
import { sha256Hex } from "./core/crypto.js";
import { fail, ok, type Outcome } from "./errors.js";
import { iso } from "./ids.js";

/**
 * Candor's operations, each returning an `Outcome`. Every query filters on
 * the caller's org (ADR 0002); a caller never names an org. M1 holds the
 * workspace settings; evidence, the trust page, grants and reviews land in
 * M3 to M5 on the same pattern.
 */
export interface ServiceDeps {
  db: D1Database;
  now: () => number;
}

export interface Settings {
  slug: string | null;
  retentionDays: number;
  llmOptIn: boolean;
  domainAllow: string[];
  domainDeny: string[];
  ndaRevision: number;
}

const DEFAULT_SETTINGS: Settings = { slug: null, retentionDays: 365, llmOptIn: false, domainAllow: [], domainDeny: [], ndaRevision: 0 };

const Domain = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "a lower-case domain name");

export const SettingsPatch = z
  .object({
    slug: SlugSchema.optional(),
    retentionDays: z.number().int().min(365).max(3650).optional(),
    llmOptIn: z.boolean().optional(),
    domainAllow: z.array(Domain).max(200).optional(),
    domainDeny: z.array(Domain).max(200).optional(),
    /** A new NDA text: becomes the next revision; guests accept the current one (ADR 0078 decision 10). */
    nda: z.object({ text: z.string().trim().min(20).max(20_000) }).strict().optional(),
  })
  .strict();

interface SettingsRow {
  slug: string | null;
  retention_days: number;
  llm_opt_in: number;
  domain_allow_json: string;
  domain_deny_json: string;
  nda_revision: number;
}

const ADMINS: readonly MemberRole[] = ["owner", "admin"];

export function createService(deps: ServiceDeps) {
  const { db } = deps;

  async function readSettings(org: string): Promise<Settings> {
    const r = await db.prepare("SELECT slug, retention_days, llm_opt_in, domain_allow_json, domain_deny_json, nda_revision FROM org_settings WHERE org_id = ?").bind(org).first<SettingsRow>();
    if (!r) return { ...DEFAULT_SETTINGS };
    return {
      slug: r.slug,
      retentionDays: r.retention_days,
      llmOptIn: r.llm_opt_in === 1,
      domainAllow: JSON.parse(r.domain_allow_json) as string[],
      domainDeny: JSON.parse(r.domain_deny_json) as string[],
      ndaRevision: r.nda_revision,
    };
  }

  return {
    /** Who the token names here, with the role Candor holds for a person. */
    async me(caller: Principal): Promise<Outcome<{ org: string; kind: Principal["kind"]; id: string; role: MemberRole | null }>> {
      return ok({ org: caller.org, kind: caller.kind, id: caller.id, role: caller.role });
    },

    /** Any member reads the workspace's settings. */
    async getSettings(caller: Principal): Promise<Outcome<{ settings: Settings }>> {
      if (caller.kind !== "person") return fail("person_required", "settings are for the workspace's people");
      return ok({ settings: await readSettings(caller.org) });
    },

    /** An owner or admin changes them; an opt-in to LLM drafting is theirs alone (ADR 0078 decision 13). */
    async putSettings(caller: Principal, body: unknown): Promise<Outcome<{ settings: Settings }>> {
      if (caller.kind !== "person") return fail("person_required", "only a person changes the workspace's settings");
      if (!caller.role || !ADMINS.includes(caller.role)) return fail("forbidden", "only an owner or admin changes settings");
      const patch = SettingsPatch.safeParse(body);
      if (!patch.success) return fail("invalid_request", patch.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
      const { nda, ...fields } = patch.data;
      const next = { ...(await readSettings(caller.org)), ...fields };
      if (next.slug) {
        const taken = await db.prepare("SELECT 1 AS hit FROM org_settings WHERE slug = ? AND org_id <> ?").bind(next.slug, caller.org).first();
        if (taken) return fail("conflict", "that portal address is taken");
      }
      const write = db
        .prepare(
          `INSERT INTO org_settings (org_id, slug, retention_days, llm_opt_in, domain_allow_json, domain_deny_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (org_id) DO UPDATE SET slug = excluded.slug, retention_days = excluded.retention_days, llm_opt_in = excluded.llm_opt_in,
             domain_allow_json = excluded.domain_allow_json, domain_deny_json = excluded.domain_deny_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        )
        .bind(caller.org, next.slug, next.retentionDays, next.llmOptIn ? 1 : 0, JSON.stringify([...new Set(next.domainAllow)].sort()), JSON.stringify([...new Set(next.domainDeny)].sort()), caller.id, iso(deps.now()));
      try {
        await write.run();
      } catch (err) {
        // Another workspace took the address between the check and the write.
        if (err instanceof Error && /UNIQUE/.test(err.message)) return fail("conflict", "that portal address is taken");
        throw err;
      }
      if (nda) {
        // The next revision, compare-and-set on the current one; earlier revisions stay, since acceptances name them.
        const current = next.ndaRevision;
        const hash = await sha256Hex(nda.text);
        const at = iso(deps.now());
        try {
          await db.batch([
            db.prepare("INSERT INTO nda_texts (org_id, revision, text, text_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(caller.org, current + 1, nda.text, hash, caller.id, at),
            db.prepare("UPDATE org_settings SET nda_revision = ?, nda_text_hash = ? WHERE org_id = ? AND nda_revision = ?").bind(current + 1, hash, caller.org, current),
          ]);
        } catch (err) {
          if (err instanceof Error && /UNIQUE|PRIMARY KEY|constraint/i.test(err.message)) return fail("conflict", "the NDA changed meanwhile; read the settings again");
          throw err;
        }
      }
      return ok({ settings: await readSettings(caller.org) });
    },
  };
}

export type Service = ReturnType<typeof createService>;
