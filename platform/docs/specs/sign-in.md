# Sign-in spec

Admetos Accounts is the only login (ADR 0001). This covers what a person or a machine goes through before a token exists. Token shapes: `specs/tokens.md`.

## Signing in (ADR 0014)
Email first, like Google Workspace: one field, then a code by email. Google is the one other way in, when configured (below). Code: `apps/accounts/src/app.ts` (routes), `pages.ts` (pages), `auth.ts` (Better Auth's `emailOTP`, `twoFactor` and `haveIBeenPwned` plugins).

1. `/login` asks for an email address and nothing else ("Continue").
2. It always sends a 6-digit code and shows "Enter the code we sent to <email>", whether or not the address has an account. The page, its status and the email are the same either way; asking for a code creates nothing.
3. The right code signs the person in. For a new address it creates the account, already verified (the code proves the mailbox), and its personal workspace.
4. A new account is asked its name on `/welcome` (required, never prefilled). The personal workspace takes it: "<Name>'s workspace".
5. With two-step verification on, the authenticator code or a backup code is asked next (`/login/two-factor`). There is no session until it is given.
6. The flow resumes where it started: the original `/oauth2/authorize` request (re-signed by the provider, so the 5-minute signed page query never expires mid-sign-in, and without `prompt=login` or `max_age` once the person has just signed in), or the `next` path of a non-OAuth page such as `/device`.

Codes:
- 6 digits, stored hashed, valid 10 minutes, single use. 5 wrong tries end the code: after that even the right one is refused ("Too many tries. Send a new code.").
- "Send a new code" works at most once a minute per address; a new code replaces the old one. At most 10 codes per address and 100 per network address an hour (sign-in, verification and reset codes together; the network cap allows for a shared office); past that the page says "Too many attempts".
- Codes travel only in the email and in form posts. They never appear in a URL, and nothing logs them (the localhost console mailer excepted, below).
- The email: subject "<code> is your Admetos code"; text with the code alone on the first line, what it is for, "It expires in 10 minutes.", and what to do if it wasn't you. The HTML body is the same words, centered, in the system font, the code large and spaced. No links, images or tracking in either.

### Sign-in providers on admetos.si

Access presents the issuer's available providers with their official marks on both sign-in and sign-up. Both buttons use native form posts. The provider sees only the Admetos callback. Accounts keeps the initiating app's authorization request in a single-use verification record and resumes it through `/oauth2/authorize` after any required welcome or two-step verification. Direct sign-in continues to the dashboard.

- **AgentID** uses [AgentMail's Better Auth helper](https://github.com/agentmail-to/agentid-better-auth) with [open-client authentication](https://www.agentid.com/docs/open-clients). The client ID is the configured HTTPS origin. The production callback is `https://admetos.si/login/agentid/callback`. Only `openid email` are requested. Set `AGENTID_ENABLED=false` to disable it or `true` to opt in another configured HTTPS issuer.
- **Google** needs a Web application OAuth client in the Admetos Google Cloud project. Register exactly `https://admetos.si/login/google/callback` for production. Store `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` together as secrets on `admetos-accounts`. The button is enabled by those bindings. Don't commit values or reuse another product's credentials.

AgentID discovery runs only for AgentID sign-in. The exchange uses S256 PKCE and a signed browser state cookie. Better Auth verifies the ID token with the issuer's keys and checks its audience and expiry. AgentMail matches the userinfo subject to that token. Both sources must confirm the same verified inbox. The subject identifies a separate Admetos account. A conflicting email must use the existing sign-in method. No owner scopes, provider tokens or delegated agent permissions are saved.

Continue with Google (ADR 0018), optional:
- On only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (Worker secrets; the Google OAuth web client's redirect URI is `<ISSUER>/login/google/callback`). Without them `/login` has no button and `/login/google` and `/login/google/callback` answer 404. Code: `apps/accounts/src/google.ts` (the upstream), `app.ts` (the two routes), `auth.ts` (`upstreamSignIn`, server-only).
- `/login` offers "Continue with Google" when both credentials are configured. It posts to `/login/google` (same origin only), carrying the page's `next` or OAuth request, so `/install?app=<id>`, `/device` and an app's sign-in all resume after Google exactly as after a code.
- `/login/google` makes a `state`, a `nonce` and a PKCE verifier (S256), keeps them for 10 minutes with where to resume (a verification row named by the state, single use), sets the state in a signed, HttpOnly, SameSite=Lax cookie (`__Host-google_state` on https) and sends the browser to Google with `scope=openid email` and `prompt=select_account`. Nothing about where to resume goes to Google. At most 30 starts per network address in 10 minutes.
- `/login/google/callback` refuses unless the query's `state` equals this browser's signed cookie and names a live round trip, which it consumes before anything else: a replayed callback, someone else's callback URL, or one older than 10 minutes reads "That took too long. Start again." Cancelling at Google returns to `/login` with nothing said.
- The code is exchanged at Google's token endpoint (5 second deadline) with the verifier, and the ID token is verified against Google's keys (fetched with a 5 second deadline and kept for an hour per isolate; an unknown key id fetches again): RS256, issuer `https://accounts.google.com` or `accounts.google.com`, audience our client id, unexpired (60 seconds of skew), and our `nonce`. Any failure reads "Google sign-in didn't work. Try again."; `email_verified` not `true` reads "Google hasn't verified that email. Continue with email instead." and creates nothing.
- The account is the one already linked to that Google account (`account` row, provider `google`, keyed by Google's `sub`); else the one with that address, which is then linked; else a new one, made exactly as a code sign-in makes it: verified, without a name (asked on `/welcome`), with its personal workspace. An account with that address that is still unverified loses its password and sessions first, as on a code sign-in, since nobody had proven the mailbox before.
- Then it is a first factor like the code: two-step verification, when on, is asked next and there is no session until it is given; then `/verify`, `/welcome` and the resume as above.
- Failures are counted per network address with the other sign-in failures (50 in 15 minutes, then "Too many attempts") and audited as `sign_in.failed` with kind `google` and the reason (`state`, `token_exchange`, `id_token`, `nonce`, `email_unverified`); a success is `sign_in` with method `google`.

Turnstile, optional:
- On only when both `TURNSTILE_SITE_KEY` (var) and `TURNSTILE_SECRET_KEY` (secret) are set, from the widget `infra/cloudflare` creates. Without them the pages carry no widget, load no script, and nothing below happens. Code: `apps/accounts/src/turnstile.ts` (the `HumanCheck` port and Turnstile behind it), `app.ts` (where it is asked), `pages.ts` (the widget).
- `/login` and `/login/password` draw the widget inside the form, and only those pages let `https://challenges.cloudflare.com` load a script and a frame.
- `POST /login` (which sends the code, and so signs a new address up) and `POST /login/password` verify the token server-side at Cloudflare's siteverify (5 second deadline, with the caller's address) before a code is sent or a password checked. A pass for another host, a refusal, no token or no answer all read "We couldn't confirm you're a person. Try again." (400), and nothing is sent or counted.
- A passing `POST /login` also sets a signed, HttpOnly cookie (`__Host-human_pass`, 15 minutes) bound to that address. "Send a new code" (`POST /login/resend`) sends one only with it, for the same address; without it the person is back on the email step with the same message (400), and nothing is sent.
- The code itself, two-step verification, Google and `/forgot` are not asked: they follow a step that was, or have their own limits.

Passwords are optional:
- "Use a password instead" on the code page opens `/login/password` (email and password). A wrong password, an unknown address and an account without a password all read "Wrong email or password".
- A password is set or changed on the account page (`/`), at least 10 characters. Changing it takes the current one and ends the other sessions. New passwords are checked against Have I Been Pwned (only the first 5 hex characters of the SHA-1 leave the server); if the service cannot be reached, no password is set.
- A forgotten password is reset with an emailed code (`/forgot`, below); that also works for an account that never had a password.

Email verification:
- Code sign-in verifies the address. An account that is still unverified (made with a password before codes, or by the server API) is stopped at `/verify` before org selection or consent: "Confirm your email", a code is sent, and "Send a new code" works at most once a minute. `/device` sends them there too; the token endpoint refuses as a backstop.
- A password reset by code also verifies the address (it proves the mailbox).

Two-step verification (optional, per person):
- Turned on from the account page: the key is shown as text with the `otpauth://` setup link (no QR service is called), the first code from the authenticator app confirms it, and 10 backup codes are shown once. With a password, the password is asked first. Turning it on replaces the session.
- Then every sign-in, by code or by password, OAuth included, asks for the authenticator code or a backup code after the first step. A backup code works once. 5 wrong codes end the challenge ("That took too long. Start again."); the challenge lasts 10 minutes. Trust-this-device is not offered.
- Turned off from the account page with a current authenticator code, a backup code or the password; at most 5 tries per 15 minutes.

Guessing limits (`apps/accounts/src/limits.ts`, `security.ts`), on top of the per-code tries above:
- Wrong passwords, wrong sign-in and verification codes, wrong authenticator and backup codes, and wrong reset codes are each counted per account and per network address: at most 10 failures per account and 50 per address in any 15 minutes, as a sliding window (no window edge to wait for). Authenticator and backup codes share one count.
- The account is the address as typed for passwords and codes, and the account behind the sign-in challenge for two-step codes. An address without an account is counted exactly like one with an account, and past either limit every answer is "Too many attempts" (429), so a lockout says nothing about whether the account exists. Success does not reset the count.
- The counts live in D1 (`rateLimitHit`), not in a Worker's memory, so they hold across every isolate and deploy. Code sending, registrations, device lookups, invitations and turning two-step verification off use the same store. A cron deletes expired rows.
- The two-step challenge cookie that names the account is checked against its signature here, with the secret Better Auth signs it with, before the count is taken; a forged or unsigned value, or the cookie sent twice, is refused ("That took too long. Start again.") and counted against the network address, and no code is checked. So the account a wrong code counts against cannot be changed by the client.
- Every failure and every refusal is an audit row (`specs/console.md`, "Audit log").

Over HTTP only the pages exist. Better Auth answers by allowlist (`servedByBetterAuth` in `app.ts`): discovery and keys (`/.well-known/*`), the OAuth and OpenID Connect endpoints apps and MCP clients use (`/oauth2/authorize`, `token`, `register`, `userinfo`, `revoke`, `introspect`, `end-session`, `/device/code`), a person's own session and grants (`/get-session`, `/sign-out`, `/revoke-session`, `/revoke-sessions`, `/revoke-other-sessions`, `/oauth2/get-consent`, `/oauth2/get-consents`, `/oauth2/delete-consent`), joining, leaving and deleting a workspace (`/organization/accept-invitation`, `leave`, `delete`, through the same hooks as the console), `/ok` and `/error`. Every other Better Auth route (sign-up, sign-in, codes, verification, password reset and change, two-factor, `/update-user`, workspace settings, invitations, members and roles, client management) answers 404 as an unknown path; the pages reach the ones they need server-side with their own limits, checks, mail and audit. A new Better Auth route is closed until it is added; `test/http-surface.test.ts` lists what is open. Every page post must come from the issuer's origin. A page's `next` is parsed as a browser parses a Location header and only a same-origin path, query and fragment is kept; a backslash or a control character refuses it.

## Password reset (ADR 0014, "Decisions")
By emailed code, like sign-in. There is no reset link.

1. `/forgot` asks for an email address ("Reset your password", "Continue").
2. It always answers with the same next page, after a 1 second floor, whether or not the address has an account: "Enter the code we sent to <email>", a "Code" field and a "New password" field, and "Send a new code". A code is emailed only to an address with an account (Better Auth's `/email-otp/request-password-reset`), within the sign-in code limits above (once a minute, 10 per address and 100 per network address an hour). An address without an account is given a code nobody knows, with the same lifetime and tries, so wrong, expired and used-up codes read the same for it.
3. `/reset` takes the address, the code and the new password (`/email-otp/reset-password`). The code is the same kind as a sign-in code: 6 digits, 10 minutes, single use, 5 tries. A wrong, expired or used-up code reads as on sign-in; an address without an account reads as a wrong code. The new password is at least 10 characters and checked against Have I Been Pwned; if the service cannot be reached it is not set. A refused password keeps the code.
4. A reset ends every session of the user, which sends back-channel logout to each app that received tokens in them, and revokes every refresh token of the user, `offline_access` included. It gives an account without a password its first one and marks the address verified.
5. It does not sign anyone in: it ends on "Password changed" with a link to sign in, so two-step verification, when on, is still asked at the next sign-in.

The email: subject "<code> is your Admetos code", "Enter it to reset your Admetos password. It expires in 10 minutes.", "If you didn't ask for this, you can ignore this email.", no links. A reset link sent before this change opens `/reset`, which says "This link no longer works" with "Send a new code" (to `/forgot`).

## Deleting an account (ADR 0020)
Deleting the account asks for a fresh code by email, whatever else the person has signed in with: a session alone never deletes an account. `specs/console.md` ("Your data") has what deleting does.

1. "Email me a code" on `/` (under "Your data", "Delete account") posts to `/account/delete`. It is refused, with no code sent, while the person is the only owner of a workspace that has other members.
2. The code: 6 digits, stored as its hash with the tries used (`verification`, identifier `erase-account-<user id>`), 10 minutes, single use, 5 wrong tries end it. Asking again replaces it. It is sent within the sign-in code limits (once a minute, 10 per address and 100 per network address an hour), and wrong codes count toward the guessing limits (kind `erase`, per account and per network address).
3. `/account/delete/confirm` takes the code, then deletes (Better Auth server-only endpoint `eraseAccount`; it has no HTTP route) and answers "Account deleted" with the session cookie cleared.

The email: subject "<code> is your Admetos code", "Enter it to delete your Admetos account. It expires in 10 minutes.", "If you didn't ask for this, someone else may be signed in as you. End the sessions you don't recognize on your account page.", no links.

## Agents and CLIs: device authorization (RFC 8628)
For anything that cannot receive a browser redirect. The app declares `auth.native` in its manifest, which registers a public client (no secret) with the device grant.

1. The device POSTs `client_id`, `scope` (and optionally `resource`) to `device_authorization_endpoint` (`/device/code`). Without `resource` the app's own audience is used.
2. It shows `user_code` and `verification_uri` (`/device`), or opens `verification_uri_complete`. Codes last 10 minutes; poll every 5 seconds.
3. The person signs in if needed, enters the code, sees the app and scopes, picks the workspace (their personal workspace or another they belong to), and allows or denies. Approval exists only on this page; the plugin's JSON approve/deny and first-party session-token routes answer 404. Code lookups are limited to 10 per user per 10 minutes.
4. The device polls `/oauth2/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code`, `client_id`: `authorization_pending`, `slow_down` (add 5 seconds to the interval), `access_denied`, `expired_token`, or the tokens. A code is single use.

SDK: `deviceLogin({ clientId, scopes, appId, prompt })` from `@admetos/sdk/auth` does steps 1, 2 and 4.

## Native apps: loopback redirects (RFC 8252)
`auth.native.redirectUris` lists `http://127.0.0.1/<path>` or `http://[::1]/<path>`, registered without a port. The native client may then redirect to that URI on any port the app binds; host, path and scheme must match exactly (`localhost` and `https` loopback are refused). Web clients always match exactly, so a loopback URI never works for them. The native client is public: PKCE S256 is required and the code is exchanged with `client_id` alone.

## Email delivery
Port `Mailer` (`apps/accounts/src/mailer.ts`): `send({to, subject, text, html?, tag})`. Postmark (transactional API, "outbound" stream) when the `POSTMARK_TOKEN` secret and `MAIL_FROM` var are set. On a localhost issuer without them, messages (codes and invitation links included) go to `console.info`. Anywhere else sending fails closed with `email is not configured`, and no code or link is logged.
