//! Product-owned installation snapshots. These private observations travel
//! between authenticated stores and their writers. Never accept one from
//! a browser, an agent, a request header or a tool argument.
//!
//! Carry both the Accounts installation generation and the product's local
//! grant. A return can reuse the same Accounts id. It must start a new grant.

use crate::{
    geometry::{AppId, Workspace},
    scope::{Scope, Scopes},
    wire::{InvalidMessage, MAX_INTEGER, exact, name, natural, parse, positive, text},
};
use serde_json::{Value, json};
use std::fmt;

/// Revision of one product-local grant. The id changes on reinstallation.
/// The counter increases on every locally relevant change, across lifetimes.
#[derive(Clone, PartialEq, Eq)]
pub struct Grant {
    id: String,
    revision: u64,
}

impl Grant {
    /// Reconstruct an owner-issued grant from the trusted store.
    pub fn new(id: &str, revision: u64) -> Result<Self, InvalidMessage> {
        if !name(id, 200) || !(1..=MAX_INTEGER).contains(&revision) {
            return Err(InvalidMessage);
        }
        Ok(Self {
            id: id.into(),
            revision,
        })
    }
    pub(crate) fn read(v: &Value) -> Option<Self> {
        if !exact(v, &["installationId", "revision"]) {
            return None;
        }
        Self::new(v["installationId"].as_str()?, positive(&v["revision"])?).ok()
    }
    /// Product-issued installation id.
    pub fn id(&self) -> &str {
        &self.id
    }
    /// Monotonic local counter.
    pub const fn revision(&self) -> u64 {
        self.revision
    }
    /// Representation in the v1 contracts.
    pub fn to_json(&self) -> Value {
        json!({"installationId":self.id,"revision":self.revision})
    }
}

impl fmt::Debug for Grant {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Grant(..)")
    }
}

/// Lifecycle status. Both withdrawn states refuse access.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Eligible for further checks.
    Active,
    /// Access withdrawn, preserving workspace data.
    Removed,
    /// Terminal. The workspace cannot become active again.
    Deleted,
}

/// Validated v1 observation. Parsing proves only its shape.
#[derive(Clone, PartialEq, Eq)]
pub struct Snapshot {
    app: String,
    workspace: String,
    observed: u64,
    expires: u64,
    accounts: String,
    generation: Option<u64>,
    grant: Grant,
    scopes: Scopes,
    ordered: Vec<Scope>,
    status: Status,
    from: u64,
}

impl fmt::Debug for Snapshot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Snapshot(..)")
    }
}

impl Snapshot {
    /// Maximum observation interval in milliseconds.
    pub const MAX_AGE: u64 = 60_000;
    /// Parse an installation snapshot. A legacy observation without the Accounts
    /// generation can be inspected during migration. Access remains closed.
    pub fn decode(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        Self::read(&parse(bytes)?).ok_or(InvalidMessage)
    }

    fn read(v: &Value) -> Option<Self> {
        if !exact(
            v,
            &[
                "snapshotVersion",
                "appId",
                "orgId",
                "observedAt",
                "expiresAt",
                "installation",
            ],
        ) || v["snapshotVersion"] != 1
        {
            return None;
        }
        let app = AppId::new(v["appId"].as_str()?).ok()?.as_str();
        let workspace = Workspace::new(text(v, "orgId", 128)?).ok()?.as_str();
        let observed = natural(&v["observedAt"])?;
        let expires = positive(&v["expiresAt"])?;
        if expires <= observed || expires - observed > Self::MAX_AGE {
            return None;
        }
        let i = &v["installation"];
        if !exact(
            i,
            &[
                "accountsId",
                "accountsGeneration",
                "grant",
                "scopes",
                "status",
                "validFrom",
            ],
        ) {
            return None;
        }
        let accounts = text(i, "accountsId", 128)?;
        let generation = match i.get("accountsGeneration") {
            None => None,
            Some(v) => Some(positive(v)?),
        };
        let grant = Grant::read(&i["grant"])?;
        let status = match i["status"].as_str()? {
            "active" => Status::Active,
            "removed" => Status::Removed,
            "deleted" => Status::Deleted,
            _ => return None,
        };
        let list = i["scopes"].as_array()?;
        if !(1..=Scope::ALL.len()).contains(&list.len()) {
            return None;
        }
        let ordered = list
            .iter()
            .map(|v| v.as_str()?.parse::<Scope>().ok())
            .collect::<Option<Vec<_>>>()?;
        let scopes = Scopes::of(&ordered);
        if scopes.iter().count() != list.len() {
            return None;
        }
        Some(Self {
            app: app.into(),
            workspace: workspace.into(),
            observed,
            expires,
            accounts: accounts.into(),
            generation,
            grant,
            scopes,
            ordered,
            status,
            from: natural(&i["validFrom"])?,
        })
    }

    /// Serialize for a trusted store, preserving order and legacy absence.
    pub fn to_json(&self) -> Value {
        let status = match self.status {
            Status::Active => "active",
            Status::Removed => "removed",
            Status::Deleted => "deleted",
        };
        let mut i = json!({"accountsId":self.accounts,"grant":self.grant.to_json(),
            "scopes":self.ordered,"status":status,"validFrom":self.from});
        if let Some(n) = self.generation {
            i["accountsGeneration"] = json!(n);
        }
        json!({"snapshotVersion":1,"appId":self.app,"orgId":self.workspace,
            "observedAt":self.observed,"expiresAt":self.expires,"installation":i})
    }

    /// Application the observation belongs to.
    pub fn app(&self) -> &str {
        &self.app
    }
    /// Workspace the observation belongs to.
    pub fn workspace(&self) -> &str {
        &self.workspace
    }
    /// Exclusive upper bound in Unix milliseconds.
    pub const fn expires_at_ms(&self) -> u64 {
        self.expires
    }
    /// Earliest acceptable token issue time in Unix seconds.
    pub const fn valid_from(&self) -> u64 {
        self.from
    }
    /// Accounts id, which can persist across reinstalls.
    pub fn accounts_id(&self) -> &str {
        &self.accounts
    }
    /// Upstream lifetime when the producer supports generation-aware snapshots.
    pub const fn generation(&self) -> Option<u64> {
        self.generation
    }
    /// Product-local lifetime and revision.
    pub const fn grant(&self) -> &Grant {
        &self.grant
    }
    /// Installed permissions.
    pub const fn scopes(&self) -> Scopes {
        self.scopes
    }
    /// Product state at the time observed.
    pub const fn status(&self) -> Status {
        self.status
    }
    /// Check the exact validity interval against a trusted wall clock in milliseconds.
    pub const fn fresh(&self, now_ms: u64) -> bool {
        self.observed <= now_ms && now_ms < self.expires
    }

    /// Check a **trusted** incoming observation against the high-water mark
    /// in the same writer transaction. Persist denials as well as grants.
    /// Pin app, workspace and declared scopes independently. Save the grant
    /// history to prevent reuse after multiple lifetimes or a store restore.
    pub fn may_replace(&self, old: &Self, now_ms: u64) -> bool {
        if !self.fresh(now_ms)
            || self.app != old.app
            || self.workspace != old.workspace
            || self.observed < old.observed
            || self.grant.revision < old.grant.revision
            || (old.status == Status::Deleted && self.status != Status::Deleted)
            || (old.generation.is_some() && self.generation.is_none())
        {
            return false;
        }
        if self.grant.revision == old.grant.revision {
            return self.grant == old.grant
                && self.expires >= old.expires
                && self.accounts == old.accounts
                && self.generation == old.generation
                && self.status == old.status
                && self.from == old.from
                && self.ordered == old.ordered;
        }
        let same_id = self.accounts == old.accounts;
        let same_epoch = same_id && self.generation == old.generation;
        if same_id && self.generation < old.generation {
            return false;
        }
        if self.status != Status::Active {
            return true;
        }
        if self.generation.is_none() || self.from < old.from {
            return false;
        }
        if old.status == Status::Removed && same_epoch {
            return false;
        }
        if !same_epoch || old.status != Status::Active {
            return self.grant.id != old.grant.id && self.from > old.observed / 1000;
        }
        self.grant.id == old.grant.id
            && (self.scopes == old.scopes || self.from > old.observed / 1000)
    }

    /// Minimum installation checks for a credential. The host still checks
    /// enrollment, key retirement, the tool and its record policy at commit.
    pub fn accepts(&self, app: &str, workspace: &str, issued: u64, now_ms: u64) -> bool {
        self.fresh(now_ms)
            && self.status == Status::Active
            && self.generation.is_some()
            && self.app == app
            && self.workspace == workspace
            && issued >= self.from
            && issued <= now_ms / 1000
    }
}
