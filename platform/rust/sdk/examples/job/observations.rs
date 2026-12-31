//! Generate the handbook's read decisions from the same compiled example.
//! Emit only synthetic categories, outcomes and counts.
use super::*;
use admetos_sdk::status::Service;
use std::cell::Cell;

const CONDITIONS: [&str; 7] = [
    "current",
    "unenrolled",
    "withdrawn",
    "key_required",
    "withdraw_during",
    "finish_failed",
    "late",
];

fn observe(
    service: &Service<'_>,
    owner: &mut Owner,
    token: &str,
    transport: &str,
    condition: &str,
) -> &'static str {
    let key = owner.assignment;
    let calls = Cell::new(0);
    let clock = || {
        calls.set(calls.get() + 1);
        if condition == "late" && calls.get() == 3 {
            Err(Refused)
        } else {
            Ok(MS)
        }
    };
    if transport == "rust" {
        match service.read(token, key, clock, owner) {
            Ok(Some(row)) => {
                assert_eq!(row.address(), key);
                assert_eq!((row.state(), row.version()), ("running", 14));
                "returned"
            }
            Ok(None) => "absent",
            Err(ReadError::Refused) => "refused",
            Err(ReadError::Capacity) => "capacity",
            Err(ReadError::Uncertain) => "uncertain",
            _ => panic!("unexpected native decision"),
        }
    } else {
        let reply = post(token, Some(key.subject().as_str()), |incoming| {
            service.respond(incoming, key, clock, owner).unwrap()
        });
        assert!(reply.headers().any(|h| h == ("cache-control", "no-store")));
        if reply.status() == 503 {
            assert!(reply.body().is_empty());
            return "uncertain";
        }
        assert_eq!(reply.status(), 200);
        let message = parse(reply.body()).unwrap();
        let result = &message["result"];
        if result["isError"] == true {
            assert!(result.get("structuredContent").is_none());
            match result["content"][0]["text"].as_str() {
                Some("capacity_exhausted") => "capacity",
                Some("forbidden") => "refused",
                Some("not_found") => "absent",
                _ => panic!("unexpected public error"),
            }
        } else {
            assert_eq!(
                result["structuredContent"],
                json!({
                    "urn":key.subject().as_str(), "state":"running", "version":14,
                })
            );
            "returned"
        }
    }
}

fn run_limit(limit: Option<usize>) {
    let (backend, initial, credentials) = provision_with(limit);
    let verifier = &initial.desk.verifier;
    let service = backend.bind(verifier).unwrap();
    let budget = initial.budget;
    let assignment = Address::new(desk::ORG, "urn:admetos:job-desk:job:3183").unwrap();
    let neighbor = Address::new(desk::ORG, "urn:admetos:job-desk:job:5305").unwrap();
    assert_ne!(assignment, neighbor);
    assert_eq!(assignment.home(), neighbor.home());
    assert_eq!(assignment.home().get(), 6_461_956);
    for (load, other) in [
        ("empty", None),
        ("same", Some(assignment)),
        ("neighbor", Some(neighbor)),
    ] {
        for condition in CONDITIONS {
            for present in [true, false] {
                for (actor, token) in [
                    ("person", &credentials.person),
                    ("agent", &credentials.agent),
                ] {
                    for transport in ["rust", "mcp"] {
                        let active = other
                            .map(|key| budget.enter(desk::ORG, key.subject().as_str()).unwrap());
                        let baseline = budget.usage().unwrap();
                        let mut desk = Desk::assigned(Arc::clone(verifier), NOW, assignment);
                        if condition != "unenrolled" {
                            desk.person = initial.desk.person;
                            desk.agent = initial.desk.agent;
                        }
                        if !present {
                            desk.record = None;
                        }
                        match condition {
                            "withdrawn" => desk.live.set(false),
                            "key_required" => desk.expected_key = Some("one-read".into()),
                            "withdraw_during" => desk.after_read = |tx| tx.live.set(false),
                            _ => (),
                        }
                        let mut owner = Owner {
                            desk,
                            budget: budget.clone(),
                            assignment,
                            occupied: baseline.routed,
                            opened: 0,
                            finished: 0,
                            discarded: 0,
                            confirm: condition != "finish_failed",
                        };
                        let decision = observe(&service, &mut owner, token, transport, condition);
                        assert_eq!(budget.usage().unwrap(), baseline);
                        drop(active);
                        assert_eq!(budget.usage().unwrap().total, 0);
                        println!(
                            "{}",
                            json!({
                                "actor":actor,"transport":transport,"limit":limit,"load":load,
                                "condition":condition,"present":present,"decision":decision,
                                "opened":owner.opened,"loaded":owner.desk.reads.get(),
                                "finished":owner.finished,"discarded":owner.discarded,
                            })
                        );
                    }
                }
            }
        }
    }
}

pub(super) fn emit() {
    run_limit(None);
    run_limit(Some(1));
}
