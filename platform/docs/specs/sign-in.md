# Sign-in spec

Admetos Accounts is the only login (ADR 0001). This covers what a person or a machine goes through before a token exists. Token shapes: `specs/tokens.md`.

## Email verification
- Signing up sends a verification link. It expires in 1 hour, signs the person in when followed (in any browser), and resumes where they were: the original `/oauth2/authorize` request (not the short-lived signed page query), or the `next` path of a non-OAuth page such as `/device`.
- Until the address is verified, the person is signed in but gets nothing: the authorize flow shows `/verify` ("check your email", one resend button) before org selection or consent; `/device` sends them there too; the token endpoint refuses as a backstop.
- Resend: at most once a minute per user.
- Following a password reset link also verifies the address (it proves the mailbox).

## Password reset
- `/forgot` takes an address and always answers with the same page, after a 1 second floor, whether or not the address has an account. At most 3 links per address per 15 minutes; requests past that are dropped without saying so.
- The emailed link (1 hour, single use) opens `/reset`, which sets a new password.
- A reset ends every session of the user, which sends back-channel logout to each app that received tokens in them, and revokes every refresh token of the user, `offline_access` included.

## Agents and CLIs: device authorization (RFC 8628)
For anything that cannot receive a browser redirect. The app declares `auth.native` in its manifest, which registers a public client (no secret) with the device grant.

1. The device POSTs `client_id`, `scope` (and optionally `resource`) to `device_authorization_endpoint` (`/device/code`). Without `resource` the app's own audience is used.
2. It shows `user_code` and `verification_uri` (`/device`), or opens `verification_uri_complete`. Codes last 10 minutes; poll every 5 seconds.
3. The person signs in (and verifies their email) if needed, enters the code, sees the app and scopes, picks the org (or creates one), and allows or denies. Approval exists only on this page; the plugin's JSON approve/deny and first-party session-token routes answer 404. Code lookups are limited to 10 per user per 10 minutes.
4. The device polls `/oauth2/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code`, `client_id`: `authorization_pending`, `slow_down` (add 5 seconds to the interval), `access_denied`, `expired_token`, or the tokens. A code is single use.

SDK: `deviceLogin({ clientId, scopes, appId, prompt })` from `@admetos/sdk/auth` does steps 1, 2 and 4.

## Native apps: loopback redirects (RFC 8252)
`auth.native.redirectUris` lists `http://127.0.0.1/<path>` or `http://[::1]/<path>`, registered without a port. The native client may then redirect to that URI on any port the app binds; host, path and scheme must match exactly (`localhost` and `https` loopback are refused). Web clients always match exactly, so a loopback URI never works for them. The native client is public: PKCE S256 is required and the code is exchanged with `client_id` alone.

## Email delivery
Port `Mailer` (`apps/accounts/src/mailer.ts`): `send({to, subject, text, html?, tag})`. Postmark (transactional API, "outbound" stream) when the `POSTMARK_TOKEN` secret and `MAIL_FROM` var are set. On a localhost issuer without them, messages (links included) go to `console.info`. Anywhere else sending fails closed with `email is not configured`, and no link is logged.
