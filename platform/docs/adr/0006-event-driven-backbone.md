# 0006 Event-driven backbone

Status: accepted (2026-12-07)

## Decision
- Every product publishes state changes as Admetos events: CloudEvents 1.0 plus `orgid`, `actortype`, `actorid`, `traceparent`, `consentid`, `causationid` (spec: `specs/events.md`).
- One bus (`events.admetos.com`, Workers + D1 + Queues) persists events append-only, fans them out to signed webhooks with retries, and notifies realtime channels.
- Products integrate through events and the documented APIs, never through each other's databases.
- Publishing is idempotent on event id. Consumers dedupe on id.

## Consequences
- Network effects become concrete: Operate completing a task can update Company OS context, a Marketer campaign, and an agent's track record without point-to-point integrations.
- Ordering is per org by id (time-sortable). Consumers that need strict order read the cursor API rather than rely on webhook arrival order.
