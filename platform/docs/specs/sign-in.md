# Sign-in spec

Admetos Accounts is the only login (ADR 0001). This covers what a person or a machine goes through before a token exists. Token shapes: `specs/tokens.md`.

## Signing in (ADR 0014)
Email first, like Google Workspace: one field, then a code by email. Code: `apps/accounts/src/app.ts` (routes), `pages.ts` (pages), `auth.ts` (Better Auth's `emailOTP`, `twoFactor` and `haveIBeenPwned` plugins).

1. `/login` asks for an email address and nothing else ("Continue").
2. It always sends a 6-digit code and shows "Enter the code we sent to <email>", whether or not the address has an account. The page, its status and the email are the same either way; asking for a code creates nothing.
3. The right code signs the person in. For a new address it creates the account, already verified (the code proves the mailbox), and its personal space.
4. A new account is asked its name on `/welcome` (required, never prefilled). The personal space takes it: "<Name>'s space".
5. With two-step verification on, the authenticator code or a backup code is asked next (`/login/two-factor`). There is no session until it is given.
6. The flow resumes where it started: the original `/oauth2/authorize` request (re-signed by the provider, so the 5-minute signed page query never expires mid-sign-in, and without `prompt=login` or `max_age` once the person has just signed in), or the `next` path of a non-OAuth page such as `/device`.

Codes:
- 6 digits, stored hashed, valid 10 minutes, single use. 5 wrong tries end the code: after that even the right one is refused ("Too many tries. Send a new code.").
- "Send a new code" works at most once a minute per address; a new code replaces the old one. At most 10 codes per address and 30 per network address an hour; past that the page says "Too many attempts".
- Codes travel only in the email and in form posts. They never appear in a URL, and nothing logs them (the localhost console mailer excepted, below).
- The email: subject "<code> is your Admetos code"; text with the code alone on the first line, what it is for, "It expires in 10 minutes.", and what to do if it wasn't you. The HTML body is the same words, centered, in the system font, the code large and spaced. No links, images or tracking in either.

Passwords are optional:
- "Use a password instead" on the code page opens `/login/password` (email and password). A wrong password, an unknown address and an account without a password all read "Wrong email or password".
- A password is set or changed on the account page (`/`), at least 10 characters. Changing it takes the current one and ends the other sessions. New passwords are checked against Have I Been Pwned (only the first 5 hex characters of the SHA-1 leave the server); if the service cannot be reached, no password is set.
- `/forgot` and `/reset` below still work, and reset still works for an account that never had a password.

Email verification:
- Code sign-in verifies the address. An account that is still unverified (made with a password before codes, or by the server API) is stopped at `/verify` before org selection or consent: "Confirm your email", a code is sent, and "Send a new code" works at most once a minute. `/device` sends them there too; the token endpoint refuses as a backstop.
- Following a password reset link also verifies the address (it proves the mailbox).

Two-step verification (optional, per person):
- Turned on from the account page: the key is shown as text with the `otpauth://` setup link (no QR service is called), the first code from the authenticator app confirms it, and 10 backup codes are shown once. With a password, the password is asked first. Turning it on replaces the session.
- Then every sign-in, by code or by password, OAuth included, asks for the authenticator code or a backup code after the first step. A backup code works once. 5 wrong codes end the challenge ("That took too long. Start again."); the challenge lasts 10 minutes. Trust-this-device is not offered.
- Turned off from the account page with a current authenticator code, a backup code or the password; at most 5 tries per 15 minutes.

Over HTTP only the pages exist: Better Auth's JSON routes for sign-up, code sign-in, code sending, verification, reset requests and two-factor (`/sign-up/email`, `/sign-in/email-otp`, `/email-otp/*`, `/two-factor/*`, `/send-verification-email`, `/verify-email`, `/request-password-reset`) answer 404. Every page post must come from the issuer's origin.

## Password reset
- `/forgot` takes an address and always answers with the same page, after a 1 second floor, whether or not the address has an account. At most 3 links per address per 15 minutes; requests past that are dropped without saying so.
- The emailed link (1 hour, single use) opens `/reset`, which sets a new password.
- A reset ends every session of the user, which sends back-channel logout to each app that received tokens in them, and revokes every refresh token of the user, `offline_access` included.

## Agents and CLIs: device authorization (RFC 8628)
For anything that cannot receive a browser redirect. The app declares `auth.native` in its manifest, which registers a public client (no secret) with the device grant.

1. The device POSTs `client_id`, `scope` (and optionally `resource`) to `device_authorization_endpoint` (`/device/code`). Without `resource` the app's own audience is used.
2. It shows `user_code` and `verification_uri` (`/device`), or opens `verification_uri_complete`. Codes last 10 minutes; poll every 5 seconds.
3. The person signs in if needed, enters the code, sees the app and scopes, picks the space (their personal space or a team), and allows or denies. Approval exists only on this page; the plugin's JSON approve/deny and first-party session-token routes answer 404. Code lookups are limited to 10 per user per 10 minutes.
4. The device polls `/oauth2/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code`, `client_id`: `authorization_pending`, `slow_down` (add 5 seconds to the interval), `access_denied`, `expired_token`, or the tokens. A code is single use.

SDK: `deviceLogin({ clientId, scopes, appId, prompt })` from `@admetos/sdk/auth` does steps 1, 2 and 4.

## Native apps: loopback redirects (RFC 8252)
`auth.native.redirectUris` lists `http://127.0.0.1/<path>` or `http://[::1]/<path>`, registered without a port. The native client may then redirect to that URI on any port the app binds; host, path and scheme must match exactly (`localhost` and `https` loopback are refused). Web clients always match exactly, so a loopback URI never works for them. The native client is public: PKCE S256 is required and the code is exchanged with `client_id` alone.

## Email delivery
Port `Mailer` (`apps/accounts/src/mailer.ts`): `send({to, subject, text, html?, tag})`. Postmark (transactional API, "outbound" stream) when the `POSTMARK_TOKEN` secret and `MAIL_FROM` var are set. On a localhost issuer without them, messages (codes and links included) go to `console.info`. Anywhere else sending fails closed with `email is not configured`, and no code or link is logged.
