# Set up a webhook

[Create a project](project.md) · [Choose subscribers](webhooks.md) · [Use a pull worker](consumers.md)

A workspace installs your app. You want a signed notice when a member leaves. The receiver may be called before the setup response reaches your server. **Prepare the endpoint, store its key, then activate the exact registration.** Only the last step permits delivery.

Run `npm run demo:webhook` in an installed Field Notes project. Its first signed event ends a membership. The activation response then disappears. A status read confirms activation and a duplicate has no further effect. The demo uses the installed SDK with an in-memory vault, a test issuer and a simulated Events service. The [service replay](verification.md) also runs the Worker and local D1.

## Two decisions by the host

1. **Should this endpoint receive these events?** Review the manifest, current Accounts installation, exact filter and HTTPS destination. Deploy the receiver. Give the setup process direct app credentials for the Events audience and `events:subscribe`. A person, model or agent may propose a change for review. Keep credentials, setup, keys and retirement on the trusted backend.
2. **Can every receiver authenticate a delivery now?** Use a private vault shared by the intended receivers. Require an atomic insert of the entire entry and a successful read through the receiver's access path. Save the public binding in your provisioning record before activation. A successful write on a single process cannot establish that a regional replica can read it.

```text
Host                         Events                     Receiver
prepare target ────────────► private pending row
                ◄─────────── binding and key once
save private key ─────────────────────────────────────► readable
confirm binding and key
record binding
activate binding ──────────► active row
                              signed event ───────────► commit
                ◄─────────── response may be lost
inspect same id ───────────► active
```

The two decisions have separate owners. Events verifies the machine and the current filter grant. The SDK checks the exact manifest destination and quiet configuration. The host controls the vault, renewal, DNS, network policy and access to the actual endpoint. A custom client can request activation without keeping its key. The server cannot prove key retention at another service.

## Connect the generated notebook

Use the following module beside `src/server.ts` in the notes template. The caller supplies production storage, product access checks, issuer configuration, a trusted key service and a token provider. The server already calls `webhookInbox` and applies verified Accounts events in its store transaction.

```ts
import { ACCOUNTS_EVENT_TYPES } from "@admetos/contracts";
import {
  webhookLookup, webhookRegistry,
  type PreparedWebhook, type WebhookOptions, type WebhookVault,
} from "@admetos/sdk/subscriptions";
import { notes, webhook } from "./contract.js";
import { createService, registry, type Host } from "./server.js";

export function connect(
  host: Omit<Host, "lookup">, vault: WebhookVault,
  orgId: string, token: WebhookOptions["token"],
) {
  const { manifest } = notes;
  const lookup = webhookLookup({ manifest, endpoint: webhook, vault });
  const service = createService({ ...host, lookup });
  const registrations = webhookRegistry({
    manifest, orgId, vault, store: host.store,
    current: registry.webhookAuthority, token,
  });
  const target = manifest.events.subscribes.find(
    t => t.filter === ACCOUNTS_EVENT_TYPES.memberRemoved &&
      t.endpoint === webhook,
  );
  if (!target) throw new Error("Review the membership subscription");
  return { service, registrations, target };
}

export async function start(
  app: ReturnType<typeof connect>,
  remember: (offer: PreparedWebhook) => Promise<void>,
) {
  const offer = await app.registrations.prepare(app.target);
  await remember(offer);
  return app.registrations.activate(offer.binding);
}
```

Use `PreparedWebhook` for a stored offer and `WebhookBinding` when loading it for inspection or retirement. Save the binding as data. Keep the original review and deployment identity next to it. Serialize setup for one intended registration. Calling `prepare` twice creates two independent ids. A changed endpoint or filter requires a new review.

`WebhookVault.save` receives `{ binding, grant, secret }`. Store that as **one private entry** addressed by the full workspace, app and subscription id. Refuse replacement by a different value. `read` must return that entry or `null` for absence. Throw on an unavailable vault. Honor the supplied abort signal. A caller timeout can still leave a completed write. Reconcile orphaned entries after a failure and erase them under the host's retention policy. The public offer, status and retirement response contain no key.

## Recover without a second registration

Load the recorded binding and call `registrations.inspect(binding)`. Status is an observation. It can change after the response. Use the same generation of the original app credential for an authorized read or cleanup.

| Observation | Next action |
|---|---|
| Preparation response lost, no key saved | Leave it inactive. A preparation expires after 15 minutes. Review a new setup separately. |
| Vault write or readback failed | Keep delivery off. Check the private entry and the original preparation. The SDK never activates automatically. |
| Activation request lost, still `prepared` | Recheck the grant, expiry and receivers. Activate the **same binding**. |
| Activation response lost, now `active` | Keep receiving. The first delivery may already be committed. |
| `paused` or `disabled` | Investigate the backlog, endpoint, filter and grant. Repeating activation cannot turn it back on. |
| Capacity conflict | A rejected activation leaves the pending binding available until expiry. Free a position or wait. Recheck before trying it again. |
| Binding differs, installation changed or lookup unavailable | Stop. Reconcile against the trusted provisioning record and Accounts. Absence under a different credential cannot prove retirement. |
| Retirement response lost | Inspect the same binding. If still present, retire that exact binding again. Close local access while reconciling in-flight work. |

A transport error with `sent: true` means the request could have reached Events. Use the operation and the observed state to decide what to do. Avoid automatic retries of mutable setup calls. For a quiet watch, the initial timer covers activation. The receiver may need to handle a subsequent pause or a delayed delivery.

## Route the signed event

The `admetos-subscription` header selects one possible private key. The selector, workspace and event type are **untrusted** until verification. The selector is outside the signed body. Never authorize an action from it. A proxy must preserve the selector, `admetos-signature` and the original body bytes.

`webhookLookup` matches the entry to the app, workspace, id, exact endpoint and declared filter. The inbox authenticates the raw body with the selected secret and checks the event shape, publisher and audience. Before new work it checks the local installation lifetime in the reduction transaction. Give overlapping subscriptions the same logical consumer and exact store route if they represent one effect. A duplicate with the same event id and digest is acknowledged without repeating the effect. A different digest for that id conflicts. A different consumer can have a separate effect.

This boundary applies to the local transaction. Enqueue external work durably with its own idempotency rule. A request already sent can arrive after retirement. Use [access reconciliation](operations.md) after any delivery gap. Events offered while a registration is still pending do not wait for it. Use an authoritative snapshot or [a pull position](consumers.md) when the product must recover intervening changes.

## Separate two installation identities

Accounts can reactivate the same row. Its current **id and generation** identify the installation. A refresh leaves that pair intact. A reactivation increments the generation. Obtain it from a verified, authorized observation together with the effective grant. Provide `accountsId` and `accountsGeneration` on `registry.install` with the expected current local revision. Keep providing the generation on later refreshes. The app's own `installationId` and revision order local access and outstanding work.

The first upgrade from an unversioned local row creates a new local lifetime, as does a different Accounts generation. Reconcile membership, agent grants, sessions, pending work and receiver keys before continuing. A stale, generation-stamped removal cannot end the new lifetime. A legacy removal without a generation can still close access conservatively. Reconcile with Accounts. Never grant access from a removal notice or from an incoming token alone.

To introduce this path on a running service, follow the [ordered rollout](operations.md). For wire fields, limits and status codes see the [application protocol](protocol.md).
