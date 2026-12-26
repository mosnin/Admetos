-- Add to admetos-telemetry-metrics only. request_windows is for Vercel
-- production. Worker observations have a distinct source and receipt.
CREATE TABLE IF NOT EXISTS poggle_worker_windows (
  digest TEXT PRIMARY KEY CHECK(length(digest)=43),
  source TEXT NOT NULL CHECK(source='workers.production'),
  partition TEXT NOT NULL CHECK(length(partition)=43),
  start_ms INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT(unixepoch()),
  payload TEXT NOT NULL CHECK(json_valid(payload) AND length(payload)<32000)
) STRICT;
CREATE INDEX IF NOT EXISTS poggle_worker_period ON poggle_worker_windows(partition,start_ms DESC);
CREATE INDEX IF NOT EXISTS poggle_worker_ttl ON poggle_worker_windows(start_ms);
