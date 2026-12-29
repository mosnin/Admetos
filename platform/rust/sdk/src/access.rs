//! Local authorization, including restored sessions. Every operation needs a
//! current enrollment made by a trusted sign-in or provisioning transaction.
//! Never construct an enrollment by copying an incoming principal at request time.
//!
//! Call [Request::check] inside the storage transaction, before reading protected
//! data or returning replay evidence and again at the final mutation boundary.
//! Serialize publication, control changes and the application mutation at that
//! owner. A successful check yields no reusable permit.

use crate::{
    auth::{Binding, Kind, Principal, Refused, Role, Verifier},
    geometry::{Address, AppId},
    installation::{Grant, Snapshot},
    scope::Scopes,
    wire::{MAX_INTEGER, tool},
};

/// Supported local effects. This preview never executes an external action.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// Local read or inspection, subject to current policy.
    Read,
    /// Atomic mutation of one owned record.
    Write,
}

/// Trusted declaration from a reviewed app. The tool dispatcher selects one
/// exact declaration before it reads the arguments.
#[derive(Clone, Copy)]
pub struct Rule<'a> {
    /// The owning application.
    pub app: &'a str,
    /// Exact, unqualified tool name.
    pub tool: &'a str,
    /// Registered record kind.
    pub kind: &'a str,
    /// The entire set is required. Empty sets are closed.
    pub scopes: Scopes,
    /// Local effect the handler can perform.
    pub effect: Effect,
    /// Explicit opt-in at the individual tool.
    pub agents: bool,
}

/// Current actor record read from trusted storage, scoped by the enrollment.
pub enum Actor<'a> {
    /// A current membership with a positive, monotonic version. Old clients
    /// without a version can authenticate but cannot pass this strict policy.
    Person {
        /// Current role.
        role: Role,
        /// Current role and team revision.
        version: u64,
        /// Sorted, duplicate-free teams. Any drift requires fresh credentials.
        teams: &'a [String],
    },
    /// Agent positively enrolled by the product owner.
    Agent,
}

/// Immutable view of a live local enrollment. Pin the credential at trusted
/// provisioning. Never rewrite that binding after removal or a new login.
/// Load all fields from the same storage transaction as the application data.
pub struct Enrollment<'a> {
    /// Configured issuer.
    pub issuer: &'a str,
    /// Target application.
    pub app: &'a str,
    /// Exact workspace.
    pub workspace: &'a str,
    /// Allowlisted OAuth client id.
    pub client_id: &'a str,
    /// Allowed originating app, which must be Govern for direct agents.
    pub client_app: &'a str,
    /// Exact credential approved by the trusted provisioning step.
    pub credential: Binding,
    /// Workspace actor id.
    pub actor_id: &'a str,
    /// Current membership or explicit agent admission.
    pub actor: Actor<'a>,
    /// Accounts row at provisioning.
    pub accounts_id: &'a str,
    /// Accounts generation at provisioning.
    pub generation: u64,
    /// Product grant pinned at provisioning.
    pub grant: &'a Grant,
    /// Earliest token issue time, in Unix seconds.
    pub valid_from: u64,
    /// Product permissions for this actor.
    pub scopes: Scopes,
    /// Explicit list of currently enabled tools for this actor.
    pub tools: &'a [&'a str],
}

/// A trusted host answers each question at the point of use. Implement this
/// on a transaction handle. Missing, unreadable or stale data must return
/// [Refused]. There are no permissive defaults.
pub trait Controls {
    /// Confirm that this issuer key has not been retired in durable state.
    fn key_live(&self, issuer: &str, key_id: &str) -> Result<(), Refused>;
    /// Confirm current issuer, token and session or agent revocation state.
    fn identity_live(&self, principal: &Principal) -> Result<(), Refused>;
    /// Apply product policy for the exact record, effect, actor and tool.
    /// Include any required local approval and writer-ownership check.
    fn allows(&self, request: &Request<'_>) -> Result<(), Refused>;
    /// Observe the trusted clock in Unix milliseconds at the boundary, refusing
    /// when the deadline or cancellation signal has fired.
    fn now_ms(&self) -> Result<u64, Refused>;
}

/// One verified actor, reviewed action and complete record key.
pub struct Request<'a> {
    principal: &'a Principal,
    rule: Rule<'a>,
    address: Address<'a>,
}

impl<'a> Request<'a> {
    /// Check static identity, action, scope and record constraints. A well-formed
    /// request still needs [Self::check] for every protected operation.
    pub fn new(
        principal: &'a Principal,
        rule: Rule<'a>,
        address: Address<'a>,
    ) -> Result<Self, Refused> {
        if principal.app() != rule.app
            || AppId::new(rule.app).is_err()
            || !tool(rule.tool)
            || (principal.kind() == Kind::Agent && !rule.agents)
            || address.workspace().as_str() != principal.workspace()
            || address.subject().app().as_str() != rule.app
            || address.subject().kind() != rule.kind
            || !principal.scopes().covers(rule.scopes)
        {
            return Err(Refused);
        }
        Ok(Self {
            principal,
            rule,
            address,
        })
    }

    /// The exact authenticated credential.
    pub const fn principal(&self) -> &'a Principal {
        self.principal
    }
    /// The dispatcher's trusted action.
    pub const fn rule(&self) -> Rule<'a> {
        self.rule
    }
    /// The whole record key, including the tenant.
    pub const fn address(&self) -> Address<'a> {
        self.address
    }

    /// Check authorization at this transaction boundary. Hold the verifier's
    /// key view stable until the transaction commits. A successful directory
    /// lookup can add constraints but cannot replace this local check.
    pub fn check(
        &self,
        verifier: &Verifier,
        snapshot: &Snapshot,
        enrollment: &Enrollment<'_>,
        tx: &impl Controls,
    ) -> Result<(), Refused> {
        self.check_at(verifier, snapshot, enrollment, tx)
            .map(|_| ())
    }

    pub(crate) fn check_at(
        &self,
        verifier: &Verifier,
        snapshot: &Snapshot,
        enrollment: &Enrollment<'_>,
        tx: &impl Controls,
    ) -> Result<u64, Refused> {
        let p = self.principal;
        let e = enrollment;
        let start = tx.now_ms()?;
        let current = |now| {
            now <= MAX_INTEGER
                && verifier.current(p, now / 1000)
                && snapshot.accepts(p.app(), p.workspace(), p.issued_at(), now)
        };
        if !current(start) {
            return Err(Refused);
        }
        if e.app != p.app()
            || e.issuer != p.issuer()
            || e.workspace != p.workspace()
            || e.client_id != p.client_id()
            || Some(e.client_app) != p.client_app()
            || e.credential != p.binding()
            || e.actor_id != p.id()
            || e.valid_from > p.issued_at()
            || e.grant != snapshot.grant()
            || e.accounts_id != snapshot.accounts_id()
            || Some(e.generation) != snapshot.generation()
            || !snapshot.scopes().covers(self.rule.scopes)
            || !e.scopes.covers(self.rule.scopes)
            || e.tools.len() > 1024
            || !e.tools.contains(&self.rule.tool)
        {
            return Err(Refused);
        }
        match (&e.actor, p.kind()) {
            (
                Actor::Person {
                    role,
                    version,
                    teams,
                },
                Kind::Person(known),
            ) if *role == known
                && Some(*version) == p.membership_version()
                && *teams == p.teams()
                && p.session_id().is_some() => {}
            (Actor::Agent, Kind::Agent) if self.rule.agents && e.client_app == "govern" => (),
            _ => return Err(Refused),
        }
        tx.key_live(p.issuer(), p.key_id())?;
        tx.identity_live(p)?;
        tx.allows(self)?;
        let now = tx.now_ms()?;
        if now < start || !current(now) {
            return Err(Refused);
        }
        Ok(now)
    }
}
