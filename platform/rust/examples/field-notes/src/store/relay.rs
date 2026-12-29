//! Trusted worker entry points for the delivery example. No tool can
//! call these methods. The scheduler separately chooses an authorized
//! workspace, deadline and an independently pinned physical writer.
use super::*;
use admetos_sdk::{
    delivery::{Authority, Delivery, Lease, Mint, Observation, Record, Response, Status, Step},
    geometry::{Address, Workspace},
    owners::PinnedWriter,
    wire::parse,
};
use serde_json::{Value, json};
use std::convert::Infallible;

pub(crate) struct Ticket<H> {
    org: String,
    id: String,
    handle: H,
}
#[cfg(test)]
use admetos_sdk::delivery::Submission;
#[cfg(test)]
impl<H> Ticket<H> {
    pub(crate) fn org(&self) -> &str {
        &self.org
    }
}
#[cfg(test)]
impl Ticket<Submission> {
    pub(crate) fn event(&self) -> &[u8] {
        self.handle.event()
    }
}

#[cfg(feature = "access-review")]
use admetos_sdk::delivery::http::{BusReply, Credentials, Dispatch, Request, TokenReply};

#[cfg(feature = "access-review")]
impl Ticket<Mint> {
    pub(crate) fn request(
        self,
        credentials: &Credentials,
        now: u64,
    ) -> Outcome<(Request, Ticket<TokenReply>)> {
        let Self { org, id, handle } = self;
        let (post, handle) = handle.request(credentials, now)?;
        Ok((post, Ticket { org, id, handle }))
    }
}
#[cfg(feature = "access-review")]
impl Ticket<Dispatch> {
    pub(crate) fn request(self, now: u64) -> Outcome<(Request, Ticket<BusReply>)> {
        let Self { org, id, handle } = self;
        let (post, handle) = handle.request(now)?;
        Ok((post, Ticket { org, id, handle }))
    }
}
#[cfg(feature = "access-review")]
impl Store {
    pub(crate) fn token_response(
        &mut self,
        ticket: Ticket<TokenReply>,
        response: Response<'_>,
        clock: Clock<'_>,
    ) -> Outcome<Option<Ticket<Dispatch>>> {
        self.advance(ticket, clock, |token, obs, access| {
            token.advance(obs, access, response)
        })
    }
    pub(crate) fn bus_response(
        &mut self,
        ticket: Ticket<BusReply>,
        response: Response<'_>,
        clock: Clock<'_>,
    ) -> Outcome<()> {
        let _: Option<Ticket<Infallible>> =
            self.advance(ticket, clock, |sent, obs, _| sent.settle(obs, response))?;
        Ok(())
    }
}

struct Row {
    subject: String,
    accounts: String,
    generation: u64,
    grant: Grant,
    body: Vec<u8>,
    state: Delivery,
    header: Vec<u8>,
}

fn schedule(state: &Delivery) -> Outcome<(Option<u64>, Option<u64>)> {
    match state.status() {
        Status::Pending => Ok((Some(state.next_attempt_at()), None)),
        Status::Dead => Ok((None, Some(state.dead_at().ok_or(Error::Unavailable)?))),
        Status::Sent => Err(Error::Unavailable),
    }
}

fn read(db: &Connection, org: &str, id: &str) -> Outcome<Option<Row>> {
    let mut query = db.prepare(
        "SELECT subject,accounts,generation,lifetime,revision,body,delivery,due,failed,
          (SELECT header FROM physical_owner WHERE singleton=1)
          FROM outbox WHERE org=?1 AND event=?2",
    )?;
    let mut rows = query.query(params![org, id])?;
    let Some(r) = rows.next()? else {
        return Ok(None);
    };
    let state = Delivery::decode(&r.get::<_, Vec<u8>>(6)?)?;
    if schedule(&state)? != (r.get(7)?, r.get(8)?) {
        return Err(Error::Unavailable);
    }
    Ok(Some(Row {
        subject: r.get(0)?,
        accounts: r.get(1)?,
        generation: r.get(2)?,
        grant: Grant::new(&r.get::<_, String>(3)?, r.get(4)?)?,
        body: r.get(5)?,
        state,
        header: r.get(9)?,
    }))
}

impl Row {
    fn observe<'a>(
        &'a self,
        org: &'a str,
        id: &'a str,
        pin: &'a PinnedWriter,
        now: u64,
    ) -> Outcome<Observation<'a>> {
        let address = Address::new(org, &self.subject).map_err(|_| Error::Unavailable)?;
        pin.check(address, &self.header)
            .map_err(|_| Error::Unavailable)?;
        let record = Record {
            address,
            id,
            bytes: &self.body,
            event_type: EVENT_TYPE,
            grant: &self.grant,
            accounts_id: &self.accounts,
            generation: self.generation,
        };
        record.validate()?;
        let doc = parse(&self.body)?;
        let data = &doc["data"];
        if address.subject().app().as_str() != APP
            || address.subject().kind() != "note"
            || !data["version"]
                .as_u64()
                .is_some_and(|n| (1..=MAX_INTEGER).contains(&n))
            || data
                .as_object()
                .is_none_or(|m| m.keys().any(|k| k != "version" && k != "agentId"))
            || data.get("agentId").is_some_and(|v| {
                !v.as_str()
                    .and_then(|s| s.strip_prefix("agt_"))
                    .is_some_and(|s| {
                        (8..=64).contains(&s.len())
                            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    })
            })
        {
            return Err(Error::Unavailable);
        }
        Ok(Observation {
            now,
            writer: pin,
            header: &self.header,
            record,
            state: &self.state,
        })
    }
}

fn replace(db: &Connection, org: &str, id: &str, state: &Delivery) -> Outcome<()> {
    // No competing writer can acquire the SQLite writer between read and replace.
    let count = if state.status() == Status::Sent {
        db.execute(
            "DELETE FROM outbox WHERE org=?1 AND event=?2",
            params![org, id],
        )?
    } else {
        let (due, failed) = schedule(state)?;
        let bytes = serde_json::to_vec(&state.to_json())?;
        db.execute(
            "UPDATE outbox SET delivery=?3,due=?4,failed=?5 WHERE org=?1 AND event=?2",
            params![org, id, bytes, due, failed],
        )?
    };
    if count != 1 {
        return Err(Error::Unavailable);
    }
    Ok(())
}

fn ensure_live(clock: Clock<'_>, start: u64, end: u64) -> Outcome<u64> {
    let now = clock()?;
    if now < start || now >= end || now > MAX_INTEGER {
        return Err(Error::Unavailable);
    }
    Ok(now)
}

// The application may independently stop publication of a single note.
// A missing, disputed or out-of-date installation never authorizes a call.
fn permission<'a>(
    db: &Connection,
    org: &str,
    subject: &str,
    snapshot: Option<&'a Snapshot>,
) -> Outcome<Authority<'a>> {
    let (blocked, review): (bool, bool) = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM blocked WHERE org=?1 AND subject=?2),
        EXISTS(SELECT 1 FROM review_required WHERE org=?1)",
        params![org, subject],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(if blocked {
        Authority::Denied
    } else if review {
        Authority::Unavailable
    } else {
        snapshot.map_or(Authority::Unavailable, Authority::Allowed)
    })
}

impl Store {
    /// One due item, no workspace-wide scan. A crash loses at most a
    /// lease interval. It cannot turn a recorded attempt into success.
    pub(crate) fn claim_next(
        &mut self,
        org: &str,
        clock: Clock<'_>,
    ) -> Outcome<Option<Ticket<Lease>>> {
        Workspace::new(org).map_err(|_| Error::InvalidInput)?;
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let now = ensure_live(clock, 0, u64::MAX)?;
        let id: Option<String> = tx
            .query_row(
                "SELECT event FROM outbox WHERE org=?1 AND due<=?2 ORDER BY due,event LIMIT 1",
                params![org, now],
                |r| r.get(0),
            )
            .optional()?;
        let Some(id) = id else { return Ok(None) };
        let row = read(&tx, org, &id)?.ok_or(Error::Unavailable)?;
        let lease =
            Lease::take(&row.observe(org, &id, &self.pin, now)?)?.ok_or(Error::Unavailable)?;
        replace(&tx, org, &id, lease.state())?;
        ensure_live(clock, now, lease.state().next_attempt_at())?;
        tx.commit()?;
        Ok(Some(Ticket {
            org: org.into(),
            id,
            handle: lease,
        }))
    }

    fn advance<T, U>(
        &mut self,
        ticket: Ticket<T>,
        clock: Clock<'_>,
        f: impl FnOnce(T, &Observation<'_>, Authority<'_>) -> Result<Step<U>, InvalidMessage>,
    ) -> Outcome<Option<Ticket<U>>> {
        let Ticket { org, id, handle } = ticket;
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let Some(row) = read(&tx, &org, &id)? else {
            return Ok(None);
        };
        let current = snapshot(&tx, &org)?;
        let access = permission(&tx, &org, &row.subject, current.as_ref())?;
        let now = ensure_live(clock, 0, u64::MAX)?;
        let obs = row.observe(&org, &id, &self.pin, now)?;
        match f(handle, &obs, access)? {
            Step::Superseded => Ok(None),
            Step::Store(state) => {
                replace(&tx, &org, &id, &state)?;
                ensure_live(clock, now, row.state.next_attempt_at())?;
                tx.commit()?;
                Ok(None)
            }
            Step::Proceed(handle) => {
                let Authority::Allowed(s) = access else {
                    return Err(Error::Denied);
                };
                let end = row.state.next_attempt_at().min(s.expires_at_ms());
                let before = ensure_live(clock, now, end)?;
                tx.commit()?;
                ensure_live(clock, before, end)?;
                Ok(Some(Ticket { org, id, handle }))
            }
        }
    }

    pub(crate) fn mint(
        &mut self,
        t: Ticket<Lease>,
        clock: Clock<'_>,
    ) -> Outcome<Option<Ticket<Mint>>> {
        self.advance(t, clock, Lease::token)
    }
    #[cfg(test)]
    pub(crate) fn no_token(
        &mut self,
        t: Ticket<Mint>,
        response: Response<'_>,
        clock: Clock<'_>,
    ) -> Outcome<()> {
        let _: Option<Ticket<Infallible>> =
            self.advance(t, clock, |m, o, _| m.failed(o, response))?;
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn submit(
        &mut self,
        t: Ticket<Mint>,
        clock: Clock<'_>,
    ) -> Outcome<Option<Ticket<Submission>>> {
        self.advance(t, clock, Mint::submit)
    }
    #[cfg(test)]
    pub(crate) fn settle(
        &mut self,
        t: Ticket<Submission>,
        response: Response<'_>,
        clock: Clock<'_>,
    ) -> Outcome<()> {
        let _: Option<Ticket<Infallible>> =
            self.advance(t, clock, |s, o, _| s.settle(o, response))?;
        Ok(())
    }

    /// Operator-only. The caller has authenticated the operator and checked
    /// permission to see this workspace. No bodies, credentials or free text.
    pub(crate) fn letters(&mut self, org: &str) -> Outcome<Vec<Value>> {
        Workspace::new(org).map_err(|_| Error::InvalidInput)?;
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let mut statement = tx.prepare(
            "SELECT event FROM outbox WHERE org=?1 AND failed IS NOT NULL
            ORDER BY failed,event LIMIT 100",
        )?;
        let mut result = Vec::new();
        for id in statement.query_map([org], |r| r.get::<_, String>(0))? {
            let id = id?;
            let row = read(&tx, org, &id)?.ok_or(Error::Unavailable)?;
            let t = row.state.dead_at().ok_or(Error::Unavailable)?;
            row.observe(org, &id, &self.pin, t)?;
            result.push(
                json!({"eventId":id,"orgid":org,"subject":row.subject,"type":EVENT_TYPE,
                "attempts":row.state.attempts(),"error":row.state.reason(),"failedAt":t}),
            );
        }
        drop(statement);
        tx.commit()?;
        Ok(result)
    }

    /// Operator-only. Check the permission to redrive this specific event
    /// outside this API. Always schedule a new claim, never publish inline.
    pub(crate) fn redrive(&mut self, org: &str, id: &str, clock: Clock<'_>) -> Outcome<bool> {
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let Some(row) = read(&tx, org, id)? else {
            return Ok(false);
        };
        let current = snapshot(&tx, org)?;
        let Authority::Allowed(s) = permission(&tx, org, &row.subject, current.as_ref())? else {
            return Err(Error::Denied);
        };
        let now = ensure_live(clock, 0, u64::MAX)?;
        if !row
            .observe(org, id, &self.pin, now)?
            .record
            .permitted(s, now)
        {
            return Err(Error::Denied);
        }
        let Some(state) = row.state.redrive(now)? else {
            return Ok(false);
        };
        replace(&tx, org, id, &state)?;
        ensure_live(clock, now, s.expires_at_ms())?;
        tx.commit()?;
        Ok(true)
    }
}
