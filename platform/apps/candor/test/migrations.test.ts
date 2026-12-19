import { describe, expect, it } from "vitest";
import { testD1 } from "./d1.js";

/**
 * The schema's own guarantees (ADR 0078 "Invariants, as tests"): the exact
 * table list, org_id everywhere, nothing that could hold document text, key
 * material, a raw address or a raw network address, and append-only tables
 * that refuse UPDATE and DELETE in the database itself.
 */
const TABLES = [
  "access_requests",
  "answer_versions",
  "answers",
  "changesets",
  "disclosure_log",
  "disclosures",
  "ended_orgs",
  "evidence",
  "grant_hits",
  "grants",
  "log_anchors",
  "member_sessions",
  "members",
  "meter_outbox",
  "nda_acceptances",
  "nda_texts",
  "org_settings",
  "otp_codes",
  "outbox",
  "received_events",
  "renditions",
  "retired_kids",
  "review_items",
  "reviews",
  "revoked_agents",
  "subscriptions",
  "trust_page_versions",
  "trust_pages",
  "viewer_sessions",
  "viewers",
];

const APPEND_ONLY = ["disclosure_log", "log_anchors", "nda_acceptances", "nda_texts", "trust_page_versions", "answer_versions"];

function schema() {
  const { raw, d1 } = testD1();
  const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
  const columns = (t: string) => raw.prepare(`SELECT name, type, "notnull" AS nn FROM pragma_table_info('${t}')`).all() as { name: string; type: string; nn: number }[];
  return { raw, d1, tables, columns };
}

// Recent: the log's and the NDA acceptances' DELETE triggers let rows past retention (365 days or more) go,
// so a fixed date here would stop proving the refusal once it aged (migration 0003; test/retention.test.ts).
const AT = new Date().toISOString();

describe("the schema", () => {
  it("has exactly the listed tables", () => {
    expect(schema().tables).toEqual(TABLES);
  });

  it("gives every table a NOT NULL org_id", () => {
    const s = schema();
    for (const t of s.tables) expect(s.columns(t).find((c) => c.name === "org_id"), t).toMatchObject({ nn: 1 });
  });

  it("has no column that could hold bytes, keys, a raw address or a raw network address", () => {
    const s = schema();
    // The two sealed viewer columns, and an idempotency key, which names a charge and is no key material.
    const allowed = new Set(["viewers.sealed_identity", "viewers.dek_wrapped", "meter_outbox.idempotency_key"]);
    const suspicious = /(^|_)(bytes|blob|body|content_bytes|file_data|key|private_key|secret|password|email|ip|ip_address|address|token|phone)$/;
    for (const t of s.tables) {
      for (const c of s.columns(t)) {
        const name = `${t}.${c.name}`;
        expect(c.type.toUpperCase(), name).not.toBe("BLOB");
        if (allowed.has(name)) continue;
        // Keyed hashes (`_hmac`, `_hash`), sealed values (`sealed_`) and wrapped keys are the allowed forms.
        if (/_(hmac|hash)$/.test(c.name) || c.name.startsWith("sealed_")) continue;
        expect(suspicious.test(c.name), name).toBe(false);
      }
    }
  });

  it("refuses an approved answer version without a citation", () => {
    const { raw } = schema();
    const insert = (state: string, citations: string) =>
      raw.prepare("INSERT INTO answer_versions (org_id, answer_id, version, text, citations_json, state, created_by, created_at) VALUES ('org_a', 'ans_1', ?, 'Yes.', ?, ?, 'usr_a', ?)").run(Math.floor(Math.random() * 1e9), citations, state, AT);
    expect(() => insert("approved", "[]")).toThrow(/CHECK/);
    expect(() => insert("approved", "not json")).toThrow(/CHECK|JSON/i);
    expect(() => insert("needs_human", "[]")).not.toThrow();
    expect(() => insert("approved", '["urn:admetos:candor:evidence:ev_1"]')).not.toThrow();
  });

  it("keeps retention at 365 days or more", () => {
    const { raw } = schema();
    expect(() => raw.prepare("INSERT INTO org_settings (org_id, retention_days, updated_at) VALUES ('org_a', 30, ?)").run(AT)).toThrow(/CHECK/);
  });
});

describe("append-only tables", () => {
  function seeded() {
    const s = schema();
    s.raw.exec(`
      INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, at) VALUES ('org_a', 1, '0', 'h1', '{}', '${AT}');
      INSERT INTO log_anchors (org_id, seq, head_hash, sig, kid, at) VALUES ('org_a', 1, 'h1', 'sig', 'k1', '${AT}');
      INSERT INTO nda_acceptances (org_id, grant_id, viewer_id, nda_hash, nda_revision, at) VALUES ('org_a', 'grt_1', 'vwr_1', 'nh', 1, '${AT}');
      INSERT INTO nda_texts (org_id, revision, text, text_hash, created_by, created_at) VALUES ('org_a', 1, 'The NDA.', 'th', 'usr_a', '${AT}');
      INSERT INTO trust_page_versions (org_id, page_id, version, content_json, created_by, created_at) VALUES ('org_a', 'tp_1', 1, '{}', 'usr_a', '${AT}');
      INSERT INTO answer_versions (org_id, answer_id, version, text, citations_json, state, created_by, created_at) VALUES ('org_a', 'ans_1', 1, 'Yes.', '["urn:x"]', 'approved', 'usr_a', '${AT}');
    `);
    return s;
  }

  for (const table of APPEND_ONLY) {
    it(`${table} aborts UPDATE and DELETE, and keeps the row`, () => {
      const { raw } = seeded();
      expect(() => raw.prepare(`UPDATE ${table} SET org_id = 'org_b'`).run()).toThrow(/append-only/);
      expect(() => raw.prepare(`DELETE FROM ${table}`).run()).toThrow(/append-only/);
      expect(() => raw.prepare(`DELETE FROM ${table} WHERE org_id = 'org_a'`).run()).toThrow(/append-only/);
      expect((raw.prepare(`SELECT count(*) AS n FROM ${table} WHERE org_id = 'org_a'`).get() as { n: number }).n).toBe(1);
    });
  }

  it("aborts through D1 too, and a batch that tries rolls back whole", async () => {
    const { d1, raw } = seeded();
    await expect(d1.prepare("UPDATE disclosure_log SET hash = 'forged' WHERE org_id = ? AND seq = 1").bind("org_a").run()).rejects.toThrow(/append-only/);
    await expect(
      d1.batch([
        d1.prepare("INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, at) VALUES ('org_a', 2, 'h1', 'h2', '{}', ?)").bind(AT),
        d1.prepare("DELETE FROM disclosure_log WHERE seq = 1"),
      ]),
    ).rejects.toThrow(/append-only/);
    expect(raw.prepare("SELECT seq, hash FROM disclosure_log ORDER BY seq").all()).toEqual([{ seq: 1, hash: "h1" }]);
  });

  it("still takes new rows", () => {
    const { raw } = seeded();
    raw.prepare("INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, at) VALUES ('org_a', 2, 'h1', 'h2', '{}', ?)").run(AT);
    expect((raw.prepare("SELECT count(*) AS n FROM disclosure_log").get() as { n: number }).n).toBe(2);
  });
});
