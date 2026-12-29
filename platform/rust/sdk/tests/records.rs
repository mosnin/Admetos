//! Shared record evidence, exact initial binding and conditional replay.
#[path = "../../checks/local_issuer.rs"]
mod local;
use admetos_sdk::{
    access::{Effect, Request, Rule},
    auth::{Principal, Resource, Verifier},
    geometry::Address,
    records::{ExpectedCommit, Receipt, Write, strong_etag},
    scope::{Scope, Scopes},
    wire::MAX_INTEGER,
};
use local::{ISSUER, Local, ORG, agent, person};
use serde_json::{Value, json};
const TIME: u64 = 1_800_000_000;
const TARGET: &str = "urn:admetos:demo:profile:1";
const DATE: &str = "2026-12-26T21:58:51.502Z";

fn raw(v: &Value) -> Vec<u8> {
    serde_json::to_vec(v).unwrap()
}
fn identity(bot: bool) -> Principal {
    let local = Local::fresh("test");
    let scopes = Scopes::of(&[Scope::ContextRead, Scope::ContextWrite]);
    let resource = Resource::new("demo", scopes)
        .unwrap()
        .with_agents(scopes)
        .unwrap();
    let verifier = Verifier::new(ISSUER, resource, &raw(&local.keys()), TIME).unwrap();
    let mut v = if bot {
        agent(TIME)
    } else {
        person(TIME, "one")
    };
    if !bot {
        v["app"] = json!("demo");
    }
    v["aud"] = json!("urn:admetos:app:demo");
    verifier.verify(&local.sign(&v), TIME).unwrap()
}
fn dispatch(id: &Principal, effect: Effect) -> Request<'_> {
    let rule = Rule {
        app: "demo",
        kind: "profile",
        effect,
        tool: "save",
        agents: true,
        scopes: Scopes::of(&[Scope::ContextWrite]),
    };
    Request::new(id, rule, Address::new(ORG, TARGET).unwrap()).unwrap()
}
fn initial() -> Write<'static> {
    Write {
        target_argument: "urn",
        key_argument: None,
        key: "original",
        expected_version: 0,
        if_match: None,
        accepts_if_match: false,
    }
}

#[test]
fn platform_receipt_and_exact_independent_binding() {
    let inputs: Value = serde_json::from_str(include_str!("fixtures/interop.json")).unwrap();
    let p = identity(false);
    let r = dispatch(&p, Effect::Write);
    let expected = initial().bind(&r, &inputs["json"][2]["value"]).unwrap();
    assert_eq!(expected.arguments_hash(), inputs["json"][2]["digest"]);
    assert_eq!(expected.request_hash(), inputs["json"][3]["digest"]);
    assert_eq!(
        expected,
        ExpectedCommit::restore(&raw(&expected.to_json())).unwrap()
    );
    let mut count = 0;
    for row in inputs["contracts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["schema"] == "record-receipt.v1.schema.json")
    {
        let bytes = raw(&row["value"]);
        let result = Receipt::decode(&bytes);
        assert_eq!(result.is_ok(), row["runtime"], "{}", row["name"]);
        if let Ok(receipt) = result {
            assert!(ExpectedCommit::restore(&bytes).is_err());
            assert_eq!(receipt.to_json(), row["value"]);
            assert!(expected.compare(&receipt));
            assert_eq!(receipt.version(), 1);
            assert_eq!(receipt.committed_at(), DATE);
            let minted = expected
                .prepare_receipt(receipt.id(), DATE, receipt.event_id())
                .unwrap();
            assert_eq!(minted.to_json(), receipt.to_json());
        }
        count += 1;
    }
    assert_eq!(count, 3);
}

#[test]
fn bind_every_field_even_across_retries_and_agents() {
    let p = identity(false);
    let a = identity(true);
    let r = dispatch(&p, Effect::Write);
    let bot = dispatch(&a, Effect::Write);
    let args = json!({"urn":TARGET,"title":"a"});
    let first = initial().bind(&r, &args).unwrap();
    let receipt = first.prepare_receipt("receipt1", DATE, None).unwrap();
    for other in [
        initial().bind(&bot, &args),
        initial().bind(&r, &json!({"urn":TARGET,"title":"b"})),
        Write {
            key: "another",
            ..initial()
        }
        .bind(&r, &args),
        Write {
            expected_version: 1,
            ..initial()
        }
        .bind(&r, &args),
        Write {
            if_match: Some("\"v0\""),
            accepts_if_match: true,
            ..initial()
        }
        .bind(&r, &args),
    ] {
        let operation = other.unwrap();
        assert_ne!(operation.request_hash(), first.request_hash());
        assert!(!operation.compare(&receipt));
    }
    let saved = receipt.to_json();
    for (k, v) in [
        ("orgId", json!("other")),
        ("tool", json!("change")),
        ("version", json!(2)),
        ("subject", json!("urn:admetos:demo:profile:2")),
        ("argumentsHash", json!(format!("sha256:{}", "0".repeat(64)))),
        ("requestHash", json!(format!("sha256:{}", "1".repeat(64)))),
        ("principal", json!({"kind":"agent","id":"agt_example1"})),
    ] {
        let mut candidate = saved.clone();
        candidate[k] = v;
        assert!(!first.compare(&Receipt::decode(&raw(&candidate)).unwrap()));
    }
    for (k, v) in [
        ("unexpected", json!(false)),
        ("version", json!(0)),
        ("id", json!("short")),
        ("eventId", json!(null)),
        ("receiptVersion", json!(2)),
        ("requestHash", json!("sha256:bad")),
    ] {
        let mut candidate = saved.clone();
        candidate[k] = v;
        assert!(Receipt::decode(&raw(&candidate)).is_err());
    }
}

#[test]
fn exact_keys_conditions_and_bounds() {
    let p = identity(false);
    let r = dispatch(&p, Effect::Write);
    let args = json!({"urn":TARGET,"key":"original"});
    let conditional = Write {
        key_argument: Some("key"),
        accepts_if_match: true,
        ..initial()
    };
    assert!(conditional.bind(&r, &args).is_ok());
    assert!(
        conditional
            .bind(&r, &json!({"urn":TARGET,"key":"another"}))
            .is_err()
    );
    assert!(
        conditional
            .bind(&dispatch(&p, Effect::Read), &args)
            .is_err()
    );
    for bad in [
        "",
        "wrong",
        "*",
        "W/\"weak\"",
        "\"two\",\"values\"",
        "\"\n\"",
        "\"bad value\"",
        "\"私\"",
        &format!("\"{}\"", "x".repeat(255)),
    ] {
        assert!(!strong_etag(bad));
        assert!(
            Write {
                if_match: Some(bad),
                ..conditional
            }
            .bind(&r, &args)
            .is_err()
        );
    }
    assert!(strong_etag("\"\""));
    assert!(strong_etag(&format!("\"{}\"", "x".repeat(254))));
    assert!(
        Write {
            if_match: Some("\"v1\""),
            ..initial()
        }
        .bind(&r, &args)
        .is_err()
    );
    for invalid in ["", ":", " wrong", "a/b", "a b", "a\n", &"a".repeat(201)] {
        assert!(
            Write {
                key: invalid,
                ..initial()
            }
            .bind(&r, &args)
            .is_err()
        );
    }
    assert!(
        Write {
            expected_version: MAX_INTEGER,
            ..initial()
        }
        .bind(&r, &args)
        .is_err()
    );
    assert!(
        Write {
            expected_version: MAX_INTEGER - 1,
            ..initial()
        }
        .bind(&r, &args)
        .is_ok()
    );
    for bad in [
        json!({"urn":TARGET,"size":1e21}),
        json!({"urn":"urn:admetos:demo:profile:2"}),
        json!(null),
        json!([TARGET]),
        json!({}),
    ] {
        assert!(initial().bind(&r, &bad).is_err());
    }
    let expected = initial().bind(&r, &args).unwrap();
    for date in [
        "2026-02-29T00:00:00Z",
        "2026-12-31T23:59:60Z",
        "2026-12-26T01:01:01+00:00",
        "2026-12-26T00:00:00",
        "x",
        "",
    ] {
        assert!(expected.prepare_receipt("receipt1", date, None).is_err());
    }
    assert!(
        expected
            .prepare_receipt("receipt1", "2024-02-29T00:00:00Z", None)
            .is_ok()
    );
}

#[test]
fn private_position_keys_cannot_cross_grants_versions_or_actors() {
    use admetos_sdk::{
        installation::Grant,
        records::{is_prepared, prepare_key, record_etag, valid_operation_key},
    };
    let p = identity(false);
    let a = identity(true);
    let read = dispatch(&p, Effect::Read);
    let write = dispatch(&p, Effect::Write);
    let bot = dispatch(&a, Effect::Write);
    let g = Grant::new("00000000-1111-4222-8333-444444444444", 7).unwrap();
    let args = json!({"urn":TARGET,"title":"a"});
    let key = prepare_key(&read, &g, 42).unwrap();
    assert!(is_prepared(&key));
    assert!(valid_operation_key(&key));
    assert!(valid_operation_key("ordinary"));
    assert!(!valid_operation_key("adm.r1.no"));
    assert!(prepare_key(&write, &g, 42).is_err());
    assert_ne!(key, prepare_key(&read, &g, 42).unwrap());
    assert_eq!(record_etag(42).unwrap(), "\"admetos-v1-42\"");
    assert!(record_etag(MAX_INTEGER + 1).is_err());
    let request = Write {
        key: &key,
        expected_version: 42,
        ..initial()
    };
    assert!(request.bind(&write, &args).is_err());
    assert!(request.bind_at(&write, &g, &args).is_ok());
    assert!(request.bind_at(&bot, &g, &args).is_err());
    assert!(
        request
            .bind_at(&write, &Grant::new(g.id(), 8).unwrap(), &args)
            .is_err()
    );
    assert!(
        request
            .bind_at(&write, &Grant::new("other", 7).unwrap(), &args)
            .is_err()
    );
    assert!(
        Write {
            expected_version: 41,
            ..request
        }
        .bind_at(&write, &g, &args)
        .is_err()
    );
    let inputs: Value = serde_json::from_str(include_str!("fixtures/interop.json")).unwrap();
    let mut count = 0;
    for row in inputs["contracts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["schema"] == "prepared-operation-key.v1.schema.json")
    {
        let key = row["value"].as_str().unwrap();
        assert_eq!(is_prepared(key), row["runtime"], "{}", row["name"]);
        let binding = Write {
            key,
            expected_version: 42,
            ..initial()
        }
        .bind_at(&write, &g, &args);
        if is_prepared(key) {
            assert!(binding.is_ok());
        } else if key.starts_with("adm.r1.") {
            assert!(binding.is_err());
        }
        count += 1;
    }
    assert_eq!(count, 4);
}
