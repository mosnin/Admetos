//! Offline differential check for one previously validated app declaration.
//! Use checks/manifests.mjs. No principal is authorized and no tool runs.
//! The test driver supplies ephemeral mock credentials and keys on stdin.
use admetos_sdk::{
    auth::{Kind, Resource, Verifier},
    catalog::{PolicyFit, policy_fit},
    geometry::{Address, Geometry},
    scope::Scopes,
    wire::{MAX_BYTES, arguments_hash, canonical, parse},
};
use serde_json::{Value, json};
use std::{
    io::{self, Read},
    process::ExitCode,
};
use zeroize::Zeroizing;

const ISSUER: &str = "https://accounts.example.invalid";
fn scopes(v: &Value) -> Option<Scopes> {
    let names = v
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect::<Option<Vec<_>>>()?;
    let set: Scopes = names.join(" ").parse().ok()?;
    (set.iter().count() == names.len()).then_some(set)
}

fn check(input: &Value) -> Option<String> {
    let m = &input["manifest"];
    let app = m["id"].as_str()?;
    let people = scopes(&m["auth"]["scopes"])?;
    let mut r = Resource::new(app, people).ok()?;
    let declared = m["auth"].get("agents");
    let agents = if let Some(v) = declared {
        let agents = scopes(&v["scopes"])?;
        r = r.with_agents(agents).ok()?;
        agents
    } else {
        Scopes::default()
    };
    let public = serde_json::to_vec(&input["keys"]).ok()?;
    let now = input["now"].as_u64()?;
    let mut verifier = Verifier::new(ISSUER, r, &public, now).ok()?;
    let actor = verifier.verify(input["person"].as_str()?, now).ok()?;
    if actor.scopes() != people
        || !matches!(actor.kind(), Kind::Person(_))
        || actor.workspace() != "org_test0001"
    {
        return None;
    }
    let bot = verifier.verify(input["agent"].as_str()?, now);
    match (&bot, declared) {
        (Ok(b), Some(_))
            if b.kind() == Kind::Agent
                && b.scopes() == agents
                && b.workspace() == actor.workspace() => {}
        (Err(_), None) => (),
        _ => return None,
    }
    for category in ["foreign", "logout", "delegated", "personalScope"] {
        if verifier.verify(input[category].as_str()?, now).is_ok() {
            return None;
        }
    }
    verifier.retire("conformance").ok()?;
    if verifier.current(&actor, now) || bot.is_ok_and(|b| verifier.current(&b, now)) {
        return None;
    }
    let tools = m
        .get("mcp")
        .and_then(|m| m["tools"].as_array())
        .map_or(&[][..], Vec::as_slice);
    let classes = tools
        .iter()
        .map(|item| match policy_fit(item) {
            PolicyFit::Read => "read",
            PolicyFit::Write => "write",
            PolicyFit::Destructive => "destructive",
            PolicyFit::External => "external",
            PolicyFit::NoTarget => "noTarget",
            PolicyFit::Extended => "extended",
            _ => "unsupported",
        })
        .collect::<Vec<_>>();
    let mut points = Vec::new();
    for kind in m["objects"].as_array()? {
        let tag = kind["kind"].as_str()?;
        for org in ["org_test0001", "org_second02"] {
            for id in ["sample-1", "sample-2"] {
                let subject = format!("urn:admetos:{app}:{tag}:{id}");
                let point = Address::new(org, &subject).ok()?;
                let mut cells = Vec::new();
                for depth in [0, 1, 12, 24] {
                    let layout = Geometry::new(13, depth, &[]).ok()?;
                    cells.push(layout.route(point).cell().to_string());
                }
                points.push(json!([point.home().get(), cells]));
            }
        }
    }
    canonical(
        &json!({"digest":arguments_hash(m).ok()?,"classes":classes,"points":points,
    "people":people.iter().count(),"agents":agents.iter().count(),"signedPeople":1,
    "signedAgents":usize::from(declared.is_some()),"refused":4+usize::from(declared.is_none()),
    "retired":1+usize::from(declared.is_some())}),
    )
    .ok()
}
fn main() -> ExitCode {
    let mut raw = Zeroizing::new(Vec::new());
    if io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut raw)
        .is_err()
    {
        return ExitCode::FAILURE;
    }
    let Some(reply) = parse(&raw).ok().and_then(|v| check(&v)) else {
        return ExitCode::FAILURE;
    };
    println!("{reply}");
    ExitCode::SUCCESS
}
