//! A compact *private* verifier checkpoint. Needs authenticated storage
//! and independent rollback protection. It contains only issuer public keys,
//! their observation time, stop flags and withdrawal references.
use super::*;
use crate::wire::canonical;
use serde_json::json;

pub(super) type Marks = BTreeSet<[u8; 32]>;
pub(super) const LIMIT: usize = 4096;
pub(super) fn reference(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

fn encode(set: &Marks) -> Vec<String> {
    set.iter().map(|k| URL_SAFE_NO_PAD.encode(k)).collect()
}

fn decode(v: &Value) -> Result<Marks, Refused> {
    let list = v.as_array().filter(|a| a.len() <= LIMIT).ok_or(Refused)?;
    list.iter()
        .map(|s| {
            let b64 = s.as_str().filter(|s| s.len() == 43).ok_or(Refused)?;
            let bytes = URL_SAFE_NO_PAD.decode(b64).map_err(|_| Refused)?;
            bytes.try_into().map_err(|_| Refused)
        })
        .collect()
}

impl Verifier {
    /// Encode the complete public issuer state after every refresh or
    /// retirement, including refusals. Never use a checkpoint as a token.
    /// Persist it atomically before releasing work, and compare the current
    /// checkpoint or its protected revision at the final writer. Any failed
    /// publication requires an independent hold across all serving replicas.
    pub fn checkpoint(&self) -> Result<Vec<u8>, Refused> {
        let keys = self
            .keys
            .iter()
            .map(|(kid, key)| {
                json!({"kid":kid,"kty":"EC","crv":"P-256","alg":"ES256","use":"sig",
                  "x":URL_SAFE_NO_PAD.encode(&key.bytes[1..33]),
                  "y":URL_SAFE_NO_PAD.encode(&key.bytes[33..])})
            })
            .collect::<Vec<_>>();
        let value = json!({"issuerStateVersion":1,"issuer":self.issuer,
              "observedAt":self.refreshed,"enabled":self.enabled,"exhausted":self.exhausted,
              "keys":keys,"withdrawnIds":encode(&self.retired),"withdrawnKeys":encode(&self.material)});
        canonical(&value)
            .map(String::into_bytes)
            .map_err(|_| Refused)
    }

    /// Load from an authenticated, current, rollback-protected issuer row.
    /// The issuer and application policy still come from deployment configuration.
    /// Never restore from a request, or fall back to new keys on a missing row.
    /// Neither a restart nor a refused refresh extends key freshness.
    pub fn restore(issuer: &str, resource: Resource, bytes: &[u8]) -> Result<Self, Refused> {
        let v = parse(bytes).map_err(|_| Refused)?;
        if !issuer_name(issuer) || v["issuerStateVersion"] != 1 || v["issuer"] != issuer {
            return Err(Refused);
        }
        let retired = decode(&v["withdrawnIds"])?;
        let material = decode(&v["withdrawnKeys"])?;
        let refreshed = v["observedAt"].as_u64().ok_or(Refused)?;
        let enabled = v["enabled"].as_bool().ok_or(Refused)?;
        let exhausted = v["exhausted"].as_bool().ok_or(Refused)?;
        let list = v["keys"]
            .as_array()
            .filter(|k| k.len() <= 32)
            .ok_or(Refused)?;
        let keys = if list.is_empty() {
            BTreeMap::new()
        } else {
            let public = serde_json::to_vec(&json!({"keys":list})).map_err(|_| Refused)?;
            read_keys(&public).ok_or(Refused)?
        };
        if material.len() > retired.len()
            || keys.iter().any(|(id, key)| {
                retired.contains(&reference(id.as_bytes()))
                    || material.contains(&reference(&key.bytes))
            })
        {
            return Err(Refused);
        }
        let view = Self {
            issuer: issuer.into(),
            resource,
            keys,
            retired,
            material,
            refreshed,
            enabled,
            exhausted,
        };
        // Includes field allowlist, ordering, duplicate entries and all constraints.
        if view.checkpoint()? != bytes {
            return Err(Refused);
        }
        Ok(view)
    }
}
