-- Store a single payload for a given outbox window. A retry with a
-- different aggregate must not inflate the operational counters.
CREATE UNIQUE INDEX IF NOT EXISTS poggle_worker_identity ON poggle_worker_windows(partition,json_extract(payload,'$.window'));
