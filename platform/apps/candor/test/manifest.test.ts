import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AppManifest, PERSON_SCOPES, isReservedAppId, manifestProblems, wranglerProblems } from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { DECLARED_NOUNS } from "../src/ids.js";
import { LIFECYCLE_TYPES } from "../src/lifecycle.js";
import { toolDeclarations } from "../src/tools.js";
import { DRIVE_SUBSCRIBED_TYPES, EVIDENCE_EVENT_TYPES } from "../src/evidence.js";
import { M4_EVENT_TYPES, M5_EVENT_TYPES } from "../src/events.js";
import { COMPANY_OS_SUBSCRIBED_TYPES } from "../src/reviews.js";
import { ADA, manifest, world } from "./harness.js";

const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");

describe("the manifest (ADR 0078 decision 1)", () => {
  it("is valid, has no registration problems, and its id is not reserved", () => {
    const m = checkManifest(manifest);
    expect(m.ok).toBe(true);
    const parsed = AppManifest.parse(manifest);
    expect(manifestProblems(parsed)).toEqual([]);
    expect(parsed.id).toBe("candor");
    expect(isReservedAppId(parsed.id, true)).toBe(false);
    expect(parsed.publisher.firstParty).toBe(true);
  });

  it("asks for exactly the scopes the spec gives reasons for, and agents get a non-person subset", () => {
    const m = AppManifest.parse(manifest);
    expect(m.auth.scopes).toEqual(["openid", "profile", "email", "org:read", "events:publish", "events:subscribe", "wallet:read", "wallet:charge", "drive:app"]);
    for (const forbidden of ["agents:read", "context:read", "messaging:send"]) expect(m.auth.scopes).not.toContain(forbidden);
    expect(m.auth.agents?.scopes).toEqual(["drive:app"]);
    for (const s of m.auth.agents!.scopes) {
      expect(PERSON_SCOPES as readonly string[]).not.toContain(s);
      expect(m.auth.scopes).toContain(s);
    }
  });

  it("declares the eight records (review_item from M5, changeset from review round 2), none of them a claim, each opening on Candor's own host", () => {
    const m = AppManifest.parse(manifest);
    expect(m.objects.map((o) => o.kind)).toEqual([...DECLARED_NOUNS]);
    expect(m.objects.some((o) => o.kind === "claim" || o.is === "claim")).toBe(false);
    expect(m.objects.map((o) => o.is)).toEqual(["document", "document", "document", "work", "work", "run", "work", "work"]);
    for (const o of m.objects) expect(o.url).toBe(`https://candor.sh/o/${o.kind}/{id}`);
  });

  it("subscribes to exactly the Accounts lifecycle events, the Drive file events and Company OS's commits Candor applies, at its webhook", () => {
    const m = AppManifest.parse(manifest);
    expect(m.events.subscribes.map((s) => s.filter).sort()).toEqual([...LIFECYCLE_TYPES, ...DRIVE_SUBSCRIBED_TYPES, ...COMPANY_OS_SUBSCRIBED_TYPES].sort());
    for (const s of m.events.subscribes) expect(s.endpoint).toBe("https://candor.sh/v1/webhooks/events");
  });

  it("declares the full registry and returns the exact authorized subset for each caller", async () => {
    const m = AppManifest.parse(manifest);
    expect(m.mcp?.url).toBe("https://candor.sh/mcp");
    expect(m.mcp?.tools).toEqual(toolDeclarations());
    expect(m.mcp?.tools.map((t) => t.name)).toEqual([
      "evidence_list",
      "evidence_get",
      "evidence_set_tier",
      "evidence_restrict_tier",
      "review_list",
      "review_get",
      "review_import",
      "review_archive",
      "review_draft",
      "answers_search",
      "answer_propose",
      "review_submit",
      "access_requests_list",
      "access_revoke",
      "disclosures_list",
      "trust_page_propose",
      "trust_page_rollback",
      "disclosure_log_verify",
    ]);
    const w = await world();
    for (const role of ["owner", "admin", "member", "agent"] as const) {
      const token = role === "agent" ? await w.agentToken() : await w.personToken(ADA, role);
      const listed = (await w.call("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).body.result.tools as { name: string }[];
      const expected = m.mcp!.tools.filter(t => role === "agent" ? t.access?.principals.includes("agent")
        : t.access?.principals.includes("person") && (!t.access.personRoles || t.access.personRoles.includes(role)));
      expect(listed.map(t => t.name), role).toEqual(expected.map(t => t.name));
    }
  });

  it("publishes exactly the events Candor emits so far (M3 evidence, M4 access, NDA, disclosure, signal, trust page, anchor, M5 reviews, items, answers), in its own namespace", () => {
    const m = AppManifest.parse(manifest);
    expect(m.events.publishes.map((p) => p.type).sort()).toEqual([...Object.values(EVIDENCE_EVENT_TYPES), ...M4_EVENT_TYPES, ...M5_EVENT_TYPES].sort());
    for (const p of m.events.publishes) expect(p.type.startsWith("com.admetos.candor.")).toBe(true);
  });

  it("is served at the well-known path", async () => {
    const w = await world();
    const r = await w.call("GET", "/.well-known/admetos-app.json", null);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(manifest);
  });
});

describe("the Worker's bindings (ADR 0078 decision 4)", () => {
  it("has no R2 binding: bytes live in Drive", () => {
    expect(wrangler).not.toMatch(/^\s*\[\[?(env\.[a-z]+\.)?r2_buckets\]?\]/m);
    expect(wrangler).not.toMatch(/R2Bucket/);
  });

  it("meets the platform's Worker conventions (ADR 0052)", () => {
    expect(wranglerProblems(wrangler)).toEqual([]);
  });

  it("has a D1 database for production and a separate one for preview", () => {
    expect(wrangler).toMatch(/database_name = "admetos-candor"\n/);
    expect(wrangler).toMatch(/database_name = "admetos-candor-preview"/);
  });
});
