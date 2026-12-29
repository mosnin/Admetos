//! Private, single-use stdin adapter for the local cross-language checks.
//! Credentials never go into arguments, log lines, stored evidence or output.
use admetos_sdk::{
    auth::{Kind, Resource, Verifier},
    scope::{Scope, Scopes},
    wire::{self, MAX_BYTES},
};
use serde_json::Value;
use std::io::{self, Read};

fn scopes(value: &Value) -> Option<Scopes> {
    let scopes = value.as_array()?;
    let values = scopes
        .iter()
        .map(|s| s.as_str()?.parse::<Scope>().ok())
        .collect::<Option<Vec<_>>>()?;
    let unique = Scopes::of(&values);
    (unique.iter().count() == values.len()).then_some(unique)
}

fn compare(input: &Value) -> Option<&'static str> {
    let app = input["app"].as_str()?;
    let people = scopes(&input["offered"])?;
    let agents = scopes(&input["agents"])?;
    let mut resource = Resource::new(app, people).ok()?;
    if !agents.is_empty() {
        resource = resource.with_agents(agents).ok()?;
    }
    let now = input["now"].as_u64()?;
    let jwks = serde_json::to_vec(&input["jwks"]).ok()?;
    let mut verifier = Verifier::new(input["issuer"].as_str()?, resource, &jwks, now).ok()?;
    let token = input["token"].as_str()?;
    let principal = verifier.verify(token, now).ok()?;
    let actor = &input["actor"];
    let (kind, role, success) = match principal.kind() {
        Kind::Person(role) => ("person", role.name(), "person matched"),
        Kind::Agent => ("agent", "agent", "agent matched"),
    };
    if actor["id"] != principal.id()
        || actor["kind"] != kind
        || actor["role"] != role
        || actor["workspace"] != principal.workspace()
        || scopes(&actor["scopes"])? != principal.scopes()
        || actor.get("version")? != &serde_json::to_value(principal.membership_version()).ok()?
        || actor.get("teams")? != &serde_json::to_value(principal.teams()).ok()?
        || !verifier.current(&principal, now)
        || verifier.current(&principal, principal.expires_at())
    {
        return None;
    }
    verifier.retire(principal.key_id()).ok()?;
    if verifier.current(&principal, now) || verifier.verify(token, now).is_ok() {
        return None;
    }
    let _ = verifier.refresh(&jwks, now + 1);
    if verifier.verify(token, now + 1).is_ok() {
        return None;
    }
    Some(success)
}

fn event(input: &Value) -> Option<&'static str> {
    use admetos_sdk::{
        installation::Snapshot,
        webhooks::{Change, Delivery, Receiver, WINDOW},
    };
    let now = input["now"].as_u64()?;
    if now > wire::MAX_INTEGER / 1000 - 60 {
        return None;
    }
    let observed = now * 1000;
    let active = serde_json::json!({"snapshotVersion":1,"appId":"notes","orgId":input["org"],
        "observedAt":observed,"expiresAt":observed+60_000,"installation":{
            "accountsId":input["installation"],"accountsGeneration":input["generation"],
            "grant":{"installationId":"test-lifetime","revision":7},"status":"active",
            "validFrom":0,"scopes":["events:subscribe"]}});
    let snapshot = Snapshot::decode(&serde_json::to_vec(&active).ok()?).ok()?;
    let receiver = Receiver::new(
        &snapshot,
        input["expected"].as_str()?,
        input["secret"].as_str()?,
        WINDOW,
    )
    .ok()?;
    let body = input["raw"].as_str()?.as_bytes();
    let d = Delivery {
        content_type: &[input["type"].as_str()?],
        subscription: &[input["subscription"].as_str()?],
        signature: &[input["signature"].as_str()?],
        body,
    };
    let n = receiver.verify(&d, now).ok()?;
    if n.subscription() != input["expected"].as_str()?
        || n.workspace() != snapshot.workspace()
        || n.event_id() != input["eventId"].as_str()?
        || !matches!(
            n.change(&snapshot, now).ok()?,
            Change::InstallationRemoved {
                generation: Some(1)
            }
        )
    {
        return None;
    }
    if receiver.verify(&d, now + WINDOW + 1).is_ok() {
        return None;
    }
    let copy = receiver.verify(&d, now).ok()?;
    if copy.body_reference() != n.body_reference() || copy.event_id() != n.event_id() {
        return None;
    }
    Some("removal matched")
}

fn run() -> Option<String> {
    let mut raw = Vec::new();
    io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut raw)
        .ok()?;
    let input = wire::parse(&raw).ok()?;
    match std::env::args().nth(1)?.as_str() {
        "compare" => compare(&input).map(String::from),
        "event" => event(&input).map(String::from),
        _ => None,
    }
}

fn main() {
    match run() {
        Some(label) => println!("{label}"),
        None => std::process::exit(1),
    }
}
