//! The Field Notes store. The private deployment binds one issuer and one
//! app id to the database. Every workspace has independent grants and data.
use crate::local::{APP, ISSUER};
use admetos_sdk::{
    admission::{Gate, Hold},
    auth::{Kind, Principal, Refused, Verifier},
    geometry::Geometry,
    installation::{Grant, Snapshot},
    scope::{Scope, Scopes},
    wire::{InvalidMessage, MAX_INTEGER},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use std::{path::Path, time::Duration};

mod authority;
mod file;
mod keys;
pub(crate) use file::Location;
mod records;
#[cfg(any(test, feature = "access-review"))]
pub(crate) mod relay;
mod signals;
mod tools;
pub(crate) use authority::Provision;
pub(crate) use records::{Operation, Reply};

/// The caller owns the clock, deadline and cancellation signal. Any uncertainty
/// must return Refused. The store never takes the clock from a tool argument.
pub(crate) type Clock<'a> = &'a dyn Fn() -> Result<u64, Refused>;

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub(crate) enum Error {
    InvalidInput,
    Denied,
    Conflict,
    Precondition,
    Unavailable,
    Busy,
}
pub(crate) type Outcome<T> = Result<T, Error>;

impl From<InvalidMessage> for Error {
    fn from(_: InvalidMessage) -> Self {
        Self::InvalidInput
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::InvalidInput
    }
}
impl From<Refused> for Error {
    fn from(_: Refused) -> Self {
        Self::Denied
    }
}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Unavailable
    }
}
impl From<Hold> for Error {
    fn from(h: Hold) -> Self {
        match h {
            Hold::Invalid => Self::InvalidInput,
            Hold::Unavailable => Self::Unavailable,
            _ => Self::Busy,
        }
    }
}

pub(crate) struct Store {
    db: Connection,
    pin: admetos_sdk::owners::PinnedWriter,
    verifier: keys::View,
    gate: Gate,
}

fn actor(p: &Principal) -> &'static str {
    match p.kind() {
        Kind::Agent => "agent",
        Kind::Person(_) => "person",
    }
}

fn declared() -> Scopes {
    Scopes::of(&[
        Scope::OpenId,
        Scope::ContextRead,
        Scope::ContextWrite,
        Scope::EventsSubscribe,
        Scope::EventsPublish,
    ])
}
fn granted() -> Scopes {
    Scopes::of(&[Scope::ContextRead, Scope::ContextWrite])
}

fn snapshot(db: &Connection, org: &str) -> Outcome<Option<Snapshot>> {
    let data: Option<Vec<u8>> = db
        .query_row("SELECT state FROM installations WHERE org=?1", [org], |r| {
            r.get(0)
        })
        .optional()?;
    data.map(|bytes| Snapshot::decode(&bytes).map_err(|_| Error::Unavailable))
        .transpose()
}
fn state(db: &Connection, org: &str) -> Outcome<Snapshot> {
    let stop: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM review_required WHERE org=?1)",
        [org],
        |r| r.get(0),
    )?;
    if stop {
        return Err(Error::Denied);
    }
    snapshot(db, org)?.ok_or(Error::Denied)
}

fn pin_owner(db: &Connection, next: &Snapshot, now_ms: u64) -> Outcome<()> {
    if next.app() != APP
        || !next.fresh(now_ms)
        || next.generation().is_none()
        || !declared().covers(next.scopes())
    {
        return Err(Error::Denied);
    }
    let org = next.workspace();
    let prior = snapshot(db, org)?;
    if prior
        .as_ref()
        .is_some_and(|old| !next.may_replace(old, now_ms))
    {
        return Err(Error::Conflict);
    }
    if prior.is_none_or(|s| s.grant().id() != next.grant().id()) {
        let rows = db.execute(
            "INSERT INTO lifetimes VALUES(?1,?2) ON CONFLICT DO NOTHING",
            params![org, next.grant().id()],
        )?;
        if rows != 1 {
            return Err(Error::Conflict);
        }
    }
    let bytes = serde_json::to_vec(&next.to_json())?;
    db.execute(
        "INSERT INTO installations VALUES(?1,?2)
        ON CONFLICT(org) DO UPDATE SET state=excluded.state",
        params![org, bytes],
    )?;
    Ok(())
}

fn withdraw(db: &Connection, category: &str, id: &str) -> Outcome<()> {
    db.execute(
        "INSERT INTO withdrawn VALUES(?1,?2) ON CONFLICT DO NOTHING",
        params![category, id],
    )?;
    Ok(())
}

const EVENT_TYPE: &str = "com.admetos.field-notes.note.changed";
fn enqueue(
    db: &Connection,
    address: admetos_sdk::geometry::Address<'_>,
    g: &Grant,
    event: &str,
    body: &[u8],
    now: u64,
) -> Outcome<()> {
    use admetos_sdk::delivery::{Delivery, Record};
    let org = address.workspace().as_str();
    let s = state(db, org)?;
    let record = Record {
        address,
        id: event,
        bytes: body,
        event_type: EVENT_TYPE,
        grant: g,
        accounts_id: s.accounts_id(),
        generation: s.generation().ok_or(Error::Denied)?,
    };
    if !record.permitted(&s, now) {
        return Err(Error::Denied);
    }
    record.validate()?;
    let delivery = serde_json::to_vec(&Delivery::new(now)?.to_json())?;
    db.execute(
        "INSERT INTO outbox(event,org,subject,accounts,generation,lifetime,revision,body,delivery,due)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![event,org,address.subject().as_str(),record.accounts_id,record.generation,g.id(),g.revision(),body,delivery,now]
    )?;
    Ok(())
}

impl Store {
    pub(crate) fn limits() -> Outcome<Gate> {
        Ok(Gate::new(64, 8, 32, Geometry::default())?)
    }

    /// Share one process budget across connections. Use only a private,
    /// operator-selected path, with the trusted local issuer pinned.
    pub(crate) fn open(file: &Location, gate: Gate) -> Outcome<Self> {
        let mut db = file.connect()?;
        let pin = file.pin.clone();
        let tx = file::begin(&mut db, &pin, None)?;
        let verifier = keys::View::load(&tx)?;
        tx.commit()?;
        Ok(Self {
            db,
            pin,
            verifier,
            gate,
        })
    }

    /// Private control plane only. The caller authenticated the directory,
    /// selected the expected tenant and compared the trusted observation.
    pub(crate) fn observe(&mut self, org: &str, next: &Snapshot, clock: Clock<'_>) -> Outcome<()> {
        if next.workspace() != org {
            return Err(Error::Denied);
        }
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let now = clock()?;
        pin_owner(&tx, next, now)?;
        let end = clock()?;
        if end < now || !next.fresh(end) {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(())
    }

    /// Verify Accounts directly. The configured client comes from the route,
    /// never from request fields. Only acknowledge a committed withdrawal.
    /// Scope it to this client and subject even if another session id collides.
    pub(crate) fn logout(
        &mut self,
        client: &str,
        media: &str,
        form: &[u8],
        clock: Clock<'_>,
    ) -> Outcome<admetos_sdk::auth::Logout> {
        use admetos_sdk::access::Controls;
        let start = clock()?;
        let signal = self
            .verifier
            .verify_logout_form(client, media, form, start / 1000)?;
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        self.verifier.require(&tx)?;
        authority::Boundary { db: &tx, clock }.key_live(ISSUER, signal.key_id())?;
        tx.execute(
            "INSERT INTO ended_sessions VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",
            params![signal.client_id(), signal.subject(), signal.session_id()],
        )?;
        let end = clock()?;
        if end < start || end > MAX_INTEGER || !self.verifier.logout_current(&signal, end / 1000) {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(signal)
    }
}

impl Store {
    /// Synthetic transcript only. This observes queued records in the
    /// private test database. No events are published.
    pub(crate) fn queued(&mut self) -> Outcome<Vec<serde_json::Value>> {
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let mut query = tx.prepare("SELECT body FROM outbox ORDER BY rowid")?;
        let mut result = Vec::new();
        for bytes in query.query_map([], |row| row.get::<_, Vec<u8>>(0))? {
            result.push(admetos_sdk::wire::parse(&bytes?)?);
        }
        drop(query);
        tx.commit()?;
        Ok(result)
    }
}
