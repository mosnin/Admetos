# 0039 Quiet watches: silence as a bus event

Status: accepted (2026-12-08). Extends the subscription API (specs/events.md) and the bus's own notices (ADR 0024). The idea comes from Octopus (`miuuyy/Octopus-SI-OS`, MIT), whose triggers can fire on a quiet period as well as on an event; no Octopus code is used.

## Context

Everything on the bus is about something that happened. The failures that hurt most are things that stopped happening: the nightly import that never ran, the task stream from a project that went dark, the agent that stopped reporting. Every app that wants to notice that writes the same thing: remember when it last saw an event, run a cron, compare. Each copy has its own idea of "last seen" (arrival at the app, not at the bus), loses it on a redeploy, and announces the silence somewhere only it can see. Operate, for one, runs its own watchdog for agents that stopped reporting, and nothing outside Operate can see what it found.

The bus already knows when each subscription last matched, and it already publishes notices about subscriptions (`subscription.paused`, `subscription.resumed`).

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A subscription may declare `quiet: {after_seconds, match}`**, in `POST /v1/subscriptions` and in the manifest's `events.subscribes` entry. `after_seconds` is one minute to thirty days. `match` has two optional exact fields, `subject` and `correlationid`; the subscription's own filter still applies. | The question "has anything I care about happened lately" is a question about a subscription, so it lives on one. Two fields cover "this record" and "this chain"; anything over `data` would mean the bus reading payloads to decide what to publish. |
| 2 | **When a window passes with nothing matching, the bus publishes `com.admetos.events.subscription.quiet`** (source `adm://events`, actor `system`/`events`, subject the subscription id), `data` `{subscriptionId, app, window: {from, to, afterSeconds}, match}`. No payload from any event. | It is a bus notice like `subscription.paused`, beside it in the namespace. An event type is `com.admetos.<app>.<noun>.<verb>`, so the shorter `com.admetos.events.quiet` is not a valid type. The notice says that nothing happened, never what last did, so it can travel wherever the type is granted. |
| 3 | **The notice goes through the outbox and fans out like any event.** Whoever is granted the type receives it; a manifest declaring a watch must also subscribe to it. | One delivery path, with its grants, retries, dead letters and activity. A private path to the declaring subscription alone would need its own retry and audit story, and would hide a silence from the workflow engine that is meant to act on it. |
| 4 | **One timer per subscription, a Durable Object with one alarm** (`QuietTimer`), named `<org>/<subscription>`. Creating the subscription arms it at creation, enabling a turned-off one arms it then, and fan-out arms it for every event that reaches the subscription and fits `match`. | An alarm per subscription is exact to the second and costs nothing while nothing is due; a cron sweep over every subscription would be neither. |
| 5 | **Arming takes the time the bus stored the event and only ever moves forward.** | A fan-out redelivered an hour later, or out of order, carries the same stored time, so it arms nothing new. Arming with the time the fan-out ran would let a retry postpone a real silence. |
| 6 | **The notice's id is derived from the subscription and the window's start**, and the alarm publishes once per window, then waits for the next match. | The bus stores one event per org and id, so an alarm that fires twice, or retries after a crash between storing and sending, publishes once; the outbox row written with the event sends it. A long silence is one notice, not one per window. |
| 7 | **A quiet notice never counts as activity.** | Otherwise a watch on `com.admetos.events.*` keeps itself awake and announces forever. |
| 8 | **Arming happens before anything is sent or stored.** At creation the timer is armed before the row is written; in fan-out, before deliveries are admitted. A timer that cannot be reached fails the request (503) or the fan-out (retried). Without the `QUIET_TIMERS` binding a watch is refused, never created deaf. A timer whose subscription is gone, off or without a watch ends itself when it fires. | A missed arm means announcing a silence that did not happen, which is worse than no watch. An extra arm (a timer for a row that was never written) costs one alarm that finds nothing. |
| 9 | **The contract lives in `@admetos/contracts`** (`quiet.ts`: `QUIET_TYPE`, `QuietWatch`, `QuietNotice`, `matchesQuiet`, `quietNoticeId`), and the conformance kit gains `webhook.quiet-notice-idempotent`: an app whose manifest declares a watch acknowledges a notice and treats the same notice again as a no-op. | Apps recognise the notice without depending on the bus; the kit checks the one thing an app must do with it. |

## Rejected

- **A cron that compares each subscription's last delivery with its window.** Minutes late, a full scan each run, and "last delivery" is when the app answered, not when the event happened.
- **Matching on `data` fields.** The bus would have to read payloads, and a watch could leak what an event said through when the notice did or did not arrive.
- **A notice every window while the silence lasts.** A day of silence on a one-minute watch is 1 440 notices saying the same thing; one notice and the next match say it all.
- **Delivering the notice only to the declaring subscription.** See decision 3.

## Consequences

- A watchdog such as Operate's can become a watch on a stream the app already receives, and a workflow can react to silence the way it reacts to an event.
- A silence is visible in activity, with the subscription it belongs to.
- Deploying it needs the `v2` Durable Object migration and migration `0008_quiet_subscriptions.sql`.
