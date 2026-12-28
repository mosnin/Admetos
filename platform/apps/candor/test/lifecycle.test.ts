import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { RETIRING_KID } from "@admetos/conformance";
import { issuerKeys } from "@admetos/sdk/auth";
import { createApp } from "../src/app.js";
import { tokenVerifier } from "../src/auth.js";
import { CLIENT_ID } from "./fake-accounts.js";
import { REINSTALL_GRACE_MS, liveSession, memberRole, signIn } from "../src/members.js";
import { secretsFor } from "../src/subscriptions.js";
import { ADA, AGENT, BOB, ORG_A, accountsEvent, agentRevoked, erased, installationRemoved, manifest, orgDeleted, removed, roleChanged, world, type World } from "./harness.js";

async function signedIn(w: World, sub: string, role: "owner" | "admin" | "member" = "member", org = ORG_A, name = "Ada Lovelace") {
  await signIn(w.d1, { org, sub, role, name, sid: `sid_${sub}`, sessionHash: `hash_${org}_${sub}` }, w.now());
}

const TA = `tem_${"a".repeat(26)}`;
const TB = `tem_${"b".repeat(26)}`;
const TC = `tem_${"c".repeat(26)}`;

describe("Accounts lifecycle events (src/lifecycle.ts)", () => {
  it("member.removed ends the person's role, sessions and older tokens", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const before = await w.personToken(ADA, "member");
    await signedIn(w, ADA);
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(true);
    expect((await w.deliver(removed(ORG_A, ADA))).status).toBe(200);
    expect(await memberRole(w.d1, ORG_A, ADA)).toBeNull();
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(false);
    expect((await w.call("GET", "/v1/me", before)).status).toBe(401);
  });

  it("lets a removed person back only on a newer footing", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.call("GET", "/v1/me", await w.personToken(ADA, "member", ORG_A, { membershipVersion: 2 }));
    await w.deliver(removed(ORG_A, ADA, 3));
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "member", ORG_A, { membershipVersion: 2 }))).status).toBe(401);
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "member", ORG_A, { membershipVersion: 3 }))).status).toBe(401);
    const back = await w.call("GET", "/v1/me", await w.personToken(ADA, "admin", ORG_A, { membershipVersion: 4 }));
    expect(back.body).toMatchObject({ role: "admin" });
    expect(await memberRole(w.d1, ORG_A, ADA)).toBe("admin");
  });

  it("member.role_changed never widens, never creates a member, and a late one does not stand", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await signedIn(w, ADA, "admin");
    await w.deliver(roleChanged(ORG_A, ADA, "member", "admin", 3));
    await w.deliver(roleChanged(ORG_A, ADA, "admin", "member", 2));
    expect(await memberRole(w.d1, ORG_A, ADA)).toBe("member");
    await w.deliver(roleChanged(ORG_A, BOB, "owner", "member", 5));
    expect(await memberRole(w.d1, ORG_A, BOB)).toBeNull();
    expect(w.rows("SELECT account_sub FROM members")).toEqual([{ account_sub: ADA }]);
    // A token minted before the demotion (version 2, admin) acts with the role Candor applied.
    const stale = await w.call("GET", "/v1/me", await w.personToken(ADA, "admin", ORG_A, { membershipVersion: 2 }));
    expect(stale.body.role).toBe("member");
    expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "admin", ORG_A, { membershipVersion: 2 }), { llmOptIn: true })).status).toBe(403);
  });

  it("member.teams_changed replaces the footing with the newest, never merging", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await signedIn(w, ADA);
    const teams = (teams: string[], role: string, v: number) => accountsEvent(ACCOUNTS_EVENT_TYPES.memberTeamsChanged, ORG_A, accountsUrn("person", ADA), { userId: ADA, role, teams, by: "usr_admin", membershipVersion: v });
    await w.deliver(teams([TA, TB], "member", 3));
    await w.deliver(teams([TA], "member", 2));
    expect(w.rows("SELECT teams_json FROM members WHERE account_sub = ?", ADA)).toEqual([{ teams_json: JSON.stringify([TA, TB]) }]);
    await w.deliver(teams([TC], "admin", 4));
    expect(w.rows("SELECT role, teams_json FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: "admin", teams_json: JSON.stringify([TC]) }]);
  });

  it("person.erased clears the name, keeps the work, refuses the person and never writes them again", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await signedIn(w, ADA, "admin", ORG_A, "Ada Lovelace");
    w.raw.exec(`INSERT INTO changesets (org_id, id, target_kind, target_id, base_version, content_json, proposed_by, created_at) VALUES ('${ORG_A}', 'chg_1', 'trust_page', 'tp_1', 0, '{}', '${ADA}', '2026-12-19T00:00:00.000Z')`);
    const token = await w.personToken(ADA, "admin");
    await w.deliver(erased(ORG_A, ADA));
    expect(JSON.stringify(w.rows("SELECT * FROM members"))).not.toContain("Lovelace");
    expect(w.rows("SELECT proposed_by FROM changesets")).toEqual([{ proposed_by: ADA }]);
    expect(await memberRole(w.d1, ORG_A, ADA)).toBeNull();
    expect((await w.call("GET", "/v1/me", token)).status).toBe(401);
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "admin", ORG_A, { membershipVersion: 99 }))).status).toBe(401);
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "admin", name: "Ada Lovelace", sid: "s2", sessionHash: "h2" }, w.now())).toBe(false);
    expect(JSON.stringify(w.rows("SELECT * FROM members"))).not.toContain("Lovelace");
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
  });

  it("person.erased for someone Candor never saw leaves a tombstone, so a late token cannot write them", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.deliver(erased(ORG_A, BOB));
    expect((await w.call("GET", "/v1/me", await w.personToken(BOB, "member"))).status).toBe(401);
    expect(w.rows("SELECT role, display_name, erased_at IS NOT NULL AS erased FROM members WHERE account_sub = ?", BOB)).toEqual([{ role: null, display_name: null, erased: 1 }]);
  });

  it("organization.deleted refuses every token and session of the workspace, for good", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await signedIn(w, ADA, "owner");
    await w.deliver(orgDeleted(ORG_A));
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(401);
    expect((await w.call("GET", "/v1/me", await w.agentToken())).status).toBe(401);
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(false);
    w.clock.offsetMs = 24 * 3600_000;
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(401);
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "owner", name: null, sid: null, sessionHash: "h" }, w.now())).toBe(false);
  });

  it("installation.removed for Candor ends access; another app's, or one that merely starts with candor, changes nothing", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await signedIn(w, ADA, "owner");
    for (const other of ["scalar", "candor-legacy", "candorx"]) expect((await w.deliver(installationRemoved(ORG_A, other))).status).toBe(200);
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(200);
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(true);
    await w.deliver(installationRemoved(ORG_A));
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(401);
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(false);
  });

  it("lets a workspace that installed Candor again back in with tokens minted after the grace", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.deliver(installationRemoved(ORG_A));
    // The verifier and the issuer run on the real clock; move Candor's record of the removal back instead.
    w.raw.prepare("UPDATE ended_orgs SET ended_at = ?").run(new Date(Date.now() - REINSTALL_GRACE_MS - 60_000).toISOString());
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(200);
  });

  it("agent.revoked refuses that agent alone", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.deliver(agentRevoked(ORG_A, AGENT.id));
    expect((await w.call("GET", "/v1/me", await w.agentToken())).status).toBe(401);
    expect((await w.call("GET", "/v1/me", await w.agentToken({ id: "agt_other001", name: "Other" }))).status).toBe(200);
  });

  it("signing_key.retired refuses the key at once, in this isolate and in a fresh one", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const old = await w.personToken(ADA, "member", ORG_A, { kid: RETIRING_KID });
    expect((await w.call("GET", "/v1/me", old)).status).toBe(200);
    const retired = { ...accountsEvent(ACCOUNTS_EVENT_TYPES.signingKeyRetired, ORG_A, accountsUrn("signing_key", RETIRING_KID), {}), data: { kid: RETIRING_KID } } as EventEnvelope;
    expect((await w.deliver(retired)).status).toBe(200);
    expect((await w.call("GET", "/v1/me", old)).status).toBe(401);
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "member"))).status).toBe(200);
    // Another isolate never heard the event: its own key set still trusts the kid, the table refuses it.
    const fresh = createApp({ db: w.d1, verifier: tokenVerifier({ issuer: w.iss.issuer, jwks: issuerKeys(w.iss.issuer, { fetch: w.iss.jwksFetch }) }), webhookSecrets: (o, t) => secretsFor(w.d1, w.key, o, t), manifest });
    expect((await fresh.app.request("https://candor.sh/v1/me", { headers: { authorization: `Bearer ${old}` } })).status).toBe(401);
  });

  it("applies a delivery once: a redelivery is acknowledged and changes nothing", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const e = agentRevoked(ORG_A, AGENT.id);
    expect((await w.deliver(e)).status).toBe(200);
    w.raw.exec("DELETE FROM revoked_agents");
    expect((await w.deliver(e)).body).toEqual({ ok: true, duplicate: true });
    expect(w.rows("SELECT count(*) AS n FROM revoked_agents")).toEqual([{ n: 0 }]);
  });

  it("refuses unsigned, tampered, stale and wrong-secret deliveries", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const e = agentRevoked(ORG_A, AGENT.id);
    const body = JSON.stringify(e);
    expect((await w.call("POST", "/v1/webhooks/events", null, body)).status).toBe(401);
    expect((await w.deliver(e, "whsec_wrong")).status).toBe(401);
    expect((await w.deliver(e, undefined, Math.floor(Date.now() / 1000) - 600)).status).toBe(401);
    const { signWebhook } = await import("@admetos/sdk/webhooks");
    const sig = await signWebhook(`whsec_test_${ORG_A}`, body, Math.floor(Date.now() / 1000));
    const tampered = body.replace(AGENT.id, "agt_someoneelse");
    expect((await w.call("POST", "/v1/webhooks/events", null, tampered, { "admetos-signature": sig })).status).toBe(401);
    expect(w.rows("SELECT count(*) AS n FROM revoked_agents")).toEqual([{ n: 0 }]);
  });

  it("uses byte limits for authenticated JSON and back-channel form bodies without a length header", async () => {
    const w = await world();
    const body = JSON.stringify({ llmOptIn: true, note: "雪".repeat(90_000) });
    const settings = await w.call("PUT", "/v1/settings", await w.personToken(ADA), body);
    expect(settings.status).toBe(400);
    expect(JSON.stringify(settings.body)).toContain("the body is too large");
    const logout = await w.call("POST", "/auth/backchannel-logout", null, "logout_token=" + "雪".repeat(6_000), {
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(logout.status).toBe(400);
    expect(JSON.stringify(logout.body)).toContain("the body is too large");
  });

  it("checks the exact received text and limits bytes before applying a signed delivery", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const e = agentRevoked(ORG_A, AGENT.id);
    const { signWebhook } = await import("@admetos/sdk/webhooks");
    const signed = async (body: string) => ({ "admetos-signature": await signWebhook(`whsec_test_${ORG_A}`, body, Math.floor(w.now() / 1000)) });
    const path = "/v1/webhooks/events";
    const exact = JSON.stringify(e);
    expect((await w.call("POST", path, null, "\uFEFF" + exact, await signed(exact))).status).toBe(401);
    const large = JSON.stringify({ ...e, data: { ...e.data, note: "雪".repeat(90_000) } });
    expect((await w.call("POST", path, null, large, await signed(large))).status).toBe(400);
    expect(w.rows("SELECT count(*) AS n FROM received_events")).toEqual([{ n: 0 }]);
    expect((await w.call("POST", path, null, exact, await signed(exact))).status).toBe(200);
    expect(w.rows("SELECT count(*) AS n FROM received_events")).toEqual([{ n: 1 }]);
  });

  it("acknowledges an event of a type it does not act on, or with a malformed payload, without change", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const odd = { ...orgDeleted(ORG_A), data: { task: "t1" } } as EventEnvelope;
    expect((await w.deliver(odd)).status).toBe(200);
    expect(w.rows("SELECT count(*) AS n FROM ended_orgs")).toEqual([{ n: 0 }]);
  });
});

describe("back-channel logout", () => {
  it("ends the session the logout token names, and refuses a forged token", async () => {
    const w = await world();
    await signedIn(w, ADA);
    await signedIn(w, BOB);
    const post = (token: string) => w.app.request("https://candor.sh/auth/backchannel-logout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `logout_token=${encodeURIComponent(token)}` });
    expect((await post(await w.iss.logoutToken({ audience: CLIENT_ID, sid: `sid_${ADA}` }))).status).toBe(200);
    expect(await liveSession(w.d1, ORG_A, ADA, w.now())).toBe(false);
    expect(await liveSession(w.d1, ORG_A, BOB, w.now())).toBe(true);
    expect((await post(await w.iss.logoutToken({ audience: "some-other-app", sid: `sid_${BOB}` }))).status).toBe(400);
    expect(await liveSession(w.d1, ORG_A, BOB, w.now())).toBe(true);
  });
});
