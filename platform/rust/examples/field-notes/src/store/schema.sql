-- One private writer, one pinned issuer and one app. Retain the full record
-- key. A placement hint never appears in a uniqueness or permission check.
PRAGMA application_id = 0x41444D31;
PRAGMA user_version = 3;

CREATE TABLE physical_owner (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    header BLOB NOT NULL CHECK(length(header) BETWEEN 1 AND 262144)
) STRICT;

CREATE TABLE issuer_view (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    state BLOB NOT NULL CHECK(length(state) BETWEEN 1 AND 524288)
) STRICT;

CREATE TABLE installations (
    org TEXT PRIMARY KEY,
    state BLOB NOT NULL
) STRICT;

-- Never reuse a product grant, even after several install/remove cycles.
CREATE TABLE lifetimes (
    org TEXT NOT NULL,
    lifetime TEXT NOT NULL,
    PRIMARY KEY(org, lifetime)
) STRICT;

CREATE TABLE actors (
    org TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('person', 'agent')),
    actor TEXT NOT NULL,
    lifetime TEXT NOT NULL,
    membership INTEGER NOT NULL,
    role TEXT NOT NULL,
    teams BLOB NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active', 'absent', 'review', 'terminal')),
    valid_from INTEGER NOT NULL,
    PRIMARY KEY(org, kind, actor)
) STRICT;

-- A session may refresh its token. Its owner and installation are immutable.
CREATE TABLE sessions (
    org TEXT NOT NULL, sid TEXT NOT NULL, actor TEXT NOT NULL,
    client TEXT NOT NULL, lifetime TEXT NOT NULL, revision INTEGER NOT NULL, membership INTEGER NOT NULL,
    PRIMARY KEY(org, sid)
) STRICT;

CREATE TABLE credentials (
    binding BLOB PRIMARY KEY CHECK(length(binding) = 32),
    org TEXT NOT NULL,
    kind TEXT NOT NULL, actor TEXT NOT NULL,
    client TEXT NOT NULL, client_app TEXT NOT NULL,
    token_id TEXT NOT NULL UNIQUE,
    accounts_id TEXT NOT NULL, generation INTEGER NOT NULL,
    lifetime TEXT NOT NULL, revision INTEGER NOT NULL,
    expires INTEGER NOT NULL
) STRICT;

-- One issuer and product per database. A back-channel logout ends the
-- named client, subject and session across workspaces, also before first use.
CREATE TABLE ended_sessions (
    client TEXT NOT NULL, actor TEXT NOT NULL, sid TEXT NOT NULL,
    PRIMARY KEY(client, actor, sid)
) STRICT;

-- Independent issuer-wide blocks survive a process restart.
CREATE TABLE withdrawn (
    category TEXT NOT NULL CHECK(category IN ('key','token','session')),
    id TEXT NOT NULL,
    PRIMARY KEY(category, id)
) STRICT;

CREATE TABLE changes (
    org TEXT NOT NULL, subscription TEXT NOT NULL, lifetime TEXT NOT NULL,
    event TEXT NOT NULL, reference TEXT NOT NULL,
    PRIMARY KEY(org, subscription, lifetime, event)
) STRICT;

-- Small example record policy. A trusted owner can lock an individual note.
CREATE TABLE blocked (
    org TEXT NOT NULL, subject TEXT NOT NULL, PRIMARY KEY(org, subject)
) STRICT;

CREATE TABLE notes (
    org TEXT NOT NULL, subject TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
    note TEXT NOT NULL,
    PRIMARY KEY(org, subject)
) STRICT;

CREATE TABLE operations (
    org TEXT NOT NULL, subject TEXT NOT NULL,
    kind TEXT NOT NULL, actor TEXT NOT NULL, operation TEXT NOT NULL,
    lifetime TEXT NOT NULL, revision INTEGER NOT NULL,
    intent TEXT NOT NULL, receipt BLOB NOT NULL,
    PRIMARY KEY(org, subject, kind, actor, operation)
) STRICT;

-- Plain record events only. Always bind the immutable payload to its
-- original grant. Keep deadlines and dead letters indexed per workspace.
CREATE TABLE outbox (
    event TEXT PRIMARY KEY,
    org TEXT NOT NULL, subject TEXT NOT NULL,
    accounts TEXT NOT NULL, generation INTEGER NOT NULL,
    lifetime TEXT NOT NULL, revision INTEGER NOT NULL,
    body BLOB NOT NULL CHECK(length(body) BETWEEN 1 AND 524288),
    delivery BLOB NOT NULL CHECK(length(delivery) BETWEEN 1 AND 1024),
    due INTEGER, failed INTEGER,
    CHECK((due IS NULL) != (failed IS NULL))
) STRICT;
CREATE INDEX publish_due ON outbox(org,due,event) WHERE due IS NOT NULL;
CREATE INDEX publish_failed ON outbox(org,failed,event) WHERE failed IS NOT NULL;
CREATE TRIGGER pin_event BEFORE UPDATE OF event, org, subject, accounts, generation,
    lifetime, revision, body ON outbox BEGIN
    SELECT RAISE(ABORT,'immutable outbox row');
END;

-- A conflicting duplicate signed by this workspace's subscription must
-- survive restart. Only an independent, trusted reconciliation can clear it.
CREATE TABLE review_required (
    org TEXT PRIMARY KEY
) STRICT;
