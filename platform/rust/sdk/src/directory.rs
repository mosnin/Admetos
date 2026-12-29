//! One-shot private directory observations. The product supplies an
//! authenticated, destination-pinned channel between its own services.
//! A caller-provided answer has no standing. Full local checks still apply.
//!
//! Start a [Lookup] per operation. Drop it on cancellation. Consume it in
//! the owner transaction, including for replay. The elapsed time includes
//! transport, queuing and local contention.

use crate::{
    access::{Controls, Enrollment, Request},
    auth::{Kind, Principal, Refused, Verifier, agent_id, team_list},
    geometry::{AppId, Home, Workspace, home_of, placement_lanes},
    installation::{Grant, Snapshot},
    wire::{
        InvalidMessage, MAX_INTEGER, arguments_hash, digest, exact, natural, parse, positive, text,
    },
};
use serde_json::{Value, json};

/// Maximum round trip and observation lifetime, in milliseconds.
pub const MAX_AGE: u64 = 5000;

fn nonce() -> Result<String, Refused> {
    let hex = crate::wire::nonce_hex().map_err(|_| Refused)?;
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// Structurally checked v1 query with the stricter, lowercase UUIDv4 nonce
/// produced by the platform. It contains private identity data. A directory
/// must independently authenticate its transport and check exact enrollment.
pub struct Query {
    value: Value,
    home: Home,
    hash: String,
}

impl Query {
    /// Decode a query on a trusted private channel.
    pub fn decode(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        if bytes.len() > 16 * 1024 {
            return Err(InvalidMessage);
        }
        Self::read(parse(bytes)?).ok_or(InvalidMessage)
    }

    fn read(v: Value) -> Option<Self> {
        if !exact(
            &v,
            &[
                "queryVersion",
                "nonce",
                "appId",
                "orgId",
                "issuedAt",
                "expiresAt",
                "keyId",
                "actor",
            ],
        ) || v["queryVersion"] != 1
            || !crate::wire::uuid_v4(v["nonce"].as_str()?)
            || natural(&v["issuedAt"])? >= positive(&v["expiresAt"])?
        {
            return None;
        }
        let app = AppId::new(v["appId"].as_str()?).ok()?;
        let org = Workspace::new(text(&v, "orgId", 128)?).ok()?;
        if v.get("keyId").is_some() {
            text(&v, "keyId", 256)?;
        }
        let actor = &v["actor"];
        let id = text(actor, "id", 128)?;
        let kind = actor["kind"].as_str()?;
        match kind {
            "person" => {
                if !exact(actor, &["kind", "id", "role", "teams", "membershipVersion"])
                    || !matches!(actor["role"].as_str()?, "member" | "admin" | "owner")
                    || id.starts_with("agent:")
                    || id.starts_with("app:")
                {
                    return None;
                }
                team_list(&actor["teams"])?;
                if let Some(n) = actor.get("membershipVersion") {
                    positive(n)?;
                }
            }
            "agent" if exact(actor, &["kind", "id"]) && agent_id(id) => (),
            _ => return None,
        }
        let hint = placement_lanes(&serde_json::to_string(&[kind, id]).ok()?);
        let urn = format!("urn:admetos:{}:principal:{hint:016x}", app.as_str());
        let home = home_of(org.as_str(), &urn).ok()?;
        let hash = arguments_hash(&v).ok()?;
        Some(Self {
            value: v,
            home,
            hash,
        })
    }

    fn create(p: &Principal) -> Result<Self, Refused> {
        let actor = match p.kind() {
            Kind::Agent => json!({"kind":"agent","id":p.id()}),
            Kind::Person(role) => {
                let mut actor =
                    json!({"kind":"person","id":p.id(),"role":role.name(),"teams":p.teams()});
                if let Some(n) = p.membership_version() {
                    actor["membershipVersion"] = json!(n);
                }
                actor
            }
        };
        Self::read(
            json!({"queryVersion":1,"appId":p.app(),"orgId":p.workspace(),
            "nonce":nonce()?,"issuedAt":p.issued_at(),"expiresAt":p.expires_at(),
            "keyId":p.key_id(),"actor":actor}),
        )
        .ok_or(Refused)
    }
    /// Private query to send to the owner. Never include it in telemetry.
    pub fn value(&self) -> &Value {
        &self.value
    }
    /// Placement in the application's private principal directory. Resolve
    /// ownership independently and look up the full key even on a collision.
    pub const fn home(&self) -> Home {
        self.home
    }
    /// Content reference for correlating one answer, never a credential.
    pub fn hash(&self) -> &str {
        &self.hash
    }
}

/// Structurally valid decision. This has no use as a bearer credential.
pub struct Decision {
    query_hash: String,
    grant: Grant,
    checked: u64,
    until: u64,
}

impl Decision {
    /// Check the message and time interval without trusting its contents.
    pub fn decode(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        if bytes.len() > 4096 {
            return Err(InvalidMessage);
        }
        let v = parse(bytes)?;
        if !exact(
            &v,
            &[
                "decisionVersion",
                "queryHash",
                "grant",
                "checkedAt",
                "validUntil",
            ],
        ) || v["decisionVersion"] != 1
        {
            return Err(InvalidMessage);
        }
        let grant = Grant::read(&v["grant"]).ok_or(InvalidMessage)?;
        let hash = v["queryHash"]
            .as_str()
            .filter(|s| digest(s))
            .ok_or(InvalidMessage)?;
        let checked = natural(&v["checkedAt"]).ok_or(InvalidMessage)?;
        let until = positive(&v["validUntil"]).ok_or(InvalidMessage)?;
        if until <= checked || until - checked > MAX_AGE {
            return Err(InvalidMessage);
        }
        Ok(Self {
            query_hash: hash.to_owned(),
            grant,
            checked,
            until,
        })
    }
}

/// One pending exchange, bound to the original request, grant and deadline.
/// This type does not implement Clone or Deserialize.
#[must_use = "a lookup must be completed once in the writer or dropped"]
pub struct Lookup<'a> {
    request: &'a Request<'a>,
    query: Query,
    grant: Grant,
    start: u64,
    age: u64,
}

impl<'a> Lookup<'a> {
    /// Open only after initial admission. The clock and age are in milliseconds.
    /// The host controls cancellation and authenticates the directory channel.
    pub fn begin(
        request: &'a Request<'a>,
        verifier: &Verifier,
        snapshot: &Snapshot,
        now_ms: u64,
        age_ms: u64,
    ) -> Result<Self, Refused> {
        let p = request.principal();
        if !(1..=MAX_AGE).contains(&age_ms)
            || now_ms > MAX_INTEGER
            || !verifier.current(p, now_ms / 1000)
            || !snapshot.accepts(p.app(), p.workspace(), p.issued_at(), now_ms)
            || !snapshot.scopes().covers(request.rule().scopes)
        {
            return Err(Refused);
        }
        Ok(Self {
            request,
            query: Query::create(p)?,
            grant: snapshot.grant().clone(),
            start: now_ms,
            age: age_ms,
        })
    }

    /// Message and destination for this exchange.
    pub const fn query(&self) -> &Query {
        &self.query
    }

    /// Consume one private answer at the point of use. Independently recheck
    /// current policy for the original request inside the same transaction.
    pub fn finish(
        self,
        answer: &[u8],
        verifier: &Verifier,
        snapshot: &Snapshot,
        enrollment: &Enrollment<'_>,
        tx: &impl Controls,
    ) -> Result<(), Refused> {
        let d = Decision::decode(answer).map_err(|_| Refused)?;
        if d.query_hash != self.query.hash
            || d.grant != self.grant
            || &self.grant != snapshot.grant()
            || d.checked < self.start
            || d.until > self.request.principal().expires_at().saturating_mul(1000)
        {
            return Err(Refused);
        }
        let now = self.request.check_at(verifier, snapshot, enrollment, tx)?;
        if now < d.checked || now >= d.until || now - self.start >= self.age {
            return Err(Refused);
        }
        Ok(())
    }
}
