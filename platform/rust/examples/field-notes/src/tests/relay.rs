//! Restart and refusal tests using physical SQLite state.
use super::*;
use crate::store::relay::Ticket;
use admetos_sdk::{
    delivery::{LEASE_MS, Mint, Response, Submission},
    wire::parse,
};
const AT: u64 = NOW * 1000;
fn queued() -> (Case, String) {
    let mut c = Case::new();
    let output = call(
        &mut c.db,
        Save,
        &c.agent,
        &save("once", 0, "private"),
        None,
        NOW,
    )
    .unwrap();
    let id = output.value["eventId"].as_str().unwrap().to_owned();
    (c, id)
}

fn start(c: &Case, now: u64) -> Ticket<Mint> {
    let t = c.another().claim_next(ORG, &|| Ok(now)).unwrap().unwrap();
    assert_eq!(t.org(), ORG);
    c.another().mint(t, &|| Ok(now)).unwrap().unwrap()
}
fn send(c: &Case, now: u64) -> Ticket<Submission> {
    c.another()
        .submit(start(c, now), &|| Ok(now))
        .unwrap()
        .unwrap()
}
fn http(status: u16, body: &[u8]) -> Response<'_> {
    Response::Http {
        status,
        body,
        retry_after_ms: None,
    }
}

fn renew(c: &Case, at: u64) {
    let mut v = c.initial.to_json();
    v["observedAt"] = json!(at);
    v["expiresAt"] = json!(at + 60_000);
    let s = Snapshot::decode(&serde_json::to_vec(&v).unwrap()).unwrap();
    c.another().observe(ORG, &s, &|| Ok(at)).unwrap()
}
fn accepted(id: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({"accepted":[id],"deduplicated":{}})).unwrap()
}

#[test]
fn release_only_on_the_original_confirmation_and_survive_crashes() {
    let (mut c, id) = queued();
    let mut old: Vec<u8> = Vec::new();
    for (i, response) in [
        Response::Lost,
        http(204, b""),
        http(200, br#"{"accepted":["another"]}"#),
        http(503, b"private"),
    ]
    .into_iter()
    .enumerate()
    {
        let at = AT + i as u64 * 1_000_000;
        renew(&c, at);
        let s = send(&c, at);
        if old.is_empty() {
            old = s.event().to_vec()
        }
        assert_eq!(s.event(), old);
        assert_eq!(parse(s.event()).unwrap()["id"], id);
        c.another().settle(s, response, &|| Ok(at)).unwrap();
        assert!(
            c.another()
                .claim_next(ORG, &|| Ok(at + 29_999))
                .unwrap()
                .is_none()
        );
    }
    let at = AT + 4_000_000;
    renew(&c, at);
    let s = send(&c, at);
    assert_eq!(s.event(), old);
    c.bus.send(&mut c.db, &removal(), at / 1000 + 1).unwrap();
    c.another()
        .settle(s, http(200, &accepted(&id)), &|| Ok(at + 2_000))
        .unwrap();
    assert_eq!(c.total("outbox"), 0);
    assert_eq!(c.total("operations"), 1);
    assert_eq!(c.total("notes"), 1);
}
#[test]
fn a_withdrawal_before_or_after_token_minting_stops_dispatch_and_reinstall_blocks_redrive() {
    for before in [true, false] {
        let (mut c, id) = queued();
        let lease = c.db.claim_next(ORG, &|| Ok(AT)).unwrap().unwrap();
        if before {
            c.bus.send(&mut c.db, &removal(), NOW + 1).unwrap();
            assert!(
                c.another()
                    .mint(lease, &|| Ok(AT + 1000))
                    .unwrap()
                    .is_none()
            );
        } else {
            let t = c.another().mint(lease, &|| Ok(AT)).unwrap().unwrap();
            c.bus.send(&mut c.db, &removal(), NOW + 1).unwrap();
            assert!(c.another().submit(t, &|| Ok(AT + 1000)).unwrap().is_none());
        }
        let next = active(ORG, 2, 3, NOW + 2).unwrap();
        c.db.observe(ORG, &next, &|| Ok(AT + 2000)).unwrap();
        assert_eq!(
            c.another().redrive(ORG, &id, &|| Ok(AT + 2000)),
            Err(Error::Denied)
        );
        assert!(
            c.another()
                .claim_next(ORG, &|| Ok(AT + LEASE_MS))
                .unwrap()
                .is_none()
        );
        assert_eq!(
            c.another().letters(ORG).unwrap()[0]["error"],
            "grant_changed"
        );
    }
}

#[test]
fn lease_exclusion_fences_a_late_ack_even_when_the_bytes_match() {
    let (c, id) = queued();
    let mut leases = thread::scope(|s| {
        let start = Arc::new(Barrier::new(4));
        let tasks = (0..4)
            .map(|_| {
                let gate = start.clone();
                let mut db = c.another();
                s.spawn(move || {
                    gate.wait();
                    db.claim_next(ORG, &|| Ok(AT)).unwrap()
                })
            })
            .collect::<Vec<_>>();
        tasks
            .into_iter()
            .filter_map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(leases.len(), 1);
    let mint = c
        .another()
        .mint(leases.pop().unwrap(), &|| Ok(AT))
        .unwrap()
        .unwrap();
    let old = c.another().submit(mint, &|| Ok(AT)).unwrap().unwrap();
    assert!(
        c.another()
            .claim_next(ORG, &|| Ok(AT + LEASE_MS - 1))
            .unwrap()
            .is_none()
    );
    let next = AT + LEASE_MS;
    renew(&c, next);
    let new = send(&c, next);
    assert_eq!(new.event(), old.event());
    c.another()
        .settle(old, http(200, &accepted(&id)), &|| Ok(next + 1))
        .unwrap();
    assert_eq!(c.total("outbox"), 1);
    c.another()
        .settle(new, http(200, &accepted(&id)), &|| Ok(next + 2))
        .unwrap();
    assert_eq!(c.total("outbox"), 0);
}

#[test]
fn no_token_failure_is_never_a_publish_success() {
    let (c, id) = queued();
    let t = start(&c, AT);
    c.another()
        .no_token(t, http(200, &accepted(&id)), &|| Ok(AT))
        .unwrap();
    assert!(c.another().claim_next(ORG, &|| Ok(AT)).unwrap().is_none());
    let t = start(&c, AT + 30_000);
    c.another()
        .no_token(t, http(403, b"private"), &|| Ok(AT + 30_000))
        .unwrap();
    let letters = c.another().letters(ORG).unwrap();
    assert_eq!(letters.len(), 1);
    assert_eq!(letters[0]["attempts"], 2);
    assert_eq!(letters[0]["error"], "refused");
    assert_eq!(letters[0]["eventId"], id);
    assert!(!serde_json::to_string(&letters).unwrap().contains("private"));
    assert!(c.another().letters("org_otherone").unwrap().is_empty());
    assert!(
        !c.another()
            .redrive("org_otherone", &id, &|| Ok(AT + 30_000))
            .unwrap()
    );
    assert!(c.another().redrive(ORG, &id, &|| Ok(AT + 30_000)).unwrap());
    assert!(!c.another().redrive(ORG, &id, &|| Ok(AT + 30_000)).unwrap());
    let s = send(&c, AT + 30_000);
    c.another()
        .settle(s, http(200, &accepted(&id)), &|| Ok(AT + 30_001))
        .unwrap();
    assert_eq!(c.total("outbox"), 0);
}

#[test]
fn owner_cancellation_expiry_and_policy_each_stop_dispatch() {
    for hurdle in ["owner", "expiry", "clock", "cancel", "blocked", "review"] {
        let (c, _) = queued();
        let t = start(&c, AT);
        let mut at = AT;
        let mut stop = 3;
        let sql = match hurdle {
            "owner" => "UPDATE physical_owner SET header=x'00'",
            "expiry" => {
                at += 60_000;
                ""
            }
            "clock" => {
                at -= 1;
                ""
            }
            "cancel" => {
                stop = 2;
                ""
            }
            "review" => "INSERT INTO review_required SELECT org FROM outbox",
            _ => "INSERT INTO blocked SELECT org,subject FROM outbox",
        };
        let mut db = c.another();
        c.admin().execute_batch(sql).unwrap();
        let reads = Cell::new(0);
        let result = db.submit(t, &|| {
            let i = reads.get();
            reads.set(i + 1);
            if i == stop { Err(Refused) } else { Ok(at) }
        });
        assert!(!matches!(result, Ok(Some(_))), "{hurdle}");
        assert_eq!(c.total("outbox"), 1);
        if hurdle == "blocked" {
            assert_eq!(c.another().letters(ORG).unwrap().len(), 1);
        } else if matches!(hurdle, "expiry" | "review") {
            assert!(c.another().letters(ORG).unwrap().is_empty());
        }
    }
}
#[test]
fn immutable_facts_and_durable_schedule_are_both_checked() {
    let (mut c, _) = queued();
    for column in [
        "event",
        "org",
        "subject",
        "accounts",
        "generation",
        "lifetime",
        "revision",
        "body",
    ] {
        assert!(
            c.admin()
                .execute(&format!("UPDATE outbox SET {column}={column}"), [])
                .is_err()
        );
    }
    c.admin().execute("UPDATE outbox SET due=0", []).unwrap();
    assert!(c.db.claim_next(ORG, &|| Ok(AT)).is_err());
    c.admin()
        .execute("UPDATE outbox SET due=?1,delivery=x'7B7D'", [AT])
        .unwrap();
    assert!(c.db.claim_next(ORG, &|| Ok(AT)).is_err());
}

/// Recreate an approval wait at the installation boundary. The caller
/// still has a valid credential and the issuer view is still fresh.
#[test]
fn a_held_edit_waits_for_a_fresh_owner_after_the_read_window_closes() {
    let (c, id) = queued();
    let inspect = |key: &str| json!({"urn":SUBJECT,"requestId":key});
    let read = json!({"urn":SUBJECT});
    let second = save("after-review", 1, "approved text");
    let before = AT + 59_999;
    let end = AT + 60_000;
    let read_bytes = serde_json::to_vec(&read).unwrap();
    assert_eq!(
        c.another()
            .invoke(ORG, Get, &c.agent, &read_bytes, None, &|| Ok(before))
            .unwrap()
            .value["version"],
        1
    );

    // Retry each operation on a new connection. Neither a lost reply nor
    // reopening the writer restores authority. No event may be staged.
    for at in [end, end + 1, end + 3_000] {
        for (op, args) in [
            (Get, read.clone()),
            (Receipt, inspect("once")),
            (Receipt, inspect("after-review")),
            (Save, save("once", 0, "private")),
            (Save, second.clone()),
        ] {
            let bytes = serde_json::to_vec(&args).unwrap();
            assert!(matches!(
                c.another()
                    .invoke(ORG, op, &c.agent, &bytes, None, &|| Ok(at)),
                Err(Error::Denied)
            ));
        }
        assert!(matches!(
            c.another().observe(ORG, &c.initial, &|| Ok(at)),
            Err(Error::Denied)
        ));
        assert_eq!(c.total("operations"), 1);
        assert_eq!(c.total("outbox"), 1);
        assert_eq!(c.gate.usage().unwrap().total, 0);
    }

    // Independent, positive observation of the very same installation,
    // generation, grant and scope. Inspect before resuming the exact edit.
    let now = NOW + 64;
    renew(&c, now * 1000);
    let request = |op, args: &serde_json::Value| {
        call(&mut c.another(), op, &c.agent, args, None, now)
            .unwrap()
            .value
    };
    assert_eq!(request(Receipt, &inspect("once"))["receipt"]["eventId"], id);
    assert!(request(Receipt, &inspect("after-review"))["receipt"].is_null());
    let committed = request(Save, &second);
    assert_eq!(committed["version"], 2);
    assert_eq!(request(Save, &second), committed);
    assert_eq!(
        request(Receipt, &inspect("after-review"))["receipt"],
        committed
    );
    assert_eq!(request(Get, &read)["version"], 2);
    assert_eq!(c.total("operations"), 2);
    assert_eq!(c.total("outbox"), 2);
    assert_eq!(c.gate.usage().unwrap().total, 0);
}
