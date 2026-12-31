//! One synthetic transaction for the Job Desk example and offline checks.
//! A deployed service must read the enrollment and revocations from
//! independent durable authority under the same lock as its product data.
use admetos_sdk::{
    access::{Actor, Controls, Effect, Enrollment, Request},
    auth::{Binding, Kind, Principal, Refused, Role, Verifier},
    geometry::Address,
    installation::{Grant, Snapshot},
    scope::{Scope, Scopes},
    status::{Authority, Row, Source},
};
use serde_json::json;
use std::{cell::Cell, sync::Arc};

pub const ORG: &str = "org_test0001";
pub const ISSUER: &str = "https://accounts.example.invalid";
pub const URN: &str = "urn:admetos:job-desk:job:report";
pub const AGENT: &str = "agt_test0001";
const USER: &str = "usr_0000000001";
const LIFETIME: &str = "demo-grant-1";
const KEY: &str = "conformance";

pub fn target() -> Address<'static> {
    Address::new(ORG, URN).unwrap()
}

pub struct Desk {
    pub verifier: Arc<Verifier>,
    assigned: Address<'static>,
    pub installation: Snapshot,
    pub grant: Grant,
    generation: u64,
    pub person: Option<Binding>,
    pub agent: Option<Binding>,
    teams: Vec<String>,
    pub expected_key: Option<String>,
    pub clock: Cell<u64>,
    pub live: Cell<bool>,
    pub reads: Cell<usize>,
    pub record: Option<Row<'static>>,
    pub after_read: fn(&Desk),
}

impl Desk {
    pub fn new(verifier: Verifier, now: u64) -> Self {
        Self::assigned(Arc::new(verifier), now, target())
    }

    pub fn assigned(verifier: Arc<Verifier>, now: u64, assigned: Address<'static>) -> Self {
        assert_eq!(assigned.workspace().as_str(), ORG);
        let at = now * 1000;
        // Simulate separate observations from the installation and product stores.
        let installation = json!({
            "snapshotVersion":1,"appId":super::product::ID,"orgId":ORG,"observedAt":at,"expiresAt":at+60_000,
            "installation":{"accountsId":"row","accountsGeneration":1,
                "grant":{"installationId":LIFETIME,"revision":1},"status":"active",
                "scopes":["context:read","events:subscribe"],"validFrom":now.saturating_sub(300)}
        });
        Self {
            verifier,
            assigned,
            installation: Snapshot::decode(&serde_json::to_vec(&installation).unwrap()).unwrap(),
            grant: Grant::new(LIFETIME, 1).unwrap(),
            generation: 1,
            agent: None,
            person: None,
            expected_key: None,
            teams: Vec::new(),
            clock: Cell::new(at),
            live: Cell::new(true),
            reads: Cell::new(0),
            record: Some(Row {
                address: assigned,
                installation_id: LIFETIME,
                state: "running",
                version: 14,
            }),
            after_read: |_| {},
        }
    }
}

impl Controls for Desk {
    fn key_live(&self, issuer: &str, kid: &str) -> Result<(), Refused> {
        if issuer == ISSUER && kid == KEY {
            Ok(())
        } else {
            Err(Refused)
        }
    }
    fn identity_live(&self, p: &Principal) -> Result<(), Refused> {
        match p.kind() {
            Kind::Person(_) if p.session_id() == Some("demo-session") && self.live.get() => Ok(()),
            Kind::Agent if self.live.get() && p.id() == AGENT => Ok(()),
            _ => Err(Refused),
        }
    }
    fn allows(&self, r: &Request<'_>) -> Result<(), Refused> {
        if r.rule().effect == Effect::Read
            && r.rule().tool == "status"
            && r.address() == self.assigned
        {
            Ok(())
        } else {
            Err(Refused)
        }
    }
    fn now_ms(&self) -> Result<u64, Refused> {
        Ok(self.clock.get())
    }
}

impl Source for Desk {
    fn current(&self, p: &Principal) -> Result<Authority<'_>, Refused> {
        let id = super::product::ID;
        let (actor_id, client_app, client_id, credential, actor) = match p.kind() {
            Kind::Agent => (
                AGENT,
                "govern",
                "govern",
                self.agent.ok_or(Refused)?,
                Actor::Agent,
            ),
            Kind::Person(_) => (
                USER,
                id,
                "field-web",
                self.person.ok_or(Refused)?,
                Actor::Person {
                    role: Role::Member,
                    version: 3,
                    teams: &self.teams,
                },
            ),
        };
        let enrollment = Enrollment {
            issuer: ISSUER,
            app: id,
            workspace: ORG,
            actor_id,
            actor,
            client_id,
            client_app,
            credential,
            accounts_id: "row",
            generation: self.generation,
            grant: &self.grant,
            valid_from: self.installation.valid_from(),
            scopes: Scopes::of(&[Scope::ContextRead]),
            tools: &["status"],
        };
        Ok(Authority {
            verifier: &self.verifier,
            installation: &self.installation,
            enrollment,
        })
    }
    fn attempt(&self, _: &Request<'_>, key: Option<&str>) -> Result<(), Refused> {
        // One host-approved attempt per offline exercise. A durable host
        // must reserve and account for this operation in its own store.
        if key == self.expected_key.as_deref() && (key.is_none() || self.reads.get() == 0) {
            Ok(())
        } else {
            Err(Refused)
        }
    }
    fn load(
        &self,
        address: Address<'_>,
        installation_id: &str,
    ) -> Result<Option<Row<'_>>, Refused> {
        if address != self.assigned || installation_id != LIFETIME {
            return Err(Refused);
        }
        self.reads.set(self.reads.get() + 1);
        (self.after_read)(self);
        Ok(self.record.as_ref().map(|row| Row {
            address: row.address,
            installation_id: row.installation_id,
            state: row.state,
            version: row.version,
        }))
    }
}
