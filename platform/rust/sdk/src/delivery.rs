//! Single-event outbox decisions for ADR 0060. Durable state, not a scheduler.
//!
//! Create [Delivery] in the record transaction. On a due row, take one
//! [Lease] and persist its entire replacement [Delivery] **before** using
//! it. At each boundary load a fresh [Observation] in the same owner, check
//! the deadline and cancellation, and durably apply the [Step] inside that
//! transaction. Perform network I/O outside transactions. Discard the
//! returned handle on any failed or uncertain commit.
//!
//! An SDK check can stop a new local dispatch. A receiver must check the
//! installation again to close the race with a change after dispatch.
//! Keep the original id on recovery. Redrive is a privileged operation.
//! The transport owns exact HTTPS endpoints, authentication, token scope,
//! trace propagation, bounded bodies and a deadline for **each** call.
//! Never log tokens, data, responses or stored event bodies.
use crate::{
    geometry::Address,
    installation::{Grant, Snapshot, Status as GrantStatus},
    owners::PinnedWriter,
    scope::Scope,
    wire::{
        InvalidMessage, MAX_INTEGER, exact, name, nonce_hex, operation_key, parse, utc, uuid_v4,
    },
};
use serde_json::{Value, json};
use std::convert::Infallible;

pub mod http;
mod state;
/// Limit for the entire encoded POST on the plain event path.
pub const MAX_POST_BYTES: usize = 256 * 1024;
pub use state::{Delivery, Status};
/// A failed eighth attempt becomes an operator-visible dead letter.
pub const MAX_ATTEMPTS: u8 = 8;
/// An unrenewable eleven-minute worker lease.
pub const LEASE_MS: u64 = 660_000;
/// Maximum duration of one outbound call, in milliseconds.
pub const CALL_TIMEOUT_MS: u64 = 10_000;
/// Maximum delay a Retry-After instruction can add, in milliseconds.
pub const MAX_RETRY_AFTER_MS: u64 = 86_400_000;

/// Default delay after a failed attempt. Capped at one hour.
pub const fn retry_delay_ms(attempts: u8) -> u64 {
    match attempts {
        0 | 1 => 30_000,
        2..=7 => 30_000 << (attempts - 1),
        _ => 3_600_000,
    }
}

/// Coarse HTTP classification only. Success still requires an exact acknowledgement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Verdict {
    /// Check the entire reply before recording a success.
    Inspect,
    /// Transient or unknown result.
    Retry,
    /// Permanent refusal.
    Dead,
}
/// Apply the shared response rules. Pass a verified top-level code, if present.
pub fn classify(status: Option<u16>, code: Option<&str>) -> Verdict {
    match status {
        Some(200..=299) => Verdict::Inspect,
        Some(429) if code == Some("unlinked_budget") => Verdict::Dead,
        None | Some(401 | 408 | 409 | 425 | 429 | 500..=599) => Verdict::Retry,
        Some(100..=599) => Verdict::Dead,
        _ => Verdict::Retry,
    }
}

/// The host has finished one bounded request. A missing, cancelled, or
/// unparseable transport result must not become evidence of acceptance.
#[derive(Clone, Copy)]
pub enum Response<'a> {
    /// No conclusive HTTP reply.
    Lost,
    /// The transport authenticated the endpoint and bounded this response.
    Http {
        /// Final HTTP status. Reject redirects in the transport.
        status: u16,
        /// Raw JSON bytes. Preserve duplicate fields so parsing can refuse them.
        body: &'a [u8],
        /// Already normalized by the host, from one valid Retry-After header.
        retry_after_ms: Option<u64>,
    },
}

enum Outcome {
    Sent,
    Dead(&'static str),
    Retry(&'static str, u64),
}

impl Response<'_> {
    fn outcome(self, event: Option<&str>) -> Outcome {
        let Self::Http {
            status,
            body,
            retry_after_ms,
        } = self
        else {
            return Outcome::Retry("unavailable", 0);
        };
        let doc = parse(body).ok();
        let delay = retry_after_ms.unwrap_or(0).min(MAX_RETRY_AFTER_MS);
        match classify(Some(status), doc.as_ref().and_then(|v| v["code"].as_str())) {
            Verdict::Dead => Outcome::Dead("refused"),
            Verdict::Retry => Outcome::Retry("transient", delay),
            Verdict::Inspect => match event {
                None => Outcome::Retry("invalid_token_response", 0),
                Some(id)
                    if doc.is_some_and(|v| {
                        exact(&v, &["accepted", "deduplicated", "unlinked"])
                            && v["accepted"] == json!([id])
                            && v.get("deduplicated").is_none_or(|m| {
                                m.as_object()
                                    .is_some_and(|map| map.iter().all(|(k, v)| k == id && v == id))
                            })
                            && v.get("unlinked").is_none_or(|m| {
                                m.as_object().is_some_and(|map| map.keys().all(|k| k == id))
                            })
                    }) =>
                {
                    Outcome::Sent
                }
                Some(_) => Outcome::Retry("missing_acknowledgement", 0),
            },
        }
    }
}

/// An immutable, plain application event. Excludes record views, batches
/// and agent proof forwarding. The product must check its own data schema
/// and current declared type independently before requesting publication.
pub struct Record<'a> {
    /// The entire verified record address. Use this before accessing the owner.
    pub address: Address<'a>,
    /// Expected event id from the row key, never chosen by a dispatcher.
    pub id: &'a str,
    /// Exact bytes from the original change transaction.
    pub bytes: &'a [u8],
    /// Exact, approved event name for this record kind.
    pub event_type: &'a str,
    /// Original local installation lifetime and revision.
    pub grant: &'a Grant,
    /// Original Accounts installation.
    pub accounts_id: &'a str,
    /// Original Accounts generation.
    pub generation: u64,
}

impl Record<'_> {
    /// Check whether this exact installation still permits publishing.
    /// This checks grant continuity only. Also check the event type, product
    /// policy, authorization to redrive, current owner and worker claim.
    pub fn permitted(&self, s: &Snapshot, now: u64) -> bool {
        s.fresh(now)
            && s.status() == GrantStatus::Active
            && s.grant() == self.grant
            && s.workspace() == self.address.workspace().as_str()
            && s.app() == self.address.subject().app().as_str()
            && s.generation() == Some(self.generation)
            && s.accounts_id() == self.accounts_id
            && s.valid_from() <= now / 1000
            && s.scopes().contains(Scope::EventsPublish)
    }
    /// Check a narrow v1 event before enqueue and again before claim.
    pub fn validate(&self) -> Result<(), InvalidMessage> {
        if self.bytes.len() > MAX_POST_BYTES - br#"{"events":[]}"#.len() {
            return Err(InvalidMessage);
        }
        let v = parse(self.bytes)?;
        let app = self.address.subject().app().as_str();
        if !exact(
            &v,
            &[
                "specversion",
                "id",
                "time",
                "orgid",
                "subject",
                "actortype",
                "actorid",
                "source",
                "type",
                "datacontenttype",
                "data",
                "idempotencykey",
            ],
        ) || v["specversion"] != "1.0"
            || v["id"] != self.id
            || !(8..=128).contains(&self.id.len())
            || !operation_key(self.id)
            || v["idempotencykey"] != format!("sdk.{}", self.id)
            || !v["time"].as_str().is_some_and(utc)
            || v["orgid"] != self.address.workspace().as_str()
            || v["subject"] != self.address.subject().as_str()
            || v["actortype"] != "system"
            || v["actorid"] != app
            || v["source"] != format!("adm://{app}")
            || v["type"] != self.event_type
            || !name(self.event_type, 200)
            || !self.event_type.starts_with(&format!("com.admetos.{app}."))
            || v["datacontenttype"] != "application/json"
            || !v["data"].is_object()
            || serde_json::to_vec(&v["data"])
                .map_err(|_| InvalidMessage)?
                .len()
                > 65_536
            || !name(self.accounts_id, 128)
            || !(1..=MAX_INTEGER).contains(&self.generation)
        {
            return Err(InvalidMessage);
        }
        Ok(())
    }
}

/// Trusted, contemporaneous facts read at the **current** owner.
pub struct Observation<'a> {
    /// Clock in Unix milliseconds. Enforce monotonicity between samples at the owner.
    pub now: u64,
    /// Independent expectation for this writer.
    pub writer: &'a PinnedWriter,
    /// Actual physical owner header from the same transaction.
    pub header: &'a [u8],
    /// The stored, immutable record.
    pub record: Record<'a>,
    /// The complete, current delivery state from storage.
    pub state: &'a Delivery,
}

/// Product check at the local boundary. Grant authorization alone does not
/// prove that a specific event may still leave the application.
#[derive(Clone, Copy)]
pub enum Authority<'a> {
    /// Product policy and the exact declaration still permit publication.
    /// Independently verify the installation and publication permission.
    Allowed(&'a Snapshot),
    /// Known withdrawal or explicit local denial.
    Denied,
    /// No reliable current decision. Never send.
    Unavailable,
}

/// Apply the decision only within the transaction that supplied the observation.
#[must_use]
pub enum Step<T> {
    /// Stop. Neither change the row nor continue the attempt.
    Superseded,
    /// After successful commit, proceed once with this handle.
    Proceed(T),
    /// Persist this state. A sent row may be removed. Never continue this attempt.
    Store(Delivery),
}
/// No network step can follow this result.
pub type Settlement = Step<Infallible>;

/// Worker-private handle. Never reconstruct a handle from a persisted
/// claim on restart. Wait for a new claim and do not reuse claim ids.
pub struct Lease {
    state: Delivery,
    time: u64,
    until: u64,
    org: String,
    app: String,
    event: String,
    bytes: Vec<u8>,
    writer: Vec<u8>,
    grant: Grant,
    accounts_id: String,
    generation: u64,
}

/// Authority to request one publisher token, subject to host deadlines.
pub struct Mint(Lease);
/// One exact event after the second grant check. Do not cache or retry this handle.
pub struct Submission(Lease);

impl Lease {
    /// Claim one due event. Persist [Self::state] atomically, comparing
    /// the original record and delivery state. No network activity yet.
    pub fn take(o: &Observation<'_>) -> Result<Option<Self>, InvalidMessage> {
        if o.now > MAX_INTEGER {
            return Err(InvalidMessage);
        }
        if !o.state.due(o.now) {
            return Ok(None);
        }
        let r = &o.record;
        o.writer
            .check(r.address, o.header)
            .map_err(|_| InvalidMessage)?;
        r.validate()?;
        Ok(Some(Self {
            state: o.state.claim(o.now)?,
            time: o.now,
            until: o.now,
            org: r.address.workspace().as_str().into(),
            app: r.address.subject().app().as_str().into(),
            event: r.id.into(),
            bytes: r.bytes.to_vec(),
            writer: o.header.to_vec(),
            grant: r.grant.clone(),
            accounts_id: r.accounts_id.into(),
            generation: r.generation,
        }))
    }
    /// Write to durable storage on claim. Never use the handle until committed.
    pub const fn state(&self) -> &Delivery {
        &self.state
    }
    fn held(&self, o: &Observation<'_>) -> bool {
        let r = &o.record;
        o.now >= self.time
            && o.now < self.state.next_attempt_at()
            && o.state == &self.state
            && o.header == self.writer
            && o.writer.check(r.address, o.header).is_ok()
            && self.event == r.id
            && self.bytes == r.bytes
            && r.grant == &self.grant
            && r.accounts_id == self.accounts_id
            && r.generation == self.generation
            && r.validate().is_ok()
    }
    fn check<T>(
        mut self,
        o: &Observation<'_>,
        access: Authority<'_>,
        next: impl FnOnce(Self) -> T,
    ) -> Result<Step<T>, InvalidMessage> {
        if !self.held(o) {
            return Ok(Step::Superseded);
        }
        let r = &o.record;
        let denied = match access {
            Authority::Denied => Outcome::Dead("grant_changed"),
            Authority::Unavailable => Outcome::Retry("access_unavailable", 0),
            Authority::Allowed(s) if !s.fresh(o.now) => Outcome::Retry("access_unavailable", 0),
            Authority::Allowed(s) => {
                if r.permitted(s, o.now) {
                    self.time = o.now;
                    self.until = s.expires_at_ms().min(self.state.next_attempt_at());
                    return Ok(Step::Proceed(next(self)));
                }
                Outcome::Dead("grant_changed")
            }
        };
        Ok(Step::Store(self.state.settle(o.now, denied)?))
    }
    /// Recheck authority before a credential request.
    pub fn token(
        self,
        o: &Observation<'_>,
        access: Authority<'_>,
    ) -> Result<Step<Mint>, InvalidMessage> {
        self.check(o, access, Mint)
    }
    fn finish(self, o: &Observation<'_>, outcome: Outcome) -> Result<Settlement, InvalidMessage> {
        if !self.held(o) {
            return Ok(Step::Superseded);
        }
        Ok(Step::Store(self.state.settle(o.now, outcome)?))
    }
}

impl Mint {
    /// Credential acquisition failed. A 2xx with an unusable response is retryable.
    pub fn failed(
        self,
        o: &Observation<'_>,
        response: Response<'_>,
    ) -> Result<Settlement, InvalidMessage> {
        self.0.finish(o, response.outcome(None))
    }
    /// Only after the host validated a fresh publish-only credential for the
    /// correct issuer, audience and workspace. Recheck the actual writer
    /// after the credential request, immediately before publication.
    pub fn submit(
        self,
        o: &Observation<'_>,
        access: Authority<'_>,
    ) -> Result<Step<Submission>, InvalidMessage> {
        self.0.check(o, access, Submission)
    }
}

impl Submission {
    /// Exact event bytes for the one permitted attempt. Never regenerate the payload or id.
    pub fn event(&self) -> &[u8] {
        &self.0.bytes
    }
    /// Settle a real attempt. This may retire an acknowledged event after
    /// subsequent withdrawal. It never grants permission for another call.
    pub fn settle(
        self,
        o: &Observation<'_>,
        response: Response<'_>,
    ) -> Result<Settlement, InvalidMessage> {
        let outcome = response.outcome(Some(&self.0.event));
        self.0.finish(o, outcome)
    }
}
