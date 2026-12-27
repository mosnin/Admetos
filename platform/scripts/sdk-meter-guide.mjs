// Run the three published examples with an installed SDK. All I/O is synthetic.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { runBlocks } from "./sdk-guide-blocks.mjs";

await runBlocks("meter", 3, async (output, load) => {
  const { meterFor } = await output("0");
  const { chargeReport } = await output("1");
  const { findReportCharge } = await output("2");
  const { productMeter } = await load("@admetos/sdk/meter");
  const { meterBinding, MeterRequest } = await load("@admetos/contracts/meter");
  const issuer = "https://issuer.example.org",
    baseUrl = "https://billing.example.org";
  const orgId = "org_local001",
    agentId = "agt_reports123",
    appId = "reports";
  const log = [],
    decisions = [];
  const tariff = { id: "job7", rows: 7, priceVersion: "v1" };
  let stored,
    debit = 0,
    response,
    active = true;
  const config = {
    issuer,
    clientId: "local",
    clientSecret: "fixture",
    orgId,
    appId,
    agentId,
    baseUrl,
    grant: { installationId: "test", revision: 3 },
    authorize({ mode, phase, plan }) {
      decisions.push(mode + "." + phase);
      return active && JSON.stringify(plan) === stored && plan.request.agentId === agentId;
    },
    async fetch(url, init) {
      const u = new URL(url);
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      assert.equal(init.method, "POST");
      const h = new Headers(init.headers);
      log.push(u.pathname);
      if (u.origin === issuer) {
        assert.equal(u.pathname, "/oauth2/token");
        assert.equal(h.get("authorization"), "Basic " + btoa("local:fixture"));
        assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)), {
          grant_type: "client_credentials",
          org: orgId,
          resource: "urn:admetos:billing",
          scope: "wallet:charge",
        });
        return Response.json({
          token_type: "Bearer",
          access_token: "local-token",
          expires_in: 300,
          scope: "wallet:charge",
        });
      }
      assert.equal(u.origin, baseUrl);
      assert.equal(h.get("authorization"), "Bearer local-token");
      const request = MeterRequest.parse(JSON.parse(init.body));
      assert.deepEqual(request, JSON.parse(stored).request);
      if (u.pathname === "/v1/meter/submit") {
        debit += request.action.micros;
        response = {
          meterVersion: 1,
          binding: await meterBinding(request),
          observation: {
            state: "recorded",
            kind: "usage",
            entry: {
              id: "led_" + "a".repeat(24),
              at: "2026-12-27T00:00:00.000Z",
              agentId,
              micros: 700,
              meter: "report.rows",
              quantity: "7",
              holdId: null,
            },
          },
        };
        throw new Error("drop the receipt after the debit");
      }
      assert.equal(u.pathname, "/v1/meter/inspect");
      return Response.json(response);
    },
  };
  const journal = {
    async claim(job, plan) {
      if (stored) return false;
      assert.deepEqual(job, tariff);
      assert.deepEqual(plan.request, {
        meterVersion: 1,
        orgId,
        appId,
        agentId,
        action: {
          kind: "usage",
          meter: "report.rows",
          idempotencyKey: "report.job7",
          micros: 700,
          quantity: "7",
        },
      });
      stored = JSON.stringify(plan);
      return true;
    },
  };
  const first = meterFor(config);
  await assert.rejects(chargeReport(first, { ...tariff, rows: 0 }, journal), /price/);
  await assert.rejects(chargeReport(first, tariff, journal), (e) => e.code === "unavailable" && e.sent);
  assert.equal(debit, 700);
  assert(!stored.includes("fixture") && !stored.includes("local-token"));
  const another = meterFor(config);
  assert.deepEqual(await chargeReport(another, tariff, journal), { state: "review" });
  const paid = await findReportCharge(another, JSON.parse(stored));
  assert.deepEqual(paid, { state: "paid", entryId: response.observation.entry.id });
  assert.deepEqual(decisions, [
    "submit.beforeToken",
    "submit.beforeRequest",
    "inspect.beforeToken",
    "inspect.beforeRequest",
    "inspect.afterResponse",
  ]);
  active = false;
  await assert.rejects(findReportCharge(another, JSON.parse(stored)), (e) => e.code === "forbidden" && !e.sent);
  assert.equal(debit, 700);
  assert.deepEqual(log, ["/oauth2/token", "/v1/meter/submit", "/oauth2/token", "/v1/meter/inspect"]);

  const urls = ["../architecture/interop.json", "../docs/sdk/v1/interop.json"].map((u) => new URL(u, import.meta.url));
  const { meter: pairs } = JSON.parse(
    readFileSync(
      urls.find((u) => existsSync(u)),
      "utf8"
    )
  );
  assert.equal(pairs.length, 17);
  for (const row of pairs) {
    const { request, response, status, matches } = row;
    const client = productMeter({
      orgId: request.orgId,
      appId: request.appId,
      agentId: request.agentId,
      grant: config.grant,
      baseUrl,
      token: () => "local-token",
      authorize: () => true,
      fetch: async () => Response.json(response, { status }),
    });
    const plan = client.prepare(request.action);
    const task = "error" in response ? client.submit(plan) : client.inspect(plan);
    if (matches) {
      const value = await task;
      assert.deepEqual(value, response.observation ?? { state: "refused", code: response.error }, row.name);
    } else await assert.rejects(task, (e) => e.code === "invalid_response" && e.sent, row.name);
  }
  console.log("Recovered report.job7 by a single read. One debit of 700 test micros. Checked 17 meter pairs.");
});
