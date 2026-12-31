-- A sparse pull can seek to the requested type and last sequence. Keep
-- org first for isolation. The same index supplies the ordered type keys
-- for a bounded merge across a prefix or a cross-app subscription.
CREATE INDEX pull_topic ON events (orgid, type, seq);
