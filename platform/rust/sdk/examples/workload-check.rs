//! Reconcile both producers and both reducers over one synthetic closed window.
use admetos_sdk::{
    geometry::{Cell, Home},
    wire::{InvalidMessage, MAX_BYTES, canonical, parse},
    workload::Survey,
};
use serde_json::json;
use std::{io::Read, process::ExitCode};

fn run() -> Result<(), InvalidMessage> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| InvalidMessage)?;
    let input = parse(&bytes)?;
    let s = Survey::open(input["window"].to_string().as_bytes())?;
    let list = input["reports"]
        .as_array()
        .filter(|l| l.len() <= 128)
        .ok_or(InvalidMessage)?;
    let rows: Vec<(u32, Vec<u64>)> =
        serde_json::from_value(input["rows"].clone()).map_err(|_| InvalidMessage)?;
    if rows.len() > 1024 {
        return Err(InvalidMessage);
    }
    let observe = |prefix: Cell| {
        let mut part = s.partition(prefix);
        for (key, load) in &rows {
            let h = Home::new(*key).map_err(|_| InvalidMessage)?;
            if prefix.contains(h) {
                part.add(h, load)?;
            }
        }
        part.finish()
    };
    let mut from_ts = s.collect();
    let mut native = s.collect();
    let mut reports = Vec::new();
    for report in list {
        from_ts.receive(report.to_string().as_bytes())?;
        let cell = report["prefix"]
            .as_str()
            .ok_or(InvalidMessage)?
            .parse()
            .map_err(|_| InvalidMessage)?;
        let own = observe(cell)?;
        reports.push(own.to_json());
        native.add(own)?;
    }
    let whole = observe(Cell::ROOT)?;
    let review = s.review([whole.clone()])?;
    let received = from_ts.finish()?;
    let assembled = native.finish()?;
    let result = json!({"hash":s.window_hash(),"reports":reports,"root":whole.to_json(),
        "native":assembled.to_json(),"received":received.to_json(),"whole":review.to_json()});
    println!("{}", canonical(&result)?);
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}
