# 0014 Sign in by email code, with a personal space

Status: accepted (2026-12-07)

Sign-up asked for a name, an email and a password at once, then sent a link and stopped the flow until it was followed. Before a token, it also made everyone create an organization. That is two hurdles that most sign-ins do not need. And a person who only wants to use an app on their own had to invent a company first.

## Decision

- **Email first, a code by email.** `/login` asks for an email address and nothing else. It always sends a 6-digit code and shows "Enter the code we sent to <email>", whether or not the address has an account. The page, its status and the email are the same either way; asking creates nothing. The right code signs in, and for a new address creates the account, verified, since the code proves the mailbox. A new account is then asked its name, required and empty. Better Auth's `emailOTP` plugin, with `overrideDefaultEmailVerification`, so the remaining verification (`/verify`, for accounts that predate this) is a code as well.
- **Codes are cheap to send and costly to guess.** 6 digits, stored hashed, 10 minutes, single use, 5 tries per code. A new code at most once a minute per address, at most 10 per address and 100 per network address an hour (30 until 2026-12-07; see Decisions). Codes live only in the email and in form posts: never in a URL or a log, never behind a link to click. The email is plain: the code on its own line, what it is for, when it expires, what to do if it was not you; no links, images or tracking.
- **No enumeration.** Code requests, code pages and password errors read the same for known and unknown addresses. `/forgot` already did.
- **A password is optional.** "Use a password instead" leads to a password form. A password is set or changed on the account page (at least 10 characters, checked against Have I Been Pwned). A forgotten one is reset by emailed code (see Decisions; reset by link is gone).
- **Two-step verification is optional.** An authenticator app (TOTP) with 10 backup codes, from Better Auth's `twoFactor` plugin. Turned on with the key shown as text and a confirming code (no QR service sees the key). Turned off with a current code, a backup code or the password. When it is on, every sign-in asks for it after the email code or password, the OAuth request included, and there is no session until it is given. Trust-this-device is not offered.
- **Every account has a personal space.** It is made with the account: an org named "<Name>'s space", with a generated handle (`p-` and 12 characters), the person as its only owner, and `metadata.personal`. It takes no invitations or other members. Teams are created beside it. ADR 0002 is unchanged: a personal space is an org, and every token names exactly one org. A person with only their personal space is never asked to choose; with several, `/select-org` lists the personal space first.

## Consequences

- Nobody has to start a company to use an app; installing an app in a personal space works like any org.
- A code sign-in costs an email. It is the default, and the per-address and per-network limits bound what an attacker can make us send.
- An account takes over an address by proving the mailbox. That was already true of reset by link, and is true of reset by code.
- Better Auth's JSON routes for sign-up, code sign-in, code sending, verification and two-factor answer 404 over HTTP. The pages are the only way in, so the limits, the same-origin check and the identical answers cannot be bypassed.
- Have I Been Pwned is a network call when a password is chosen. If it cannot be reached, no password is set (fail closed). Code sign-in does not depend on it.
- Verification links already sent before this change stop working; the person signs in by code instead.

## Rejected

- **Magic links.** A link is a bearer credential in a URL. It ends up in mail scanners, proxies and browser history, and it signs in whichever browser opens it. A code is typed into the page that asked for it.
- **Password at sign-up.** That makes everyone choose one, and most will reuse one. Codes make the password a choice for the people who want it.
- **Telling people that an address has no account.** That is convenient, but it lists our users to anyone who asks.
- **Trust-this-device for two-step verification.** It is one more long-lived cookie that bypasses the second factor, for a sign-in that is already one email away.
- **Making the personal space active at every sign-in.** For someone with teams it would skip the choice of space. The provider instead uses the space already chosen in this session, or their only space.

## Decisions (2026-12-07)

1. **Continue pressed again within a minute: unchanged.** It sends nothing and shows the same code page. The first code stays valid for its 10 minutes on any device; sending a second would invalidate the first.
2. **Password reset is an email code, not a link.** `/forgot` asks for the address and always shows the same next page (code and new password), with the 1 second floor, whether or not the address has an account. Codes go through the same limits as sign-in codes and Better Auth's `emailOTP` "forget-password" type, which sends nothing to an unknown address; such an address gets a code nobody knows, so a wrong, expired or used-up code reads the same for it. `/reset` takes the code and the new password: the code is consumed atomically, every session ends, the account gets a password if it had none, and the address is marked verified. New passwords there are checked against Have I Been Pwned like any other. A reset signs nobody in; it ends on "Password changed" and a link to sign in, so two-step verification is still asked at the next sign-in. The email has the same plain form as other codes ("Enter it to reset your Admetos password."), with no link. Links already sent open a page saying "This link no longer works". A link was a bearer credential in a URL, for the reasons magic links were rejected.
3. **Code-send caps: 10 per address an hour, 100 per network address an hour** (was 30): a shared office sits behind one address.
4. **Have I Been Pwned stays fail-closed.** If it cannot be reached, no password is set.
5. **The personal space handle (`p-` and 12 characters) is not editable.** It is generated with the account and stays as it is; no change in code.
