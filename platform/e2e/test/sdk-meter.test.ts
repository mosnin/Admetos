import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { install } from "../../apps/accounts/src/installations.js";
import { appToken } from "@admetos/sdk/auth";
import { METER_GRANT } from "@admetos/sdk/meter";
import { migrateBilling } from "../../apps/billing/test/sdk-d1.js";

async function worker(file: string, external: string[] = []) {
  const output = await build({
    entryPoints: ["test/" + file + ".worker.ts"],
    bundle: true,
    platform: "browser",
    target: "es2022",
    format: "esm",
    write: false,
    external,
  });
  return {
    mainModule: "main.js",
    modulesRoot: new URL(".", import.meta.url).pathname,
    modules: { "main.js": { type: "esm" as const, contents: output.outputFiles[0]!.text } },
  };
}

async function parties() {
  const env = await setup();
  const scopes = ["openid", ...METER_GRANT.scopes];
  const db = (await env.auth.$context).adapter;
  const actors = [];
  const workspaces = [await org(env, "acme"), await org(env, "globex")];
  for (const id of ["reports", "planning"]) {
    const app = await register(env, manifest({ id, scopes }));
    for (const space of workspaces) {
      const orgId = space.id;
      const installation = await install(db, { orgId, appId: app.appId, by: space.owner.id, declared: scopes });
      const reply = await appToken({
        clientId: app.clientId,
        clientSecret: app.clientSecret!,
        issuer: ISSUER,
        org: orgId,
        resource: METER_GRANT.resource,
        scopes: [...METER_GRANT.scopes],
        fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
      });
      actors.push({
        appId: app.appId,
        orgId,
        access: reply.access_token,
        grant: { installationId: installation.id, revision: 1 },
      });
    }
  }
  const keys = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).text();
  return { keys, actors, workspaces };
}

type Action = {
  kind: string;
  state: string;
  replayed: boolean;
  entry: { id: string; micros: number };
  hold: { state: string; id: string };
};
interface Result {
  twins: Action[];
  changed: unknown;
  hold: Action;
  original: Action;
  lost: boolean;
  closed: Action;
  receipt: Action;
  before: Action;
  refusal: unknown;
  calls: [string, number][];
}

it("shares one D1 wallet per organization across two actual installed products in separate Workers", async () => {
  const { keys, actors, workspaces } = await parties();
  const service = "local-billing";
  const mf = new Miniflare({
    cf: false,
    logRequests: false,
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: "local-merchant",
          compatibilityDate: "2026-12-01",
          manifest: await worker("sdk-meter"),
          env: { BILLING: { type: "worker", worker: service }, ACCESS: { type: "text", value: JSON.stringify(actors) } },
        },
      },
      {
        config: {
          name: service,
          compatibilityDate: "2026-12-01",
          compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
          manifest: await worker("sdk-billing", ["node:*"]),
          env: {
            DB: { type: "d1", id: "00000000-0000-4000-8000-000000000013" },
            ISSUER: { type: "text", value: ISSUER },
            KEYS: { type: "text", value: keys },
          },
        },
      },
    ],
  });
  try {
    const db = (await mf.getD1Database("DB", service)) as unknown as D1Database;
    await migrateBilling(db);
    for (const [i, { id }] of workspaces.entries()) {
      // Opening rows in the isolated test store. Neither Worker accepts a payment or import.
      await db.batch([
        db
          .prepare("INSERT INTO wallets(org_id,balance_micros,held_micros,created_at,updated_at) VALUES(?,12000,0,0,0)")
          .bind(id),
        db
          .prepare(
            "INSERT INTO ledger(id,org_id,kind,amount_micros,held_delta_micros,balance_after,held_after,created_at) VALUES(?,?,'import',12000,0,12000,0,0)"
          )
          .bind("led_" + String(i + 1).repeat(24), id),
        db
          .prepare(
            "INSERT INTO budgets(id,org_id,subject_kind,subject_id,period,per_action_micros,set_by,updated_at) VALUES(?,?,'agent','agt_report001','day',4000,'local',0)"
          )
          .bind("bdg_" + String(i + 1).repeat(24), id),
      ]);
    }
    const results = await Promise.all(
      actors.map(async (_, i) => {
        const reply = await mf.dispatchFetch("https://merchant.example.org/" + i);
        const result = (await reply.json()) as Result;
        expect(reply.status, JSON.stringify(result)).toBe(200);
        return result;
      })
    );
    const credits = new Set<string>(),
      holds = new Set<string>();
    for (const row of results) {
      expect(row.twins.filter((x) => !x.replayed)).toHaveLength(1);
      expect(new Set(row.twins.map((x) => x.entry.id)).size).toBe(1);
      expect(row.changed).toEqual({ state: "conflict" });
      expect(row.lost).toBe(true);
      expect(row.closed).toMatchObject({
        state: "current",
        hold: { state: "released", capturedMicros: 2000, remainingMicros: 0 },
      });
      expect(row.receipt).toMatchObject({
        state: "recorded",
        kind: "capture",
        hold: row.closed.hold,
        entry: { micros: 1000 },
      });
      expect(row.before).toMatchObject({
        state: "recorded",
        kind: "capture",
        entry: row.original.entry,
        hold: row.closed.hold,
      });
      expect(row.refusal).toEqual({ state: "refused", code: "over_per_action_cap" });
      expect(row.calls.filter(([kind]) => kind === "submit.capture")).toEqual([
        ["submit.capture", 201],
        ["submit.capture", 201],
      ]);
      expect(row.calls.filter(([kind]) => kind === "inspect.capture")).toHaveLength(2);
      holds.add(row.hold.hold.id);
      for (const a of [row.twins[0]!, row.original, row.receipt]) credits.add(a.entry.id);
    }
    expect(holds.size).toBe(4);
    expect(credits.size).toBe(12);
    for (const { id } of workspaces) {
      expect(await db.prepare("SELECT balance_micros,held_micros FROM wallets WHERE org_id=?").bind(id).first()).toEqual({
        balance_micros: 7400,
        held_micros: 0,
      });
      expect(
        await db
          .prepare(
            "SELECT count(*) AS n, sum(amount_micros) AS balance, sum(held_delta_micros) AS held FROM ledger WHERE org_id=?"
          )
          .bind(id)
          .first()
      ).toEqual({ n: 11, balance: 7400, held: 0 });
      expect(await db.prepare("SELECT count(*) AS n FROM requests WHERE org_id=?").bind(id).first()).toEqual({ n: 8 });
    }
  } finally {
    await mf.dispose();
  }
}, 90_000);
