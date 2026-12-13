-- Questions an always-on agent asks one person (ADR 0071). The question's text travels as an ordinary outbound
-- message (message_id), and is dropped once sent like any other; the answer is an ordinary inbound message
-- (answer_message_id) kept for the inbox's retention. This row holds ids, the nonce's hash and the state; the
-- nonce itself (nonce) is kept only until the question's message is recorded, so a retried ask resends the same
-- code, and is cleared then:
-- open until the first answer claims it (status = 'answered', compare-and-set), the asker closes it, or it expires.
-- A close that arrives before its question (the asker withdrew it while the create was still on its way) leaves a
-- closed row with no person and no code, so the create that follows finds it closed and sends nothing.
CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  party TEXT NOT NULL,
  person_id TEXT,
  message_id TEXT,
  nonce_hash TEXT,
  nonce TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  answer_message_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  -- who settled it, so the event that goes with a settlement goes once
  settled_by TEXT
);
CREATE INDEX questions_person ON questions (person_id, status);
CREATE INDEX questions_party ON questions (org_id, party);
CREATE INDEX questions_message ON questions (message_id);
