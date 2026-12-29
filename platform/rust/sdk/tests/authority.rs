//! The shared backend profile is deliberately closed across package lines.
//! Generate the two fixtures with checks/scopes.py from installed kits.
#[path = "../../checks/local_issuer.rs"]
mod local;

use admetos_sdk::{
    auth::{Resource, Verifier},
    scope::{Scope, Scopes},
};
use local::{APP, ISSUER, Local, agent, person};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registry<'a> {
    version: &'a str,
    names: Vec<&'a str>,
    personal: Vec<&'a str>,
    mcp: Vec<&'a str>,
    events: Vec<&'a str>,
    agents: Vec<&'a str>,
    accounts: Vec<&'a str>,
}

fn registries() -> [Registry<'static>; 2] {
    [
        serde_json::from_str(include_str!("fixtures/scopes-0.10.0.json")).unwrap(),
        serde_json::from_str(include_str!("fixtures/scopes-0.10.0-rc.1.json")).unwrap(),
    ]
}

#[test]
fn portable_registry_matches_the_installed_package_intersection() {
    let [primary, launch] = registries();
    assert_eq!(primary.version, "0.10.0");
    assert_eq!(launch.version, "0.10.0-rc.1");
    let shared: Vec<_> = launch
        .names
        .iter()
        .copied()
        .filter(|n| primary.names.contains(n))
        .collect();
    assert_eq!(shared, primary.names);
    assert_eq!(
        shared,
        Scope::ALL.iter().map(|s| s.name()).collect::<Vec<_>>()
    );
    let extra: Vec<_> = launch
        .names
        .iter()
        .copied()
        .filter(|n| !shared.contains(n))
        .collect();
    assert_eq!(extra, ["poggle:read", "poggle:checkpoint"]);
    for x in [primary, launch] {
        assert_eq!(x.accounts, ["org:read"]);
        assert_eq!(x.agents, ["org:read"]);
        assert_eq!(
            x.events,
            [
                "events:publish",
                "events:subscribe",
                "events:read",
                "realtime:subscribe",
                "org:admin"
            ]
        );
        assert_eq!(
            x.personal,
            Scope::ALL
                .iter()
                .filter(|s| s.personal())
                .map(|s| s.name())
                .collect::<Vec<_>>()
        );
        for name in x.names {
            assert_ne!(x.mcp.contains(&name), x.personal.contains(&name));
            if shared.contains(&name) {
                let item = name.parse::<Scope>().unwrap();
                assert_eq!(item.personal(), x.personal.contains(&name));
                assert_eq!(name, item.name());
            } else {
                assert!(name.parse::<Scope>().is_err());
                assert!(serde_json::from_value::<Scope>(json!(name)).is_err());
            }
        }
    }
}

#[test]
fn a_launch_only_permission_is_never_dropped_from_a_signed_request() {
    const NOW: u64 = 1_800_000_000;
    let [primary, launch] = registries();
    let authority = Local::fresh("profile");
    let keys = serde_json::to_vec(&authority.keys()).unwrap();
    let scopes = Scopes::of(&[Scope::ContextRead, Scope::ContextWrite]);
    let owner = Resource::new(APP, scopes)
        .unwrap()
        .with_agents(scopes)
        .unwrap();
    let verifier = Verifier::new(ISSUER, owner, &keys, NOW).unwrap();
    let mut controls = 0;
    for subject in [person(NOW, "session-a"), agent(NOW)] {
        let valid = verifier.verify(&authority.sign(&subject), NOW).unwrap();
        assert_eq!(valid.scopes(), scopes);
        for name in launch.names.iter().filter(|n| !primary.names.contains(n)) {
            let mut changed = subject.clone();
            let initial = subject["scope"].as_str().unwrap();
            for mixed in [format!("{name} {initial}"), format!("{initial} {name}")] {
                changed["scope"] = json!(mixed);
                assert!(verifier.verify(&authority.sign(&changed), NOW).is_err());
                controls += 1;
            }
        }
    }
    assert_eq!(controls, 8);
}
