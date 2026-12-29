//! Trusted, explicit enrollment and the local writer's authority checks.
use super::*;
use admetos_sdk::{
    access::{Actor, Controls, Effect, Enrollment, Request},
    auth::{Binding, Role},
};

/// A trusted enrollment decision, separate from the request path. Apps
/// acquire these facts from an authenticated, current local membership review.
pub(crate) struct Provision<'a> {
    pub org: &'a str,
    /// The specific OAuth client selected by the trusted operator.
    pub client_id: &'a str,
    pub actor_id: &'a str,
    pub actor: Actor<'a>,
    pub grant: &'a Grant,
}

fn live(db: &Connection, category: &str, value: &str) -> Result<(), Refused> {
    let retired: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM withdrawn WHERE category=?1 AND id=?2)",
            params![category, value],
            |row| row.get(0),
        )
        .map_err(|_| Refused)?;
    if retired { Err(Refused) } else { Ok(()) }
}

fn trusted_role(value: &str) -> Outcome<Role> {
    match value {
        "owner" => Ok(Role::Owner),
        "admin" => Ok(Role::Admin),
        "member" => Ok(Role::Member),
        _ => Err(Error::Denied),
    }
}

pub(super) struct Boundary<'a> {
    pub db: &'a Connection,
    pub clock: Clock<'a>,
}

impl Controls for Boundary<'_> {
    fn key_live(&self, issuer: &str, kid: &str) -> Result<(), Refused> {
        if issuer != ISSUER {
            return Err(Refused);
        }
        live(self.db, "key", kid)
    }
    fn identity_live(&self, p: &Principal) -> Result<(), Refused> {
        live(self.db, "token", p.token_id())?;
        match p.kind() {
            Kind::Person(_) => {
                let sid = p.session_id().ok_or(Refused)?;
                live(self.db, "session", sid)?;
                let ended:bool=self.db.query_row(
                   "SELECT EXISTS(SELECT 1 FROM ended_sessions WHERE client=?1 AND actor=?2 AND sid=?3)",
                   params![p.client_id(),p.id(),sid],|row|row.get(0)
                ).map_err(|_|Refused)?;
                if ended { Err(Refused) } else { Ok(()) }
            }
            Kind::Agent => Ok(()),
        }
    }
    fn allows(&self, r: &Request<'_>) -> Result<(), Refused> {
        // The sample product is a shared notebook for explicitly enrolled
        // workspace members and agents. All other tools are closed.
        if !matches!(
            (r.rule().tool, r.rule().effect),
            ("save", Effect::Write) | ("get" | "receipt", Effect::Read)
        ) {
            return Err(Refused);
        }
        let blocked: bool = self
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blocked
            WHERE org=?1 AND subject=?2)",
                params![r.principal().workspace(), r.address().subject().as_str()],
                |row| row.get(0),
            )
            .map_err(|_| Refused)?;
        if blocked { Err(Refused) } else { Ok(()) }
    }
    fn now_ms(&self) -> Result<u64, Refused> {
        (self.clock)()
    }
}

struct Member {
    version: u64,
    role: String,
    teams: Vec<u8>,
    status: String,
    from: u64,
    lifetime: String,
}
fn current_member(db: &Connection, p: &Principal) -> Outcome<Option<Member>> {
    Ok(db
        .query_row(
            "SELECT membership,role,teams,status,valid_from,lifetime FROM actors
        WHERE org=?1 AND kind=?2 AND actor=?3",
            params![p.workspace(), actor(p), p.id()],
            |r| {
                Ok(Member {
                    version: r.get(0)?,
                    role: r.get(1)?,
                    teams: r.get(2)?,
                    status: r.get(3)?,
                    from: r.get(4)?,
                    lifetime: r.get(5)?,
                })
            },
        )
        .optional()?)
}

impl Store {
    /// Private provisioning transaction. This is never an application tool.
    /// Repeated credentials cannot be rebound, even if a user later signs in.
    pub(crate) fn provision(
        &mut self,
        decision: &Provision<'_>,
        token: &str,
        clock: Clock<'_>,
    ) -> Outcome<()> {
        let start = clock()?;
        let p = &self.verifier.verify(token, start / 1000)?;
        if p.workspace() != decision.org
            || p.id() != decision.actor_id
            || p.issuer() != ISSUER
            || p.app() != APP
        {
            return Err(Error::Denied);
        }
        let client = decision.client_id;
        let (role, teams, version, origin) = match (&decision.actor, p.kind()) {
            (Actor::Agent, Kind::Agent) => ("agent", &[][..], 0, "govern"),
            (
                Actor::Person {
                    role,
                    version,
                    teams,
                },
                Kind::Person(r),
            ) if r == *role
                && p.membership_version() == Some(*version)
                && p.teams() == *teams
                && p.session_id().is_some() =>
            {
                (r.name(), *teams, *version, APP)
            }
            _ => return Err(Error::Denied),
        };
        if p.client_id() != client || p.client_app() != Some(origin) {
            return Err(Error::Denied);
        }
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let guard = Boundary { db: &tx, clock };
        let s = state(&tx, decision.org)?;
        if s.grant() != decision.grant || !s.accepts(APP, decision.org, p.issued_at(), start) {
            return Err(Error::Denied);
        }
        self.verifier.require(&tx)?;
        guard.key_live(ISSUER, p.key_id())?;
        guard.identity_live(p)?;
        let g = s.grant();
        let teams = serde_json::to_vec(teams)?;
        let mut from = s.valid_from();
        if let Some(old) = current_member(&tx, p)? {
            if old.status == "terminal"
                || version < old.version
                || (old.status == "absent" && version <= old.version)
                || p.issued_at() < old.from
                || (old.status == "active"
                    && version == old.version
                    && (old.role != role || old.teams != teams))
            {
                return Err(Error::Denied);
            }
            from = from.max(old.from);
        }
        if let Some(sid) = p.session_id() {
            tx.execute(
                "INSERT INTO sessions VALUES(?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT DO NOTHING",
                params![
                    decision.org,
                    sid,
                    p.id(),
                    client,
                    g.id(),
                    g.revision(),
                    version
                ],
            )?;
            let same: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE org=?1 AND sid=?2
                AND actor=?3 AND client=?4 AND lifetime=?5 AND revision=?6 AND membership=?7)",
                params![
                    decision.org,
                    sid,
                    p.id(),
                    client,
                    g.id(),
                    g.revision(),
                    version
                ],
                |r| r.get(0),
            )?;
            if !same {
                return Err(Error::Denied);
            }
        }
        tx.execute(
            "INSERT INTO actors VALUES(?1,?2,?3,?4,?5,?6,?7,'active',?8)
            ON CONFLICT(org,kind,actor) DO UPDATE SET lifetime=excluded.lifetime,
                membership=excluded.membership,role=excluded.role,teams=excluded.teams,
                status=excluded.status,valid_from=excluded.valid_from",
            params![
                decision.org,
                actor(p),
                decision.actor_id,
                g.id(),
                version,
                role,
                teams,
                from
            ],
        )?;
        let inserted = tx.execute(
            "INSERT INTO credentials VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
            ON CONFLICT DO NOTHING",
            params![
                p.binding().as_bytes().as_slice(),
                decision.org,
                actor(p),
                decision.actor_id,
                client,
                origin,
                p.token_id(),
                s.accounts_id(),
                s.generation(),
                g.id(),
                g.revision(),
                p.expires_at()
            ],
        )?;
        if inserted != 1 {
            return Err(Error::Conflict);
        }
        let end = clock()?;
        self.verifier.require(&tx)?;
        if end < start || !self.verifier.current(p, end / 1000) || !s.fresh(end) {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(())
    }
}

struct Stored {
    credential: Vec<u8>,
    org: String,
    kind: String,
    actor: String,
    client: String,
    client_app: String,
    accounts: String,
    generation: u64,
    lifetime: String,
    revision: u64,
}

impl Boundary<'_> {
    /// Re-read inside the same owner transaction. Positive grants and
    /// durable denials use the same serialization point as note writes.
    pub(super) fn authorize(&self, verifier: &keys::View, r: &Request<'_>) -> Outcome<Grant> {
        verifier.require(self.db)?;
        let p = r.principal();
        let row=self.db.query_row("SELECT binding,org,kind,actor,client,client_app,accounts_id,
            generation,lifetime,revision FROM credentials WHERE binding=?1 AND token_id=?2 AND expires=?3",
            params![p.binding().as_bytes().as_slice(),p.token_id(),p.expires_at()],|q|Ok(Stored{
                credential:q.get(0)?,org:q.get(1)?,kind:q.get(2)?,actor:q.get(3)?,client:q.get(4)?,
                client_app:q.get(5)?,accounts:q.get(6)?,generation:q.get(7)?,lifetime:q.get(8)?,revision:q.get(9)?
            })).optional()?.ok_or(Error::Denied)?;
        if row.kind != actor(p) {
            return Err(Error::Denied);
        }
        let m = current_member(self.db, p)?.ok_or(Error::Denied)?;
        if m.status != "active" || m.lifetime != row.lifetime {
            return Err(Error::Denied);
        }
        let teams: Vec<String> =
            serde_json::from_slice(&m.teams).map_err(|_| Error::Unavailable)?;
        let actor = match row.kind.as_str() {
            "person" => Actor::Person {
                role: trusted_role(&m.role)?,
                version: m.version,
                teams: &teams,
            },
            "agent" if m.version == 0 && m.role == "agent" && teams.is_empty() => Actor::Agent,
            _ => return Err(Error::Denied),
        };
        let grant = Grant::new(&row.lifetime, row.revision)?;
        let s = state(self.db, p.workspace())?;
        let e = Enrollment {
            issuer: ISSUER,
            app: APP,
            workspace: &row.org,
            client_id: &row.client,
            client_app: &row.client_app,
            credential: Binding::from_bytes(
                row.credential.try_into().map_err(|_| Error::Unavailable)?,
            ),
            accounts_id: &row.accounts,
            generation: row.generation,
            grant: &grant,
            valid_from: m.from,
            actor,
            actor_id: &row.actor,
            scopes: granted(),
            tools: &["get", "save", "receipt"],
        };
        r.check(verifier, &s, &e, self)?;
        Ok(grant)
    }
}
