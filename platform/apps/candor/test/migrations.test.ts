import { describe, expect, it } from "vitest";
import { d1McpOrgReadRedemptions, pruneMcpReadRedemptions } from "@admetos/sdk/mcp";
import { testD1 } from "./d1.js";

/**
 * The schema's own guarantees (ADR 0078 "Invariants, as tests"): the exact
 * table list, org_id everywhere, nothing that could hold document text, key
 * material, a raw address or a raw network address, and append-only tables
 * that refuse UPDATE and DELETE in the database itself.
 */
const TABLES = [
  "access_requests",
  "admetos_mcp_commands",
  "admetos_mcp_read_redemptions",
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
  "log_prunes",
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

const APPEND_ONLY = ["disclosure_log", "log_anchors", "log_prunes", "nda_acceptances", "nda_texts", "trust_page_versions", "answer_versions"];

function schema() {
  const { raw, d1 } = testD1();
  const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
  const columns = (t: string) => raw.prepare(`SELECT name, type, "notnull" AS nn FROM pragma_table_info('${t}')`).all() as { name: string; type: string; nn: number }[];
  return { raw, d1, tables, columns };
}

/** Columns whose names say they could hold bytes, document text, key material, an address or a network address. */
function offendingColumns(s: ReturnType<typeof schema>): string[] {
  // The two sealed viewer columns; idempotency keys, which name a charge or an import and are no key material; and the two
  // texts the workspace's own people write (the NDA, an approved answer), which are not document text.
  const allowed = new Set(["viewers.sealed_identity", "viewers.dek_wrapped", "meter_outbox.idempotency_key", "reviews.idempotency_key", "nda_texts.text", "answer_versions.text"]);
  const suspicious = /(^|_)(bytes|blob|body|content|content_bytes|file_data|text|excerpt|extract|extracted_text|key|private_key|secret|password|email|ip|ip_address|address|token|phone)$/;
  const out: string[] = [];
  for (const t of s.tables) {
    for (const c of s.columns(t)) {
      const name = `${t}.${c.name}`;
      if (c.type.toUpperCase() === "BLOB") out.push(name);
      if (allowed.has(name)) continue;
      // Keyed hashes (`_hmac`, `_hash`), sealed values (`sealed_`) and wrapped keys are the allowed forms.
      if (/_(hmac|hash)$/.test(c.name) || c.name.startsWith("sealed_")) continue;
      if (suspicious.test(c.name)) out.push(name);
    }
  }
  return out;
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

  it("has no column that could hold bytes, document text, keys, a raw address or a raw network address", () => {
    expect(offendingColumns(schema())).toEqual([]);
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

  it("the column check catches a new column that could hold document text", () => {
    const s = schema();
    s.raw.exec("ALTER TABLE evidence ADD COLUMN extracted_text TEXT; ALTER TABLE evidence ADD COLUMN excerpt TEXT; ALTER TABLE review_items ADD COLUMN content TEXT");
    expect(offendingColumns(s)).toEqual(["evidence.extracted_text", "evidence.excerpt", "review_items.content"]);
  });

  it("keeps disclosure receipts for the retention period, in the database too", () => {
    const { raw } = schema();
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const insert = raw.prepare("INSERT INTO disclosures (org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, first_at, last_at) VALUES ('org_a', ?, 'grt_1', 'ev_1', 'v1', 'vwr_1', ?, 'iph', ?, ?)");
    insert.run("dsc_new", "s1", AT, AT);
    insert.run("dsc_old", "s2", old, old);
    expect(() => raw.prepare("DELETE FROM disclosures WHERE id = 'dsc_new'").run()).toThrow(/retention/);
    raw.prepare("DELETE FROM disclosures WHERE id = 'dsc_old'").run();
    expect((raw.prepare("SELECT id FROM disclosures").all() as { id: string }[]).map((r) => r.id)).toEqual(["dsc_new"]);
  });

  it("lets a disclosure receipt change only its counters, and only forward", () => {
    const { raw } = schema();
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
    raw.prepare("INSERT INTO disclosures (org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, views, first_at, last_at) VALUES ('org_a', 'dsc_1', 'grt_1', 'ev_1', 'v1', 'vwr_1', 's1', 'iph', 2, ?, ?)").run(old, AT);
    // What the portal and the batch report do.
    raw.prepare("UPDATE disclosures SET views = views + 1, last_at = ?, reported_at = NULL WHERE id = 'dsc_1'").run(AT);
    raw.prepare("UPDATE disclosures SET reported_at = ? WHERE id = 'dsc_1'").run(AT);
    for (const change of ["grant_id = 'grt_2'", "evidence_id = 'ev_2'", "evidence_version = 'v2'", "viewer_id = 'vwr_2'", "ip_hmac = 'other'", "session_hash = 's2'", `first_at = '${AT}'`, "views = 0", "downloads = -1", `last_at = '${old}'`]) {
      expect(() => raw.prepare(`UPDATE disclosures SET ${change} WHERE id = 'dsc_1'`).run(), change).toThrow(/only its counters/);
    }
    // Moving last_at back would have let the retention trigger delete it early; that is refused above, and so is the delete.
    expect(() => raw.prepare("DELETE FROM disclosures WHERE id = 'dsc_1'").run()).toThrow(/retention/);
  });

  it("keys a receipt by the version read, so each version a session reads has its own", () => {
    const { raw } = schema();
    const insert = raw.prepare("INSERT INTO disclosures (org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, first_at, last_at) VALUES ('org_a', ?, 'grt_1', 'ev_1', ?, 'vwr_1', 's1', 'iph', ?, ?)");
    insert.run("dsc_1", "v1", AT, AT);
    insert.run("dsc_2", "v2", AT, AT);
    expect(() => insert.run("dsc_3", "v1", AT, AT)).toThrow(/UNIQUE/);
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
      INSERT INTO log_prunes (org_id, through_seq, through_hash, at) VALUES ('org_a', 1, 'h1', '${AT}');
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

it("keeps one durable ticket per digest across organizations and bounds cleanup while idle", async () => {
  const { raw, d1 } = schema();
  const key = (n: number) => "sha256:" + n.toString(16).padStart(64, "0");
  const now = Math.floor(Date.now() / 1000);
  const a = d1McpOrgReadRedemptions(d1, "org_12345678");
  const b = d1McpOrgReadRedemptions(d1, "org_87654321");
  try {
    expect(await a.redeem(key(1), now + 60)).toBe(true);
    expect(await b.redeem(key(1), now + 60)).toBe(false);
    const insert = raw.prepare("insert into admetos_mcp_read_redemptions values (?,unixepoch()+60,'org_87654321')");
    for (let i = 2; i <= 302; i++) insert.run(key(i));
    raw.prepare("update admetos_mcp_read_redemptions set expires_at=unixepoch()-300 where ticket=?").run(key(2));
    raw.prepare("update admetos_mcp_read_redemptions set expires_at=unixepoch()-601 where ticket>?").run(key(2));
    for (const size of [256, 44, 0]) expect(await pruneMcpReadRedemptions(d1)).toBe(size);
    expect(raw.prepare("select ticket, org_id from admetos_mcp_read_redemptions order by ticket").all()).toEqual([
      { ticket: key(1), org_id: "org_12345678" }, { ticket: key(2), org_id: "org_87654321" },
    ]);
    expect(await a.redeem(key(1), now + 60)).toBe(false);
  } finally { raw.close(); }
});
