import { describe, expect, it } from "vitest";
import { ADA, BOB, ORG_A, ORG_B, removed, roleChanged, world, webhookSecretOf } from "./harness.js";

/**
 * ADR 0002: the org is the boundary. A token names exactly one org, every
 * query filters on it, and nothing in a request body can name another. The
 * portal half of this file (a guest of org A gets nothing from org B) lands
 * with the portal in M4.
 */
describe("cross-org isolation", () => {
  it("never shows or changes one workspace's settings from another's token", async () => {
    const w = await world();
    const a = await w.personToken(ADA, "owner", ORG_A);
    const b = await w.personToken(BOB, "owner", ORG_B);
    expect((await w.call("PUT", "/v1/settings", a, { slug: "acme", llmOptIn: true, domainAllow: ["customer.example"] })).status).toBe(200);
    const fromB = await w.call("GET", "/v1/settings", b);
    expect(fromB.body.settings).toEqual({ slug: null, retentionDays: 365, llmOptIn: false, domainAllow: [], domainDeny: [], deniedEmails: 0, ndaRevision: 0 });
    // B writes its own row; A's is as A left it.
    expect((await w.call("PUT", "/v1/settings", b, { retentionDays: 730 })).status).toBe(200);
    expect((await w.call("GET", "/v1/settings", a)).body.settings).toMatchObject({ slug: "acme", retentionDays: 365, llmOptIn: true, domainAllow: ["customer.example"] });
    expect(w.rows("SELECT org_id, retention_days FROM org_settings ORDER BY org_id")).toEqual([
      { org_id: ORG_A, retention_days: 365 },
      { org_id: ORG_B, retention_days: 730 },
    ]);
  });

  it("refuses a body that tries to name an org", async () => {
    const w = await world();
    const r = await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner", ORG_A), { org: ORG_B, retentionDays: 400 });
    expect(r).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(w.rows("SELECT * FROM org_settings")).toEqual([]);
  });

  it("does not let another workspace take a portal address, nor say whose it is", async () => {
    const w = await world();
    await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner", ORG_A), { slug: "acme" });
    const r = await w.call("PUT", "/v1/settings", await w.personToken(BOB, "owner", ORG_B), { slug: "acme" });
    expect(r).toMatchObject({ status: 409, body: { error: "conflict" } });
    expect(JSON.stringify(r.body)).not.toContain(ORG_A);
  });

  it("keeps one person's footing per workspace: a role in A says nothing about B", async () => {
    const w = await world();
    await w.call("GET", "/v1/me", await w.personToken(ADA, "owner", ORG_A));
    await w.call("GET", "/v1/me", await w.personToken(ADA, "member", ORG_B));
    expect(w.rows("SELECT org_id, role FROM members WHERE account_sub = ? ORDER BY org_id", ADA)).toEqual([
      { org_id: ORG_A, role: "owner" },
      { org_id: ORG_B, role: "member" },
    ]);
    // B's member cannot act as A's owner.
    expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "member", ORG_B), { llmOptIn: true })).status).toBe(403);
  });

  it("verifies a delivery only with its own workspace's secret, and ignores a payload about another workspace", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.subscribe(ORG_B);
    await w.call("GET", "/v1/me", await w.personToken(ADA, "admin", ORG_A));
    // Signed with A's secret but addressed to B: refused.
    expect((await w.deliver(removed(ORG_B, ADA), webhookSecretOf(ORG_A))).status).toBe(401);
    // B's envelope whose payload names A: acknowledged, applied nowhere.
    const forged = { ...roleChanged(ORG_B, ADA, "member", "admin"), data: { org: ORG_A, memberId: "mem_x", userId: ADA, role: "member", previousRole: "admin", by: "usr_x" } };
    expect((await w.deliver(forged)).status).toBe(200);
    expect(w.rows("SELECT org_id, role FROM members WHERE account_sub = ?", ADA)).toEqual([{ org_id: ORG_A, role: "admin" }]);
  });
});
