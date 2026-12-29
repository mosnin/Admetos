//! Installation lifetime and replication policy.
use admetos_sdk::{
    installation::{Snapshot, Status},
    wire::MAX_INTEGER,
};
use serde_json::{Value, json};

fn values() -> Value {
    json!({"snapshotVersion":1, "appId":"demo", "orgId":"org_example1",
        "observedAt":110_000,"expiresAt":170_000,
        "installation":{"accountsId":"ins_example","accountsGeneration":5,
            "grant":{"installationId":"local_one","revision":11},
            "scopes":["context:write","context:read"],"status":"active","validFrom":100}})
}
fn snapshot(value: &Value) -> Snapshot {
    Snapshot::decode(&serde_json::to_vec(value).unwrap()).unwrap()
}

#[test]
fn interop_distinguishes_legacy_input_from_fresh_authority() {
    let rows: Value = serde_json::from_str(include_str!("fixtures/interop.json")).unwrap();
    let mut count = 0;
    for r in rows["contracts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["schema"] == "installation-snapshot.v1.schema.json")
    {
        let value = &r["value"];
        let sample = Snapshot::decode(&serde_json::to_vec(value).unwrap());
        assert_eq!(sample.is_ok(), r["runtime"], "{}", r["name"]);
        if let Ok(s) = sample {
            assert_eq!(s.to_json(), *value);
            assert_eq!(
                s.accepts("demo", "org_example1", 1798243200, 1798243200000),
                s.generation().is_some()
            );
        }
        count += 1;
    }
    assert_eq!(count, 6);
}

#[test]
fn close_at_expiry_or_any_wrong_binding() {
    let s = snapshot(&values());
    assert_eq!(s.status(), Status::Active);
    assert!(s.accepts("demo", "org_example1", 100, 110_000));
    assert!(s.accepts("demo", "org_example1", 100, 169_999));
    for (app, org, issued, at) in [
        ("demo", "org_example1", 99, 110_000),
        ("demo", "org_example1", 111, 110_000),
        ("demo", "org_example1", 100, 109_999),
        ("demo", "org_example1", 100, 170_000),
        ("other", "org_example1", 100, 110_000),
        ("demo", "org_example2", 100, 110_000),
    ] {
        assert!(!s.accepts(app, org, issued, at));
    }
    let mut v = values();
    for state in ["removed", "deleted"] {
        v["installation"]["status"] = json!(state);
        assert!(!snapshot(&v).accepts("demo", "org_example1", 100, 110_000));
    }
}

#[test]
fn generations_revisions_and_local_lifetimes_must_agree() {
    let old = snapshot(&values());
    let mut v = values();
    v["expiresAt"] = json!(169_000);
    assert!(!snapshot(&v).may_replace(&old, 120_000));
    v["expiresAt"] = json!(170_000);
    v["observedAt"] = json!(120_000);
    assert!(snapshot(&v).may_replace(&old, 120_000));
    assert!(!snapshot(&v).may_replace(&old, 119_999));
    v["installation"]["status"] = json!("removed");
    assert!(!snapshot(&v).may_replace(&old, 120_000));
    v["installation"]["grant"]["revision"] = json!(12);
    let removed = snapshot(&v);
    assert!(removed.may_replace(&old, 120_000));
    assert!(!old.may_replace(&removed, 120_000));
    v["installation"]["status"] = json!("active");
    v["installation"]["validFrom"] = json!(121);
    v["installation"]["grant"]["revision"] = json!(13);
    assert!(!snapshot(&v).may_replace(&removed, 120_000));
    v["installation"]["accountsGeneration"] = json!(6);
    assert!(!snapshot(&v).may_replace(&removed, 120_000));
    v["installation"]["grant"]["installationId"] = json!("local_two");
    assert!(snapshot(&v).may_replace(&removed, 120_000));
    v["installation"]["validFrom"] = json!(120);
    assert!(!snapshot(&v).may_replace(&removed, 120_000));
    v["installation"]["validFrom"] = json!(121);
    for n in [4, 5] {
        v["installation"]["accountsGeneration"] = json!(n);
        assert!(!snapshot(&v).may_replace(&removed, 120_000));
    }
    v["installation"]
        .as_object_mut()
        .unwrap()
        .remove("accountsGeneration");
    assert!(!snapshot(&v).may_replace(&removed, 120_000));
    v["installation"]["accountsGeneration"] = json!(6);
    let mut terminal = removed.to_json();
    terminal["installation"]["status"] = json!("deleted");
    assert!(!snapshot(&v).may_replace(&snapshot(&terminal), 120_000));
}

#[test]
fn changing_scopes_requires_new_credentials_and_newer_revision() {
    let old = snapshot(&values());
    let mut v = values();
    v["installation"]["scopes"] = json!(["context:read"]);
    assert!(!snapshot(&v).may_replace(&old, 120_000));
    v["installation"]["grant"]["revision"] = json!(12);
    assert!(!snapshot(&v).may_replace(&old, 120_000));
    v["installation"]["validFrom"] = json!(111);
    assert!(snapshot(&v).may_replace(&old, 120_000));
    v["orgId"] = json!("org_example2");
    assert!(!snapshot(&v).may_replace(&old, 120_000));
}

#[test]
fn malformed_snapshots_are_closed() {
    for (key, bad) in [
        ("accountsGeneration", json!(null)),
        ("accountsGeneration", json!(0)),
        ("validFrom", json!(MAX_INTEGER + 1)),
        ("extra", json!(1)),
        ("status", json!("restored")),
        ("scopes", json!([])),
        ("scopes", json!(["unknown"])),
        ("scopes", json!(["context:read", "context:read"])),
    ] {
        let mut v = values();
        v["installation"][key] = bad;
        assert!(Snapshot::decode(&serde_json::to_vec(&v).unwrap()).is_err());
    }
}
