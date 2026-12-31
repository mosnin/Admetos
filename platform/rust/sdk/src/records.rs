//! Bind one versioned write and correlate an application receipt.
//!
//! A match is a statement about a specific past commit on an authenticated
//! channel. Always check current local policy before returning it. It cannot
//! authorize a write, prove delivery or certify current record state.

use crate::{
    access::{Effect, Request},
    auth::Kind,
    geometry::Address,
    installation::Grant,
    wire::{
        InvalidMessage, MAX_INTEGER, arguments_hash, canonical, digest, exact, operation_key,
        parse, positive, text, tool, utc,
    },
};
use serde_json::{Value, json};
use std::fmt;

/// Strong entity tag under the shared HTTP profile. A single quoted value
/// is required. Wildcards, weak tags and lists are refused.
pub fn strong_etag(tag: &str) -> bool {
    (2..=256).contains(&tag.len())
        && tag.starts_with('"')
        && tag.ends_with('"')
        && tag.as_bytes()[1..tag.len() - 1]
            .iter()
            .all(|b| matches!(*b, 0x21 | 0x23..=0x7e))
}

/// Current record tag in the shared version profile.
pub fn record_etag(version: u64) -> Result<String, InvalidMessage> {
    if version > MAX_INTEGER {
        return Err(InvalidMessage);
    }
    Ok(format!("\"admetos-v1-{version}\""))
}

/// Validated ordinary operation key. A reserved prefix must also meet
/// the prepared-operation syntax. Binding is checked separately.
pub fn valid_operation_key(key: &str) -> bool {
    operation_key(key) && (!key.starts_with(PREPARED) || is_prepared(key))
}

const PREPARED: &str = "adm.r1.";

/// Recognize the reserved v1 position-key syntax, without trusting it.
pub fn is_prepared(key: &str) -> bool {
    if key.len() != 104 || !key.starts_with(PREPARED) || !key.is_ascii() {
        return false;
    }
    key.as_bytes()[39] == b'.'
        && key[7..39]
            .bytes()
            .chain(key[40..].bytes())
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn position(
    r: &Request<'_>,
    grant: &Grant,
    version: u64,
    nonce: &str,
) -> Result<String, InvalidMessage> {
    if version >= MAX_INTEGER {
        return Err(InvalidMessage);
    }
    let p = r.principal();
    let kind = match p.kind() {
        Kind::Person(_) => "person",
        Kind::Agent => "agent",
    };
    let reference = arguments_hash(&json!({"protocol":"admetos.record.position.v1",
        "orgId":p.workspace(),"principal":{"id":p.id(),"kind":kind},
        "subject":r.address().subject().as_str(),"grant":grant.to_json(),
        "expectedVersion":version,"nonce":nonce}))?;
    Ok(format!("{PREPARED}{nonce}.{}", &reference[7..]))
}

/// Generate a fresh key on an authorized read. Capture the current record
/// version and grant in the transaction. A key grants no access.
pub fn prepare_key(r: &Request<'_>, grant: &Grant, version: u64) -> Result<String, InvalidMessage> {
    if r.rule().effect != Effect::Read {
        return Err(InvalidMessage);
    }
    let nonce = crate::wire::nonce_hex()?;
    position(r, grant, version, &nonce)
}

/// Trusted tool definition and pre-dispatch write conditions.
pub struct Write<'a> {
    /// Declared argument carrying the exact subject URN.
    pub target_argument: &'a str,
    /// Optional declared argument carrying the operation key.
    pub key_argument: Option<&'a str>,
    /// Key for this logical operation. Preserve it on retries.
    pub key: &'a str,
    /// Version before dispatch. Zero denotes an absent record.
    pub expected_version: u64,
    /// Exact conditional header sent with the request.
    pub if_match: Option<&'a str>,
    /// Whether this particular tool supports a conditional header.
    pub accepts_if_match: bool,
}

impl Write<'_> {
    /// Bind a validated JSON argument object to an authenticated actor, tool,
    /// subject, next version, operation key and optional strong tag.
    /// Validate the app-specific input schema before calling this method.
    /// Reserved keys require [Self::bind_at] with the current owner grant.
    pub fn bind(&self, r: &Request<'_>, args: &Value) -> Result<ExpectedCommit, InvalidMessage> {
        if self.key.starts_with(PREPARED) {
            return Err(InvalidMessage);
        }
        self.build(r, args)
    }

    /// Bind an ordinary or prepared operation. Check the reserved position
    /// before consulting any previous operation, even with retention disabled.
    pub fn bind_at(
        &self,
        r: &Request<'_>,
        grant: &Grant,
        args: &Value,
    ) -> Result<ExpectedCommit, InvalidMessage> {
        if self.key.starts_with(PREPARED)
            && (!is_prepared(self.key)
                || self.key != position(r, grant, self.expected_version, &self.key[7..39])?)
        {
            return Err(InvalidMessage);
        }
        self.build(r, args)
    }

    fn build(&self, r: &Request<'_>, args: &Value) -> Result<ExpectedCommit, InvalidMessage> {
        let address = r.address();
        let target = address.subject().as_str();
        let p = r.principal();
        if r.rule().effect != Effect::Write
            || !operation_key(self.key)
            || self.expected_version >= MAX_INTEGER
            || !args.is_object()
            || self.target_argument.is_empty()
            || args.get(self.target_argument).and_then(Value::as_str) != Some(target)
            || self.key_argument.is_some_and(|k| {
                k.is_empty()
                    || k == self.target_argument
                    || args.get(k).and_then(Value::as_str) != Some(self.key)
            })
            || self
                .if_match
                .is_some_and(|tag| !self.accepts_if_match || !strong_etag(tag))
        {
            return Err(InvalidMessage);
        }
        let spelled = canonical(args)?;
        // Apply the tighter inbound number bounds even to values built by a handler.
        parse(spelled.as_bytes())?;
        let arguments = crate::wire::hash_bytes(spelled.as_bytes());
        let principal = match p.kind() {
            Kind::Person(_) => "person",
            Kind::Agent => "agent",
        };
        let next = self.expected_version + 1;
        let binding = json!({"protocol":"admetos.record.request.v1","orgId":p.workspace(),
            "subject":target,"principal":{"kind":principal,"id":p.id()},"tool":r.rule().tool,
            "argumentsHash":arguments,"idempotencyKey":self.key,"version":next,"ifMatch":self.if_match});
        let request = arguments_hash(&binding)?;
        Ok(ExpectedCommit {
            org: p.workspace().into(),
            subject: target.into(),
            kind: principal,
            actor: p.id().into(),
            tool: r.rule().tool.into(),
            version: next,
            arguments,
            request,
        })
    }
}

/// Fields captured before dispatch. Keep these in private state when the
/// reply may be lost. Never reconstruct the expected identity from a reply.
#[derive(Clone, PartialEq, Eq)]
pub struct ExpectedCommit {
    org: String,
    subject: String,
    kind: &'static str,
    actor: String,
    tool: String,
    version: u64,
    arguments: String,
    request: String,
}

impl fmt::Debug for ExpectedCommit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ExpectedCommit(..)")
    }
}

impl ExpectedCommit {
    /// Digest of the canonical, validated argument snapshot.
    pub fn arguments_hash(&self) -> &str {
        &self.arguments
    }
    /// Full v1 digest including key and conditional tag.
    pub fn request_hash(&self) -> &str {
        &self.request
    }
    /// Version immediately after the identified commit.
    pub const fn version(&self) -> u64 {
        self.version
    }
    /// Representation used in the SDK's private comparison state.
    pub fn to_json(&self) -> Value {
        json!({"orgId":self.org,"subject":self.subject,"principal":{"kind":self.kind,"id":self.actor},
            "tool":self.tool,"version":self.version,"argumentsHash":self.arguments,"requestHash":self.request})
    }

    fn read(v: &Value) -> Option<Self> {
        let org = text(v, "orgId", 128)?;
        let subject = text(v, "subject", 256)?;
        Address::new(org, subject).ok()?;
        let t = v["tool"].as_str().filter(|s| tool(s))?;
        let p = &v["principal"];
        if !exact(p, &["kind", "id"]) {
            return None;
        }
        let kind = match p["kind"].as_str()? {
            "person" => "person",
            "agent" => "agent",
            _ => return None,
        };
        Some(Self {
            org: org.to_owned(),
            subject: subject.to_owned(),
            kind,
            actor: text(p, "id", 200)?.into(),
            tool: t.into(),
            version: positive(&v["version"])?,
            arguments: v["argumentsHash"].as_str().filter(|s| digest(s))?.into(),
            request: v["requestHash"].as_str().filter(|s| digest(s))?.into(),
        })
    }

    /// Recover only from the same trusted client store that captured the
    /// pre-dispatch expectation. A receipt cannot be substituted for it.
    pub fn restore(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        let v = parse(bytes)?;
        if !exact(
            &v,
            &[
                "orgId",
                "subject",
                "principal",
                "tool",
                "version",
                "argumentsHash",
                "requestHash",
            ],
        ) {
            return Err(InvalidMessage);
        }
        Self::read(&v).ok_or(InvalidMessage)
    }

    /// Prepare an owner's receipt within the record transaction. Persist it
    /// atomically with the record, then expose it only after commit succeeds.
    pub fn prepare_receipt(
        &self,
        id: &str,
        committed_at: &str,
        event_id: Option<&str>,
    ) -> Result<Receipt, InvalidMessage> {
        if !valid_id(id) || !utc(committed_at) || event_id.is_some_and(|v| !valid_id(v)) {
            return Err(InvalidMessage);
        }
        Ok(Receipt {
            fields: self.clone(),
            id: id.into(),
            committed: committed_at.into(),
            event: event_id.map(str::to_owned),
        })
    }

    /// Compare every covered field. The original operation key and condition
    /// are included through the request digest.
    pub fn compare(&self, receipt: &Receipt) -> bool {
        self == &receipt.fields
    }
}

fn valid_id(id: &str) -> bool {
    crate::wire::name(id, 128) && id.encode_utf16().count() >= 8
}

/// Evidence owned by a single application. Fetch only from trusted storage
/// or an authenticated channel. This structure carries no signature.
pub struct Receipt {
    fields: ExpectedCommit,
    id: String,
    committed: String,
    event: Option<String>,
}

impl Receipt {
    /// Validate one complete receipt. Legacy or incomplete evidence fails.
    pub fn decode(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        let v = parse(bytes)?;
        if !exact(
            &v,
            &[
                "receiptVersion",
                "id",
                "orgId",
                "subject",
                "principal",
                "tool",
                "argumentsHash",
                "requestHash",
                "version",
                "committedAt",
                "eventId",
            ],
        ) || v["receiptVersion"] != 1
        {
            return Err(InvalidMessage);
        }
        let fields = ExpectedCommit::read(&v).ok_or(InvalidMessage)?;
        let event = match v.get("eventId") {
            None => None,
            Some(v) => Some(v.as_str().ok_or(InvalidMessage)?),
        };
        fields.prepare_receipt(
            v["id"].as_str().ok_or(InvalidMessage)?,
            v["committedAt"].as_str().ok_or(InvalidMessage)?,
            event,
        )
    }
    /// Application-issued id.
    pub fn id(&self) -> &str {
        &self.id
    }
    /// Local commit time in UTC.
    pub fn committed_at(&self) -> &str {
        &self.committed
    }
    /// Id of an event from the same transaction, where present.
    pub fn event_id(&self) -> Option<&str> {
        self.event.as_deref()
    }
    /// Committed version.
    pub const fn version(&self) -> u64 {
        self.fields.version
    }
    /// Serialize the strict record-receipt.v1 representation.
    pub fn to_json(&self) -> Value {
        let mut v = self.fields.to_json();
        v["receiptVersion"] = json!(1);
        v["id"] = json!(self.id);
        v["committedAt"] = json!(self.committed);
        if let Some(id) = &self.event {
            v["eventId"] = json!(id);
        }
        v
    }
}
