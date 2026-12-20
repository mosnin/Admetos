-- M5: security reviews (ADR 0078 decisions 12, 13 and 16; specs/candor.md "Records").
--
-- answers: the library of approved statements. question/question_norm/section_norm/answer_type are what
-- the deterministic matcher compares (normalised text, never a model); approved_version is the version a
-- review may reuse while state = 'approved'. A stale or retired answer is never offered (decision 12).
-- review_items: position keeps the questionnaire's order; drafted_by says who wrote the draft (matcher,
-- drafter, agent or person, never a model's name); reason says why an item needs a person (no_match, uncited,
-- stale, drafting_disabled); approved_by/approved_at record the person who approved it.
-- reviews: recipient_domain is the customer's domain (the `domain` fact of review_submit); item_count is
-- fixed at import; source_version_id is the Drive version the questionnaire was read from.
-- meter_outbox: what a charge costs (micros), who caused it (agent_id), and how it ended: sent_at, or
-- refused_at with billing's code (decision 15; a refusal is never retried, an unanswered charge is).

ALTER TABLE answers ADD COLUMN question TEXT NOT NULL DEFAULT '';
ALTER TABLE answers ADD COLUMN question_norm TEXT NOT NULL DEFAULT '';
ALTER TABLE answers ADD COLUMN section_norm TEXT NOT NULL DEFAULT '';
ALTER TABLE answers ADD COLUMN answer_type TEXT NOT NULL DEFAULT 'text' CHECK (answer_type IN ('yes_no', 'text', 'choice', 'evidence_ref'));
ALTER TABLE answers ADD COLUMN approved_version INTEGER;
ALTER TABLE answers ADD COLUMN created_by TEXT;
ALTER TABLE answers ADD COLUMN updated_at TEXT;
CREATE INDEX answers_match ON answers (org_id, state, answer_type);

ALTER TABLE reviews ADD COLUMN recipient_domain TEXT;
ALTER TABLE reviews ADD COLUMN item_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reviews ADD COLUMN source_version_id TEXT;
ALTER TABLE reviews ADD COLUMN submitted_by TEXT;
ALTER TABLE reviews ADD COLUMN archived_at TEXT;
ALTER TABLE reviews ADD COLUMN updated_at TEXT;

ALTER TABLE review_items ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE review_items ADD COLUMN drafted_by TEXT CHECK (drafted_by IS NULL OR drafted_by IN ('matcher', 'drafter', 'agent', 'person'));
ALTER TABLE review_items ADD COLUMN reason TEXT CHECK (reason IS NULL OR reason IN ('no_match', 'uncited', 'stale', 'drafting_disabled'));
ALTER TABLE review_items ADD COLUMN approved_by TEXT;
ALTER TABLE review_items ADD COLUMN approved_at TEXT;
ALTER TABLE review_items ADD COLUMN updated_at TEXT;
CREATE UNIQUE INDEX review_items_id ON review_items (org_id, item_id);
CREATE INDEX review_items_order ON review_items (org_id, review_id, position);
CREATE INDEX review_items_answer ON review_items (org_id, answer_id);

ALTER TABLE meter_outbox ADD COLUMN micros INTEGER NOT NULL DEFAULT 0 CHECK (micros >= 0);
ALTER TABLE meter_outbox ADD COLUMN agent_id TEXT;
ALTER TABLE meter_outbox ADD COLUMN refused_at TEXT;
ALTER TABLE meter_outbox ADD COLUMN refused_code TEXT;
CREATE INDEX meter_outbox_pending ON meter_outbox (sent_at, refused_at, created_at);
