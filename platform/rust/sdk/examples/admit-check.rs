//! Offline controller for product-owned tests. Observe one synthetic signed
//! identity and host-selected record through a split. No permission decision,
//! row access, downstream transport or product code in this process.
use admetos_sdk::{
    access::{Effect, Request, Rule},
    admission::{Gate, Hold},
    auth::{Kind, Resource, Verifier},
    geometry::{Address, Cell, Geometry},
    scope::{Scope, Scopes},
    wire::{MAX_BYTES, parse},
};
use serde_json::{Value, json};
use std::{
    io::{self, Read},
    process::ExitCode,
};
use zeroize::Zeroizing;

const ISSUER: &str = "https://accounts.example.invalid";
fn observe(config: &Value, token: &str) -> Option<Value> {
    // Bind data comes from an isolated test operator. No product, caller,
    // tool arguments or external network can supply the fixture keys.
    let workspace = config["workspace"].as_str()?;
    let app = config["app"].as_str()?;
    let rule = Rule {
        app,
        kind: config["kind"].as_str()?,
        tool: config["tool"].as_str()?,
        effect: Effect::Read,
        agents: true,
        scopes: Scopes::of(&[Scope::ContextRead]),
    };
    let target = config["record"].as_str()?;
    let chosen = Address::new(workspace, target).ok()?;
    let one = Geometry::default();
    let gate = Gate::new(3, 1, 1, one.clone()).ok()?;
    let pending = gate.prepare().ok()?;
    let keys = serde_json::to_vec(&config["keys"]).ok()?;
    let now = config["now"].as_u64()?;
    let resource = Resource::new(app, rule.scopes)
        .ok()?
        .with_agents(rule.scopes)
        .ok()?;
    let verifier = Verifier::new(ISSUER, resource, &keys, now).ok()?;
    let actor = verifier.verify(token, now).ok()?;
    let agent = config["agent"].as_bool()?;
    if actor.id() != config["actor"].as_str()?
        || actor.workspace() != workspace
        || agent != (actor.kind() == Kind::Agent)
    {
        return None;
    }
    let req = || Request::new(&actor, rule, chosen).ok();
    let charge = pending.route(req()?).ok()?;
    let addresses = config["arguments"].as_array()?;
    if addresses.len() > 64 {
        return None;
    }
    let matched: Vec<_> = addresses
        .iter()
        .map(|arg| {
            arg.as_str().is_some_and(|s| {
                Address::new(workspace, s).is_ok_and(|a| a == charge.request().address())
            })
        })
        .collect();
    let first = charge.route();
    if first.address() != chosen || first.cell() != Cell::ROOT || first.revision() != 1 {
        return None;
    }
    let two = one.split(Cell::ROOT).ok()?;
    let next = two.route(chosen);
    let report = gate.regroup(1, two.clone()).ok()?;
    if report.active != 1
        || report.regrouped != 1
        || !matches!(gate.prepare().ok()?.route(req()?), Err(Hold::Workspace))
    {
        return None;
    }
    drop(charge);
    let ch = gate.prepare().ok()?.route(req()?).ok()?;
    if ch.route() != next {
        return None;
    }
    let root = two.merge(Cell::ROOT).ok()?;
    gate.regroup(2, root).ok()?;
    drop(ch);
    let usage = gate.usage().ok()?;
    if usage.revision != 3 || usage.total != 0 || usage.homes != 0 {
        return None;
    }
    Some(
        json!({"matched":matched,"agent":agent,"home":chosen.home().get(),"cell":next.cell().to_string(),
                "revisions":[1,2,3],"active":usage.total}),
    )
}
fn run() -> Option<Value> {
    let mut raw = Zeroizing::new(Vec::new());
    io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() > MAX_BYTES {
        return None;
    }
    let split = raw.iter().position(|b| *b == b'\n')?;
    let token = std::str::from_utf8(&raw[split + 1..]).ok()?;
    observe(&parse(&raw[..split]).ok()?, token)
}
fn main() -> ExitCode {
    match run() {
        Some(result) => {
            println!("{result}");
            ExitCode::SUCCESS
        }
        None => {
            eprintln!("Observation refused.");
            ExitCode::FAILURE
        }
    }
}
