/** The Files machine client asks Accounts for real audience-bound tokens.
 * Billing, Events and all their migrations run on isolated local databases.
 * No real payment, network, storage account or webhook is involved. */
import { expect, it } from "vitest";
import { BILLING_AUDIENCE, DRIVE_FREE_BYTES, EVENTS_AUDIENCE } from "@admetos/contracts";
import { ISSUER, org, register, setup, verifier } from "@admetos/accounts/test/helpers.js";
import { installationGrant, removedInstallationGrant } from "@admetos/accounts/src/installations.js";
import { createApp as createBus, type QueueMessage } from "@admetos/events/src/app.js";
import { testD1 as eventsDB } from "@admetos/events/test/d1.js";
import { memoryProvider } from "@admetos/sdk";
import { createApp as createBilling } from "../../apps/billing/src/app.js";
import { testD1 as billingDB } from "../../apps/billing/test/d1.js";
import { importLegacy } from "../../apps/billing/src/topups.js";
import { putBudget, readWallet } from "../../apps/billing/src/wallet.js";
import manifest from "../../apps/drive/admetos.app.json";
import { world, text, person } from "../../apps/drive/test/harness.js";
import { writeFile, trash, purge, startUpload, sweep, readContent } from "../../apps/drive/src/drive.js";
import { billStorage, httpStorageMeter } from "../../apps/drive/src/meter.js";
import { drainOutbox, httpBusPublisher } from "../../apps/drive/src/outbox.js";
import { storageHistory } from "../../apps/drive/src/storage-history.js";
import { receiptScope, checkReceipts } from "../../apps/drive/scripts/files-receipt-report.mjs";

const billingUrl = "https://billing.example.test",
  eventsUrl = "https://events.example.test";
const day = 86400000,
  GiB = 1024 ** 3;
it("replays lost Billing and Events receipts, compares the wallet and Files statement and keeps reads during a budget hold", async () => {
  const accounts = await setup();
  const app = await register(accounts, manifest);
  const studio = await org(accounts, "studio");
  const p = person(studio.owner.id, "owner", studio.id);
  const w = world(),
    d = w.drive,
    events = eventsDB(),
    ledger = billingDB();
  const billingGrant = await verifier(accounts, BILLING_AUDIENCE);
  const eventGrant = await verifier(accounts, EVENTS_AUDIENCE);
  const wallet = createBilling({
    db: ledger.d1,
    verify: (t) => billingGrant.verifyAccessToken(t),
    x402: null,
    facilitator: null,
    card: null,
    operators: [],
    importApps: [],
    now: d.now,
  });
  const queue: QueueMessage[] = [];
  const bus = createBus({
    db: events.d1,
    verify: (t) => eventGrant.verifyAccessToken(t),
    realtime: memoryProvider(),
    secretKey: async () => {
      throw new Error("Unexpected subscription");
    },
    installations: {
      grant: async (id, key) => installationGrant((await accounts.auth.$context).adapter, id, key),
      removedGrant: async (id, key, removed) => removedInstallationGrant((await accounts.auth.$context).adapter, id, key, removed),
    },
    queue: {
      send: async (body: QueueMessage) => {
        queue.push(body);
      },
      sendBatch: async (list: Iterable<{ body: QueueMessage }>) => {
        for (const entry of list) queue.push(entry.body);
      },
    } as unknown as Queue<QueueMessage>,
  });
  let missingCharge = true,
    missingEvent = true,
    malformed: false | "billing" | "events" | "scope" = false;
  const receipts: { status: number; replayed: boolean }[] = [];
  const route = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init),
      url = new URL(req.url);
    if (url.origin === ISSUER) return accounts.app.request(req);
    if (url.origin === billingUrl && url.pathname === "/v1/usage") {
      if (malformed === "billing") return Response.json({ ok: true });
      if (malformed === "scope") return Response.json({ error: "insufficient_scope" }, { status: 403 });
      const result = await wallet.request(req);
      receipts.push({ status: result.status, replayed: result.headers.get("idempotent-replayed") === "true" });
      if (result.ok && missingCharge) {
        missingCharge = false;
        return new Response(null, { status: 503 });
      }
      return result;
    }
    if (url.origin === eventsUrl && url.pathname === "/v1/events") {
      if (malformed === "events") return Response.json({ accepted: [] });
      const result = await bus.request(req);
      if (result.ok && missingEvent) {
        missingEvent = false;
        return new Response(null, { status: 503 });
      }
      return result;
    }
    throw new Error("Unexpected network route");
  }) as typeof fetch;
  const config = { issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!, fetch: route };
  const meter = httpStorageMeter({ ...config, billingUrl }),
    publisher = httpBusPublisher({ ...config, eventsUrl });
  const bill = () => billStorage(d.db, meter, d.now()),
    send = () => drainOutbox(d.db, publisher, d.now());
  const history = () => storageHistory(d, p);
  const firstDay = new Date(d.now()).toISOString().slice(0, 10);
  const compare = () => {
    const through = new Date(d.now() - day).toISOString().slice(0, 10);
    return checkReceipts(receiptScope(studio.id, firstDay, through, d.now()), async (service, sql, params) => {
      expect(sql).toMatch(/^SELECT /);
      const raw = service === "files" ? w.raw : ledger.raw;
      return raw.prepare(sql).all(...params);
    });
  };
  const original = await writeFile(d, p, { name: "Private brief.txt", bytes: text("Summer") });
  const copy = await writeFile(d, p, { name: "Other title.txt", bytes: text("Summer") });
  expect(w.usageRow(studio.id)).toMatchObject({ used_bytes: 6, reserved_bytes: 0 });
  const published = () => events.raw.prepare("SELECT id,envelope FROM events WHERE orgid=?").all(studio.id);
  const count = w.outbox().length;
  expect(count).toBeGreaterThan(0);
  expect(await send()).toBe(0);
  expect(published()).toHaveLength(count);
  const messages = queue.length;
  expect(messages).toBeGreaterThan(0);
  expect(await send()).toBe(count);
  expect(published()).toHaveLength(count);
  expect(queue).toHaveLength(messages);
  expect(JSON.stringify(published())).not.toMatch(/Private brief|Summer|Other title/);
  const credit = await importLegacy(
    ledger.d1,
    { orgId: studio.id, app: "fixture" },
    { legacyWalletId: "local", idempotencyKey: "local", micros: 100000 },
    d.now(),
  );
  expect(credit.ok).toBe(true);
  // Scale just this recorded peak so the real service exercises a nonzero
  // charge without allocating or billing 31 GiB of physical data.
  const recorded = () =>
    w.raw
      .prepare("UPDATE storage_day SET peak_bytes=? WHERE org_id=? AND day=? AND billed IS NULL")
      .run(DRIVE_FREE_BYTES + 30 * GiB, studio.id, new Date(d.now()).toISOString().slice(0, 10));
  recorded();
  expect((await bill()).charged).toBe(0);
  w.clock.t += day;
  expect((await bill()).charged).toBe(0);
  expect(receipts).toEqual([{ status: 201, replayed: false }]);
  expect((await history()).rows[0]).toMatchObject({ state: "pending", micros: 20000 });
  expect(await compare()).toMatchObject({
    ok: false,
    unconfirmedDebits: 1,
    matchedMicros: 0,
    issues: [{ date: firstDay, reason: "pending_with_wallet_record" }],
  });
  expect((await bill()).charged).toBe(1);
  expect(receipts.at(-1)).toMatchObject({ replayed: true });
  const statement = await history();
  expect(statement.rows[0]).toMatchObject({ state: "charged", micros: 20000, estimated: false, attempts: 2, receipt: expect.any(String) });
  expect((await readWallet(ledger.d1, studio.id)).balanceMicros).toBe(100000 - statement.rows[0]!.micros);
  expect(ledger.raw.prepare("SELECT meter,amount_micros,quantity,app FROM ledger WHERE kind='usage'").all()).toEqual([
    { meter: "drive.storage", amount_micros: -20000, quantity: "30", app: "drive" },
  ]);
  await sweep(d);
  recorded();
  w.clock.t += day;
  await putBudget(
    ledger.d1,
    studio.id,
    { subject: { kind: "app", app: "drive" }, window: "month", limitCredits: null, perActionCredits: 5 },
    studio.owner.id,
    d.now(),
  );
  expect((await bill()).refused).toBe(1);
  expect((await history()).rows[0]).toMatchObject({ state: "refused", micros: 20000, refusal: "over_per_action_cap" });
  expect(w.usageRow(studio.id)?.writes_held).toBe(1);
  await expect(startUpload(d, p, { name: "Overflow", bytes: DRIVE_FREE_BYTES })).rejects.toThrow();
  expect((await readContent(d, p, original.id)).bytes).toBe(6);
  expect((await readWallet(ledger.d1, studio.id)).balanceMicros).toBe(80000);
  expect(await compare()).toEqual({
    ok: true,
    reviewedDays: 2,
    chargedDays: 1,
    freeDays: 0,
    refusedDays: 1,
    matchedMicros: 20000,
    unconfirmedDebits: 0,
    issues: [],
  });
  await putBudget(
    ledger.d1,
    studio.id,
    { subject: { kind: "app", app: "drive" }, window: "month", limitCredits: null, perActionCredits: 50 },
    studio.owner.id,
    d.now(),
  );
  await sweep(d);
  recorded();
  w.clock.t += day;
  malformed = "scope";
  expect((await bill()).refused).toBe(0);
  malformed = "billing";
  expect((await bill()).charged).toBe(0);
  expect((await history()).rows[0]?.state).toBe("pending");
  expect(w.usageRow(studio.id)?.writes_held).toBe(1);
  malformed = false;
  expect((await bill()).charged).toBe(1);
  expect(w.usageRow(studio.id)?.writes_held).toBe(0);
  const checked = await compare();
  expect(checked).toEqual({
    ok: true,
    reviewedDays: 3,
    chargedDays: 2,
    freeDays: 0,
    refusedDays: 1,
    matchedMicros: 40000,
    unconfirmedDebits: 0,
    issues: [],
  });
  expect(JSON.stringify(checked)).not.toContain(studio.id);
  expect((await readWallet(ledger.d1, studio.id)).balanceMicros).toBe(60000);
  await startUpload(d, p, { name: "Interrupted", bytes: 1200 });
  expect(w.usageRow(studio.id)?.reserved_bytes).toBe(1200);
  w.clock.t += day + 3600000;
  expect((await sweep(d)).aborted).toBe(1);
  expect(w.usageRow(studio.id)?.reserved_bytes).toBe(0);
  await trash(d, p, original.id);
  await purge(d, p, original.id);
  expect((await readContent(d, p, copy.id)).bytes).toBe(6);
  await trash(d, p, copy.id);
  await purge(d, p, copy.id);
  expect(w.usageRow(studio.id)).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
  expect(w.blobs.objects.size).toBe(0);
  malformed = "events";
  expect(await send()).toBe(0);
  malformed = false;
  expect(await send()).toBeGreaterThan(0);
  expect(published().length).toBe(w.outbox().length);
  expect((await readWallet(ledger.d1, studio.id)).balanceMicros).toBe(60000);
}, 30000);
