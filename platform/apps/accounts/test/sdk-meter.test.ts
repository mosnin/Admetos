import { expect, it } from "vitest";
import { appToken } from "@admetos/sdk/auth";
import { productMeter, METER_GRANT, type MeterCheck, type MeterPlan } from "@admetos/sdk/meter";
import { createApp as createBilling } from "../../billing/src/app.js";
import { harness } from "../../billing/test/harness.js";
import { activeInstallation, install, removeInstallation } from "../src/installations.js";
import { ISSUER, manifest, org, register, setup, verifier } from "./helpers.js";

// A normal installed application. No platform meter privilege, balance grant,
// external payment service or production credential is used in these tests.
async function installed() {
  const env = await setup();
  const acme = await org(env, "acme");
  const scopes = ["openid", "org:read", "events:publish", ...METER_GRANT.scopes];
  const app = await register(env, manifest({ id: "reports", firstParty: false, scopes }));
  const db = (await env.auth.$context).adapter;
  const orgId = acme.id;
  const appId = app.appId;
  const input = { orgId, appId, by: acme.owner.id, declared: scopes };
  const issue = async (signal?: AbortSignal) =>
    (
      await appToken({
        issuer: ISSUER,
        clientId: app.clientId,
        clientSecret: app.clientSecret!,
        org: orgId,
        resource: METER_GRANT.resource,
        scopes: [...METER_GRANT.scopes],
        signal,
        fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
      })
    ).access_token;
  await expect(issue()).rejects.toThrow();
  const active = await install(db, input);
  const local = harness({ x402: null, card: null, facilitator: null });
  const access = await verifier(env, METER_GRANT.resource);
  const billing = createBilling({
    db: local.d1,
    verify: (t) => access.verifyAccessToken(t),
    card: null,
    x402: null,
    facilitator: null,
    importApps: [],
    operators: [],
    now: () => local.state.clock,
  });
  const baseUrl = "https://billing.example.org";
  const control = { lose: false, pause: undefined as Promise<void> | undefined, start: () => {}, withdraw: false };
  const sent: string[] = [];
  const journal = new Set<string>();
  const grant = { installationId: active.id + "." + active.generation, revision: 1 };
  const authorize = async (check: MeterCheck) => {
    const row = await activeInstallation(db, orgId, appId);
    return (
      !!row &&
      row.generation === active.generation &&
      row.id === active.id &&
      row.scopes.includes("wallet:charge") &&
      journal.has(JSON.stringify(check.plan))
    );
  };
  const host = {
    baseUrl,
    orgId,
    appId,
    grant,
    agentId: "agt_reports123",
    authorize,
    token: issue,
    fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      sent.push(path);
      if (control.pause && path.endsWith("/submit")) {
        control.start();
        await control.pause;
      }
      const reply = await billing.request(String(url), init);
      if (control.withdraw) {
        control.withdraw = false;
        await removeInstallation(db, input);
      }
      if (control.lose && reply.ok) {
        control.lose = false;
        await reply.body?.cancel();
        throw new Error("synthetic lost delivery");
      }
      return reply;
    }) as typeof fetch,
  };
  const save = (plan: MeterPlan) => {
    const raw = JSON.stringify(plan);
    journal.add(raw);
    return raw;
  };
  return {
    local,
    orgId,
    app,
    db,
    input,
    grant,
    host,
    save,
    control,
    sent,
    issue,
    access,
    billing,
    meter: productMeter(host),
  };
}

const rows = {
  kind: "usage",
  meter: "report.rows",
  micros: 650,
  quantity: "6.50",
  idempotencyKey: "reports.0001",
} as const;
const submit = "/v1/meter/submit",
  inspect = "/v1/meter/inspect";

it("uses an ordinary installed app with one machine scope, and reads a debit after a lost response and restart", async () => {
  const h = await installed();
  const token = await h.issue();
  const claims = await h.access.verifyAccessToken(token);
  expect(claims).toMatchObject({
    app: h.app.appId,
    sub: h.app.clientId,
    client_id: h.app.clientId,
    aud: METER_GRANT.resource,
    scope: "wallet:charge",
    org: { id: h.orgId, role: "app" },
  });
  expect((await h.billing.request("/v1/ledger", { headers: { authorization: "Bearer " + token } })).status).toBe(403);
  await h.local.fund(h.orgId, 2);
  const plan = h.meter.prepare(rows);
  await expect(h.meter.submit(plan)).rejects.toMatchObject({ code: "forbidden", sent: false });
  const saved = h.save(plan);
  h.control.lose = true;
  await expect(h.meter.submit(plan)).rejects.toMatchObject({ sent: true, code: "unavailable" });
  expect(h.sent).toEqual([submit]);
  expect(h.local.invariants(h.orgId)).toMatchObject({ lines: 2, balance: 1350, held: 0 });
  const reopened = productMeter(h.host);
  const result = await reopened.inspect(reopened.restore(JSON.parse(saved)));
  expect(result).toMatchObject({
    state: "recorded",
    kind: "usage",
    entry: { micros: 650, quantity: "6.50", agentId: h.host.agentId },
  });
  expect(h.sent).toEqual([submit, inspect]);
  expect(h.local.invariants(h.orgId)).toMatchObject({ lines: 2, balance: 1350, held: 0 });
  const repriced = reopened.prepare({ ...rows, micros: 800 });
  await expect(reopened.submit(repriced)).rejects.toMatchObject({ sent: false, code: "forbidden" });
  h.save(repriced);
  expect(await reopened.inspect(repriced)).toEqual({ state: "conflict" });
  expect(await reopened.submit(repriced)).toEqual({ state: "refused", code: "idempotency_conflict" });
  expect(h.local.invariants(h.orgId).balance).toBe(1350);
});

it("keeps a negative read inconclusive while the original submit is delayed", async () => {
  const h = await installed();
  await h.local.fund(h.orgId, 1);
  const plan = h.meter.prepare(rows);
  h.save(plan);
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    h.control.start = resolve;
  });
  h.control.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = h.meter.submit(plan);
  try {
    await started;
    expect(await h.meter.inspect(plan)).toEqual({ state: "unseen" });
    expect(h.local.invariants(h.orgId)).toMatchObject({ balance: 1000, lines: 1 });
  } finally {
    release();
  }
  const result = await pending;
  expect(result).toMatchObject({ state: "recorded", replayed: false });
  expect(await h.meter.inspect(plan)).toMatchObject({ state: "recorded", kind: "usage" });
  expect(h.sent).toEqual([submit, inspect, inspect]);
  expect(h.local.invariants(h.orgId)).toMatchObject({ balance: 350, lines: 2 });
});

it("rechecks a live grant before releasing a receipt even with a cached token, and fences reinstall", async () => {
  const h = await installed();
  await h.local.fund(h.orgId, 2);
  const token = await h.issue();
  const c = productMeter({ ...h.host, token: () => token });
  const plan = c.prepare(rows);
  h.save(plan);
  h.control.withdraw = true;
  await expect(c.submit(plan)).rejects.toMatchObject({ code: "forbidden", sent: true });
  await expect(c.inspect(plan)).rejects.toMatchObject({ code: "forbidden", sent: false });
  await expect(h.issue()).rejects.toThrow();
  const again = await install(h.db, h.input);
  await expect(h.issue()).resolves.toBeTruthy();
  await expect(c.inspect(plan)).rejects.toMatchObject({ code: "forbidden", sent: false });
  const replacement = productMeter({ ...h.host, grant: { ...h.grant, installationId: again.id + "." + again.generation } });
  expect(() => replacement.restore(plan)).toThrow("precondition_failed");
  expect(h.sent).toEqual([submit]);
  expect(h.local.invariants(h.orgId)).toMatchObject({ balance: 1350, lines: 2 });
});

it("reports refusal independently of later funding and never retries a write", async () => {
  const h = await installed();
  const plan = h.meter.prepare(rows);
  h.save(plan);
  expect(await h.meter.submit(plan)).toEqual({ state: "refused", code: "insufficient_funds" });
  await h.local.fund(h.orgId, 2);
  expect(await h.meter.inspect(plan)).toEqual({ state: "unseen" });
  expect(h.sent).toEqual([submit, inspect]);
  expect(h.local.invariants(h.orgId)).toMatchObject({ balance: 2000, held: 0, lines: 1 });
});
