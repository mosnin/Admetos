//! Exercise the actual HTTP messages and the two owner checks.
use super::*;
use admetos_sdk::delivery::{
    CALL_TIMEOUT_MS,
    http::{Credentials, Dispatch, MAX_RESPONSE, Request, Target, TokenReply},
};
use base64::{Engine, engine::general_purpose::STANDARD};

const ISSUED:&[u8]=br#"{"access_token":"test-fixture","token_type":"bearer","expires_in":300,"expires_at":1800000300,"scope":"events:publish"}"#;

fn begin(
    t: &Trial,
    app: &str,
) -> Result<(Delivery, Request, TokenReply), admetos_sdk::wire::InvalidMessage> {
    let c = Credentials::new(app, "client:one+!", "synthetic example/%")?;
    let lease = Lease::take(&t.row(&Delivery::new(NOW)?, NOW))?.unwrap();
    let state = lease.state().clone();
    let Step::Proceed(mint) = lease.token(&t.row(&state, NOW), Authority::Allowed(&t.active))?
    else {
        panic!()
    };
    let (message, reply) = mint.request(&c, NOW)?;
    Ok((state, message, reply))
}
fn response(status: u16, body: &[u8]) -> Response<'_> {
    Response::Http {
        status,
        body,
        retry_after_ms: None,
    }
}
fn check(t: &Trial, b: &[u8], at: u64, access: Authority<'_>) -> Step<Dispatch> {
    let (state, _, reply) = begin(t, "ledger").unwrap();
    reply
        .advance(&t.row(&state, at), access, response(200, b))
        .unwrap()
}
#[test]
fn frames_pin_authorities_scope_deadlines_and_one_trace() {
    let t = Trial::new();
    assert!(Credentials::new("ledger", "", "fixture").is_err());
    assert!(Credentials::new("ledger", "id", "fixture\n").is_err());
    assert!(begin(&t, "other").is_err());
    let (state, first, reply) = begin(&t, "ledger").unwrap();
    assert_eq!(first.target(), Target::Accounts);
    assert_eq!(first.path(), "/oauth2/token");
    assert_eq!(first.content_type(), "application/x-www-form-urlencoded");
    assert_eq!(first.deadline_ms(), NOW + CALL_TIMEOUT_MS);
    assert_eq!(first.body(),b"grant_type=client_credentials&org=org_000001&resource=urn%3Aadmetos%3Aevents&scope=events%3Apublish");
    assert_eq!(
        STANDARD
            .decode(first.authorization().strip_prefix("Basic ").unwrap())
            .unwrap(),
        b"client%3Aone%2B!:synthetic+example%2F%25"
    );
    let Step::Proceed(dispatch) = reply
        .advance(
            &t.row(&state, NOW + 1),
            Authority::Allowed(&t.active),
            response(200, ISSUED),
        )
        .unwrap()
    else {
        panic!()
    };
    let (event, sent) = dispatch.request(NOW + 10).unwrap();
    assert_eq!(event.target(), Target::Events);
    assert_eq!(event.path(), "/v1/events");
    assert_eq!(event.content_type(), "application/json");
    assert_eq!(event.authorization(), "Bearer test-fixture");
    assert_eq!(
        event.body(),
        [br#"{"events":["#.as_slice(), &t.data, b"]}"].concat()
    );
    assert_eq!(event.deadline_ms(), NOW + 10 + CALL_TIMEOUT_MS);
    assert_eq!(event.traceparent().len(), 55);
    assert_eq!(&event.traceparent()[..36], &first.traceparent()[..36]);
    assert_ne!(event.traceparent(), first.traceparent());
    let s = stored(
        sent.settle(&t.row(&state, NOW + 11), response(200, ACK))
            .unwrap(),
    );
    assert_eq!(s.status(), Status::Sent);
}

#[test]
fn a_contradiction_an_omission_or_a_wider_credential_cannot_authorize_a_post() {
    let t = Trial::new();
    let active = Authority::Allowed(&t.active);
    let valid: serde_json::Value = serde_json::from_slice(ISSUED).unwrap();
    let mut rejects=vec![
        br#"{"access_token":"one","access_token":"two","expires_in":300,"scope":"events:publish","token_type":"Bearer"}"#.to_vec(),
        br#"["one","Bearer","events:publish",300]"#.to_vec(),
    ];
    for (key, bad) in [
        ("access_token", json!("secret\r\n")),
        ("access_token", json!("/=X")),
        ("access_token", json!("=")),
        ("access_token", json!("X".repeat(16_385))),
        ("scope", json!("events:publish context:read")),
        ("scope", json!("events:subscribe")),
        ("expires_in", json!(301)),
        ("expires_in", json!(0)),
        ("expires_at", json!(null)),
        ("expires_at", json!(NOW / 1000)),
        ("refresh_token", json!("another")),
        ("id_token", json!("another")),
        ("token_type", json!("DPoP")),
        ("error", json!("no")),
        ("token_type", json!("Bearer ")),
    ] {
        let mut doc = valid.clone();
        doc[key] = bad;
        rejects.push(serde_json::to_vec(&doc).unwrap());
    }
    for key in ["scope", "access_token", "expires_in", "token_type"] {
        let mut doc = valid.clone();
        doc.as_object_mut().unwrap().remove(key);
        rejects.push(serde_json::to_vec(&doc).unwrap());
    }
    // An oversized body is dropped at the transport boundary. No token
    // response is available for validation, even if it started as JSON.
    let mut oversized = ISSUED.to_vec();
    oversized.resize(MAX_RESPONSE + 1, b' ');
    let dropped = stored(check(&t, &oversized, NOW, active));
    assert_eq!(dropped.reason(), Some("unavailable"));
    assert_eq!(dropped.status(), Status::Pending);
    for bytes in rejects {
        let s = stored(check(&t, &bytes, NOW, active));
        assert_eq!(s.reason(), Some("invalid_token_response"));
        assert_eq!(s.status(), Status::Pending);
    }
    let mut short = valid;
    short.as_object_mut().unwrap().remove("expires_at");
    let Step::Proceed(d) = check(&t, &serde_json::to_vec(&short).unwrap(), NOW, active) else {
        panic!()
    };
    assert!(d.request(NOW + 60_000).is_err());
}

#[test]
fn dispatch_requires_new_permission_and_live_bounded_calls() {
    let t = Trial::new();
    let active = Authority::Allowed(&t.active);
    for s in [&t.off, &t.successor] {
        let state = stored(check(&t, ISSUED, NOW, Authority::Allowed(s)));
        assert_eq!(state.reason(), Some("grant_changed"));
    }
    assert_eq!(
        stored(check(&t, ISSUED, NOW + CALL_TIMEOUT_MS, active)).reason(),
        Some("unavailable")
    );
    let Step::Proceed(d) = check(&t, ISSUED, NOW + 4, active) else {
        panic!()
    };
    assert!(d.request(NOW + 3).is_err());
    let (state, _, reply) = begin(&t, "ledger").unwrap();
    let Step::Proceed(d) = reply
        .advance(&t.row(&state, NOW), active, response(200, ISSUED))
        .unwrap()
    else {
        panic!()
    };
    let (request, attempt) = d.request(NOW).unwrap();
    let next = stored(
        attempt
            .settle(&t.row(&state, request.deadline_ms()), response(200, ACK))
            .unwrap(),
    );
    assert_eq!(next.status(), Status::Pending);
    assert_eq!(next.reason(), Some("unavailable"));
}
