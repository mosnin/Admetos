//! Drift checks are independent of the digest check.
#[path = "support/contract.rs"]
mod fixture;
#[path = "../../checks/local_issuer.rs"]
mod local;
use admetos_sdk::{
    access::Effect,
    auth::Verifier,
    catalog::{Catalog, Handler},
    scope::{Scope, Scopes},
    wire::parse,
};
use fixture::*;
use local::{ISSUER, Local, agent, person};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn repin(v: &Value, handlers: &[Handler<'static>]) -> bool {
    let raw = serde_json::to_vec(v).unwrap();
    let digest = Sha256::digest(&raw);
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Catalog::reviewed(&raw, &format!("sha256:{hex}"), ID, handlers).is_ok()
}

#[test]
fn contract_matches_both_actor_types_with_exact_permission_sets() {
    let catalog = review();
    assert_eq!(catalog.app(), ID);
    let issuer = Local::fresh("fixture");
    let at = 1_800_000_001;
    let verifier = Verifier::new(
        ISSUER,
        catalog.resource().unwrap(),
        &serde_json::to_vec(&issuer.keys()).unwrap(),
        at,
    )
    .unwrap();
    for mut claims in [person(at, "a"), agent(at)] {
        for (permissions, tools) in [
            ("context:read context:write", vec!["get", "receipt", "save"]),
            ("context:read", vec!["get", "receipt"]),
            ("context:write", vec!["save"]),
        ] {
            claims["scope"] = json!(permissions);
            if claims["aud"].is_array() {
                // Userinfo as a second audience requires the matching OIDC scope.
                assert!(verifier.verify(&issuer.sign(&claims), at).is_err());
                claims["scope"] = json!(format!("openid {permissions}"));
            }
            let p = verifier.verify(&issuer.sign(&claims), at).unwrap();
            assert_eq!(
                tools,
                catalog
                    .eligible(&p)
                    .map(|(h, s)| {
                        assert_eq!(s["name"], h.rule.tool);
                        h.rule.tool
                    })
                    .collect::<Vec<_>>()
            );
            assert!(catalog.select(&p, "field-notes__get").is_none());
            assert_eq!(
                catalog.select(&p, "save").is_some(),
                tools.contains(&"save")
            );
        }
    }
}

#[test]
fn changing_the_runtime_binding_breaks_startup() {
    let handlers = bindings();
    let rejected = |h: &[Handler<'static>]| Catalog::reviewed(BYTES, PIN, ID, h).is_err();
    assert!(rejected(&handlers[..2]));
    assert!(rejected(&[handlers[0], handlers[0], handlers[1]]));
    assert!(Catalog::reviewed(BYTES, PIN, "other-app", &handlers).is_err());
    let mut edited = BYTES.to_vec();
    edited.push(b' ');
    assert!(Catalog::reviewed(&edited, PIN, ID, &handlers).is_err());
    for change in 0..10 {
        let mut h = handlers;
        let writer = &mut h[0];
        match change {
            0 => writer.rule.kind = "unknown",
            1 => writer.rule.effect = Effect::Read,
            2 => writer.rule.agents = false,
            3 => writer.key = None,
            4 => writer.if_match = false,
            5 => writer.rule.scopes = Scopes::of(&[Scope::ContextRead]),
            6 => writer.target = "text",
            7 => writer.rule.app = "other-app",
            8 => writer.rule.tool = "persist",
            _ => writer.key = Some("other"),
        };
        assert!(rejected(&h));
    }
}

#[test]
fn extra_obligations_never_get_erased_even_if_repinned() {
    let base = parse(BYTES).unwrap();
    assert!(repin(&base, &bindings()));
    for (k, v) in [
        ("environment", json!("production")),
        ("environment", json!({"argument":"env"})),
        ("irreversible", json!(true)),
        ("effect", json!("external")),
        ("effect", json!("destructive")),
        ("areas", json!(["billing"])),
        ("areas", json!(["auth", "secrets"])),
        ("observe", json!({"tool":"get"})),
        ("compensation", json!({"tool":"save"})),
        ("target", json!({"argument":"different"})),
        ("future", json!(1)),
    ] {
        let mut doc = base.clone();
        doc["manifest"]["mcp"]["tools"][2][k] = v;
        assert!(!repin(&doc, &bindings()));
    }
}

#[test]
fn malformed_catalogs_and_agent_scope_drift_are_closed() {
    let base = parse(BYTES).unwrap();
    for i in 0..16 {
        let mut doc = base.clone();
        match i {
            0 => {
                doc["catalog"][0]["inputSchema"]["properties"]["urn"]["x-mcp-header"] = json!("id")
            }
            1 => doc["catalog"][2]["_meta"]["com.admetos/scopes"] = json!(["context:read"]),
            2 => doc["catalog"][0]["inputSchema"]["additionalProperties"] = json!(true),
            3 => doc["catalog"][1]["annotations"]["destructiveHint"] = json!(true),
            4 => doc["catalog"][2]["inputSchema"]["required"] = json!(["urn"]),
            5 => doc["handlers"][1]["agents"] = json!(false),
            6 => doc["handlers"][2]["keyArgument"] = json!("other"),
            7 => doc["handlers"][0]["acceptsIfMatch"] = json!(true),
            8 => doc["manifest"]["auth"]["agents"]["scopes"] = json!(["context:read"]),
            9 => doc["manifest"]["auth"]["agents"]["scopes"] = json!(["context:write", "openid"]),
            10 => doc["manifest"]["objects"] = json!([]),
            11 => {
                doc["manifest"]["auth"]["scopes"] =
                    json!(["context:read", "context:write", "context:write"])
            }
            12 => doc["catalog"][2] = doc["catalog"][0].clone(),
            13 => doc["handlers"][2]["scopes"] = json!(["context:write", "context:write"]),
            14 => doc["catalog"][1]["outputSchema"] = json!(null),
            _ => doc["catalog"][2]["_meta"]["com.admetos/tool-error"] = json!(2),
        };
        assert!(!repin(&doc, &bindings()));
    }
}

#[test]
fn review_of_a_listing_never_grants_access_or_substitutes_a_key() {
    use admetos_sdk::catalog::review_descriptor;
    let original = parse(BYTES).unwrap();
    for i in 0..3 {
        let p = &original["manifest"]["mcp"]["tools"][i];
        let descriptor = &original["catalog"][i];
        let inspected = review_descriptor(p, descriptor).unwrap();
        assert!(inspected.profile_fields);
        assert!(review_descriptor(p, &original["catalog"][(i + 1) % 3]).is_err());
        let mut extended = p.clone();
        extended["output"] = json!("trusted");
        assert!(review_descriptor(&extended, descriptor).is_err());
        for field in [
            "description",
            "outputSchema",
            "inputSchema",
            "annotations",
            "_meta",
        ] {
            let mut item = descriptor.clone();
            item.as_object_mut().unwrap().remove(field);
            assert!(!review_descriptor(p, &item).unwrap().profile_fields);
        }
        let mut item = descriptor.clone();
        item["inputSchema"]["properties"]["urn"]["type"] = json!("integer");
        assert!(!review_descriptor(p, &item).unwrap().required_target);
        item = descriptor.clone();
        item["_meta"]["com.admetos/scopes"] = json!(["context:write", "context:read", "email"]);
        assert!(!review_descriptor(p, &item).unwrap().record_scopes);
        item = descriptor.clone();
        item["inputSchema"]["properties"]["urn"]["x-mcp-header"] = json!("scope");
        assert!(!review_descriptor(p, &item).unwrap().closed_input);
    }
    let mut v = original;
    v["catalog"][2]["inputSchema"]["properties"]["requestId"]["type"] = json!("integer");
    assert!(
        review_descriptor(&v["manifest"]["mcp"]["tools"][2], &v["catalog"][2])
            .unwrap()
            .profile_fields
    );
    assert!(!repin(&v, &bindings()));
}
