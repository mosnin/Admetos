-- Member sign-in (ADR 0078 decision 15 as amended; specs/candor.md "Member sign-in and pages").
--
-- A member's browser session is the row `/auth/callback` writes after Accounts' code exchange, keyed by the
-- SHA-256 of the session cookie's value (never the value). It now also keeps what the verified access token
-- said that the session acts on afterwards: its scopes, the kid that signed it (a retired key ends the session
-- as it refuses the token) and when it was issued. The role, teams and membership version stay in `members`,
-- which lifecycle events keep current, so a demotion applies to a live session at once. No token is stored.

ALTER TABLE member_sessions ADD COLUMN scope TEXT NOT NULL DEFAULT '';
ALTER TABLE member_sessions ADD COLUMN kid TEXT;
ALTER TABLE member_sessions ADD COLUMN issued_at INTEGER NOT NULL DEFAULT 0;
