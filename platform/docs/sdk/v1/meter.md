# Check an application charge

[Build a product](quickstart.md) · [Host an agent](residents.md) · [Wire contracts](protocol.md) · [Verification](verification.md)

A report generates seven rows. The product has permission to charge 100 micros per row. Billing saves the debit. The reply disappears. **Inspect the saved request before deciding what to do next.** Resubmission can spend money. Reading a receipt cannot.

Use `@admetos/sdk/meter` on a confidential backend. The kit exercise uses a local stand-in with synthetic amounts. No external services or payment setup are required. Deploy both meter routes on your Billing service before switching a product over. An older deployment can return 404. Stop there. Never use a charge as a test of availability.

## Bind one product and workspace

Declare `wallet:charge`, have the product registered in Accounts and get the workspace administrator's installation grant. Use the stable organization id. The backend has a separate machine grant for `urn:admetos:billing`. The client needs no access to the wallet summary or ledger list. An agent never needs that machine token.

The host owns the tariff, work id and the specific decision to spend. Take the agent id from a verified Govern principal. Pass `null` for a product acting directly. Reject a missing or unverified agent on an agent route. Never accept an actor, price, alternate issuer or service address from model arguments.

```ts
import { appToken } from "@admetos/sdk/auth";
import {
  METER_GRANT, productMeter, type ProductMeterOptions,
} from "@admetos/sdk/meter";

type Config = Omit<ProductMeterOptions, "token"> & {
  issuer: string;
  clientId: string;
  clientSecret: string;
};

export function meterFor(config: Config) {
  const { issuer, clientId, clientSecret, ...host } = config;
  return productMeter({
    ...host,
    async token(signal) {
      const result = await appToken({
        issuer, clientId, clientSecret, signal,
        org: host.orgId, fetch: host.fetch,
        resource: METER_GRANT.resource,
        scopes: [...METER_GRANT.scopes],
      });
      return result.access_token;
    },
  });
}
```

Supply `grant` from the product's installation directory. Mint a distinct lifetime on reinstall. Increase the revision whenever locally relevant permissions change. Accounts can reuse a row id across generations. The product checks the exact live grant and job in `authorize({ mode, phase, plan }, signal)`. Allow an inspection and a submission independently. Compare the whole frozen plan with the trusted record. A cached bearer can remain valid after uninstall.

The check runs before token acquisition, before dispatch and before returning a result. Keep it free of side effects. If the decision changes after dispatch, the host can lose access to the answer while the charge still succeeds. Keep the original plan for review by the authorized operator.

## Submit a reviewed price once

One credit is 1,000 micros. One million micros is one US dollar. Use a positive integer in exactly one unit. Quantity is an exact decimal string for reporting. The product calculates the price. A key names one request within `(orgId, appId)` across usage, holds and captures. Use a new, durable product operation id per priced step, including across installation lifetimes.

```ts
import type { MeterPlan, ProductMeter } from "@admetos/sdk/meter";

type ApprovedReport = {
  id: string;
  rows: number;
  priceVersion: "v1";
};

type Journal = {
  // Atomically verify the job, price and actor, save this exact
  // plan and claim its one dispatch. Existing keys stop here.
  claim(report: ApprovedReport, plan: MeterPlan): Promise<boolean>;
};

export async function chargeReport(
  meter: ProductMeter, report: ApprovedReport, journal: Journal,
) {
  if (report.priceVersion !== "v1" ||
      !Number.isSafeInteger(report.rows) ||
      report.rows < 1 || report.rows > 10_000) {
    throw new Error("Review the report price");
  }
  const plan = meter.prepare({
    kind: "usage", meter: "report.rows",
    idempotencyKey: "report." + report.id,
    micros: report.rows * 100,
    quantity: String(report.rows),
  });
  if (!await journal.claim(report, plan)) return { state: "review" } as const;
  return meter.submit(plan);
}
```

Pass a reviewed immutable report from the owner. Keep the claim and exact plan in a durable transaction at the job's writer. Record any returned refusal or receipt against that claim. A key in memory or an id chosen by the caller cannot enforce this rule between workers. The SDK sends at most once per call. Treat a crash after claiming as uncertain even if the process never reached the network.

## Read after a restart

Read the saved plan from private storage. It contains the service, installation and normalized action, including any description. It contains no bearer. Protect these records from changes and disclosure. `restore` checks the client binding and shape. Only the owner's journal can establish which plan was approved.

```ts
import type { ProductMeter } from "@admetos/sdk/meter";

export async function findReportCharge(meter: ProductMeter, saved: unknown) {
  const plan = meter.restore(saved);
  if (plan.request.action.kind !== "usage") throw new Error("Expected usage");
  const seen = await meter.inspect(plan);
  if (seen.state === "recorded" && seen.kind === "usage") {
    return { state: "paid", entryId: seen.entry.id } as const;
  }
  return { state: "review", observed: seen.state } as const;
}
```

| Observation | What the owner can conclude |
| --- | --- |
| `recorded` usage or capture | Billing has a debit for this exact request. Retain its entry id. A later reversal is a separate ledger event. |
| `recorded` hold | The reservation exists or existed. Check its current state, remaining amount and expiry. A replay cannot authorize a new provider run. |
| `unseen` | The read found no matching key yet. A delayed request can land. A previous refusal can also leave no row. Keep the work claim. |
| `conflict` | The key belongs to another action or body. Reconcile the original record. Stop automation. |
| `current` | A release has no independent key. The answer describes a hold and cannot say who closed it. |
| `refused` on submit | The bound refusal covers this attempt. It cannot rule out other attempts. Reassess permission before any new decision to spend. |

Changing credits to equivalent micros, changing `"1.00"` to `"1"`, editing a description or reusing a key on another action can change the request. Capture and release must name the same agent as the hold. A different or inaccessible hold can yield 404. Missing permission, throttling, invalid replies, timeout and delivery errors throw `AdmetosError`. A submitted call with `sent === true` may have committed. Respect `retryAfterMs`, avoid automatic submission and never fall back to an unbound endpoint.

## Reserve for an agent

Use a `hold` for an approved maximum. Use a separate `capture` key per priced step. A final capture closes the reservation and releases any unused portion. Use `release` to close the unused remainder after all outstanding work has settled. Budget reservations belong to their original windows. An expired reservation may still read `open` until the sweep. Compare its expiry with a trusted clock and leave time for execution.

In the monorepo, `@admetos/residents/meter` is an opt-in wallet port for one resident principal in one organization. Choose it only with a durable `save` callback and a current owner decision. The existing `billingWallet` stays available. The private adapter accepts a fresh reservation, checks the current hold before each paid step, then records the provider call in the turn store. A successful response carries the cost into the local budget before capture. The adapter can inspect a lost capture once. Provider failures, late captures and unresolved replies leave an indeterminate turn outside the automatic retry queue.

| Last durable phase | Recovery |
| --- | --- |
| `calling` | Ask the provider about the original work. A checkpoint can precede the actual send. Preserve the reservation. |
| `capturing` | Read the exact capture in the private journal. A pending step can precede journal insertion. Check delivery and any provider receipt before settling. |
| `accounted` | Close unused funds if there is no later step in flight. Never rerun the paid step solely because the host restarted. |

The provider and Billing commit independently. Enforce model limits at the provider. A provider can report a price over the reservation or fail to return its usage. The wallet can decline that price after work has happened. The host keeps such a turn for reconciliation. Unresolved holds can expire and release funds. Include these in a recovery queue with a human owner.

## Size the recovery path

A receipt follows an indexed request to its entry and, for a capture, its current hold. A usage observation reads two rows, a capture reads three and an absent key returns none. A release inspection reads one hold. Two equal captures on the same reservation still have distinct ledger ids. [Read the measurements](verification.md) before setting a recovery budget.

Calls have a ten-second default deadline. A client admits four concurrent calls per mode by default and up to 64 by configuration. Local submissions sharing a request key or modifying the same hold cannot overlap on that client. A stuck transport keeps its slot. Resuming elsewhere still needs the owner's durable claim. Keep inspection capacity separate from new business. Bound parallelism and use fair queues per workspace and app.

Moving report records across cells does not divide a wallet. Billing remains the single authority for its workspace balance and budget counters. The healthy default limiter allows an initial burst, then refills continuously. Each principal gets 300 reads and 1,200 metering operations per minute per workspace. The workspace shares 600 reads and 3,000 metering operations per minute. A one-step resident turn uses one hold check, one reservation, one capture and one release. The long-run quota is at most 300 such turns per minute for a single app before other reads, contention or service limits. Actual service capacity needs a separate test. Each 429 carries a retry delay. Follow it even if the simulated refill time is shorter.

## Run the local checks

From the [developer kit](kit.md) after installing Field Notes, run these commands. The first compiles all three examples and exercises a lost reply and the portable response pairs. The second independently checks retained SQLite measurements without creating a database.

```sh
node checks/sdk-meter-guide.mjs field-notes
python3 -IBS checks/sdk-meter-evidence.py
```

The [request](../../../schemas/meter-request.v1.schema.json), [reply](../../../schemas/meter-reply.v1.schema.json) and [refusal](../../../schemas/meter-refusal.v1.schema.json) describe the envelope shapes. Follow the [protocol](protocol.md) for defaults, request binding and state checks. The SDK never opens a top-up, forwards payment instructions or automatically switches a product's billing path.
