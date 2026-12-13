-- Slack's own surfaces (ADR 0070): `/admetos approvals` and the App Home list what waits on a person, with
-- buttons that answer it. A prompt now keeps the request's title (from Govern's card, which every member may
-- see) and whether Govern marked it not sensitive (0) or not (1, and NULL on rows from before this, which
-- counts as sensitive), so a list can be drawn and its buttons decided without the original event.
ALTER TABLE prompts ADD COLUMN title TEXT;
ALTER TABLE prompts ADD COLUMN sensitive INTEGER;

-- More nonces for a prompt, each bound to one handle: the ones a Slack list draws for the member who asked.
-- A key answers its prompt exactly as the prompt's own nonce does (the prompt is single use either way), and
-- dies with it.
CREATE TABLE prompt_keys (
  prompt_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  handle_id TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  may_approve INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX prompt_keys_handle ON prompt_keys (handle_id, nonce_hash);
CREATE INDEX prompt_keys_prompt ON prompt_keys (prompt_id, handle_id);
