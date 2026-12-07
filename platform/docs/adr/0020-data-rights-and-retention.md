# 0020 Data rights and retention for the one account

Status: accepted (2026-12-07)

## Context

One Admetos account opens every product (ADR 0001). That makes Accounts the place a person goes to see what the platform holds about them and to leave it, and the place that has to tell every product when they do. Until now a person could leave a workspace but not their account, could not see their data in one piece, and Accounts kept expired codes and sessions, sent events and audit rows forever.

Two constraints shape the answer. The audit log is append-only by trigger (migration 0008), so nobody, Accounts included, can rewrite history. And products hold their own copies of a person (profile, membership, records keyed on the user id), which Accounts cannot delete for them.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Download is a JSON file from the account page**, a same-origin post, 5 an hour, audited (`account.exported`). It holds the person's profile, sign-in methods, memberships, the workspaces they own (counts and apps, never other members), sessions, connected apps and grants, and audit rows about them. No secret, hash, token or code, and no other person's name, address or IP. | Everything Accounts holds about a person, readable by them and by a machine. A post, so another site cannot spend the limit or trigger downloads. |
| 2 | **Deleting needs a fresh emailed code**, every time, whatever else the person signed in with. The erase itself is a Better Auth server-only endpoint with no HTTP route. | A stolen session must not be enough to destroy an account. The code proves the mailbox now; it is the same proof sign-in uses. |
| 3 | **Refused while the person is the only owner of a workspace that has other members.** They make someone else an owner or delete it first. | A workspace with people in it and nobody who can manage it is the one thing erasing must not leave behind. Deciding who inherits it is theirs, not ours. |
| 4 | **Leaving goes through the same path as a person leaving**: `member.removed` with reason `left` in every workspace, then a new event, `com.admetos.accounts.person.erased` (`org, userId, by`, subject the person's URN), published per workspace. | Products already end access on `member.removed`; `person.erased` adds the one thing leaving does not mean: erase your copy. Per workspace because that is the boundary the bus and every product partition by (ADR 0002). Ids only, like every Accounts event. |
| 5 | **A workspace left empty is deleted later, not at once.** It publishes `organization.deleted`, keeps its installations until its events are sent (or a week passes), then the retention job deletes it. A personal workspace is renamed "Personal workspace" first. | Deleting it at once would remove the installations the bus asks about at fan-out, so its apps would never hear `person.erased`. The rename removes the person's name from it and from the outbox rows meanwhile. |
| 6 | **The person's rows go; their audit rows stay, by id, without an IP.** Migration 0009 allows exactly one update: clearing `ip`. | The audit log is evidence about the platform's security, which outlives one account; it never held addresses. The IP is the personal data left in it. Allowing only that update keeps every other column immutable. |
| 7 | **Retention is one bounded, idempotent job on the existing cron**: expired verification rows, sessions and rate-limit counters; sent outbox rows after `OUTBOX_RETENTION_DAYS` (7); audit rows after `AUDIT_RETENTION_DAYS` (400); empty workspaces (decision 5). At most 500 rows per step per run, oldest first. | The worker already runs every five minutes. Bounded batches keep each run short on D1; deletes by condition are naturally idempotent. |
| 8 | **The audit delete trigger refuses any row younger than 365 days**, whatever is configured. | A mistaken or hostile setting cannot shorten the log below a year; the floor lives in the database, not in code. |
| 9 | **Outbox rows written in the same millisecond are sent in the order they were written** (by `rowid`). | `member.removed` then `person.erased` then `organization.deleted` from one request arrive in that order. |

## Consequences

- Products subscribing to `com.admetos.accounts.*` (or `person.*`) receive `person.erased` and should delete or anonymise what they hold about that user in that workspace. A product that only handles `member.removed` still ends the person's access; erasing its copy is the new obligation.
- For up to a week an emptied workspace exists with no members. Nobody can sign in to it; an installed app's machine token still works there until it is deleted. That is the price of delivering the events to it.
- Audit rows older than 400 days are gone; a deployment that must keep them longer raises `AUDIT_RETENTION_DAYS`.
- The event bus keeps its own copy of published events under its own retention; this ADR does not change it, and Accounts' events carry ids only.
- Erasing an operator keeps the apps they registered (operators share them) and clears the person from the client row.

Specs: `specs/console.md` ("Your data", "Retention", "Audit log"), `specs/sign-in.md` ("Deleting an account"), `specs/events.md` ("Accounts events").
