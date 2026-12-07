# 0013 A manifest's subscriptions exist once the app is installed

Status: proposed (2026-12-07). Needs a founder decision before it is built: it adds a second webhook signature.

## Problem

A manifest declares `events.subscribes` (filter + endpoint), and installing the app creates nothing. Each app must mint a machine token and call `POST /v1/subscriptions` for every org it is installed in. It must also keep the secret the bus returns once, seal it at rest, and re-run all of this when an org installs it. Operate does exactly this (`admetosSubscriptions.ensure`, an AES key of its own, a reconcile command). Every other app would have to write the same code. The declaration in the manifest promises something the platform does not do (`docs/demo.md`, gap 5).

The hard part is the secret, not the call. The bus makes a secret per subscription and returns it once, to whoever created the subscription. If Accounts creates the subscription at install time, it then holds a secret that only the app should hold. Handing it over needs a callback endpoint on every app, authentication for that callback, retries, and a secret in transit.

## Decision (proposed)

Take the secret out instead of moving it.

1. **Installing creates the subscriptions.** When an installation becomes active (install, reinstall), Accounts reconciles the bus for (org, app) against the manifest's `events.subscribes`:
   - it creates the subscriptions the manifest declares and the bus lacks;
   - it disables the manifest subscriptions the manifest no longer declares.

   Removing the installation disables all of them.

   The rows are marked `source = manifest`. Subscriptions the app created itself through the API are never touched. Accounts calls the bus with a token it signs for the app (`app` = the manifest id, `events:subscribe`, the installing org), the way it signs the console's bus token. The bus checks it exactly as it checks the app's own machine token.
2. **Manifest subscriptions are signed with a key, not a secret.** For a `source = manifest` row the bus signs each delivery with an ES256 key. The JWKS is published at `https://events.admetos.com/.well-known/jwks.json`. The header is:

   `admetos-signature: t=<unix>,kid=<key id>,es256=<base64url signature over t + "." + body>`

   It sits beside today's `v1=<hmac>` form, which API subscriptions keep. `verifyWebhook` in the SDK accepts either: a secret for `v1`, or the bus's JWKS for `es256`. The 5-minute window and dedupe on `id` are unchanged. No secret is created, returned, sealed or rotated per subscription. Key rotation is a JWKS change.
3. **An endpoint must be the app's.** A manifest is refused when a `subscribes[].endpoint` host matches none of its `redirectUris` hosts, the same rule `backchannelLogoutUri` already follows. Without this rule, an app could point an org's events at someone else's server.

## Rejected

- **Deliver the secret to the app** (a signed `installUrl` callback). It adds an endpoint, authentication and retry logic to every app, and a secret crosses the network for each org.
- **Let the app subscribe itself when it hears "installed".** Hearing that event already needs a subscription, and it leaves the boilerplate in every app.
- **One shared HMAC secret per app** (handed over once at registration). One leak exposes every org's deliveries to that app, and rotating it touches every row.

## Consequences

- An app that declares subscriptions does nothing to get them. To receive events it needs:
  - its endpoint;
  - `verifyWebhook` with the bus's JWKS.
- Operate could delete `admetosSubscriptions` and `ADMETOS_WEBHOOK_SECRET_KEY`, and verify with the JWKS instead.
- Asymmetric signing costs more CPU per delivery than HMAC. At the bus's rates this is negligible, and it is measurable on the queue consumer.
- A manifest change takes effect for an org at its next install or reinstall, as scopes already do (ADR 0010). Reconciling every org when an operator updates a manifest is a separate decision.

## Founder calls

1. Accept the second signature form, or keep HMAC only and solve the hand-over instead?
2. Should API-created subscriptions move to `es256` too (one form, eventually)?
3. The endpoint-host rule: no first-party manifest declares `subscribes` today (Operate subscribes through the API), so nothing breaks now. An app that receives events on a host it doesn't sign in on would need that host added to its redirect URIs. Is that acceptable?
