//! Real SQLite transactions, persistent state and competing writers.
//! Every case owns a distinct private test database, issuer and bus secret.
mod relay;
use crate::{
    demo::{self, Bus, NOW, PrivateDir, SUBJECT, active, approve, call, notice, removal, save},
    local::{AGENT, Local, ORG, USER, agent, person},
    store::{
        Error,
        Operation::{Get, Receipt, Save},
        Store,
    },
};
use admetos_sdk::{admission::Gate, auth::Refused, installation::Snapshot};
use rusqlite::{Connection, params};
use serde_json::json;
use std::{
    cell::Cell,
    sync::{Arc, Barrier, mpsc},
    thread,
};
use zeroize::Zeroizing;

struct Case {
    db: Store,
    bus: Bus,
    gate: Gate,
    initial: Snapshot,
    issuer: Local,
    keys: Vec<u8>,
    person: Zeroizing<String>,
    agent: Zeroizing<String>,
    dir: PrivateDir,
}

impl Case {
    fn new() -> Self {
        let issuer = Local::fresh("signing_1");
        let keys = serde_json::to_vec(&issuer.keys()).unwrap();
        let gate = Store::limits().unwrap();
        let dir = PrivateDir::create(&keys, NOW).unwrap();
        let mut db = Store::open(&dir.1, gate.clone()).unwrap();
        let initial = active(ORG, 1, 1, NOW).unwrap();
        db.observe(ORG, &initial, &|| Ok(NOW * 1000)).unwrap();
        let person = issuer.sign(&person(NOW, "profile"));
        let agent = issuer.sign(&agent(NOW));
        approve(&mut db, &initial, &person, false, NOW).unwrap();
        approve(&mut db, &initial, &agent, true, NOW).unwrap();
        let bus = Bus::new(&initial).unwrap();
        Self {
            db,
            bus,
            gate,
            initial,
            issuer,
            keys,
            person,
            agent,
            dir,
        }
    }
    fn another(&self) -> Store {
        Store::open(&self.dir.1, self.gate.clone()).unwrap()
    }
    fn admin(&self) -> Connection {
        Connection::open(self.dir.path()).unwrap()
    }
    fn total(&self, table: &str) -> i64 {
        self.admin()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }
    fn untouched(&self) {
        assert_eq!(self.total("notes"), 0);
        assert_eq!(self.total("operations"), 0);
        assert_eq!(self.total("outbox"), 0);
        assert_eq!(self.gate.usage().unwrap().total, 0);
    }
    fn version(&mut self) -> u64 {
        let args = json!({"urn":SUBJECT});
        call(&mut self.db, Get, &self.person, &args, None, NOW + 4)
            .unwrap()
            .value["version"]
            .as_u64()
            .unwrap()
    }
}

#[test]
fn offline_walkthrough_reopens_the_database_twice() {
    let t = demo::run().unwrap();
    assert_eq!(t["events"].as_array().unwrap().len(), 2);
    assert_eq!(t["events"][1]["data"], json!({"agentId":AGENT,"version":2}));
    assert_eq!(t["events"][0]["data"], json!({"version":1}));
}

#[test]
fn a_duplicate_is_either_the_original_or_a_conflict() {
    let mut c = Case::new();
    let a = save("initial", 0, "private");
    let first = call(&mut c.db, Save, &c.person, &a, None, NOW)
        .unwrap()
        .value;
    let mut another = c.another();
    assert_eq!(
        call(&mut another, Save, &c.person, &a, None, NOW)
            .unwrap()
            .value,
        first
    );
    assert!(matches!(
        call(
            &mut another,
            Save,
            &c.person,
            &save("initial", 0, "changed"),
            None,
            NOW
        ),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        call(
            &mut another,
            Save,
            &c.person,
            &a,
            Some("\"admetos-v1-0\""),
            NOW
        ),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        call(&mut another, Save, &c.agent, &a, None, NOW),
        Err(Error::Precondition)
    ));
    assert!(matches!(
        call(
            &mut another,
            Save,
            &c.agent,
            &save("next", 1, "other"),
            Some("\"admetos-v1-0\""),
            NOW
        ),
        Err(Error::Precondition)
    ));
    assert_eq!(c.version(), 1);
    assert_eq!(c.total("operations"), 1);
    assert_eq!(c.total("outbox"), 1);
}

#[test]
fn outbound_failure_rolls_back_the_note_and_its_receipt() {
    let mut c = Case::new();
    c.admin()
        .execute_batch(
            "CREATE TRIGGER offline BEFORE INSERT ON outbox BEGIN
        SELECT raise(ABORT,'fixture'); END;",
        )
        .unwrap();
    let a = save("once", 0, "private");
    assert!(matches!(
        call(&mut c.db, Save, &c.person, &a, None, NOW),
        Err(Error::Unavailable)
    ));
    c.untouched();
    c.admin().execute_batch("DROP TRIGGER offline").unwrap();
    assert!(call(&mut c.db, Save, &c.person, &a, None, NOW).is_ok());
    assert_eq!(c.version(), 1);
}

#[test]
fn cancellation_expiry_or_clock_rollback_never_publishes_staged_data() {
    let mut c = Case::new();
    let bytes = serde_json::to_vec(&save("one", 0, "cancelled")).unwrap();
    // First observe a failed final clock read at the real transaction boundary.
    // Each earlier cancellation point must roll back too.
    let seen = Cell::new(0);
    let probe = || {
        let at = seen.get() + 1;
        seen.set(at);
        Ok(NOW * 1000)
    };
    let baseline = Case::new();
    let mut other = baseline.another();
    other
        .invoke(ORG, Save, &baseline.person, &bytes, None, &probe)
        .unwrap();
    assert!(seen.get() >= 6);
    for stop in 1..=seen.get() {
        let step = Cell::new(0);
        let clock = || {
            step.set(step.get() + 1);
            if step.get() >= stop {
                Err(Refused)
            } else {
                Ok(NOW * 1000)
            }
        };
        assert!(matches!(
            c.db.invoke(ORG, Save, &c.person, &bytes, None, &clock),
            Err(Error::Denied)
        ));
        c.untouched();
    }
    for end in [NOW * 1000 - 1, NOW * 1000 + 60_000, u64::MAX] {
        let step = Cell::new(0);
        let clock = || {
            step.set(step.get() + 1);
            Ok(if step.get() < seen.get() {
                NOW * 1000
            } else {
                end
            })
        };
        assert!(matches!(
            c.db.invoke(ORG, Save, &c.person, &bytes, None, &clock),
            Err(Error::Denied)
        ));
        c.untouched();
    }
}

#[test]
fn concurrent_same_and_different_intents_have_one_commit() {
    for same in [true, false] {
        let mut c = Case::new();
        let start = Arc::new(Barrier::new(2));
        let writers = [c.another(), c.another()];
        let results = thread::scope(|scope| {
            let jobs = writers
                .into_iter()
                .enumerate()
                .map(|(i, mut db)| {
                    let ready = Arc::clone(&start);
                    let person = &c.person;
                    scope.spawn(move || {
                        let key = if i == 0 || same { "same" } else { "different" };
                        ready.wait();
                        call(&mut db, Save, person, &save(key, 0, "note"), None, NOW)
                            .map(|reply| reply.value)
                    })
                })
                .collect::<Vec<_>>();
            jobs.into_iter()
                .map(|j| j.join().unwrap())
                .collect::<Vec<_>>()
        });
        if same {
            assert!(results[0].is_ok());
            assert_eq!(results[0], results[1]);
        } else {
            assert_eq!(results.iter().filter(|x| x.is_ok()).count(), 1);
            assert_eq!(
                results
                    .iter()
                    .filter(|x| matches!(x, Err(Error::Precondition)))
                    .count(),
                1
            );
        }
        assert_eq!(c.total("operations"), 1);
        assert_eq!(c.total("outbox"), 1);
        assert_eq!(c.version(), 1);
    }
}

#[test]
fn revocation_after_verification_before_the_writer_wins() {
    let mut c = Case::new();
    let mut worker = c.another();
    let (ready, go) = mpsc::channel();
    let (start, resume) = mpsc::channel();
    let key = &c.person;
    thread::scope(|scope| {
        let job = scope.spawn(move || {
            let step = Cell::new(0);
            let clock = || {
                step.set(step.get() + 1);
                if step.get() == 2 {
                    ready.send(()).unwrap();
                    resume
                        .recv_timeout(std::time::Duration::from_secs(60))
                        .unwrap();
                }
                Ok((NOW + 2) * 1000)
            };
            let args = serde_json::to_vec(&save("overlap", 0, "old")).unwrap();
            worker.invoke(ORG, Save, key, &args, None, &clock)
        });
        go.recv_timeout(std::time::Duration::from_secs(60)).unwrap();
        assert_eq!(c.gate.usage().unwrap().routed, 1);
        c.bus.send(&mut c.db, &removal(), NOW + 1).unwrap();
        start.send(()).unwrap();
        assert!(matches!(job.join().unwrap(), Err(Error::Denied)));
    });
    c.untouched();
    assert_eq!(c.total("changes"), 1);
}

#[test]
fn locks_logout_and_revocation_apply_before_replay_and_inspection() {
    let mut c = Case::new();
    let first = save("key", 0, "note");
    let query = json!({"urn":SUBJECT,"requestId":"key"});
    call(&mut c.db, Save, &c.person, &first, None, NOW).unwrap();
    for action in ["lock", "logout"] {
        if action == "lock" {
            c.admin()
                .execute("INSERT INTO blocked VALUES(?1,?2)", params![ORG, SUBJECT])
                .unwrap();
        } else {
            c.admin()
                .execute(
                    "DELETE FROM blocked WHERE org=?1 AND subject=?2",
                    params![ORG, SUBJECT],
                )
                .unwrap();
            let form = demo::logout_form(&c.issuer, USER, "profile", NOW);
            c.db.logout(crate::local::CLIENT, demo::FORM, form.as_bytes(), &|| {
                Ok(NOW * 1000)
            })
            .unwrap();
        }
        let mut db = c.another();
        for (op, input) in [
            (Save, &first),
            (Receipt, &query),
            (Get, &json!({"urn":SUBJECT})),
        ] {
            assert!(matches!(
                call(&mut db, op, &c.person, input, None, NOW + 1),
                Err(Error::Denied)
            ));
        }
        assert_eq!(c.total("operations"), 1);
        assert_eq!(c.total("outbox"), 1);
    }
    let current = c.issuer.sign(&person(NOW + 1, "profile"));
    assert!(approve(&mut c.db, &c.initial, &current, false, NOW + 1).is_err());
}

#[test]
fn stale_lifetime_and_session_refresh_are_denied_after_reinstall() {
    let mut c = Case::new();
    c.bus.send(&mut c.db, &removal(), NOW + 1).unwrap();
    c.bus.send(&mut c.db, &removal(), NOW + 1).unwrap();
    assert_eq!(c.total("changes"), 1);
    let old = active(ORG, 1, 3, NOW + 2).unwrap();
    assert!(c.db.observe(ORG, &old, &|| Ok((NOW + 2) * 1000)).is_err());
    let next = active(ORG, 2, 3, NOW + 2).unwrap();
    c.db.observe(ORG, &next, &|| Ok((NOW + 2) * 1000)).unwrap();
    let refresh = c.issuer.sign(&person(NOW + 2, "profile"));
    assert!(approve(&mut c.db, &next, &refresh, false, NOW + 2).is_err());
    let fresh = c.issuer.sign(&person(NOW + 2, "different"));
    approve(&mut c.db, &next, &fresh, false, NOW + 2).unwrap();
    let stale = Bus::new(&next).unwrap();
    stale.send(&mut c.db, &removal(), NOW + 2).unwrap();
    assert!(c.bus.send(&mut c.db, &removal(), NOW + 2).is_err());
    let mut db = c.another();
    let write = save("new", 0, "first");
    for token in [&c.person, &c.agent, &refresh] {
        assert!(matches!(
            call(&mut db, Save, token, &write, None, NOW + 3),
            Err(Error::Denied)
        ));
    }
    assert!(call(&mut db, Save, &fresh, &write, None, NOW + 3).is_ok());
    assert_eq!(c.total("notes"), 1);
}

#[test]
fn additional_workspace_is_independent_and_duplicate_conflict_holds_access() {
    let mut c = Case::new();
    let other = "org_example2";
    let s = active(other, 1, 1, NOW).unwrap();
    c.db.observe(other, &s, &|| Ok(NOW * 1000)).unwrap();
    let mut claims = person(NOW, "second-workspace");
    claims["org"]["id"] = json!(other);
    let sibling = c.issuer.sign(&claims);
    approve(&mut c.db, &s, &sibling, false, NOW).unwrap();
    let a = save("workspace", 0, "other");
    assert!(matches!(
        call(&mut c.db, Save, &sibling, &a, None, NOW),
        Err(Error::Denied)
    ));
    assert!(matches!(
        c.db.invoke(other, Save, &c.person, &[], None, &|| Ok(NOW * 1000)),
        Err(Error::Denied)
    ));
    c.db.invoke(
        other,
        Save,
        &sibling,
        &serde_json::to_vec(&a).unwrap(),
        None,
        &|| Ok(NOW * 1000),
    )
    .unwrap();
    assert_eq!(c.version(), 0);
    let event = notice(
        ORG,
        "event_one",
        "agent.revoked",
        &format!("agent:{AGENT}"),
        json!({"agentId":AGENT,"org":ORG,"by":"operator"}),
    );
    c.bus.send(&mut c.db, &event, NOW + 1).unwrap();
    assert!(matches!(
        call(&mut c.db, Save, &c.agent, &a, None, NOW + 1),
        Err(Error::Denied)
    ));
    assert_eq!(c.version(), 0);
    let mut conflict = event;
    conflict["data"]["by"] = json!("different");
    assert_eq!(
        c.bus.send(&mut c.db, &conflict, NOW + 1),
        Err(Error::Conflict)
    );
    let mut db = c.another();
    let query = json!({"urn":SUBJECT});
    assert!(matches!(
        call(&mut db, Get, &c.person, &query, None, NOW + 2),
        Err(Error::Denied)
    ));
    assert_eq!(
        db.invoke(
            other,
            Get,
            &sibling,
            &serde_json::to_vec(&query).unwrap(),
            None,
            &|| Ok((NOW + 2) * 1000)
        )
        .unwrap()
        .value["version"],
        1
    );
    assert_eq!(c.total("review_required"), 1);
}

#[test]
fn retired_keys_stop_existing_capabilities_in_open_and_reopened_writers() {
    let mut c = Case::new();
    let mut already = c.another();
    let ev = notice(
        ORG,
        "event_key",
        "signing_key.retired",
        "signing_key:signing_1",
        json!({"kid":"signing_1"}),
    );
    c.bus.send(&mut c.db, &ev, NOW + 1).unwrap();
    let mut next = c.another();
    for db in [&mut c.db, &mut already, &mut next] {
        for token in [&c.person, &c.agent] {
            assert!(matches!(
                call(db, Get, token, &json!({"urn":SUBJECT}), None, NOW + 2),
                Err(Error::Denied)
            ));
        }
    }
    c.untouched();
}

#[test]
fn older_membership_never_clears_a_hold_or_erasure() {
    let mut c = Case::new();
    let membership = |version| {
        notice(
            ORG,
            &format!("version_{version}"),
            "member.teams_changed",
            &format!("person:{USER}"),
            json!({"org":ORG,"by":"operator","userId":USER,
            "membershipVersion":version,"role":"member","teams":[]}),
        )
    };
    c.bus.send(&mut c.db, &membership(2), NOW + 1).unwrap();
    assert_eq!(c.version(), 0);
    c.bus.send(&mut c.db, &membership(4), NOW + 1).unwrap();
    let get = json!({"urn":SUBJECT});
    assert!(matches!(
        call(&mut c.db, Get, &c.person, &get, None, NOW + 2),
        Err(Error::Denied)
    ));
    let newer = c.issuer.sign(&person(NOW + 2, "replacement"));
    assert!(approve(&mut c.db, &c.initial, &newer, false, NOW + 2).is_err());
    assert!(call(&mut c.db, Get, &c.agent, &get, None, NOW + 2).is_ok());
    let erased = notice(
        ORG,
        "notice_erasure",
        "person.erased",
        &format!("person:{USER}"),
        json!({"org":ORG,"by":"operator","userId":USER,"membershipVersion":5}),
    );
    c.bus.send(&mut c.db, &erased, NOW + 3).unwrap();
    c.bus.send(&mut c.db, &membership(6), NOW + 4).unwrap();
    let status: String = c
        .admin()
        .query_row(
            "SELECT status FROM actors WHERE org=?1 AND actor=?2",
            params![ORG, USER],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "terminal");
}

#[test]
fn invalid_input_cross_app_and_locked_subjects_have_no_effects() {
    let mut c = Case::new();
    let invalid = [
        json!({"urn":SUBJECT,"version":0,"value":{"text":"a"}}),
        json!({"urn":SUBJECT,"version":0,"value":{"text":"name","admin":true},"requestId":"one"}),
        json!({"urn":SUBJECT,"version":-1,"value":{"text":"ok"},"requestId":"one"}),
        json!({"urn":SUBJECT,"version":0,"value":{"text":"a"},"requestId":"one","orgId":ORG}),
        json!({"urn":"urn:admetos:other:note:one","version":0,"value":{"text":"a"},"requestId":"one"}),
        save("adm.r1.short", 0, "a"),
        save("one", 0, ""),
        save("one", 0, &"💡".repeat(2001)),
    ];
    for bad in invalid {
        assert!(call(&mut c.db, Save, &c.person, &bad, None, NOW).is_err());
    }
    assert!(
        c.db.invoke(
            ORG,
            Save,
            &c.agent,
            br#"{"urn":"a","urn":"b"}"#,
            None,
            &|| Ok(NOW * 1000)
        )
        .is_err()
    );
    c.untouched();
}

// Transaction boundaries, independent header pinning and restart invariants.
#[test]
fn the_file_cannot_elect_a_different_writer_or_reopen_on_hold() {
    use crate::store::Location;
    for operation in ["missing", "hold", "version", "application", "replacement"] {
        let mut c = Case::new();
        let first = save("prior", 0, "accepted");
        call(&mut c.db, Save, &c.person, &first, None, NOW).unwrap();
        let mut cached = c.another();
        let admin = c.admin();
        assert!(Location::initialize(c.dir.path().to_owned(), &c.keys, NOW).is_err());
        match operation {
            "missing" => admin.execute_batch("DELETE FROM physical_owner").unwrap(),
            "hold" => admin
                .execute_batch("UPDATE physical_owner SET header=x'00'")
                .unwrap(),
            "version" => admin.execute_batch("PRAGMA main.user_version=1").unwrap(),
            "application" => admin.execute_batch("PRAGMA main.application_id=1").unwrap(),
            "replacement" => {
                // A valid live header from a different root has exactly the same length.
                let other = Case::new();
                let value: Vec<u8> = other
                    .admin()
                    .query_row("SELECT header FROM physical_owner", [], |r| r.get(0))
                    .unwrap();
                admin
                    .execute("UPDATE physical_owner SET header=?1", [value])
                    .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(matches!(
            Store::open(&c.dir.1, c.gate.clone()),
            Err(Error::Unavailable)
        ));
        for db in [&mut c.db, &mut cached] {
            for (op, args) in [
                (Save, first.clone()),
                (Save, save("new-change", 1, "held")),
                (Receipt, json!({"urn":SUBJECT,"requestId":"prior"})),
                (Get, json!({"urn":SUBJECT})),
                (Get, json!({"urn":"urn:admetos:field-notes:note:absent"})),
            ] {
                assert!(
                    matches!(
                        call(db, op, &c.person, &args, None, NOW),
                        Err(Error::Unavailable)
                    ),
                    "{operation}"
                );
            }
            assert!(matches!(db.queued(), Err(Error::Unavailable)));
            let form = demo::logout_form(&c.issuer, USER, "profile", NOW);
            assert!(matches!(
                db.logout(crate::local::CLIENT, demo::FORM, form.as_bytes(), &|| Ok(
                    NOW * 1000
                )),
                Err(Error::Unavailable)
            ));
            assert!(matches!(
                c.bus.send(db, &removal(), NOW + 1),
                Err(Error::Unavailable)
            ));
        }
        // A normal application read must stay closed. Inspect independently.
        let (version, note): (u64, String) = admin
            .query_row(
                "SELECT version,note FROM notes WHERE org=?1 AND subject=?2",
                params![ORG, SUBJECT],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((version, note.as_str()), (1, "accepted"));
        for table in ["outbox", "operations"] {
            assert_eq!(c.total(table), 1);
        }
        for table in ["withdrawn", "ended_sessions", "changes"] {
            assert_eq!(c.total(table), 0);
        }
    }
}

#[test]
fn ownership_change_during_sql_rolls_back_the_entire_mutation() {
    let mut c = Case::new();
    c.admin()
        .execute_batch(
            "CREATE TRIGGER maintenance AFTER INSERT ON outbox BEGIN
     UPDATE physical_owner SET header=x'00'; END;",
        )
        .unwrap();
    let args = save("change", 0, "pending");
    assert!(matches!(
        call(&mut c.db, Save, &c.person, &args, None, NOW),
        Err(Error::Unavailable)
    ));
    c.untouched();
    c.admin().execute_batch("DROP TRIGGER maintenance").unwrap();
    let mut fresh = c.another();
    assert!(call(&mut fresh, Save, &c.person, &args, None, NOW).is_ok());
    assert_eq!(c.version(), 1);
}

#[test]
fn retirement_before_lock_blocks_an_already_routed_write() {
    let mut c = Case::new();
    let admin = c.admin();
    let step = Cell::new(0);
    let clock = || {
        step.set(step.get() + 1);
        if step.get() == 2 {
            assert_eq!(c.gate.usage().unwrap().routed, 1);
            admin
                .execute_batch("UPDATE physical_owner SET header=x'00'")
                .unwrap();
        }
        Ok(NOW * 1000)
    };
    let bytes = serde_json::to_vec(&save("first", 0, "stale")).unwrap();
    assert!(matches!(
        c.db.invoke(ORG, Save, &c.person, &bytes, None, &clock),
        Err(Error::Unavailable)
    ));
    assert_eq!(step.get(), 2);
    assert_eq!(c.gate.usage().unwrap().routed, 0);
    c.untouched();
}
#[test]
fn a_missing_database_is_never_recreated_by_reopening() {
    let keys = serde_json::to_vec(&Local::fresh("test").keys()).unwrap();
    let d = PrivateDir::create(&keys, NOW).unwrap();
    std::fs::remove_file(d.path()).unwrap();
    assert!(matches!(
        Store::open(&d.1, Store::limits().unwrap()),
        Err(Error::Unavailable)
    ));
    assert!(!d.path().exists());
}

#[test]
fn a_refused_key_refresh_closes_all_writers_and_survives_restart() {
    let mut c = Case::new();
    let mut other = c.another();
    let args = save("key", 0, "unchanged");
    assert!(matches!(
        c.db.observe_keys(br#"{"keys":[]}"#, NOW + 2),
        Err(Error::Denied)
    ));
    let mut reopened = c.another();
    for db in [&mut c.db, &mut other, &mut reopened] {
        assert!(matches!(
            call(db, Save, &c.person, &args, None, NOW + 3),
            Err(Error::Denied)
        ));
        assert!(matches!(
            approve(db, &c.initial, &c.person, false, NOW + 3),
            Err(Error::Denied)
        ));
    }
    c.untouched();
    // An operator observation from before the stop cannot reopen service.
    assert!(matches!(
        other.observe_keys(&c.keys, NOW + 1),
        Err(Error::Denied)
    ));
    c.untouched();
    c.db.observe_keys(&c.keys, NOW + 4).unwrap();
    assert!(matches!(
        call(&mut other, Save, &c.person, &args, None, NOW + 4),
        Err(Error::Denied)
    ));
    let mut fresh = c.another();
    call(&mut fresh, Save, &c.person, &args, None, NOW + 4).unwrap();
    assert_eq!(c.version(), 1);
}
#[test]
fn a_removed_key_cannot_be_reintroduced_by_an_older_connection() {
    let mut c = Case::new();
    let mut other = c.another();
    let next = Local::fresh("next");
    let new_keys = serde_json::to_vec(&next.keys()).unwrap();
    c.db.observe_keys(&new_keys, NOW + 1).unwrap();
    let args = save("first", 0, "lost reply");
    assert!(matches!(
        call(&mut other, Save, &c.person, &args, None, NOW + 1),
        Err(Error::Denied)
    ));
    let mut relabeled = c.issuer.keys();
    relabeled["keys"][0]["kid"] = json!("other-name");
    // A snapshot that would revive only a withdrawn key must keep service closed.
    assert!(matches!(
        other.observe_keys(&serde_json::to_vec(&relabeled).unwrap(), NOW + 2),
        Err(Error::Denied)
    ));
    let mut reopened = c.another();
    assert!(matches!(
        reopened.observe_keys(&c.keys, NOW + 3),
        Err(Error::Denied)
    ));
    c.untouched();
    let current = Local::fresh("current");
    reopened
        .observe_keys(&serde_json::to_vec(&current.keys()).unwrap(), NOW + 4)
        .unwrap();
    let token = current.sign(&person(NOW + 4, "current-session"));
    approve(&mut reopened, &c.initial, &token, false, NOW + 4).unwrap();
    call(&mut reopened, Save, &token, &args, None, NOW + 4).unwrap();
    for db in [&mut reopened, &mut c.another()] {
        assert!(matches!(
            call(db, Save, &c.person, &args, None, NOW + 5),
            Err(Error::Denied)
        ));
        assert!(call(db, Save, &token, &args, None, NOW + 5).is_ok());
    }
    assert_eq!(c.total("operations"), 1);
}
#[test]
fn missing_or_damaged_issuer_state_never_bootstraps_from_a_bearer() {
    for sql in [
        "DELETE FROM issuer_view",
        "UPDATE issuer_view SET state=x'00'",
    ] {
        let mut c = Case::new();
        c.admin().execute_batch(sql).unwrap();
        let args = save("test", 0, "without issuer");
        assert!(matches!(
            call(&mut c.db, Save, &c.person, &args, None, NOW),
            Err(Error::Denied | Error::Unavailable)
        ));
        assert!(matches!(
            Store::open(&c.dir.1, c.gate.clone()),
            Err(Error::Unavailable)
        ));
        c.untouched();
    }
}

#[test]
fn logout_is_bound_to_the_client_and_subject_persists_and_precedes_activation() {
    use crate::local::CLIENT;
    let mut c = Case::new();
    let at = || Ok(NOW * 1000);
    let notice = demo::logout_form(&c.issuer, USER, "not-yet-active", NOW);
    let other = demo::logout_form(&c.issuer, "usr_0000000002", "profile", NOW);
    let end = demo::logout_form(&c.issuer, USER, "profile", NOW);
    let another = c.issuer.sign(&person(NOW, "not-yet-active"));
    let second = c.issuer.sign(&person(NOW, "also-active"));
    let args = json!({"urn":SUBJECT});
    approve(&mut c.db, &c.initial, &second, false, NOW).unwrap();
    assert!(
        c.db.logout("another", demo::FORM, end.as_bytes(), &at)
            .is_err()
    );
    assert!(
        c.db.logout(CLIENT, demo::FORM, c.person.as_bytes(), &at)
            .is_err()
    );
    assert_eq!(c.total("ended_sessions"), 0);
    for input in [other.as_bytes(), notice.as_bytes(), notice.as_bytes()] {
        c.db.logout(CLIENT, demo::FORM, input, &at).unwrap();
    }
    assert_eq!(c.total("ended_sessions"), 2);
    let mut db = c.another();
    assert!(matches!(
        approve(&mut db, &c.initial, &another, false, NOW),
        Err(Error::Denied)
    ));
    call(&mut db, Get, &c.person, &args, None, NOW).unwrap();
    for _ in 0..2 {
        db.logout(CLIENT, demo::FORM, end.as_bytes(), &at).unwrap();
    }
    assert_eq!(c.total("ended_sessions"), 3);
    let mut reopened = c.another();
    for host in [&mut c.db, &mut reopened] {
        for token in [&c.person, &another] {
            assert!(matches!(
                call(host, Get, token, &args, None, NOW),
                Err(Error::Denied)
            ));
            assert!(matches!(
                approve(host, &c.initial, token, false, NOW),
                Err(Error::Denied)
            ));
        }
        for token in [&second, &c.agent] {
            call(host, Get, token, &args, None, NOW).unwrap();
        }
    }
    c.untouched();
}

#[test]
fn a_lost_deadline_or_an_obsolete_view_cannot_acknowledge_logout() {
    use crate::local::CLIENT;
    let mut c = Case::new();
    let end = demo::logout_form(&c.issuer, USER, "profile", NOW);
    for later in [Err(Refused), Ok(NOW * 1000 - 1), Ok((NOW + 120) * 1000)] {
        let first = Cell::new(true);
        let clock = || {
            if first.replace(false) {
                Ok(NOW * 1000)
            } else {
                later
            }
        };
        assert!(
            c.db.logout(CLIENT, demo::FORM, end.as_bytes(), &clock)
                .is_err()
        );
        assert_eq!(c.total("ended_sessions"), 0);
    }
    let other = Local::fresh("new_key");
    c.another()
        .observe_keys(&serde_json::to_vec(&other.keys()).unwrap(), NOW + 1)
        .unwrap();
    let now = || Ok((NOW + 1) * 1000);
    assert!(
        c.db.logout(CLIENT, demo::FORM, end.as_bytes(), &now)
            .is_err()
    );
    assert!(
        c.another()
            .logout(CLIENT, demo::FORM, end.as_bytes(), &now)
            .is_err()
    );
    assert_eq!(c.total("ended_sessions"), 0);
    c.untouched();
}
