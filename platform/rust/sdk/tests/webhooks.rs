//! Root Accounts event verification, ownership and withdrawal semantics.
use admetos_sdk::{
    installation::Snapshot,
    webhooks::{Change, Delivery, Notice, Reason, Receiver, WINDOW},
    wire::{MAX_BYTES, MAX_INTEGER},
};
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use zeroize::Zeroizing;

const ORG: &str = "org_example1";
const USER: &str = "usr_0000000001";
const SUB: &str = "sub_00000000000000000000000000000001";
const TYPE: &str = "application/cloudevents+json";
const NOW: u64 = 1_800_000_000;

fn snapshot() -> Snapshot {
    Snapshot::decode(&serde_json::to_vec(&json!({"snapshotVersion":1,"orgId":ORG,"appId":"demo",
        "observedAt":NOW*1000,"expiresAt":NOW*1000+30_000,"installation":{
        "accountsId":"ins_example","accountsGeneration":2,"status":"active",
        "grant":{"installationId":"one","revision":9},"scopes":["events:subscribe"],"validFrom":NOW}
    })).unwrap()).unwrap()
}

fn envelope(event: &str, kind: &str, record: &str, data: Value) -> Value {
    json!({"specversion":"1.0","id":"event_example","source":"adm://accounts",
        "time":"2026-12-24T12:34:56.123Z","type":format!("com.admetos.accounts.{event}"),
        "subject":format!("urn:admetos:accounts:{kind}:{record}"),"datacontenttype":"application/json",
        "orgid":ORG,"actortype":"system","actorid":"accounts","subjectseq":6,"data":data})
}
fn revoked() -> Value {
    envelope(
        "installation.removed",
        "installation",
        "ins_example",
        json!({"org":ORG,"by":"usr_operator","appId":"demo","installationId":"ins_example","generation":2}),
    )
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|x| format!("{x:02x}")).collect()
}
fn key() -> Zeroizing<String> {
    let mut bytes = Zeroizing::new([0; 32]);
    getrandom::fill(bytes.as_mut()).unwrap();
    Zeroizing::new(format!("whsec_{}", hex(bytes.as_ref())))
}
fn tag(key: &str, raw: &[u8], now: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
    mac.update(format!("{now}.").as_bytes());
    mac.update(raw);
    format!("t={now},v1={}", hex(&mac.finalize().into_bytes()))
}
fn fields<'a>(bytes: &'a [u8], proof: &'a [&'a str]) -> Delivery<'a> {
    Delivery {
        body: bytes,
        content_type: &[TYPE],
        subscription: &[SUB],
        signature: proof,
    }
}
fn signed(value: &Value) -> Result<Notice, admetos_sdk::auth::Refused> {
    let raw = serde_json::to_vec(value).unwrap();
    let secret = key();
    let peer = Receiver::new(&snapshot(), SUB, &secret, WINDOW)?;
    peer.verify(&fields(&raw, &[&tag(&secret, &raw, NOW)]), NOW)
}

#[test]
fn signatures_bind_the_original_bytes_and_a_single_delivery() {
    let s = snapshot();
    let secret = key();
    let peer = Receiver::new(&s, SUB, &secret, WINDOW).unwrap();
    let raw = serde_json::to_vec_pretty(&revoked()).unwrap();
    let header = tag(&secret, &raw, NOW);
    let fields_once = [header.as_str()];
    let d = fields(&raw, &fields_once);
    let ok = peer.verify(&d, NOW).unwrap();
    assert_eq!(ok.subscription(), SUB);
    assert_eq!(ok.workspace(), ORG);
    assert_eq!(ok.event_id(), "event_example");
    let retry = peer
        .verify(&fields(&raw, &[&tag(&secret, &raw, NOW + 1)]), NOW + 1)
        .unwrap();
    assert_eq!(retry.body_reference(), ok.body_reference());
    for edge in [NOW - WINDOW, NOW, NOW + WINDOW] {
        assert!(peer.verify(&d, edge).is_ok());
        assert!(matches!(
            ok.change(&s, edge),
            Ok(Change::InstallationRemoved {
                generation: Some(2)
            })
        ));
    }
    for closed in [NOW - WINDOW - 1, NOW + WINDOW + 1, MAX_INTEGER + 1] {
        assert!(peer.verify(&d, closed).is_err());
        assert!(ok.change(&s, closed).is_err());
    }
    let strict = Receiver::new(&s, SUB, &secret, 0).unwrap();
    assert!(strict.verify(&d, NOW).is_ok());
    assert!(strict.verify(&d, NOW + 1).is_err());
    let compact = serde_json::to_vec(&revoked()).unwrap();
    assert!(
        peer.verify(
            &Delivery {
                body: &compact,
                ..d
            },
            NOW
        )
        .is_err()
    );
    assert!(
        peer.verify(
            &Delivery {
                body: &vec![0; MAX_BYTES + 1],
                ..d
            },
            NOW
        )
        .is_err()
    );
    assert!(
        Receiver::new(&s, SUB, &key(), WINDOW)
            .unwrap()
            .verify(&d, NOW)
            .is_err()
    );
    assert!(Receiver::new(&s, SUB, &secret, WINDOW + 1).is_err());
    assert!(Receiver::new(&s, "other", &secret, WINDOW).is_err());
    assert!(Receiver::new(&s, SUB, "short", WINDOW).is_err());
    for signatures in [
        vec![],
        vec![header.as_str(), header.as_str()],
        vec![""],
        vec!["unknown"],
    ] {
        assert!(
            peer.verify(
                &Delivery {
                    signature: &signatures,
                    ..d
                },
                NOW
            )
            .is_err()
        );
    }
    for proof in [
        format!("{header},{header}"),
        format!("{header}\n"),
        header.to_uppercase(),
        header.replacen("t=", "t=0", 1),
        header.replacen("t=", "t=+", 1),
        format!(" {header}"),
        format!("{header} "),
    ] {
        assert!(
            peer.verify(
                &Delivery {
                    signature: &[&proof],
                    ..d
                },
                NOW
            )
            .is_err()
        );
    }
    for change in [
        Delivery {
            content_type: &[TYPE, TYPE],
            ..d
        },
        Delivery {
            subscription: &[SUB, SUB],
            ..d
        },
        Delivery {
            content_type: &["application/json"],
            ..d
        },
        Delivery {
            subscription: &[],
            ..d
        },
        Delivery {
            subscription: &["sub_00000000000000000000000000000002"],
            ..d
        },
    ] {
        assert!(peer.verify(&change, NOW).is_err());
    }
}

#[test]
fn authorized_publisher_and_exact_installation_are_both_required() {
    for (field, v) in [
        ("specversion", json!("1.1")),
        ("id", json!("x")),
        ("source", json!("adm://other")),
        ("time", json!("invalid")),
        ("type", json!("com.admetos.demo.installation.removed")),
        ("subject", json!("urn:admetos:accounts:installation:other")),
        ("datacontenttype", json!("text/plain")),
        ("dataref", json!("unavailable")),
        ("orgid", json!("other")),
        ("actortype", json!("user")),
        ("actorid", json!("other")),
        ("subjectseq", json!(0)),
        ("hopcount", json!(1)),
        ("extra", json!(true)),
        ("traceparent", json!("bad")),
    ] {
        let mut value = revoked();
        value[field] = v;
        assert!(signed(&value).is_err());
    }
    for (field, v) in [
        ("org", json!("other")),
        ("by", json!("")),
        ("appId", json!("other")),
        ("installationId", json!("unknown")),
        ("other", json!(1)),
        ("generation", json!(0)),
        ("generation", json!(null)),
    ] {
        let mut value = revoked();
        value["data"][field] = v;
        assert!(signed(&value).is_err());
    }
    let s = snapshot();
    let mut old = revoked();
    old["data"]["generation"] = json!(1);
    assert!(matches!(
        signed(&old).unwrap().change(&s, NOW),
        Ok(Change::Superseded)
    ));
    old["data"].as_object_mut().unwrap().remove("generation");
    assert!(matches!(
        signed(&old).unwrap().change(&s, NOW),
        Ok(Change::InstallationRemoved { generation: None })
    ));
    let mut next = s.to_json();
    next["installation"]["accountsGeneration"] = json!(3);
    let next = Snapshot::decode(&serde_json::to_vec(&next).unwrap()).unwrap();
    assert!(signed(&revoked()).unwrap().change(&next, NOW).is_err());
}

#[test]
fn all_eight_withdrawal_signals_have_explicit_semantics() {
    let s = snapshot();
    let key = envelope(
        "signing_key.retired",
        "signing_key",
        "issuer_key",
        json!({"kid":"issuer_key"}),
    );
    assert!(
        matches!(signed(&key).unwrap().change(&s,NOW),Ok(Change::SigningKeyRetired{key_id}) if key_id=="issuer_key")
    );
    let org = envelope(
        "organization.deleted",
        "organization",
        ORG,
        json!({"org":ORG,"by":"operator"}),
    );
    assert!(matches!(
        signed(&org).unwrap().change(&s, NOW),
        Ok(Change::OrganizationDeleted)
    ));
    let agent = envelope(
        "agent.revoked",
        "agent",
        "agt_example1",
        json!({"org":ORG,"by":"operator","agentId":"agt_example1"}),
    );
    assert!(
        matches!(signed(&agent).unwrap().change(&s,NOW),Ok(Change::AgentRevoked{agent_id}) if agent_id=="agt_example1")
    );
    let installation = signed(&revoked()).unwrap();
    assert!(matches!(
        installation.change(&s, NOW),
        Ok(Change::InstallationRemoved {
            generation: Some(2)
        })
    ));
    for (name, reason, extra) in [
        ("person.erased", Reason::Erased, json!({})),
        (
            "member.removed",
            Reason::Removed,
            json!({"memberId":"m","reason":"left","role":"admin"}),
        ),
        (
            "member.role_changed",
            Reason::RoleChanged,
            json!({"memberId":"m","role":"member","previousRole":"admin"}),
        ),
        (
            "member.teams_changed",
            Reason::TeamsChanged,
            json!({"role":"member","teams":[]}),
        ),
    ] {
        let mut data = json!({"org":ORG,"by":"operator","userId":USER,"membershipVersion":3});
        data.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let value = envelope(name, "person", USER, data.clone());
        assert!(
            matches!(signed(&value).unwrap().change(&s,NOW),Ok(Change::Person{
            user_id,version:Some(3),reason:r}) if user_id==USER && *r==reason)
        );
        assert!(signed(&envelope(name, "person", "other", data.clone())).is_err());
        data["membershipVersion"] = json!(0);
        assert!(signed(&envelope(name, "person", USER, data)).is_err());
    }
}

#[test]
fn a_signed_removal_for_a_distinct_product_is_acknowledged_without_local_effect() {
    let input = envelope(
        "installation.removed",
        "installation",
        "ins_different",
        json!({"org":ORG,"by":"usr_operator","appId":"demo-legacy","installationId":"ins_different","generation":4}),
    );
    let receipt = signed(&input).expect("a different product removal");
    assert!(matches!(
        receipt.change(&snapshot(), NOW),
        Ok(Change::OtherApplication)
    ));
    for (key, value) in [
        ("appId", json!("demo")),
        ("appId", json!("-")),
        ("org", json!("org_example2")),
        ("by", json!("")),
        ("generation", json!(false)),
        ("installationId", json!("ins_example")),
    ] {
        let mut invalid = input.clone();
        invalid["data"][key] = value;
        assert!(signed(&invalid).is_err());
    }
}
