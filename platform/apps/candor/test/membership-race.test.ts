import { describe, expect, it } from "vitest";
import { lifecycleStatements } from "../src/lifecycle.js";
import { admit, memberRole } from "../src/members.js";
import type { Principal } from "../src/auth.js";
import { ADA, BOB, ORG_A, removed, roleChanged, world, type World } from "./harness.js";

/** A database whose first batch (admit's read) is followed, before the next statement, by `between`. */
function interleaved(w: World, between: () => Promise<void>): D1Database {
  let fired = false;
  return {
    prepare: (sql: string) => w.d1.prepare(sql),
    async batch(stmts: D1PreparedStatement[]) {
      const out = await w.d1.batch(stmts);
      if (!fired) {
        fired = true;
        await between();
      }
      return out;
    },
  } as unknown as D1Database;
}

function person(sub: string, role: "owner" | "admin" | "member", membershipVersion: number | undefined, issuedAt: number): Principal {
  return { org: ORG_A, kind: "person", id: sub, app: null, scopes: [], role, membershipVersion, teams: [], issuedAt, kid: null };
}

describe("admit against a lifecycle change that lands between its read and its write", () => {
  it("a removal at a newer version stands: the stale token is refused and the tombstone survives", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = Math.floor(w.now() / 1000);
    expect((await admit(w.d1, person(ADA, "admin", 1, t), w.now())).ok).toBe(true);
    // A version-2 token reads the row, then the version-3 removal commits before admit writes.
    const db = interleaved(w, async () => {
      expect((await w.deliver(removed(ORG_A, ADA, 3))).status).toBe(200);
    });
    const a = await admit(db, person(ADA, "admin", 2, t), w.now());
    expect(a).toEqual({ ok: false, reason: "the person was removed from the workspace" });
    expect(w.rows("SELECT role, membership_version, removed_at IS NOT NULL AS removed FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: null, membership_version: 3, removed: 1 }]);
    // The next request with the same token is refused too.
    expect((await admit(w.d1, person(ADA, "admin", 2, t), w.now())).ok).toBe(false);
    expect(await memberRole(w.d1, ORG_A, ADA)).toBeNull();
  });

  it("a demotion at a newer version stands: the stale token acts with the applied role", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = Math.floor(w.now() / 1000);
    expect((await admit(w.d1, person(BOB, "member", 1, t), w.now())).ok).toBe(true);
    const db = interleaved(w, async () => {
      expect((await w.deliver(roleChanged(ORG_A, BOB, "member", "admin", 3))).status).toBe(200);
    });
    // A version-2 admin token (a promotion Candor never saw) arrives as the version-3 demotion lands.
    const a = await admit(db, person(BOB, "admin", 2, t), w.now());
    expect(a.ok && a.principal.role).toBe("member");
    expect(w.rows("SELECT role, membership_version FROM members WHERE account_sub = ?", BOB)).toEqual([{ role: "member", membership_version: 3 }]);
  });
});

describe("lifecycle plans prepared before a newer change commits", () => {
  it("an older role change applied after a newer one changes nothing", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = Math.floor(w.now() / 1000);
    expect((await admit(w.d1, person(BOB, "member", 1, t), w.now())).ok).toBe(true);
    const at = w.now();
    // Both plans are prepared against version 1; the newer one commits first.
    const older = await lifecycleStatements(w.d1, roleChanged(ORG_A, BOB, "admin", "member", 2), at);
    const newer = await lifecycleStatements(w.d1, roleChanged(ORG_A, BOB, "owner", "member", 3), at);
    await w.d1.batch(newer.statements);
    await w.d1.batch(older.statements);
    expect(w.rows("SELECT role, membership_version FROM members WHERE account_sub = ?", BOB)).toEqual([{ role: "owner", membership_version: 3 }]);
  });

  it("an older removal applied after a newer role change neither removes the person nor ends their sessions", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = Math.floor(w.now() / 1000);
    expect((await admit(w.d1, person(ADA, "member", 1, t), w.now())).ok).toBe(true);
    w.raw.prepare("INSERT INTO member_sessions (org_id, id_hash, account_sub, sid, expires_at, created_at) VALUES (?, 'h', ?, 's', '2999-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(ORG_A, ADA);
    const at = w.now();
    const older = await lifecycleStatements(w.d1, removed(ORG_A, ADA, 2), at);
    const newer = await lifecycleStatements(w.d1, roleChanged(ORG_A, ADA, "admin", "member", 3), at);
    await w.d1.batch(newer.statements);
    await w.d1.batch(older.statements);
    expect(w.rows("SELECT role, membership_version, removed_at FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: "admin", membership_version: 3, removed_at: null }]);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 1 }]);
  });

  it("an older role change applied after a newer removal does not bring the person back", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = Math.floor(w.now() / 1000);
    expect((await admit(w.d1, person(ADA, "admin", 1, t), w.now())).ok).toBe(true);
    const at = w.now();
    const older = await lifecycleStatements(w.d1, roleChanged(ORG_A, ADA, "owner", "admin", 2), at);
    const newer = await lifecycleStatements(w.d1, removed(ORG_A, ADA, 3), at);
    await w.d1.batch(newer.statements);
    await w.d1.batch(older.statements);
    expect(w.rows("SELECT role, membership_version, removed_at IS NOT NULL AS removed FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: null, membership_version: 3, removed: 1 }]);
  });
});
