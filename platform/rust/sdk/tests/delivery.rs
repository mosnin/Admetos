//! Local delivery state, grants, worker ownership and confirmation.
#[path = "support/delivery.rs"]
mod fixture;
#[path = "delivery/http.rs"]
mod http;
use admetos_sdk::{
    delivery::{
        Authority, Delivery, LEASE_MS, Lease, MAX_ATTEMPTS, MAX_RETRY_AFTER_MS, Response, Status,
        Step, retry_delay_ms,
    },
    wire::MAX_INTEGER,
};
use fixture::*;
use serde_json::json;

fn checkpoint(s: &Delivery) -> Delivery {
    let image = serde_json::to_vec(&s.to_json()).unwrap();
    let restored = Delivery::decode(&image).unwrap();
    assert!(s == &restored);
    restored
}

#[test]
fn eight_attempts_back_off_until_dead_and_redrive_is_explicit() {
    let t = Trial::new();
    let mut state = Delivery::new(NOW).unwrap();
    for n in 1..=MAX_ATTEMPTS {
        let at = state.next_attempt_at();
        assert!(state.redrive(at).unwrap().is_none());
        assert!(Lease::take(&t.row(&state, at - 1)).unwrap().is_none());
        state = checkpoint(&t.failed(&state));
        assert_eq!(state.attempts(), n);
        if n < 8 {
            assert_eq!(state.next_attempt_at(), at + retry_delay_ms(n));
            assert_eq!(state.status(), Status::Pending);
        }
        assert_eq!(state.reason(), Some("unavailable"));
    }
    assert_eq!(state.status(), Status::Dead);
    assert!(!state.due(MAX_INTEGER));
    let failed = state.dead_at().unwrap();
    assert!(state.redrive(failed - 1).is_err());
    let restored = checkpoint(&state.redrive(failed + 12).unwrap().unwrap());
    assert_eq!(restored.redriven_at(), Some(failed + 12));
    assert_eq!(restored.attempts(), 0);
    assert!(!restored.due(failed + 11));
    assert!(restored.due(failed + 12));
    let take = Lease::take(&t.row(&restored, failed + 12))
        .unwrap()
        .unwrap();
    let snapshot = snapshot(failed + 12, "active", "successor", 3, 2);
    let state = take.state().clone();
    let denied = stored(
        take.token(&t.row(&state, failed + 12), Authority::Allowed(&snapshot))
            .unwrap(),
    );
    assert_eq!(denied.reason(), Some("grant_changed"));
    assert_eq!(denied.status(), Status::Dead);
}

#[test]
fn a_late_or_unbound_result_never_confirms_an_event() {
    let t = Trial::new();
    for phase in ["mint", "submit", "settle"] {
        for (lease, same, bound) in [
            ("none", true, true),
            ("expires", true, true),
            ("successor", true, true),
            ("current", false, true),
            ("current", true, false),
        ] {
            assert_eq!(
                t.decide(&json!([phase, lease, same, bound, "original", "exact", 1])),
                Some("superseded")
            );
        }
    }
    let start = Delivery::new(NOW).unwrap();
    let lease = Lease::take(&t.row(&start, NOW)).unwrap().unwrap();
    let claim = checkpoint(lease.state());
    assert!(!claim.due(NOW + LEASE_MS - 1));
    assert!(claim.due(NOW + LEASE_MS));
    let m = proceed(
        lease
            .token(&t.row(&claim, NOW + 3), Authority::Allowed(&t.active))
            .unwrap(),
    );
    assert!(matches!(
        m.submit(&t.row(&claim, NOW + 2), Authority::Allowed(&t.active))
            .unwrap(),
        Step::Superseded
    ));
}

#[test]
fn compare_every_binding_again_after_mint() {
    let t = Trial::new();
    let original = Delivery::new(NOW).unwrap();
    let access = Authority::Allowed(&t.active);
    for i in 0..9 {
        let lease = Lease::take(&t.row(&original, NOW)).unwrap().unwrap();
        let state = lease.state().clone();
        let m = proceed(lease.token(&t.row(&state, NOW), access).unwrap());
        let mut o = t.row(&state, NOW + 2);
        match i {
            0 => o.record.accounts_id = "different",
            1 => o.record.generation += 1,
            2 => o.record.grant = t.successor.grant(),
            3 => o.record.bytes = &t.changed,
            4 => o.header = t.moved.expected(),
            5 => o.record.event_type = "com.admetos.ledger.another.changed",
            6 => o.record.id = "evt_different",
            7 => o.record.address = admetos_sdk::geometry::Address::new("other", URN).unwrap(),
            _ => o.state = &original,
        }
        assert!(matches!(m.submit(&o, access).unwrap(), Step::Superseded));
    }
}

#[test]
fn require_one_exact_ack_and_keep_only_bounded_error_labels() {
    let t = Trial::new();
    let original = Delivery::new(NOW).unwrap();
    let access = Authority::Allowed(&t.active);
    let run = |code, body: &[u8], delay| {
        let lease = Lease::take(&t.row(&original, NOW)).unwrap().unwrap();
        let claim = lease.state().clone();
        let o = t.row(&claim, NOW);
        let m = proceed(lease.token(&o, access).unwrap());
        let p = proceed(m.submit(&o, access).unwrap());
        assert!(p.event() == t.data);
        let reply = Response::Http {
            status: code,
            body,
            retry_after_ms: delay,
        };
        checkpoint(&stored(p.settle(&o, reply).unwrap()))
    };
    let sent = run(201, ACK, None);
    assert_eq!(sent.status(), Status::Sent);
    assert!(!sent.due(MAX_INTEGER));
    assert!(sent.redrive(NOW).unwrap().is_none());
    for bytes in [
        PARTIAL,
        b"{}",
        b"not-json",
        br#"{"accepted":["evt_ledger00000001","unexpected"]}"#,
        br#"{"accepted":["other"]}"#,
        br#"{"accepted":["evt_ledger00000001"],"error":"bad"}"#,
        br#"{"accepted":["evt_ledger00000001"],"deduplicated":{"evt_ledger00000001":"other"}}"#,
        br#"{"accepted":["evt_ledger00000001"],"viewVersion":1}"#,
        br#"{"accepted":[],"accepted":["evt_ledger00000001"]}"#,
    ] {
        assert_eq!(
            run(200, bytes, None).reason(),
            Some("missing_acknowledgement")
        );
    }
    let transient = run(
        429,
        br#"{"code":"temporary","body":"private-content"}"#,
        Some(u64::MAX),
    );
    assert_eq!(transient.status(), Status::Pending);
    assert_eq!(transient.next_attempt_at(), NOW + MAX_RETRY_AFTER_MS);
    assert!(!transient.to_json().to_string().contains("private-content"));
    assert_eq!(
        run(429, br#"{"code":"unlinked_budget"}"#, None).status(),
        Status::Dead
    );
    assert_eq!(run(503, ACK, None).status(), Status::Pending);
    assert_eq!(run(403, ACK, None).status(), Status::Dead);
}

#[test]
fn withdrawal_unavailability_and_bad_credentials_have_distinct_outcomes() {
    let t = Trial::new();
    let original = Delivery::new(NOW).unwrap();
    let access = Authority::Allowed(&t.active);
    for i in 0..7 {
        let take = Lease::take(&t.row(&original, NOW)).unwrap().unwrap();
        let state = take.state().clone();
        let o = t.row(&state, NOW);
        let m = proceed(take.token(&o, access).unwrap());
        let updated = match i {
            0 => stored(m.submit(&o, Authority::Allowed(&t.off)).unwrap()),
            1 => stored(m.submit(&o, Authority::Allowed(&t.successor)).unwrap()),
            2 => stored(m.submit(&o, Authority::Denied).unwrap()),
            3 => stored(m.failed(&o, http(403, ACK)).unwrap()),
            4 => stored(m.failed(&o, http(200, ACK)).unwrap()),
            5 => stored(m.submit(&o, Authority::Unavailable).unwrap()),
            _ => stored(m.submit(&t.row(&state, NOW + 60_000), access).unwrap()),
        };
        assert_eq!(
            updated.status(),
            if i < 4 { Status::Dead } else { Status::Pending }
        );
        assert_eq!(
            updated.reason(),
            Some(match i {
                0..=2 => "grant_changed",
                3 => "refused",
                4 => "invalid_token_response",
                _ => "access_unavailable",
            })
        );
    }
}

#[test]
fn malformed_and_ambiguous_state_fail_closed() {
    let t = Trial::new();
    let mut v = Delivery::new(NOW).unwrap().to_json();
    for (k, bad) in [
        ("status", json!("dead")),
        ("status", json!("sent")),
        ("claimId", json!("")),
        ("lastError", json!("unexpected message")),
        ("nextAttemptAt", json!(MAX_INTEGER + 1)),
        ("attempts", json!(8)),
        ("attempts", json!(-1)),
        ("attempts", json!(0.5)),
        ("deadAt", json!(NOW)),
        ("claimId", json!(null)),
        ("extra", json!(true)),
    ] {
        v[k] = bad;
        assert!(Delivery::decode(&serde_json::to_vec(&v).unwrap()).is_err());
        v = Delivery::new(NOW).unwrap().to_json();
    }
    assert!(Delivery::new(MAX_INTEGER + 1).is_err());
    assert!(Lease::take(&t.row(&Delivery::new(MAX_INTEGER).unwrap(), MAX_INTEGER)).is_err());
    let s = Delivery::new(NOW).unwrap();
    for (key, value) in [
        ("idempotencykey", json!("other")),
        ("actortype", json!("agent")),
        ("dataschema", json!("record-view")),
        ("orgid", json!("other")),
        ("actorid", json!("other")),
        ("source", json!("adm://other")),
        ("subject", json!("urn:admetos:ledger:document:other")),
        ("data", json!({"large":"a".repeat(65537)})),
    ] {
        let mut message: serde_json::Value = serde_json::from_slice(&t.data).unwrap();
        message[key] = value;
        let bytes = serde_json::to_vec(&message).unwrap();
        let mut o = t.row(&s, NOW);
        o.record.bytes = &bytes;
        assert!(Lease::take(&o).is_err());
    }
}
