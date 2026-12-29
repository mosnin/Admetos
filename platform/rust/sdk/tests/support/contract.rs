//! Published contract fixture plus local code bindings.
use admetos_sdk::{
    access::{Effect, Rule},
    catalog::{Catalog, Handler},
    scope::{Scope, Scopes},
};
pub const ID: &str = "field-notes";
pub const PIN: &str = "sha256:ae8c45b4bf3fa951d4b63c00d4002714f1ada011dcc562fb3e886b346b5e5e19";
pub const BYTES: &[u8] = include_bytes!("../../../examples/field-notes/contract.json");

pub fn bindings() -> [Handler<'static>; 3] {
    ["save", "get", "receipt"].map(|tool| {
        let change = tool == "save";
        Handler {
            rule: Rule {
                tool,
                app: ID,
                kind: "note",
                effect: if change { Effect::Write } else { Effect::Read },
                scopes: Scopes::of(&[if change {
                    Scope::ContextWrite
                } else {
                    Scope::ContextRead
                }]),
                agents: true,
            },
            target: "urn",
            key: change.then_some("requestId"),
            if_match: change,
        }
    })
}
pub fn review() -> Catalog<'static> {
    Catalog::reviewed(BYTES, PIN, ID, &bindings()).unwrap()
}
