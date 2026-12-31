//! Compare exact local transactions and optional one-shot directory lookups.
#[path = "../../checks/local_issuer.rs"]
mod local;

use admetos_sdk::{
    access::{Actor, Controls, Effect, Enrollment, Request, Rule},
    auth::{Kind, Principal, Refused, Resource, Role, Verifier},
    directory::{Decision, Lookup, Query},
    geometry::Address,
    installation::{Grant, Snapshot},
    scope::{Scope, Scopes},
};
use local::{AGENT, APP, CLIENT, GOVERN, ISSUER, Local, ORG, TEAM, USER, agent, person};
use serde_json::{Value, json};
use std::cell::Cell;
const NOW: u64 = 1_800_000_000;
const START: u64 = NOW * 1000;
const TARGET: &str = "urn:admetos:field-notes:note:one";
const REQUIRED: &[Scope] = &[Scope::ContextWrite];
const TOOLS: &[&str] = &["save"];
const DENIED: &[&str] = &["read"];

fn raw(v: &Value) -> Vec<u8> {
    serde_json::to_vec(v).unwrap()
}

#[test]
fn private_query_and_decision_vectors_match_both_actors() {
    let vectors: Value = serde_json::from_str(include_str!("fixtures/interop.json")).unwrap();
    let mut count = 0;
    for row in vectors["contracts"].as_array().unwrap() {
        let v = &row["value"];
        let ok=match row["schema"].as_str().unwrap() {
            "principal-query.v1.schema.json" => Query::decode(&raw(v)).map(|query|{
                assert_eq!(query.value(),v);
                if v["actor"]["kind"]=="person" {
                    assert_eq!(query.hash(),"sha256:a21958f09c70aca3f350ea8e0f8f4597183808657d400c04e26520f1826e41b3");
                    assert_eq!(query.home().to_string(),"v1/873e79");
                } else {assert_eq!(query.home().to_string(),"v1/47b369");}
            }).is_ok(),
            "principal-decision.v1.schema.json"=>Decision::decode(&raw(v)).is_ok(),
            _ => continue,
        };
        assert_eq!(ok, row["runtime"], "{}", row["name"]);
        count += 1;
    }
    assert_eq!(count, 7);
}

struct Tx {
    time: Cell<u64>,
    fail: &'static str,
}

impl Tx {
    fn at(time: u64) -> Self {
        Self {
            time: Cell::new(time),
            fail: "",
        }
    }
    fn check(&self, stage: &str) -> Result<(), Refused> {
        if self.fail == stage {
            Err(Refused)
        } else {
            Ok(())
        }
    }
}

impl Controls for Tx {
    fn key_live(&self, issuer: &str, kid: &str) -> Result<(), Refused> {
        if issuer != ISSUER || kid != "test" {
            return Err(Refused);
        }
        self.check("key")
    }
    fn identity_live(&self, p: &Principal) -> Result<(), Refused> {
        match p.kind() {
            Kind::Person(_) if p.session_id() == Some("session-1") => (),
            Kind::Agent if p.id() == AGENT => (),
            _ => return Err(Refused),
        }
        self.check("identity")
    }
    fn allows(&self, request: &Request<'_>) -> Result<(), Refused> {
        if request.rule().effect != Effect::Write || request.address().subject().as_str() != TARGET
        {
            return Err(Refused);
        }
        if self.fail == "elapsed" {
            self.time.set(START + 60_000);
        }
        if self.fail == "rollback" {
            self.time.set(START + 1);
        }
        self.check("policy")
    }
    fn now_ms(&self) -> Result<u64, Refused> {
        self.check("cancel")?;
        Ok(self.time.get())
    }
}

struct Example {
    verifier: Verifier,
    human: Principal,
    agent: Principal,
    snapshot: Snapshot,
    teams: Vec<String>,
}

fn example() -> Example {
    let local = Local::fresh("test");
    let scopes = Scopes::of(&[Scope::ContextRead, Scope::ContextWrite]);
    let resource = Resource::new(APP, scopes)
        .unwrap()
        .with_agents(scopes)
        .unwrap();
    let verifier = Verifier::new(ISSUER, resource, &raw(&local.keys()), NOW).unwrap();
    let human = verifier
        .verify(&local.sign(&person(NOW, "session-1")), NOW)
        .unwrap();
    let agent = verifier.verify(&local.sign(&agent(NOW)), NOW).unwrap();
    let snapshot=Snapshot::decode(&raw(&json!({
        "snapshotVersion":1,"appId":APP,"orgId":ORG,"observedAt":START,"expiresAt":START+60_000,
        "installation":{"accountsId":"row","accountsGeneration":4,"grant":{"installationId":"one","revision":10},
        "status":"active","scopes":["context:read","context:write"],"validFrom":NOW}
    }))).unwrap();
    Example {
        verifier,
        human,
        agent,
        snapshot,
        teams: vec![TEAM.to_owned()],
    }
}

fn rule() -> Rule<'static> {
    Rule {
        app: APP,
        kind: "note",
        effect: Effect::Write,
        tool: "save",
        agents: true,
        scopes: Scopes::of(REQUIRED),
    }
}

impl Example {
    fn actor(&self, bot: bool) -> &Principal {
        if bot { &self.agent } else { &self.human }
    }
    fn request(&self, bot: bool) -> Request<'_> {
        Request::new(self.actor(bot), rule(), Address::new(ORG, TARGET).unwrap()).unwrap()
    }
    fn enrollment(&self, bot: bool) -> Enrollment<'_> {
        Enrollment {
            issuer: ISSUER,
            app: APP,
            workspace: ORG,
            client_id: if bot { GOVERN } else { CLIENT },
            client_app: if bot { "govern" } else { APP },
            credential: self.actor(bot).binding(),
            actor_id: if bot { AGENT } else { USER },
            actor: if bot {
                Actor::Agent
            } else {
                Actor::Person {
                    role: Role::Member,
                    version: 3,
                    teams: &self.teams,
                }
            },
            accounts_id: "row",
            generation: 4,
            grant: self.snapshot.grant(),
            valid_from: NOW,
            scopes: Scopes::of(REQUIRED),
            tools: TOOLS,
        }
    }
}

#[test]
fn the_dispatcher_pins_effect_record_workspace_and_actor_type() {
    let f = example();
    let full = Address::new(ORG, TARGET).unwrap();
    let humans = Rule {
        agents: false,
        ..rule()
    };
    assert!(Request::new(&f.human, humans, full).is_ok());
    assert!(Request::new(&f.agent, humans, full).is_err());
    for actor in [&f.human, &f.agent] {
        for r in [
            Rule {
                app: "another",
                ..rule()
            },
            Rule {
                kind: "file",
                ..rule()
            },
            Rule {
                tool: "bad/path",
                ..rule()
            },
            Rule {
                scopes: Scopes::default(),
                ..rule()
            },
            Rule {
                scopes: Scopes::of(&[Scope::DriveRead]),
                ..rule()
            },
        ] {
            assert!(Request::new(actor, r, full).is_err());
        }
        for other in [
            Address::new("org_other", TARGET).unwrap(),
            Address::new(ORG, "urn:admetos:other:note:one").unwrap(),
        ] {
            assert!(Request::new(actor, rule(), other).is_err());
        }
        let other = Request::new(
            actor,
            Rule {
                effect: Effect::Read,
                ..rule()
            },
            full,
        )
        .unwrap();
        assert!(
            other
                .check(
                    &f.verifier,
                    &f.snapshot,
                    &f.enrollment(actor.kind() == Kind::Agent),
                    &Tx::at(START)
                )
                .is_err()
        );
    }
}

#[test]
fn current_controls_and_all_trusted_bindings_must_agree() {
    let f = example();
    let old = Grant::new("one", 9).unwrap();
    let other = Grant::new("two", 10).unwrap();
    for bot in [false, true] {
        let r = f.request(bot);
        let check = |e: &Enrollment<'_>, tx: &Tx| r.check(&f.verifier, &f.snapshot, e, tx);
        let tx = Tx::at(START);
        assert!(check(&f.enrollment(bot), &tx).is_ok());
        for failure in ["identity", "key", "policy", "cancel", "rollback", "elapsed"] {
            assert!(
                check(
                    &f.enrollment(bot),
                    &Tx {
                        fail: failure,
                        ..Tx::at(START + 2)
                    }
                )
                .is_err()
            );
        }
        for bad in [
            Enrollment {
                issuer: "wrong",
                ..f.enrollment(bot)
            },
            Enrollment {
                app: "foreign",
                ..f.enrollment(bot)
            },
            Enrollment {
                workspace: "another",
                ..f.enrollment(bot)
            },
            Enrollment {
                client_id: "other",
                ..f.enrollment(bot)
            },
            Enrollment {
                client_app: "another",
                ..f.enrollment(bot)
            },
            Enrollment {
                credential: f.actor(!bot).binding(),
                ..f.enrollment(bot)
            },
            Enrollment {
                actor_id: "another",
                ..f.enrollment(bot)
            },
            Enrollment {
                actor: f.enrollment(!bot).actor,
                ..f.enrollment(bot)
            },
            Enrollment {
                accounts_id: "previous",
                ..f.enrollment(bot)
            },
            Enrollment {
                generation: 3,
                ..f.enrollment(bot)
            },
            Enrollment {
                grant: &old,
                ..f.enrollment(bot)
            },
            Enrollment {
                grant: &other,
                ..f.enrollment(bot)
            },
            Enrollment {
                valid_from: NOW + 1,
                ..f.enrollment(bot)
            },
            Enrollment {
                scopes: Scopes::of(&[Scope::ContextRead]),
                ..f.enrollment(bot)
            },
            Enrollment {
                tools: DENIED,
                ..f.enrollment(bot)
            },
        ] {
            assert!(check(&bad, &tx).is_err());
        }
    }
    for actor in [
        Actor::Person {
            role: Role::Admin,
            version: 3,
            teams: &f.teams,
        },
        Actor::Person {
            role: Role::Member,
            version: 4,
            teams: &f.teams,
        },
        Actor::Person {
            role: Role::Member,
            version: 3,
            teams: &[],
        },
    ] {
        let e = Enrollment {
            actor,
            ..f.enrollment(false)
        };
        assert!(
            f.request(false)
                .check(&f.verifier, &f.snapshot, &e, &Tx::at(START))
                .is_err()
        );
    }
}

fn answer(q: &Lookup<'_>, s: &Snapshot) -> Value {
    json!({"decisionVersion":1,"queryHash":q.query().hash(),"grant":s.grant().to_json(),
        "checkedAt":START+50,"validUntil":START+5050})
}

#[test]
fn directory_answers_are_short_single_use_and_locally_vetoed() {
    let f = example();
    for bot in [false, true] {
        let r = f.request(bot);
        let e = f.enrollment(bot);
        let s = &f.snapshot;
        let v = &f.verifier;
        let open = |ms| Lookup::begin(&r, v, s, START, ms);
        assert!(open(0).is_err());
        assert!(open(5001).is_err());
        let l = open(5000).unwrap();
        let reply = raw(&answer(&l, s));
        assert!(l.finish(&reply, v, s, &e, &Tx::at(START + 4999)).is_ok());
        assert!(
            open(5000)
                .unwrap()
                .finish(&reply, v, s, &e, &Tx::at(START + 99))
                .is_err()
        );
        let a = open(5000).unwrap();
        let b = open(5000).unwrap();
        assert_ne!(a.query().hash(), b.query().hash());
        assert_eq!(a.query().home(), b.query().home());
        for (ms, elapsed) in [
            (5000, 0),
            (5000, 49),
            (5000, 5000),
            (5000, 5050),
            (250, 250),
        ] {
            let lookup = open(ms).unwrap();
            let reply = answer(&lookup, s);
            assert!(
                lookup
                    .finish(&raw(&reply), v, s, &e, &Tx::at(START + elapsed))
                    .is_err()
            );
        }
        for reason in ["identity", "key", "cancel", "elapsed", "policy"] {
            let lookup = open(5000).unwrap();
            let reply = answer(&lookup, s);
            let tx = Tx {
                fail: reason,
                ..Tx::at(START + 51)
            };
            assert!(lookup.finish(&raw(&reply), v, s, &e, &tx).is_err());
        }
        for field in [
            "decisionVersion",
            "queryHash",
            "grant",
            "checkedAt",
            "validUntil",
            "extension",
        ] {
            let l = open(5000).unwrap();
            let mut reply = answer(&l, s);
            reply[field] = match field {
                "grant" => Grant::new("one", 11).unwrap().to_json(),
                "checkedAt" => json!(START - 1),
                "validUntil" => json!(START + 5051),
                "queryHash" => json!(format!("sha256:{}", "0".repeat(64))),
                _ => json!(2),
            };
            assert!(
                l.finish(&raw(&reply), v, s, &e, &Tx::at(START + 100))
                    .is_err()
            );
        }
    }
}

#[test]
fn charged_request_retains_the_verified_address_through_a_live_split() {
    use admetos_sdk::{
        admission::{Gate, Hold},
        geometry::{Cell, Geometry},
    };
    let example = example();
    let one = Geometry::default();
    let gate = Gate::new(2, 1, 1, one.clone()).unwrap();
    for bot in [false, true] {
        let charged = gate.prepare().unwrap().route(example.request(bot)).unwrap();
        assert_eq!(charged.route().address(), charged.request().address());
        assert_eq!(charged.request().principal().id(), example.actor(bot).id());
        assert!(matches!(
            gate.prepare().unwrap().route(example.request(!bot)),
            Err(Hold::Workspace)
        ));
        assert_eq!(gate.usage().unwrap().total, 1);
        if !bot {
            gate.regroup(1, one.split(Cell::ROOT).unwrap()).unwrap();
        }
        assert_eq!(charged.route().revision(), if bot { 2 } else { 1 });
        let mut tx = Tx::at(START);
        let live = example.enrollment(bot);
        let check = |t: &Tx| {
            charged
                .request()
                .check(&example.verifier, &example.snapshot, &live, t)
        };
        check(&tx).unwrap();
        tx.fail = "identity";
        assert_eq!(check(&tx), Err(Refused));
        drop(charged);
        let u = gate.usage().unwrap();
        assert_eq!([u.total, u.routed, u.workspaces, u.homes, u.cells], [0; 5]);
    }
}
