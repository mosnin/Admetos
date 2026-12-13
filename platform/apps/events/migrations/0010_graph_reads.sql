-- The Graph's reads (ADR 0067): finding records by kind within an org, newest
-- first. Additive: the tables and their writes are 0004's, unchanged.
CREATE INDEX objects_kind ON objects (orgid, is_kind, event_time) WHERE deleted = 0;
