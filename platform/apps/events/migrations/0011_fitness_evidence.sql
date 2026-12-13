-- The fitness ledger (ADR 0068): an agent's claims, verdicts, verification
-- gates and spend in a window, read from events the bus already stores.
-- Additive. A partial index, so only evidence events pay for it on write; its
-- WHERE is EVIDENCE_TYPES_SQL in src/fitness.ts word for word, which is what
-- lets SQLite use it for those reads (a test holds the two equal).
CREATE INDEX events_evidence ON events (orgid, received_at) WHERE (type LIKE 'com.admetos.%.claim.made' OR type LIKE 'com.admetos.%.claim.graded' OR type LIKE 'com.admetos.%.verification.passed' OR type LIKE 'com.admetos.%.verification.failed' OR type IN ('com.admetos.billing.usage.recorded', 'com.admetos.billing.hold.captured', 'com.admetos.billing.entry.reversed'));
