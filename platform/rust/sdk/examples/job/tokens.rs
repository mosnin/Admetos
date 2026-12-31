//! Ephemeral credentials for local exercises. Never use this fixture to
//! enroll a caller at request time.
use super::{
    desk::{AGENT, ORG},
    local,
    product::ID,
};
use serde_json::{Value, json};
use zeroize::Zeroizing;

pub struct Tokens {
    pub public_keys: Vec<u8>,
    pub person: Zeroizing<String>,
    pub agent: Zeroizing<String>,
}

pub fn issue(now: u64) -> Tokens {
    let keys = local::Local::fresh("conformance");
    let sign = |mut claims: Value| {
        claims["org"]["id"] = json!(ORG);
        claims["aud"] = json!(format!("urn:admetos:app:{ID}"));
        claims["scope"] = json!("context:read");
        keys.sign(&claims)
    };
    let mut user = local::person(now, "demo-session");
    user["app"] = json!(ID);
    user["org"]["teams"] = json!([]);
    let mut bot = local::agent(now);
    bot["client_id"] = json!("govern");
    bot["sub"] = json!(format!("agent:{AGENT}"));
    bot["agent"]["id"] = json!(AGENT);
    Tokens {
        public_keys: serde_json::to_vec(&keys.keys()).unwrap(),
        person: sign(user),
        agent: sign(bot),
    }
}
