//! Review a single, unqualified caller view against selected, previously
//! validated record policies. Standard input only. No calls or credentials.
//! The input is {"policies":[...],"tools":[...]}. The output uses the
//! policy order. A null means that the tool was absent from this view.
use admetos_sdk::{
    catalog::{PolicyFit, policy_fit, review_descriptor},
    wire::{MAX_BYTES, arguments_hash, parse},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{self, Read},
    process::ExitCode,
};

fn by_name(parts: &[Value]) -> Option<BTreeMap<&str, &Value>> {
    if parts.len() > 500 {
        return None;
    }
    let mut found = BTreeMap::new();
    for item in parts {
        let name = item["name"].as_str()?;
        if name.is_empty() || name.len() > 256 || found.insert(name, item).is_some() {
            return None;
        }
    }
    Some(found)
}
fn run() -> Option<Value> {
    let mut buf = Vec::new();
    io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .ok()?;
    let data = parse(&buf).ok()?;
    if data.as_object()?.len() != 2 {
        return None;
    }
    let policies = data["policies"].as_array()?;
    by_name(policies)?;
    let tools = by_name(data["tools"].as_array()?)?;
    let mut rows = Vec::new();
    for policy in policies {
        if !matches!(policy_fit(policy), PolicyFit::Read | PolicyFit::Write) {
            return None;
        }
        let Some(item) = tools.get(policy["name"].as_str()?) else {
            rows.push(Value::Null);
            continue;
        };
        let r = review_descriptor(policy, item).ok()?;
        rows.push(json!({
            "target":r.required_target,"closed":r.closed_input,"object":r.object_output,
            "scopes":r.record_scopes,"profile":r.profile_fields,
            "digest":arguments_hash(item).ok()?
        }));
    }
    Some(json!({"seen":tools.len(),"digest":arguments_hash(&data).ok()?,"rows":rows}))
}
fn main() -> ExitCode {
    match run() {
        Some(v) => {
            println!("{v}");
            ExitCode::SUCCESS
        }
        None => {
            eprintln!("Unreviewable catalog view.");
            ExitCode::FAILURE
        }
    }
}
