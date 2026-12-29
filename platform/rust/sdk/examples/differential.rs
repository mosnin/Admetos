//! Offline differential runner for checks/differential.mjs.
//! Each input is a single, bounded, synthetic batch. No network or products.
use admetos_sdk::{
    geometry::Address,
    records::record_etag,
    routing::{layout, layout_json, partition, partition_json},
    wire::{InvalidMessage, MAX_BYTES, arguments_hash, canonical, parse},
};
use serde_json::json;
use std::{io::Read, process::ExitCode};

fn exercise() -> Result<(), InvalidMessage> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| InvalidMessage)?;
    let input = parse(&bytes)?;
    let g = layout(&input["layout"])?;
    let p = partition(&input["partition"])?;
    let rows = input["rows"]
        .as_array()
        .filter(|list| list.len() <= 256)
        .ok_or(InvalidMessage)?;
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let org = row["orgId"].as_str().ok_or(InvalidMessage)?;
        let subject = row["subject"].as_str().ok_or(InvalidMessage)?;
        let raw = &row["data"];
        let address = Address::new(org, subject).map_err(|_| InvalidMessage)?;
        let route = g.route(address);
        let position = p.locate(address).map_err(|_| InvalidMessage)?;
        let version = row["version"].as_u64().ok_or(InvalidMessage)?;
        result.push(json!({
            "home":address.home().get(), "name":address.home().to_string(),
            "cell":route.cell().to_string(),"revision":route.revision(),"position":position,
            "json":canonical(raw)?,"digest":arguments_hash(raw)?,"etag":record_etag(version)?,
        }));
    }
    let envelope = json!({
        "layout":layout_json(&g),"partition":partition_json(&p),"rows":result,
        "cells":g.cell_count(),"positions":p.size(),
    });
    println!("{}", canonical(&envelope)?);
    Ok(())
}
fn main() -> ExitCode {
    match exercise() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}
