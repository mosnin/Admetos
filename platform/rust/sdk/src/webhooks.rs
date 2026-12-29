//! Authenticated, denial-only processing for the Accounts outbox.
//!
//! Bind each bus-issued secret to exactly one subscription and installation
//! when provisioning. Supply the complete, unmodified HTTP fields and bytes.
//! The host verifies transport, enforces a body limit before buffering and
//! commits deduplication with the change. No notice can grant access.
//!
//! Unknown, conflicting or unverifiable state must be reconciled using a
//! separate trusted path. An acknowledged delivery is never evidence that
//! the product updated an enrollment.

use crate::{
    auth::{Refused, Role, agent_id, team_list},
    geometry::{AppId, Subject},
    installation::{Snapshot, Status},
    wire::{MAX_BYTES, MAX_INTEGER, exact, hash_bytes, natural, parse, positive, text, utc},
};
use hmac::{Hmac, KeyInit, Mac};
use serde_json::Value;
use sha2::Sha256;
use zeroize::Zeroizing;

/// Longest acceptable delivery skew in seconds.
pub const WINDOW: u64 = 300;
/// v1 bus signature field.
pub const SIGNATURE: &str = "admetos-signature";
/// v1 bus subscription field.
pub const SUBSCRIPTION: &str = "admetos-subscription";

/// Original receiver inputs. Do not join repeated fields with a comma.
pub struct Delivery<'a> {
    /// Exactly one application/cloudevents+json field.
    pub content_type: &'a [&'a str],
    /// Exactly one [SUBSCRIPTION] field.
    pub subscription: &'a [&'a str],
    /// Exactly one [SIGNATURE] field.
    pub signature: &'a [&'a str],
    /// Original, unconverted UTF-8 bytes.
    pub body: &'a [u8],
}

fn lower_hex(v: &str, n: usize) -> bool {
    v.len() == n
        && v.bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}

fn trace(v: &str) -> bool {
    if v.len() != 55 {
        return false;
    }
    let mut p = v.split('-');
    [2, 32, 16, 2]
        .into_iter()
        .all(|n| p.next().is_some_and(|part| lower_hex(part, n)))
        && p.next().is_none()
}

fn check(secret: &[u8], field: &str, body: &[u8], now: u64, window: u64) -> Result<u64, Refused> {
    if field.len() > 86 || now > MAX_INTEGER || window > WINDOW || body.len() > MAX_BYTES {
        return Err(Refused);
    }
    let (stamp, hex) = field
        .strip_prefix("t=")
        .and_then(|s| s.split_once(",v1="))
        .ok_or(Refused)?;
    if stamp.is_empty()
        || stamp.len() > 16
        || !stamp.bytes().all(|c| c.is_ascii_digit())
        || (stamp.len() > 1 && stamp.starts_with('0'))
        || !lower_hex(hex, 64)
    {
        return Err(Refused);
    }
    let seconds = stamp.parse::<u64>().map_err(|_| Refused)?;
    if seconds > MAX_INTEGER || seconds.abs_diff(now) > window {
        return Err(Refused);
    }
    let mut tag = [0_u8; 32];
    for (n, octet) in tag.iter_mut().enumerate() {
        *octet = u8::from_str_radix(&hex[2 * n..2 * n + 2], 16).map_err(|_| Refused)?;
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).map_err(|_| Refused)?;
    mac.update(stamp.as_bytes());
    mac.update(b".");
    mac.update(body);
    mac.verify_slice(&tag).map_err(|_| Refused)?;
    Ok(seconds)
}

/// One subscription and its pinned product and Accounts lifetime.
/// No Clone, Debug or serialization implementation. The owned key bytes are
/// zeroized on drop. Keep the source secret in managed storage.
pub struct Receiver {
    subscription: String,
    secret: Zeroizing<Vec<u8>>,
    app: String,
    org: String,
    accounts: String,
    generation: u64,
    grant: String,
    window: u64,
}

impl Receiver {
    /// Bind the bus-issued v1 subscription id and secret obtained from an
    /// authenticated, installation-bound registration. Never select a key
    /// using an unverified body. The tolerance may only narrow the v1 window.
    pub fn new(
        snapshot: &Snapshot,
        subscription: &str,
        secret: &str,
        window: u64,
    ) -> Result<Self, Refused> {
        if window > WINDOW
            || snapshot.status() != Status::Active
            || !subscription
                .strip_prefix("sub_")
                .is_some_and(|s| lower_hex(s, 32))
            || !secret
                .strip_prefix("whsec_")
                .is_some_and(|s| lower_hex(s, 64))
        {
            return Err(Refused);
        }
        Ok(Self {
            subscription: subscription.into(),
            secret: Zeroizing::new(secret.as_bytes().to_vec()),
            app: snapshot.app().into(),
            org: snapshot.workspace().into(),
            accounts: snapshot.accounts_id().into(),
            generation: snapshot.generation().ok_or(Refused)?,
            grant: snapshot.grant().id().into(),
            window,
        })
    }

    /// Authenticate a root Accounts event. Use a trusted clock in Unix
    /// seconds. Delivery age is independent of the event's occurrence time.
    pub fn verify(&self, d: &Delivery<'_>, now: u64) -> Result<Notice, Refused> {
        let [kind] = d.content_type else {
            return Err(Refused);
        };
        let [sub] = d.subscription else {
            return Err(Refused);
        };
        let [proof] = d.signature else {
            return Err(Refused);
        };
        if !kind.eq_ignore_ascii_case("application/cloudevents+json")
            || *sub != self.subscription.as_str()
        {
            return Err(Refused);
        }
        let signed = check(&self.secret, proof, d.body, now, self.window)?;
        let value = parse(d.body).map_err(|_| Refused)?;
        let (id, change) = self.decode(&value).ok_or(Refused)?;
        Ok(Notice {
            app: self.app.clone(),
            org: self.org.clone(),
            accounts: self.accounts.clone(),
            generation: self.generation,
            grant: self.grant.clone(),
            subscription: self.subscription.clone(),
            id,
            change,
            reference: hash_bytes(d.body),
            signed,
            window: self.window,
        })
    }

    fn decode(&self, v: &Value) -> Option<(String, Change)> {
        if !exact(
            v,
            &[
                "specversion",
                "id",
                "source",
                "type",
                "time",
                "subject",
                "datacontenttype",
                "data",
                "orgid",
                "actortype",
                "actorid",
                "traceparent",
                "subjectseq",
                "hopcount",
                "idempotencykey",
            ],
        ) || v["specversion"] != "1.0"
            || v["source"] != "adm://accounts"
            || v["actorid"] != "accounts"
            || v["actortype"] != "system"
            || v["orgid"] != self.org
            || !v["time"].as_str().is_some_and(utc)
            || v["datacontenttype"] != "application/json"
            || v.get("traceparent")
                .is_some_and(|x| !x.as_str().is_some_and(trace))
            || v.get("subjectseq").is_some_and(|x| positive(x).is_none())
            || v.get("hopcount").is_some_and(|x| natural(x) != Some(0))
        {
            return None;
        }
        if let Some(key) = v.get("idempotencykey") {
            let key = key.as_str()?;
            if !(1..=200).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
                return None;
            }
        }
        let id = text(v, "id", 128)?;
        if id.encode_utf16().count() < 8 {
            return None;
        }
        let subject = Subject::new(v["subject"].as_str()?).ok()?;
        if subject.app().as_str() != "accounts" {
            return None;
        }
        let typ = v["type"].as_str()?.strip_prefix("com.admetos.accounts.")?;
        let data = v.get("data")?;
        if typ != "signing_key.retired" {
            if data["org"] != self.org {
                return None;
            }
            text(data, "by", 128)?;
        }
        let record = subject.id();
        let change = match (typ, subject.kind()) {
            ("signing_key.retired", "signing_key")
                if exact(data, &["kid"]) && data["kid"] == record =>
            {
                Change::SigningKeyRetired {
                    key_id: record.into(),
                }
            }
            ("organization.deleted", "organization")
                if exact(data, &["org", "by"]) && record == self.org =>
            {
                Change::OrganizationDeleted
            }
            ("installation.removed", "installation")
                if exact(
                    data,
                    &["org", "by", "appId", "installationId", "generation"],
                ) && data["installationId"] == record =>
            {
                let generation = stamp(data, "generation")?;
                let app = AppId::new(data["appId"].as_str()?).ok()?;
                // A workspace-wide subscription can carry another product's
                // removal. Require both identifiers to agree about ownership.
                if (app.as_str() == self.app) != (record == self.accounts) {
                    return None;
                }
                if app.as_str() != self.app {
                    Change::OtherApplication
                } else if generation.is_some_and(|n| n < self.generation) {
                    Change::Superseded
                } else {
                    Change::InstallationRemoved { generation }
                }
            }
            ("agent.revoked", "agent")
                if exact(data, &["org", "by", "agentId"])
                    && data["agentId"] == record
                    && agent_id(record) =>
            {
                Change::AgentRevoked {
                    agent_id: record.into(),
                }
            }
            (_, "person") if data["userId"] == record => person_change(typ, data, record)?,
            _ => return None,
        };
        Some((id.into(), change))
    }
}

fn stamp(data: &Value, name: &str) -> Option<Option<u64>> {
    match data.get(name) {
        None => Some(None),
        Some(n) => Some(Some(positive(n)?)),
    }
}
fn role(v: &Value) -> Option<Role> {
    match v.as_str()? {
        "owner" => Some(Role::Owner),
        "admin" => Some(Role::Admin),
        "member" => Some(Role::Member),
        _ => None,
    }
}
fn person_change(typ: &str, d: &Value, user: &str) -> Option<Change> {
    let version = stamp(d, "membershipVersion")?;
    let reason = match typ {
        "person.erased" if exact(d, &["org", "by", "userId", "membershipVersion"]) => {
            Reason::Erased
        }
        "member.removed"
            if exact(
                d,
                &[
                    "org",
                    "by",
                    "userId",
                    "memberId",
                    "role",
                    "reason",
                    "membershipVersion",
                ],
            ) =>
        {
            text(d, "memberId", 128)?;
            role(&d["role"])?;
            if !matches!(d["reason"].as_str()?, "removed" | "left") {
                return None;
            }
            Reason::Removed
        }
        "member.role_changed"
            if exact(
                d,
                &[
                    "org",
                    "by",
                    "userId",
                    "memberId",
                    "role",
                    "previousRole",
                    "teams",
                    "membershipVersion",
                ],
            ) =>
        {
            text(d, "memberId", 128)?;
            role(&d["role"])?;
            role(&d["previousRole"])?;
            if let Some(teams) = d.get("teams") {
                team_list(teams)?;
            }
            Reason::RoleChanged
        }
        "member.teams_changed"
            if exact(
                d,
                &["org", "by", "userId", "role", "teams", "membershipVersion"],
            ) =>
        {
            version?;
            role(&d["role"])?;
            team_list(&d["teams"])?;
            Reason::TeamsChanged
        }
        _ => return None,
    };
    Some(Change::Person {
        user_id: user.into(),
        version,
        reason,
    })
}

/// Reason to close a person's existing access. Erasure remains terminal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reason {
    /// Removed or left.
    Removed,
    /// Permanently withdrawn. Also schedule the required privacy work.
    Erased,
    /// Recheck the current role and memberships before fresh sign-in.
    RoleChanged,
    /// Recheck the current team list before fresh sign-in.
    TeamsChanged,
}

/// Only denials and verified no-ops. An event cannot provision,
/// reactivate or move an existing session to another lifetime.
#[non_exhaustive]
pub enum Change {
    /// Ignore a stamped removal from an older installation generation.
    Superseded,
    /// A different app and installation in this workspace. Acknowledge without changing access.
    OtherApplication,
    /// Stop this installation. Missing or future generations require reconciliation.
    InstallationRemoved {
        /// Observed Accounts generation, when supplied.
        generation: Option<u64>,
    },
    /// The workspace is gone. Persist a terminal mark.
    OrganizationDeleted,
    /// Persist the issuer-wide tombstone and retire the key in live verifiers.
    SigningKeyRetired {
        /// Key id from the pinned issuer.
        key_id: String,
    },
    /// Revoke this direct agent in the workspace.
    AgentRevoked {
        /// Bare agent id.
        agent_id: String,
    },
    /// Hold the affected person's current access. Preserve the monotonic mark.
    Person {
        /// Accounts person id.
        user_id: String,
        /// Stamped version. Never use an absent stamp to clear a hold.
        version: Option<u64>,
        /// Type of change that needs reconciliation.
        reason: Reason,
    },
}

/// Authenticated notice. Store the id, subscription, org, publisher and
/// body reference with the effect, so conflicting redelivery closes access.
pub struct Notice {
    app: String,
    org: String,
    accounts: String,
    generation: u64,
    grant: String,
    subscription: String,
    id: String,
    reference: String,
    change: Change,
    signed: u64,
    window: u64,
}

impl Notice {
    /// Subscription from the trusted binding.
    pub fn subscription(&self) -> &str {
        &self.subscription
    }
    /// Workspace from the trusted binding.
    pub fn workspace(&self) -> &str {
        &self.org
    }
    /// Event id, stable across signed retries.
    pub fn event_id(&self) -> &str {
        &self.id
    }
    /// Digest of the exact bytes used by the sender.
    pub fn body_reference(&self) -> &str {
        &self.reference
    }
    /// Recheck lifetime and delivery window in the receiving transaction.
    /// A denial still applies if the previous positive snapshot has expired.
    /// Duplicate detection must include the original lifetime.
    pub fn change<'a>(&'a self, current: &Snapshot, now: u64) -> Result<&'a Change, Refused> {
        if self.app != current.app()
            || self.org != current.workspace()
            || self.accounts != current.accounts_id()
            || Some(self.generation) != current.generation()
            || self.grant != current.grant().id()
            || now > MAX_INTEGER
            || self.signed.abs_diff(now) > self.window
        {
            return Err(Refused);
        }
        Ok(&self.change)
    }
}
