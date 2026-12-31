//! Deterministic proposal and independently pinned application binding.
use super::App;
use crate::{
    access::{Effect, Rule},
    auth::issuer_name,
    catalog::{Catalog, Handler},
    geometry::{AppId, Subject},
    scope::{Scope, Scopes},
    wire::{InvalidMessage, MAX_INTEGER, canonical, hash_bytes, name},
};
use serde_json::json;
use std::collections::BTreeSet;

const SCHEMA: &str = "https://json-schema.org/draft/2020-12/schema";
const URN: &str =
    r"^urn:admetos:([a-z][a-z0-9-]{0,38}[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$";
// Snapshots of public v1 contracts. The platform remains authoritative.
// checks/desk.mjs compares these against the installed packages.
const RESERVED: [&str; 14] = [
    "accounts",
    "admetos",
    "agents",
    "billing",
    "console",
    "edge",
    "events",
    "mcp",
    "research",
    "connections",
    "cards",
    "messaging",
    "drive",
    "collab",
];
const NOTICE: [&str; 8] = [
    "organization.deleted",
    "installation.removed",
    "agent.revoked",
    "person.erased",
    "member.removed",
    "member.role_changed",
    "member.teams_changed",
    "signing_key.retired",
];

/// Build-time inputs from trusted product code. No network access.
#[derive(Clone, Copy)]
pub struct Definition<'a> {
    /// Registered product slug, never a platform service id.
    pub id: &'a str,
    /// Product and publisher display name.
    pub name: &'a str,
    /// Short public summary.
    pub description: &'a str,
    /// HTTPS origin without port, path, credentials or trailing slash.
    pub origin: &'a str,
    /// Local kind of run, as used in a record URN.
    pub kind: &'a str,
    /// One public path segment for opening a record.
    pub collection: &'a str,
    /// Public description of the status tool.
    pub tool_description: &'a str,
    /// Small finite set of machine-readable states. Order is part of the pin.
    pub states: &'a [&'a str],
    /// Permit an explicit agent grant at the application and tool level.
    pub agents: bool,
}

/// Build artifact for review with the platform's manifest and policy checks.
/// Keep approval and the independently reviewed pin outside the request path.
pub struct Proposal<'a> {
    definition: Definition<'a>,
    bytes: String,
    reference: String,
}

fn label(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
}
fn title(s: &str, max: usize) -> bool {
    name(s, max) && !s.trim().is_empty()
}

impl<'a> Definition<'a> {
    fn handler(self) -> Handler<'a> {
        Handler {
            rule: Rule {
                app: self.id,
                tool: "status",
                kind: self.kind,
                effect: Effect::Read,
                scopes: Scopes::of(&[Scope::ContextRead]),
                agents: self.agents,
            },
            target: "urn",
            key: None,
            if_match: false,
        }
    }
    /// Produce deterministic public JSON for review. Syntax checks on the
    /// origin are no guarantee of ownership, routing or safe DNS resolution.
    pub fn propose(self) -> Result<Proposal<'a>, InvalidMessage> {
        let Self {
            id,
            name,
            description,
            origin,
            kind,
            collection,
            tool_description,
            states,
            agents,
        } = self;
        if AppId::new(id).is_err()
            || RESERVED.contains(&id)
            || !title(name, 60)
            || !title(description, 280)
            || !title(tool_description, 2048)
            || !issuer_name(origin)
            || !origin.rsplit_once('.').is_some_and(|(_, tld)| {
                tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_lowercase())
            })
            || !label(collection)
            || !label(kind)
            || Subject::new(&format!("urn:admetos:{id}:{kind}:check")).is_err()
            || !(1..=64).contains(&states.len())
            || !states.iter().all(|s| label(s))
            || states.iter().collect::<BTreeSet<_>>().len() != states.len()
        {
            return Err(InvalidMessage);
        }
        let mut auth = json!({
            "redirectUris":[format!("{origin}/callback")],"postLogoutRedirectUris":[],
            "scopes":["openid","context:read","events:subscribe"],
        });
        if agents {
            auth["agents"] = json!({"scopes":["context:read"]});
        }
        let subscriptions=NOTICE.map(|event|json!({
            "filter":format!("com.admetos.accounts.{event}"),"endpoint":format!("{origin}/events")
        }));
        let manifest = json!({
            "manifestVersion":1,"id":id,"name":name,"description":description,"homepage":origin,
            "publisher":{"name":name,"url":origin,"firstParty":false},
            "auth":auth,"events":{"publishes":[],"subscribes":subscriptions},
            "mcp":{"url":format!("{origin}/mcp"),"tools":[{"name":"status","effect":"read","target":{"argument":"urn"}}]},
            "objects":[{"kind":kind,"is":"run","url":format!("{origin}/{collection}/{{id}}")}],
            "opens":[],"links":[],"categories":[]
        });
        let urn = json!({"type":"string","pattern":URN,"maxLength":256});
        let descriptor = json!({
            "name":"status","description":tool_description,
            "inputSchema":{"$schema":SCHEMA,"type":"object","properties":{"urn":urn},
                           "required":["urn"],"additionalProperties":false},
            "outputSchema":{"$schema":SCHEMA,"type":"object","properties":{
                    "urn":urn,"state":{"type":"string","enum":states},
                    "version":{"type":"integer","exclusiveMinimum":0,"maximum":MAX_INTEGER}},
                    "required":["urn","state","version"],"additionalProperties":false},
            "annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false},
            "_meta":{"com.admetos/scopes":["context:read"],"com.admetos/tool-error":1},
        });
        let binding = json!({"name":"status","scopes":["context:read"],"agents":agents,"keyArgument":null,"acceptsIfMatch":false});
        let bytes = canonical(
            &json!({"contractVersion":1,"manifest":manifest,"catalog":[descriptor],"handlers":[binding]}),
        )?;
        let reference = hash_bytes(bytes.as_bytes());
        Ok(Proposal {
            definition: self,
            bytes,
            reference,
        })
    }
}

impl<'a> Proposal<'a> {
    /// Public, canonical JSON. Review all fields before registration.
    pub fn contract(&self) -> &str {
        &self.bytes
    }
    /// Proposed digest for independent review.
    pub fn digest(&self) -> &str {
        &self.reference
    }
    /// Bind the compiled service to a pin supplied separately by the reviewer.
    /// Never use a digest read from the same proposal in this step.
    pub fn reviewed(self, expected: &str) -> Result<App<'a>, InvalidMessage> {
        let h = self.definition.handler();
        let catalog = Catalog::reviewed(self.bytes.as_bytes(), expected, self.definition.id, &[h])?;
        Ok(App {
            catalog,
            rule: h.rule,
            states: self.definition.states,
        })
    }
}
