-- Who may read a record's card (ObjectAudience in @admetos/contracts): the
-- people, agents and teams its own app names, as JSON, or NULL for the whole
-- workspace, which every card was before. Written with the card, and kept on a
-- tombstone so a deleted private record stays private (a delete may name it
-- first). Additive: existing rows stay the workspace's.
ALTER TABLE objects ADD COLUMN audience TEXT;
