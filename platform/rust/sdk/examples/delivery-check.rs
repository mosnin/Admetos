//! A deterministic comparison of the production decision types. The
//! private probe corpus is optional. No accounts, network or event data.
#[path = "../tests/support/delivery.rs"]
mod fixture;
use admetos_sdk::{
    delivery::{
        CALL_TIMEOUT_MS, Delivery, LEASE_MS, MAX_ATTEMPTS, Verdict, classify, retry_delay_ms,
    },
    wire::{MAX_BYTES, parse},
};
use fixture::{NOW, Trial};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read},
    process::ExitCode,
};

fn contract() -> Value {
    let trial = Trial::new();
    let mut state = Delivery::new(NOW).unwrap();
    let mut attempts = vec![state.to_json()];
    for _ in 0..8 {
        state = trial.failed(&state);
        attempts.push(state.to_json())
    }
    let redriven = state.redrive(state.next_attempt_at()).unwrap().unwrap();
    let mut results = Vec::new();
    for status in std::iter::once(None).chain((100..=599).map(Some)) {
        for code in [None, Some("unlinked_budget")] {
            results.push(match classify(status, code) {
                Verdict::Inspect => "published",
                Verdict::Dead => "dead",
                Verdict::Retry => "retry",
            })
        }
    }
    json!({"verdicts":results,"attempts":attempts,"redriven":redriven.to_json(),
        "delays":(0..=20).map(retry_delay_ms).collect::<Vec<_>>(),
        "lease":LEASE_MS,"timeout":CALL_TIMEOUT_MS,"max":MAX_ATTEMPTS})
}
fn cases() -> Option<Value> {
    let mut bytes = Vec::new();
    io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    use std::fmt::Write;
    let mut digest = String::with_capacity(64);
    for byte in Sha256::digest(&bytes) {
        write!(digest, "{byte:02x}").ok()?;
    }
    let input = parse(&bytes).ok()?;
    if input.as_object()?.len() != 2 || input["protocol"] != 10 {
        return None;
    }
    let rows = input["cases"].as_array()?;
    if rows.is_empty() || rows.len() > 4096 {
        return None;
    }
    let trial = Trial::new();
    let mut answers = Vec::new();
    for (i, point) in rows.iter().enumerate() {
        answers.push(json!([i, trial.decide(point)?]));
    }
    Some(json!({"protocol":10,"digest":digest,"answers":answers}))
}
fn main() -> ExitCode {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let output = match args.as_slice() {
        [] => Some(contract()),
        [opt] if opt == "--cases" => cases(),
        _ => None,
    };
    if let Some(data) = output {
        println!("{data}");
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
