//! Strict bindings for geometry v1. Parse an untrusted document through
//! [crate::wire::parse] first. Accept directory data only from the product's
//! private control store and pin both its revision and domain at the owner.

use crate::{
    geometry::{
        Address, AppId, Boundary, Cell, Geometry, Home, MAX_CELL_SPLITS, MAX_RANGE_POSITIONS,
        RangeDirectory,
    },
    wire::{InvalidMessage, exact, natural, operation_key, positive, text, utc},
};
use serde_json::{Value, json};

/// Decode a uniform or adaptive layout without expanding its leaves.
pub fn layout(v: &Value) -> Result<Geometry, InvalidMessage> {
    if !exact(v, &["geometryVersion", "revision", "depth", "splits"]) || v["geometryVersion"] != 1 {
        return Err(InvalidMessage);
    }
    let revision = positive(&v["revision"]).ok_or(InvalidMessage)?;
    let depth = natural(&v["depth"])
        .and_then(|d| u8::try_from(d).ok())
        .ok_or(InvalidMessage)?;
    let list = v["splits"]
        .as_array()
        .filter(|a| a.len() <= MAX_CELL_SPLITS)
        .ok_or(InvalidMessage)?;
    let mut splits = Vec::<Cell>::with_capacity(list.len());
    for item in list {
        splits.push(
            item.as_str()
                .ok_or(InvalidMessage)?
                .parse()
                .map_err(|_| InvalidMessage)?,
        );
    }
    Geometry::new(revision, depth, &splits).map_err(|_| InvalidMessage)
}

/// Emit the v1 document in deterministic split order.
pub fn layout_json(g: &Geometry) -> Value {
    json!({"geometryVersion":Geometry::VERSION,"revision":g.revision(),"depth":g.depth(),
        "splits":g.splits().iter().map(ToString::to_string).collect::<Vec<_>>()})
}

/// Read the layout from a reviewed entry for the caller's pinned application
/// and domain. Reject an older or unexpected revision. This is a structural
/// check. The host authenticates the control store and enforces the fence.
pub fn reviewed(
    v: &Value,
    app: AppId<'_>,
    domain: &str,
    revision: u64,
) -> Result<Geometry, InvalidMessage> {
    if !exact(
        v,
        &[
            "entryVersion",
            "appId",
            "domain",
            "reference",
            "recordedAt",
            "layout",
        ],
    ) || v["entryVersion"] != 1
        || v["appId"] != app.as_str()
        || v["domain"] != domain
        || AppId::new(domain).is_err()
        || !v["reference"].as_str().is_some_and(operation_key)
        || !v["recordedAt"].as_str().is_some_and(utc)
    {
        return Err(InvalidMessage);
    }
    let geometry = layout(&v["layout"])?;
    if geometry.revision() != revision {
        return Err(InvalidMessage);
    }
    Ok(geometry)
}

pub(crate) fn boundary(item: &Value) -> Result<Boundary<'_>, InvalidMessage> {
    if !exact(item, &["home", "orgId", "subject"]) {
        return Err(InvalidMessage);
    }
    let home = natural(&item["home"])
        .and_then(|h| u32::try_from(h).ok())
        .ok_or(InvalidMessage)?;
    Ok(match (item.get("orgId"), item.get("subject")) {
        (None, None) => Boundary::Whole(Home::new(home).map_err(|_| InvalidMessage)?),
        (Some(Value::String(org)), Some(Value::String(subject))) => {
            Boundary::Exact(Address::checked(org, subject, home).map_err(|_| InvalidMessage)?)
        }
        _ => return Err(InvalidMessage),
    })
}

/// Read a borrowed partition, verifying the coordinate of every exact cut.
/// Reject overlapping partitions, incorrect collision order and foreign apps.
pub fn partition(v: &Value) -> Result<RangeDirectory<'_>, InvalidMessage> {
    if !exact(v, &["rangeVersion", "appId", "prefix", "boundaries"]) || v["rangeVersion"] != 1 {
        return Err(InvalidMessage);
    }
    let app =
        AppId::new(text(v, "appId", 40).ok_or(InvalidMessage)?).map_err(|_| InvalidMessage)?;
    let prefix = v["prefix"]
        .as_str()
        .ok_or(InvalidMessage)?
        .parse()
        .map_err(|_| InvalidMessage)?;
    let list = v["boundaries"]
        .as_array()
        .filter(|a| a.len() < MAX_RANGE_POSITIONS)
        .ok_or(InvalidMessage)?;
    let mut bounds = Vec::with_capacity(list.len());
    for item in list {
        bounds.push(boundary(item)?);
    }
    RangeDirectory::new(app, prefix, &bounds).map_err(|_| InvalidMessage)
}

/// Emit the exact v1 cut order, preserving both parts of collision keys.
pub fn partition_json(v: &RangeDirectory<'_>) -> Value {
    let boundaries = v
        .boundaries()
        .iter()
        .map(|b| match b {
            Boundary::Whole(home) => json!({"home": home.get()}),
            Boundary::Exact(a) => json!({"home":a.home().get(),"orgId":a.workspace().as_str(),
            "subject":a.subject().as_str()}),
        })
        .collect::<Vec<_>>();
    json!({"rangeVersion":RangeDirectory::VERSION,"appId":v.app().as_str(),
        "prefix":v.prefix().to_string(),"boundaries":boundaries})
}
