//! Positive and negative identity controls. The only issuer is ephemeral.
#[path = "../../checks/local_issuer.rs"]
mod local;
use admetos_sdk::{
    auth::{AGENT_LIFETIME, KEY_AGE, Kind, PERSON_LIFETIME, Resource, Role, Verifier},
    scope::{Scope, Scopes},
};
use local::{AGENT, APP, CLIENT, GOVERN, ISSUER, Local, ORG, TEAM, USER, agent, person};
use serde_json::{Value, json};
const NOW: u64 = 1_800_000_000;

fn offer(agents: bool) -> Resource {
    let scopes = Scopes::of(&[Scope::ContextRead, Scope::ContextWrite]);
    let r = Resource::new(APP, scopes).unwrap();
    if agents {
        r.with_agents(scopes).unwrap()
    } else {
        r
    }
}

fn raw(v: &Value) -> Vec<u8> {
    serde_json::to_vec(v).unwrap()
}

fn verifier(local: &Local) -> Verifier {
    Verifier::new(ISSUER, offer(true), &raw(&local.keys()), NOW).unwrap()
}

#[test]
fn scope_coverage_is_closed_and_explicit() {
    assert_eq!(Scope::ALL.len(), 28);
    let all = Scopes::of(Scope::ALL);
    assert_eq!(all.iter().count(), Scope::ALL.len());
    for item in Scope::ALL {
        assert_eq!(*item, item.name().parse().unwrap());
        assert_eq!(
            serde_json::to_string(item).unwrap(),
            format!("\"{}\"", item.name())
        );
        let one = Scopes::of(&[*item]);
        assert!(all.covers(one));
        assert_eq!(
            Resource::new(APP, all).unwrap().with_agents(one).is_ok(),
            !item.personal()
        );
    }
    for bad in [
        "",
        " context:read",
        "context:read ",
        "context:read  context:write",
        "context:read context:read",
        "CONTEXT:READ",
        "unknown",
        "context:read\tcontext:write",
    ] {
        assert!(bad.parse::<Scopes>().is_err());
    }
    assert!(!all.covers(Scopes::default()));
    assert!(Resource::new(APP, Scopes::default()).is_err());
    assert!(Resource::new("bad/app", all).is_err());
    assert!(
        offer(false)
            .with_agents(Scopes::of(&[Scope::WalletGovern]))
            .is_err()
    );
}

#[test]
fn both_identity_kinds_are_scoped_and_redacted() {
    let local = Local::fresh("local-1");
    let trusted = verifier(&local);
    let compact = local.sign(&person(NOW, "session-1"));
    let p = trusted.verify(&compact, NOW).unwrap();
    assert_eq!(p.issuer(), ISSUER);
    assert_eq!(p.kind(), Kind::Person(Role::Member));
    assert_eq!(p.id(), USER);
    assert_eq!(p.app(), APP);
    assert_eq!(p.client_id(), CLIENT);
    assert_eq!(p.client_app(), Some(APP));
    assert_eq!(p.workspace(), ORG);
    assert_eq!(p.teams(), [TEAM]);
    assert_eq!(p.membership_version(), Some(3));
    assert_eq!(p.session_id(), Some("session-1"));
    assert!(p.token_id().starts_with("person-"));
    assert_eq!(p.expires_at() - p.issued_at(), PERSON_LIFETIME);
    assert_eq!(p.key_id(), "local-1");
    assert_eq!(format!("{p:?}"), "Principal(..)");
    assert_eq!(format!("{:?}", p.binding()), "Binding(..)");
    assert!(!p.scopes().contains(Scope::OpenId));
    assert!(p.scopes().contains(Scope::ContextRead));
    assert_eq!(
        p.binding(),
        trusted.verify(&compact, NOW + 1).unwrap().binding()
    );
    let machine = local.sign(&agent(NOW));
    let a = trusted.verify(&machine, NOW).unwrap();
    assert_eq!(a.kind(), Kind::Agent);
    assert_eq!(a.id(), AGENT);
    assert_eq!(a.client_id(), GOVERN);
    assert_eq!(a.client_app(), Some("govern"));
    assert!(a.teams().is_empty());
    assert_eq!(a.membership_version(), None);
    assert_eq!(a.expires_at() - a.issued_at(), AGENT_LIFETIME);
    assert_ne!(a.binding(), p.binding());
    let held = Verifier::new(ISSUER, offer(false), &raw(&local.keys()), NOW).unwrap();
    assert!(held.verify(&machine, NOW).is_err());
    assert!(!held.current(&p, NOW));
}

#[test]
fn both_kinds_need_valid_issuance_expiry_and_fresh_keys() {
    let local = Local::fresh("test");
    let mut v = verifier(&local);
    let token = local.sign(&agent(NOW));
    let id = v.verify(&token, NOW).unwrap();
    assert!(v.current(&id, NOW + KEY_AGE - 1));
    for past in [NOW - 1, NOW + KEY_AGE, NOW + AGENT_LIFETIME, u64::MAX] {
        assert!(v.verify(&token, past).is_err());
        assert!(!v.current(&id, past));
    }
    v.refresh(&raw(&local.keys()), NOW + AGENT_LIFETIME - 1)
        .unwrap();
    assert!(v.current(&id, NOW + AGENT_LIFETIME - 1));
    assert!(!v.current(&id, NOW + AGENT_LIFETIME));
    assert!(v.verify(&token, NOW + AGENT_LIFETIME).is_err());
    let mut v = verifier(&local);
    let p = local.sign(&person(NOW, "session"));
    assert!(
        v.verify(&local.sign(&person(NOW + 31, "future")), NOW)
            .is_err()
    );
    assert!(
        v.verify(&local.sign(&person(NOW + 30, "future")), NOW)
            .is_ok()
    );
    let actor = v.verify(&p, NOW).unwrap();
    v.refresh(&raw(&local.keys()), NOW + PERSON_LIFETIME - 1)
        .unwrap();
    assert!(v.current(&actor, NOW + PERSON_LIFETIME - 1));
    assert!(v.verify(&p, NOW + PERSON_LIFETIME).is_err());
}

#[test]
fn rotation_and_durable_retirements_close_previous_actors() {
    let a = Local::fresh("a");
    let b = Local::fresh("b");
    let mut both = a.keys();
    both["keys"]
        .as_array_mut()
        .unwrap()
        .push(b.keys()["keys"][0].clone());
    let mut v = verifier(&a);
    let first = a.sign(&person(NOW, "one"));
    let second = b.sign(&person(NOW, "two"));
    let actor = v.verify(&first, NOW).unwrap();
    assert!(v.verify(&second, NOW).is_err());
    v.refresh(&raw(&both), NOW + 1).unwrap();
    let new = v.verify(&second, NOW + 1).unwrap();
    assert!(v.current(&actor, NOW + 1));
    v.refresh(&raw(&b.keys()), NOW + 2).unwrap();
    assert!(!v.current(&actor, NOW + 2));
    assert!(v.current(&new, NOW + 2));
    v.refresh(&raw(&both), NOW + 3).unwrap();
    assert!(v.verify(&first, NOW + 3).is_err());
    v.retire("b").unwrap();
    assert!(v.verify(&second, NOW + 3).is_err());
    assert!(!v.current(&new, NOW + 3));
    assert!(v.refresh(&raw(&both), NOW + 4).is_err());
    let mut restored = Verifier::new(ISSUER, offer(true), &raw(&both), NOW + 5).unwrap();
    for key in ["a", "b", "a"] {
        restored.retire(key).unwrap();
    }
    assert!(restored.verify(&first, NOW + 5).is_err());
    assert!(restored.verify(&second, NOW + 5).is_err());
}

#[test]
fn ambiguous_or_stale_key_views_hold_admission() {
    let a = Local::fresh("trusted");
    let b = Local::fresh("trusted");
    let compact = a.sign(&person(NOW, "first"));
    let mut v = verifier(&a);
    let actor = v.verify(&compact, NOW).unwrap();
    assert!(v.verify(&b.sign(&person(NOW, "first")), NOW).is_err());
    assert!(v.refresh(&raw(&b.keys()), NOW + 1).is_err());
    assert!(!v.current(&actor, NOW + 1));
    assert!(v.verify(&compact, NOW + 1).is_err());
    v.refresh(&raw(&a.keys()), NOW + 2).unwrap();
    assert!(v.current(&actor, NOW + 2));
    assert!(v.refresh(&raw(&a.keys()), NOW + 1).is_err());
    assert!(!v.current(&actor, NOW + 2));
    v.refresh(&raw(&a.keys()), NOW + 3).unwrap();
    assert!(v.refresh(br#"{"keys":[]}"#, NOW + 4).is_err());
    assert!(!v.current(&actor, NOW + 4));
    v.refresh(&raw(&a.keys()), NOW + 5).unwrap();
    for i in 0..4096 {
        v.retire(&format!("local_{i}")).unwrap();
    }
    assert!(v.retire("over-budget").is_err());
    assert!(!v.current(&actor, NOW + 6));
    assert!(v.refresh(&raw(&a.keys()), NOW + 7).is_err());
}

#[test]
fn a_public_key_set_is_small_exact_and_single_purpose() {
    let key = Local::fresh("trusted").keys()["keys"][0].clone();
    let accepts = |v| Verifier::new(ISSUER, offer(true), &raw(&v), NOW).is_ok();
    for (field, value) in [
        ("crv", json!("unknown")),
        ("alg", json!("unknown")),
        ("ext", json!("true")),
        ("kty", json!("unknown")),
        ("kid", json!("")),
        ("x", json!("")),
        ("y", json!("bad")),
        ("use", json!("enc")),
        ("key_ops", json!(["sign"])),
        ("d", json!("private")),
        ("x5u", json!("unused")),
    ] {
        let mut changed = key.clone();
        changed[field] = value;
        assert!(!accepts(json!({"keys":[changed]})));
    }
    let mut clone = key.clone();
    clone["kid"] = json!("other");
    assert!(!accepts(json!({"keys":[key,clone]})));
    assert!(!accepts(json!({"keys":[key,key]})));
    assert!(!accepts(json!({"keys":[key],"extra":true})));
    assert!(!accepts(json!({"keys":[]})));
    for issuer in [
        "http://example.invalid",
        "https://accounts.example.invalid/",
        "https://issuer.invalid?other",
        "https://bad.example.invalid#test",
        "https://other@example.invalid",
        "example.invalid",
        "https://BAD.invalid",
    ] {
        assert!(Verifier::new(issuer, offer(true), &raw(&json!({"keys":[key]})), NOW).is_err());
    }
}

#[test]
fn malformed_token_profiles_never_change_actor_type() {
    let local = Local::fresh("test");
    let v = verifier(&local);
    let user = person(NOW, "session");
    let bot = agent(NOW);
    for input in [&user, &bot] {
        for (field, bad) in [
            ("sub", json!("")),
            ("aud", json!("urn:admetos:app:external")),
            ("exp", json!(NOW)),
            ("iat", json!(NOW + 31)),
            ("nbf", json!(NOW + 1)),
            ("client_id", json!("")),
            ("azp", json!("other")),
            ("jti", json!("short")),
            ("scope", json!("context:read context:read")),
            ("scope", json!("unknown")),
            ("scope", json!("profile")),
            ("act", json!({"sub":"other"})),
            ("extension", json!(true)),
        ] {
            let mut trial = input.clone();
            trial[field] = bad;
            assert!(v.verify(&local.sign(&trial), NOW).is_err(), "field {field}");
        }
        for remove in [
            "aud",
            "sub",
            "iat",
            "exp",
            "client_id",
            "jti",
            "org",
            "scope",
        ] {
            let mut trial = input.clone();
            trial.as_object_mut().unwrap().remove(remove);
            assert!(
                v.verify(&local.sign(&trial), NOW).is_err(),
                "field {remove}"
            );
        }
    }
    for (field, bad) in [
        ("role", json!("agent")),
        ("role", json!("app")),
        ("role", json!("external")),
        ("teams", json!([TEAM, TEAM])),
        ("teams", json!(["malformed"])),
        ("teams", json!(null)),
        ("membershipVersion", json!(0)),
        ("membershipVersion", json!(null)),
        ("id", json!("")),
        ("installation", json!({"id":"row","generation":1})),
    ] {
        let mut trial = user.clone();
        trial["org"][field] = bad;
        assert!(v.verify(&local.sign(&trial), NOW).is_err());
    }
    for (field, bad) in [
        ("role", json!("admin")),
        ("teams", json!([])),
        ("membershipVersion", json!(1)),
    ] {
        let mut trial = bot.clone();
        trial["org"][field] = bad;
        assert!(v.verify(&local.sign(&trial), NOW).is_err());
    }
    for (field, bad) in [
        ("sub", json!(USER)),
        ("agent", json!({"id":"agt_different","name":"wrong"})),
        ("sid", json!("session")),
        ("app", json!(APP)),
        ("exp", json!(NOW + 301)),
        ("scope", json!("openid context:read")),
        ("scope", json!("context:read context:write org:read")),
        ("aud", user["aud"].clone()),
    ] {
        let mut trial = bot.clone();
        trial[field] = bad;
        assert!(v.verify(&local.sign(&trial), NOW).is_err());
    }
    for (field, bad) in [
        ("sub", json!("app:example")),
        ("agent", bot["agent"].clone()),
        ("aud", json!([user["aud"][0], user["aud"][0]])),
        ("exp", json!(NOW + 901)),
        (
            "aud",
            json!([
                user["aud"][0],
                "https://other.example.invalid/oauth2/userinfo"
            ]),
        ),
        ("scope", json!("context:read")),
    ] {
        let mut trial = user.clone();
        trial[field] = bad;
        assert!(v.verify(&local.sign(&trial), NOW).is_err());
    }
}

#[test]
fn encodings_headers_and_untrusted_sources_are_closed() {
    let local = Local::fresh("test");
    let v = verifier(&local);
    let user = person(NOW, "session");
    let header = local.header();
    for (field, bad) in [
        ("alg", json!("unsupported")),
        ("typ", json!("JWT")),
        ("kid", json!("missing")),
        ("extra", json!("unsupported")),
        ("crit", json!([])),
        ("jwk", local.keys()["keys"][0].clone()),
    ] {
        let mut h = header.clone();
        h[field] = bad;
        assert!(
            v.verify(&local.sign_test_bytes(&raw(&h), &raw(&user)), NOW)
                .is_err()
        );
    }
    let mut other = user.clone();
    other["iss"] = json!("https://other.example.invalid");
    assert!(
        v.verify(&local.sign_test_bytes(&raw(&header), &raw(&other)), NOW)
            .is_err()
    );
    let duplicate = format!(r#"{{"scope":"context:read",{}"#, &user.to_string()[1..]);
    assert!(
        v.verify(
            &local.sign_test_bytes(&raw(&header), duplicate.as_bytes()),
            NOW
        )
        .is_err()
    );
    let token = local.sign(&user);
    for malformed in [
        "",
        "not a credential",
        "...",
        "私",
        "a.b.c",
        &"x".repeat(16385),
        &format!("{}.", token.as_str()),
        &format!("{}=", token.as_str()),
    ] {
        let reason = v.verify(malformed, NOW).unwrap_err();
        assert_eq!(reason.to_string(), "Admetos access refused");
        assert_eq!(format!("{reason:?}"), "Refused");
    }
}

#[test]
fn checkpoint_retains_age_stop_and_exact_issuer() {
    let local = Local::fresh("main");
    let first = local.sign(&person(NOW, "first"));
    let mut v = verifier(&local);
    let checkpoint = v.checkpoint().unwrap();
    let restored = Verifier::restore(ISSUER, offer(true), &checkpoint).unwrap();
    assert_eq!(restored.checkpoint().unwrap(), checkpoint);
    assert!(restored.verify(&first, NOW + KEY_AGE - 1).is_ok());
    assert!(restored.verify(&first, NOW + KEY_AGE).is_err());
    assert!(Verifier::restore("https://other.example", offer(true), &checkpoint).is_err());
    assert!(Verifier::restore(ISSUER, offer(true), &[&checkpoint[..], b" "].concat()).is_err());
    for (name, value) in [
        ("extra", json!(true)),
        ("keys", json!([{"kid":"test"}])),
        ("issuerStateVersion", json!(2)),
        ("observedAt", json!(-1)),
        ("enabled", Value::Null),
        ("withdrawnIds", json!(["abc"])),
        ("withdrawnKeys", json!(["A".repeat(43)])),
        ("withdrawnIds", json!(["A".repeat(43), "A".repeat(43)])),
    ] {
        let mut view: Value = serde_json::from_slice(&checkpoint).unwrap();
        view[name] = value;
        let data = admetos_sdk::wire::canonical(&view).unwrap();
        assert!(
            Verifier::restore(ISSUER, offer(true), data.as_bytes()).is_err(),
            "{name}"
        );
    }
    assert!(v.refresh(br#"{}"#, NOW + 10).is_err());
    let mut v = Verifier::restore(ISSUER, offer(true), &v.checkpoint().unwrap()).unwrap();
    assert!(v.verify(&first, NOW + 10).is_err());
    assert!(v.refresh(&raw(&local.keys()), NOW + 9).is_err());
    assert!(v.refresh(&raw(&local.keys()), NOW + 10).is_err());
    assert!(v.verify(&first, NOW + 10).is_err());
    v.refresh(&raw(&local.keys()), NOW + 11).unwrap();
    assert!(v.verify(&first, NOW + 11).is_ok());
}
#[test]
fn explicit_and_observed_retirements_survive_relabeling_and_key_rotation() {
    let a = Local::fresh("a");
    let b = Local::fresh("b");
    let first = a.sign(&person(NOW, "1"));
    let second = b.sign(&person(NOW, "2"));
    let mut relabeled = a.keys();
    relabeled["keys"][0]["kid"] = json!("renamed");
    for explicit in [false, true] {
        let mut v = verifier(&a);
        if explicit {
            v.retire("a").unwrap();
        } else {
            v.refresh(&raw(&b.keys()), NOW + 1).unwrap();
        }
        let mut v = Verifier::restore(ISSUER, offer(true), &v.checkpoint().unwrap()).unwrap();
        assert!(v.verify(&first, NOW + 1).is_err());
        assert!(v.refresh(&raw(&relabeled), NOW + 2).is_err());
        assert!(v.refresh(&raw(&a.keys()), NOW + 3).is_err());
        // An empty result after filtering holds the verifier. Only a fresh
        // previously unseen key can be introduced after the last key was removed.
        let fresh = Local::fresh("fresh");
        v.refresh(&raw(&fresh.keys()), NOW + 4).unwrap();
        let restored = Verifier::restore(ISSUER, offer(true), &v.checkpoint().unwrap()).unwrap();
        assert!(restored.verify(&first, NOW + 4).is_err());
        assert!(restored.verify(&second, NOW + 4).is_err());
        assert!(
            restored
                .verify(&fresh.sign(&person(NOW + 4, "3")), NOW + 4)
                .is_ok()
        );
    }
}
#[test]
fn exhaustion_and_future_retirements_remain_closed_after_restart() {
    let local = Local::fresh("active");
    let future = Local::fresh("later");
    let mut v = verifier(&local);
    v.retire("later").unwrap();
    let mut next = local.keys();
    next["keys"]
        .as_array_mut()
        .unwrap()
        .push(future.keys()["keys"][0].clone());
    v.refresh(&raw(&next), NOW + 1).unwrap();
    assert!(
        v.verify(&future.sign(&person(NOW, "first")), NOW + 1)
            .is_err()
    );
    for i in 1..4096 {
        v.retire(&format!("{i:0256}")).unwrap();
    }
    let mut v = Verifier::restore(ISSUER, offer(true), &v.checkpoint().unwrap()).unwrap();
    let token = local.sign(&person(NOW, "t"));
    assert!(v.verify(&token, NOW + 1).is_ok());
    assert!(v.retire("capacity").is_err());
    let mut v = Verifier::restore(ISSUER, offer(true), &v.checkpoint().unwrap()).unwrap();
    assert!(v.verify(&token, NOW + 1).is_err());
    assert!(v.refresh(&raw(&local.keys()), NOW + 2).is_err());
}

mod backchannel {
    use super::*;
    use admetos_sdk::auth::{LOGOUT_EVENT, LOGOUT_LIFETIME};
    use zeroize::Zeroizing;

    const TYPE: &str = "application/x-www-form-urlencoded; charset=UTF-8";
    fn claims() -> Value {
        json!({"iss":ISSUER,"aud":CLIENT,"iat":NOW,"exp":NOW+LOGOUT_LIFETIME,
          "sid":"session-1","sub":USER,"jti":"end-session","events":{(LOGOUT_EVENT):{}}})
    }
    fn token(k: &Local, v: &Value) -> Zeroizing<String> {
        let mut h = k.header();
        h["typ"] = json!("logout+jwt");
        k.sign_test_bytes(&raw(&h), &raw(v))
    }
    #[test]
    fn scoped_session_withdrawal_and_key_retirement() {
        let k = Local::fresh("auth-1");
        let mut keys = verifier(&k);
        let form = Zeroizing::new(format!("logout_token={}", token(&k, &claims()).as_str()));
        let end = keys
            .verify_logout_form(CLIENT, TYPE, form.as_bytes(), NOW)
            .unwrap();
        assert_eq!(end.session_id(), "session-1");
        assert_eq!(end.subject(), USER);
        assert_eq!(end.client_id(), CLIENT);
        assert_eq!(end.token_id(), "end-session");
        assert_eq!(end.issuer(), ISSUER);
        assert_eq!(end.app(), APP);
        assert_eq!(end.key_id(), "auth-1");
        assert_eq!(format!("{end:?}"), "Logout([redacted])");
        let identity = |v| keys.verify(&k.sign(&v), NOW + 1).unwrap();
        assert!(end.ends(&identity(person(NOW, "session-1"))));
        assert!(end.ends(&identity(person(NOW + 1, "session-1"))));
        assert!(!end.ends(&identity(person(NOW, "session-2"))));
        assert!(!end.ends(&identity(agent(NOW))));
        assert!(keys.logout_current(&end, NOW + 119));
        assert!(!keys.logout_current(&end, NOW - 1));
        assert!(!keys.logout_current(&end, NOW + 120));
        assert!(!verifier(&k).logout_current(&end, NOW));
        keys.retire("auth-1").unwrap();
        assert!(!keys.logout_current(&end, NOW));
        assert!(
            keys.verify_logout_form(CLIENT, TYPE, form.as_bytes(), NOW)
                .is_err()
        );
    }

    #[test]
    fn exact_profile_type_audience_subject_and_expiry() {
        let k = Local::fresh("auth-2");
        let keys = verifier(&k);
        let valid = token(&k, &claims());
        assert!(keys.verify(&valid, NOW).is_err());
        assert!(keys.verify_logout("other", &valid, NOW).is_err());
        assert!(keys.verify_logout(CLIENT, &k.sign(&claims()), NOW).is_err());
        assert!(
            keys.verify_logout(CLIENT, &k.sign(&person(NOW, "session-1")), NOW)
                .is_err()
        );
        let mut short = claims();
        short["exp"] = json!(NOW + 1);
        let compact = token(&k, &short);
        let end = keys.verify_logout(CLIENT, &compact, NOW).unwrap();
        assert!(!keys.logout_current(&end, NOW + 1));
        assert!(keys.verify_logout(CLIENT, &compact, NOW + 1).is_err());
        for field in ["iss", "aud", "iat", "exp", "sid", "sub", "jti", "events"] {
            let mut partial = claims();
            partial.as_object_mut().unwrap().remove(field);
            assert!(
                keys.verify_logout(CLIENT, &token(&k, &partial), NOW)
                    .is_err()
            );
        }
        for (field, bad) in [
            ("iss", json!("https://other.example.invalid")),
            ("aud", json!([CLIENT])),
            ("aud", json!("urn:admetos:app:field-notes")),
            ("iat", json!(NOW + 1)),
            ("iat", json!(NOW as f64 + 0.5)),
            ("exp", json!(NOW + 121)),
            ("exp", json!(NOW)),
            ("jti", json!("")),
            ("nonce", Value::Null),
            ("sid", json!("a".repeat(201))),
            ("sub", json!("")),
            ("events", json!({})),
            ("events", json!({(LOGOUT_EVENT):{"other":true}})),
            ("events", json!({(LOGOUT_EVENT):{},"second":{}})),
            ("scope", json!("context:read")),
        ] {
            let mut altered = claims();
            altered[field] = bad;
            assert!(
                keys.verify_logout(CLIENT, &token(&k, &altered), NOW)
                    .is_err(),
                "{field}"
            );
        }
    }

    #[test]
    fn a_single_unmodified_form_field() {
        let k = Local::fresh("auth-3");
        let v = verifier(&k);
        let jwt = token(&k, &claims());
        let body = Zeroizing::new(format!("logout_token={}", jwt.as_str()));
        for t in [
            "application/x-www-form-urlencoded",
            TYPE,
            "Application/X-Www-Form-Urlencoded;CHARSET=\"utf-8\"",
        ] {
            assert!(
                v.verify_logout_form(CLIENT, t, body.as_bytes(), NOW)
                    .is_ok()
            );
        }
        for t in [
            "",
            "application/json",
            "application/x-www-form-urlencoded; charset=ascii",
            "application/x-www-form-urlencoded; charset=utf-8;",
            "application/x-www-form-urlencoded\r\n",
        ] {
            assert!(
                v.verify_logout_form(CLIENT, t, body.as_bytes(), NOW)
                    .is_err()
            );
        }
        for b in [
            "",
            jwt.as_str(),
            &format!("{}&{}", body.as_str(), body.as_str()),
            &format!("{}&other=", body.as_str()),
            &format!("logout%5ftoken={}", jwt.as_str()),
            &"x".repeat(24 * 1024 + 1),
        ] {
            assert!(
                v.verify_logout_form(CLIENT, TYPE, b.as_bytes(), NOW)
                    .is_err()
            );
        }
    }
}
