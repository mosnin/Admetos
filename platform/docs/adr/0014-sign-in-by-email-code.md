# 0014 Sign in by email code, with a personal space

Status: accepted (2026-12-07)

Sign-up asked for a name, an email and a password at once, then sent a link and stopped the flow until it was followed. Before a token, it also made everyone create an organization. That is two hurdles that most sign-ins do not need. And a person who only wants to use an app on their own had to invent a company first.

## Decision

- **Email first, a code by email.** `/login` asks for an email address and nothing else. It always sends a 6-digit code and shows "Enter the code we sent to <email>", whether or not the address has an account. The page, its status and the email are the same either way; asking creates nothing. The right code signs in, and for a new address creates the account, verified, since the code proves the mailbox. A new account is then asked its name, required and empty. Better Auth's `emailOTP` plugin, with `overrideDefaultEmailVerification`, so the remaining verification (`/verify`, for accounts that predate this) is a code as well.
- **Codes are cheap to send and costly to guess.** 6 digits, stored hashed, 10 minutes, single use, 5 tries per code. A new code at most once a minute per address, at most 10 per address and 30 per network address an hour. Codes live only in the email and in form posts: never in a URL or a log, never behind a link to click. The email is plain: the code on its own line, what it is for, when it expires, what to do if it was not you; no links, images or tracking.
- **No enumeration.** Code requests, code pages and password errors read the same for known and unknown addresses. `/forgot` already did.
- **A password is optional.** "Use a password instead" leads to a password form. A password is set or changed on the account page (at least 10 characters, checked against Have I Been Pwned). Reset by link stays.
- **Two-step verification is optional.** An authenticator app (TOTP) with 10 backup codes, from Better Auth's `twoFactor` plugin. Turned on with the key shown as text and a confirming code (no QR service sees the key). Turned off with a current code, a backup code or the password. When it is on, every sign-in asks for it after the email code or password, the OAuth request included, and there is no session until it is given. Trust-this-device is not offered.
- **Every account has a personal space.** It is made with the account: an org named "<Name>'s space", with a generated handle (`p-` and 12 characters), the person as its only owner, and `metadata.personal`. It takes no invitations or other members. Teams are created beside it. ADR 0002 is unchanged: a personal space is an org, and every token names exactly one org. A person with only their personal space is never asked to choose; with several, `/select-org` lists the personal space first.

## Consequences

- Nobody has to start a company to use an app; installing an app in a personal space works like any org.
- A code sign-in costs an email. It is the default, and the per-address and per-network limits bound what an attacker can make us send.
- An account takes over an address by proving the mailbox. That was already true of reset by link.
- Better Auth's JSON routes for sign-up, code sign-in, code sending, verification and two-factor answer 404 over HTTP. The pages are the only way in, so the limits, the same-origin check and the identical answers cannot be bypassed.
- Have I Been Pwned is a network call when a password is chosen. If it cannot be reached, no password is set (fail closed). Code sign-in does not depend on it.
- Verification links already sent before this change stop working; the person signs in by code instead.

## Rejected

- **Magic links.** A link is a bearer credential in a URL. It ends up in mail scanners, proxies and browser history, and it signs in whichever browser opens it. A code is typed into the page that asked for it.
- **Password at sign-up.** That makes everyone choose one, and most will reuse one. Codes make the password a choice for the people who want it.
- **Telling people that an address has no account.** That is convenient, but it lists our users to anyone who asks.
- **Trust-this-device for two-step verification.** It is one more long-lived cookie that bypasses the second factor, for a sign-in that is already one email away.
- **Making the personal space active at every sign-in.** For someone with teams it would skip the choice of space. The provider instead uses the space already chosen in this session, or their only space.
