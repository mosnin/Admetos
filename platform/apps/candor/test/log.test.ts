import { describe, expect, it } from "vitest";
import { MAX_VERIFY, assertLoggable, type LogInput } from "../src/core/audit.js";
import { b64url, generateSigningKey, hmacKey, importSigningKey, importVerifyKey, randomBytes, sha256Hex } from "../src/core/crypto.js";
import { parseKeyring } from "../src/kek.js";
import { LogWriter, anchorLog, appendLog, readLog, verifyLog } from "../src/log.js";
import { emailHash, ensureViewer, eraseViewer, exportViewer, guestPseudonym, ipHash, type GuestKeys } from "../src/viewers.js";
import { testD1 } from "./d1.js";

/**
 * ADR 0078 decision 6 and the Atrium defects it closes: no address in log
 * entries; exports and erasures are logged; address and network hashes are
 * keyed; verify is bounded; anchors sign and verify; tampering is detected;
 * concurrent appends stay one chain.
 */
const ORG = "org_acme0001";
const ORG_B = "org_globex01";
const ADA = { type: "member" as const, id: "usr_ada00001" };
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const key32 = () => b64url(randomBytes(32));

async function guestKeys(): Promise<GuestKeys> {
  return { hmac: await hmacKey(key32()), ring: await parseKeyring(`k1:${key32()}`) };
}

async function signer(kid = "anchor-1") {
  const { privateJwk, publicJwk } = await generateSigningKey();
  return { kid, key: await importSigningKey(privateJwk), verify: new Map([[kid, await importVerifyKey(publicJwk)]]) };
}

const viewed = (i: number): LogInput => ({ action: "evidence.viewed", actor: { type: "guest", id: `gst_${"a".repeat(32)}` }, subject: "ev_0123456789012345678901", data: { views: i } });

async function fill(db: D1Database, n: number, org = ORG, base = NOW) {
  for (let i = 1; i <= n; i++) await appendLog(db, org, viewed(i), { now: base + i });
}

describe("what may enter the log", () => {
  it("refuses an address anywhere in an entry, and a guest named by anything but a pseudonym", () => {
    const base = viewed(1);
    expect(() => assertLoggable({ ...base, data: { by: "reviewer@customer.example" } })).toThrow(/email/);
    expect(() => assertLoggable({ ...base, data: { nested: { list: ["x", "Reviewer@Customer.Example"] } } })).toThrow(/email/);
    expect(() => assertLoggable({ ...base, subject: "a@b.co" })).toThrow(/email/);
    expect(() => assertLoggable({ ...base, data: { "a@b.co": 1 } })).toThrow(/email/);
    expect(() => assertLoggable({ ...base, actor: { type: "guest", id: "reviewer@customer.example" } })).toThrow();
    expect(() => assertLoggable({ ...base, actor: { type: "guest", id: "vwr_0123456789012345678901" } })).toThrow(/pseudonym/);
    expect(() => assertLoggable({ ...base, actor: { type: "member", id: "agt_drafter01" } })).toThrow();
    expect(() => assertLoggable({ ...base, action: "policy.decided" as never })).toThrow(/unknown/);
    expect(() => assertLoggable(base)).not.toThrow();
    expect(() => assertLoggable({ ...base, data: { at: "2026-12-19T12:00:00.000Z", urn: "urn:admetos:candor:evidence:ev_1" } })).not.toThrow();
  });

  it("refuses a network address", () => {
    expect(() => assertLoggable({ ...viewed(1), data: { ip: "203.0.113.7" } })).toThrow(/network/);
    expect(() => assertLoggable({ ...viewed(1), data: { ip: "2001:db8:85a3:0:0:8a2e:370:7334" } })).toThrow(/network/);
  });

  it("the append itself refuses an address or a network address, and writes nothing", async () => {
    const { d1, raw } = testD1();
    await expect(appendLog(d1, ORG, { ...viewed(1), data: { by: "x@y.example" } }, { now: NOW })).rejects.toThrow(/email/);
    await expect(appendLog(d1, ORG, { ...viewed(1), data: { from: "203.0.113.7" } }, { now: NOW })).rejects.toThrow(/network/);
    expect(raw.prepare("SELECT count(*) AS n FROM disclosure_log").get()).toEqual({ n: 0 });
  });

  it("takes any receipt the gateway's header may carry, '~' included, and refuses one of another shape", async () => {
    const { d1 } = testD1();
    const out = await appendLog(d1, ORG, viewed(1), { now: NOW, receiptId: "rcp~0123.abc:1" });
    expect(out.appended).toBe(true);
    expect((await readLog(d1, ORG, 1, 1))[0]!.entry.receipt).toBe("rcp~0123.abc:1");
    await expect(appendLog(d1, ORG, viewed(2), { now: NOW, receiptId: "not a receipt" })).rejects.toThrow(/receipt/);
    await expect(appendLog(d1, ORG, viewed(2), { now: NOW, receiptId: "r".repeat(101) })).rejects.toThrow(/receipt/);
  });

  it("an export and an erasure leave no address in the stored chain", async () => {
    const { d1, raw } = testD1();
    const k = await guestKeys();
    const v = await ensureViewer(d1, k, ORG, "reviewer@customer.example", NOW);
    await exportViewer(d1, k, ORG, v.id, ADA, NOW);
    await eraseViewer(d1, ORG, v.id, ADA, NOW);
    const dump = JSON.stringify(raw.prepare("SELECT * FROM disclosure_log").all());
    expect(dump).not.toMatch(/customer\.example/i);
    expect(dump).toContain(v.pseudonym);
  });
});

describe("privacy actions are logged", () => {
  it("an export writes viewer.exported before anything is returned", async () => {
    const { d1 } = testD1();
    const k = await guestKeys();
    const v = await ensureViewer(d1, k, ORG, "reviewer@customer.example", NOW);
    const out = await exportViewer(d1, k, ORG, v.id, ADA, NOW, "rcpt_0001");
    expect(out?.viewer.email).toBe("reviewer@customer.example");
    const [e] = await readLog(d1, ORG, 1, 10);
    expect(e?.entry).toMatchObject({ action: "viewer.exported", actor: ADA, subject: v.id, data: { viewer: v.pseudonym }, receipt: "rcpt_0001" });
  });

  it("when the log refuses the entry, the export fails and releases nothing", async () => {
    const { d1, raw } = testD1();
    const k = await guestKeys();
    const v = await ensureViewer(d1, k, ORG, "reviewer@customer.example", NOW);
    raw.exec("CREATE TRIGGER block_log BEFORE INSERT ON disclosure_log BEGIN SELECT RAISE(ABORT, 'log unavailable'); END;");
    await expect(exportViewer(d1, k, ORG, v.id, ADA, NOW)).rejects.toThrow(/log unavailable/);
  });

  it("an erasure and its entry commit together or not at all", async () => {
    const { d1, raw } = testD1();
    const k = await guestKeys();
    const v = await ensureViewer(d1, k, ORG, "reviewer@customer.example", NOW);
    raw.exec("CREATE TRIGGER block_log BEFORE INSERT ON disclosure_log BEGIN SELECT RAISE(ABORT, 'log unavailable'); END;");
    await expect(eraseViewer(d1, ORG, v.id, ADA, NOW)).rejects.toThrow();
    expect(raw.prepare("SELECT erased_at, dek_wrapped IS NOT NULL AS kept FROM viewers").get()).toEqual({ erased_at: null, kept: 1 });
    raw.exec("DROP TRIGGER block_log");
    expect(await eraseViewer(d1, ORG, v.id, ADA, NOW)).toBe(true);
    const [e] = await readLog(d1, ORG, 1, 10);
    expect(e?.entry).toMatchObject({ action: "viewer.erased", subject: v.id, data: { viewer: v.pseudonym } });
  });
});

describe("keyed hashes", () => {
  it("address, network and pseudonym hashes need the key, differ by purpose and by org", async () => {
    const k1 = await guestKeys();
    const k2 = await guestKeys();
    const email = "reviewer@customer.example";
    const h = await emailHash(k1, ORG, email);
    expect(h).not.toBe(await sha256Hex(email));
    expect(h).not.toBe(await sha256Hex(`${ORG}/${email}`));
    expect(h).not.toBe(await emailHash(k2, ORG, email));
    expect(h).not.toBe(await emailHash(k1, ORG_B, email));
    expect(h).toBe(await emailHash(k1, ORG, " Reviewer@Customer.EXAMPLE "));
    const ip = "203.0.113.7";
    expect(await ipHash(k1, ORG, ip)).not.toBe(await sha256Hex(ip));
    expect(await ipHash(k1, ORG, ip)).not.toBe(await ipHash(k2, ORG, ip));
    expect(await ipHash(k1, ORG, email)).not.toBe(h); // purposes never collide
    expect(await guestPseudonym(k1, ORG, "vwr_x")).not.toBe(await guestPseudonym(k1, ORG_B, "vwr_x"));
  });
});

describe("the chain", () => {
  it("verifies from the start, and tampering below the triggers is detected", async () => {
    const { d1, raw } = testD1();
    // Dated now, not at the fixed NOW: the delete trigger reads SQLite's real clock and lets go of a row past its
    // year, so entries from a fixed date would make this refusal pass only until a year after that date.
    await fill(d1, 6, ORG, Date.now());
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: true, from: 1, to: 6, head: { seq: 6 } });
    expect(() => raw.exec("UPDATE disclosure_log SET entry_json = '{}' WHERE seq = 3")).toThrow(/append-only/);
    expect(() => raw.exec("DELETE FROM disclosure_log WHERE seq = 3")).toThrow(/append-only/);
    // Someone with raw database access drops the trigger and edits an entry.
    raw.exec("DROP TRIGGER disclosure_log_no_update");
    const row = raw.prepare("SELECT entry_json FROM disclosure_log WHERE org_id = ? AND seq = 3").get(ORG) as { entry_json: string };
    raw.prepare("UPDATE disclosure_log SET entry_json = ? WHERE org_id = ? AND seq = 3").run(row.entry_json.replace('"views":3', '"views":0'), ORG);
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: false, firstBad: 3, reason: "entry was changed" });
    // ...or rewrites the receipt column without touching the hashed entry.
    raw.prepare("UPDATE disclosure_log SET entry_json = ? WHERE org_id = ? AND seq = 3").run(row.entry_json, ORG);
    raw.prepare("UPDATE disclosure_log SET receipt_id = 'rcpt_forged' WHERE org_id = ? AND seq = 4").run(ORG);
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: false, firstBad: 4 });
  });

  it("detects a deleted entry and a forged tail", async () => {
    const { d1, raw } = testD1();
    await fill(d1, 5);
    raw.exec("DROP TRIGGER disclosure_log_no_delete");
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ? AND seq = 5").run(ORG);
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ? AND seq = 2").run(ORG);
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: false, firstBad: 2 });
  });

  it("detects entries cut from the end after an anchor, even with nothing after them", async () => {
    const { d1, raw } = testD1();
    const s = await signer();
    await fill(d1, 8);
    await anchorLog(d1, ORG, s, NOW);
    raw.exec("DROP TRIGGER disclosure_log_no_delete");
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ? AND seq >= 5").run(ORG);
    expect(await verifyLog(d1, ORG, {}, s.verify)).toMatchObject({ ok: false, firstBad: 5, reason: "the chain is shorter than a signed anchor" });
    // A range below the cut is refused the same way: the chain as a whole is short.
    expect((await verifyLog(d1, ORG, { from: 1, to: 2 }, s.verify)).ok).toBe(false);
    // And every entry gone.
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ?").run(ORG);
    expect((await verifyLog(d1, ORG, {}, s.verify)).ok).toBe(false);
  });

  it("detects recent entries cut from the start: a missing prefix passes only where a retention pass removed it", async () => {
    const { d1, raw } = testD1();
    await fill(d1, 6);
    raw.exec("DROP TRIGGER disclosure_log_no_delete");
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ? AND seq <= 2").run(ORG);
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: false, firstBad: 1 });
    // A prune record for a different end, or a different hash, does not cover it either.
    raw.prepare("INSERT INTO log_prunes (org_id, through_seq, through_hash, at) VALUES (?, 1, 'x', ?)").run(ORG, new Date(NOW).toISOString());
    expect((await verifyLog(d1, ORG, {}, new Map())).ok).toBe(false);
  });

  it("concurrent appends stay one chain, with or without the writer's queue", async () => {
    const { d1 } = testD1();
    await Promise.all(Array.from({ length: 6 }, (_, i) => appendLog(d1, ORG, viewed(i), { now: NOW })));
    const w = new LogWriter(d1, ORG);
    await Promise.all(Array.from({ length: 10 }, (_, i) => w.append(viewed(100 + i), { now: NOW })));
    const r = await verifyLog(d1, ORG, {}, new Map());
    expect(r).toMatchObject({ ok: true, head: { seq: 16 } });
  });

  it("keeps orgs' chains apart", async () => {
    const { d1 } = testD1();
    await fill(d1, 3, ORG);
    await fill(d1, 2, ORG_B);
    expect((await verifyLog(d1, ORG, {}, new Map())).head?.seq).toBe(3);
    expect((await verifyLog(d1, ORG_B, {}, new Map())).head?.seq).toBe(2);
  });
});

describe("bounded verification", () => {
  it("verifies a middle range from the stored hash before it", async () => {
    const { d1 } = testD1();
    await fill(d1, 20);
    expect(await verifyLog(d1, ORG, { from: 8, to: 12 }, new Map())).toMatchObject({ ok: true, from: 8, to: 12, head: { seq: 12 } });
    expect(await verifyLog(d1, ORG, { from: 30 }, new Map())).toMatchObject({ ok: true, head: null });
  });

  it(`reads at most ${MAX_VERIFY} entries and hands back where to continue`, async () => {
    const { d1, raw } = testD1();
    // Build a long chain quickly: hashes are computed, rows inserted directly.
    const insert = raw.prepare("INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, receipt_id, at) VALUES (?, ?, ?, ?, ?, NULL, ?)");
    const { GENESIS, chainEntry } = await import("../src/core/audit.js");
    const { canonicalJson } = await import("@admetos/contracts");
    let prev = GENESIS;
    const total = MAX_VERIFY + 5;
    raw.exec("BEGIN");
    for (let seq = 1; seq <= total; seq++) {
      const c = await chainEntry(prev, { ...viewed(seq), seq, at: "2026-12-19T12:00:00.000Z" });
      insert.run(ORG, seq, c.prevHash, c.hash, canonicalJson(c.entry), c.entry.at);
      prev = c.hash;
    }
    raw.exec("COMMIT");
    const first = await verifyLog(d1, ORG, {}, new Map());
    expect(first).toMatchObject({ ok: true, from: 1, to: MAX_VERIFY, next: MAX_VERIFY + 1 });
    const second = await verifyLog(d1, ORG, { from: first.next }, new Map());
    expect(second).toMatchObject({ ok: true, from: MAX_VERIFY + 1, to: total, head: { seq: total, hash: prev } });
    expect(second.next).toBeUndefined();
    expect((await readLog(d1, ORG, 1, total)).length).toBe(MAX_VERIFY);
  }, 120_000);
});

describe("anchors", () => {
  it("sign the head when it moved, and verify against the chain", async () => {
    const { d1 } = testD1();
    const s = await signer();
    expect(await anchorLog(d1, ORG, s, NOW)).toBeNull(); // empty log
    await fill(d1, 4);
    const a = await anchorLog(d1, ORG, s, NOW);
    expect(a).toMatchObject({ org: ORG, seq: 4, kid: "anchor-1" });
    expect(await anchorLog(d1, ORG, s, NOW)).toBeNull(); // head did not move
    await fill(d1, 2);
    expect(await verifyLog(d1, ORG, {}, s.verify)).toMatchObject({ ok: true, anchor: { seq: 4, ok: true }, head: { seq: 6 } });
    expect(await verifyLog(d1, ORG, { from: 5 }, s.verify)).toMatchObject({ ok: true, anchor: { seq: 4, ok: true } });
  });

  it("fail with the wrong key, an unknown kid, a forged signature or a rewritten chain", async () => {
    const { d1, raw } = testD1();
    const s = await signer();
    const other = await signer();
    await fill(d1, 3);
    await anchorLog(d1, ORG, s, NOW);
    expect(await verifyLog(d1, ORG, {}, other.verify)).toMatchObject({ ok: false, anchor: { ok: false } });
    expect(await verifyLog(d1, ORG, {}, new Map())).toMatchObject({ ok: false, anchor: { ok: false } });
    raw.exec("DROP TRIGGER log_anchors_no_update");
    const sig = (raw.prepare("SELECT sig FROM log_anchors").get() as { sig: string }).sig;
    raw.prepare("UPDATE log_anchors SET sig = ?").run(sig.slice(0, -2) + (sig.endsWith("AA") ? "BB" : "AA"));
    expect(await verifyLog(d1, ORG, {}, s.verify)).toMatchObject({ ok: false, firstBad: 3 });
    // A whole chain rebuilt consistently after anchoring no longer matches the signed head.
    raw.prepare("UPDATE log_anchors SET sig = ?").run(sig);
    raw.exec("DROP TRIGGER disclosure_log_no_delete");
    raw.prepare("DELETE FROM disclosure_log WHERE org_id = ?").run(ORG);
    for (let i = 1; i <= 3; i++) await appendLog(d1, ORG, viewed(i * 10), { now: NOW });
    expect(await verifyLog(d1, ORG, {}, s.verify)).toMatchObject({ ok: false, anchor: { seq: 3, ok: false } });
  });
});
