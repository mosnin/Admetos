# 0018 Continue with Google

Status: accepted (2026-12-07)

## Context

Sign-in is an email code (ADR 0014). It is safe and works for every address, but it costs an email and a trip to the inbox on every new device. Most people who arrive at Admetos already have a Google account open in the same browser, and many of the teams we serve run on Google Workspace. One button there removes the inbox trip without making Google a requirement.

Admetos Accounts stays the only login (ADR 0001): every product still signs in through Accounts and gets Accounts' tokens. Google is an upstream of Accounts, never a second issuer that products see.

## Decision

- **Google is an optional OpenID Connect upstream.** On only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set as Worker secrets. Without them there is no button and the routes answer 404, so a deployment without Google looks exactly as before.
- **Our own small relying party, not Better Auth's social sign-in.** `apps/accounts/src/google.ts` does authorization code with PKCE S256, `state` and `nonce`, and verifies the ID token itself with `jose` against Google's published keys (5 second deadline, kept an hour per isolate): RS256, issuer, audience, expiry and nonce, and `email_verified` must be `true`. The pages own the flow (`/login/google`, `/login/google/callback`), so the same-origin check, the network limits, the audit log and two-step verification apply exactly as they do to codes and passwords. Better Auth's social routes (`/sign-in/social`, `/callback/*`) would be a second way in with its own rules, the thing ADR 0014 closed.
- **The round trip is bound to the browser and used once.** The state names a verification row holding the nonce, the verifier and where to resume; it is consumed before the code is exchanged. The browser holds the state in a signed, HttpOnly, SameSite=Lax cookie (`__Host-` on https), and the callback refuses a state that is not that cookie's. Where to resume never travels through Google.
- **Accounts link by verified address.** The Google account (`sub`) is linked to the Admetos account with the address Google verified, or to a new account made exactly as a code sign-in makes one: verified, unnamed until `/welcome`, with its personal workspace (the same user hook). The link is kept (`account`, provider `google`), so a later sign-in finds the account by `sub`. An unverified account with that address is handled as a code handles it: what nobody proved (its password, its sessions) is removed before the person is signed in.
- **Signing the account in is server-only.** `upstreamSignIn` in `auth.ts` has no HTTP route; only the callback calls it, after the ID token verified. Nobody can name an address and get a session without Google's signature.
- **Scope is `openid email`.** We do not ask for the profile; the name is asked on `/welcome` like every new account, and the photo is not used.

## Consequences

- An Admetos account can be taken over by whoever controls the Google account with its address. That is the same trust as the email code and the reset code (the mailbox proves the account), now delegated to Google's verification of the address. For Google Workspace domains the domain's administrator controls those accounts; that matches how they control the mailboxes.
- A sign-in through Google depends on Google being reachable. The email code stays on the same page, so an outage at Google costs a button, not access.
- Two new secrets per deployment, and a redirect URI (`<ISSUER>/login/google/callback`) registered in the Google Cloud console.
- Products see nothing new: the same tokens, the same `email_verified`, the same `org`.

## Rejected

- **Better Auth's `socialProviders.google`.** It works, but it brings JSON routes outside the pages, its own account-linking rules and its own session creation, which would have to be fenced off the way ADR 0014 fenced the JSON sign-in routes. Owning a small module is less work than keeping that fence.
- **Trusting Google's ID token from the browser (One Tap, `id_token` response type).** A token handed to the page is replayable by anything that sees it. The code flow with PKCE keeps the token between Accounts and Google.
- **Asking for `profile` to prefill the name.** The name page is one field, and a prefilled name is one people do not read. Every account gives its name the same way.
- **A list of providers (Microsoft, Apple, GitHub) now.** Each is one more upstream to keep honest. Google covers most of the people and workspaces we see; the shape here (an upstream module, two routes, one server-only sign-in) is what the next one would copy when it earns its place.
