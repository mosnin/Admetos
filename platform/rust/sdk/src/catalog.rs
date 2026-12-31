//! Review one checked TypeScript application against explicit native handlers.
//!
//! Run `nativeContract(defineApp(...))` at build time. Review the complete
//! file, pin its exact digest independently and bind each native declaration.
//! A digest identifies bytes. It confers no trust. Never load declarations
//! from an incoming client or instantiate a handler from the contents.
//!
//! Only reversible application-record effects with one required URN are in
//! scope. Advanced policy declarations fail construction. The application
//! still needs its own strict input and output validators and live policy.

use crate::{
    access::{Effect, Rule},
    auth::{Kind, Principal, Resource},
    geometry::{AppId, Subject},
    scope::{Scope, Scopes},
    wire::{InvalidMessage, MAX_BYTES, digest, exact, hash_bytes, parse, tool},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

mod review;
pub use review::{DescriptorReview, review_descriptor};

/// A native declaration, supplied by reviewed code. Use the same rule
/// for [crate::access::Request]. Never infer these fields from the request.
#[derive(Clone, Copy)]
pub struct Handler<'a> {
    /// Authority and record declaration.
    pub rule: Rule<'a>,
    /// Required top-level record URN argument.
    pub target: &'a str,
    /// Required top-level operation key. Mandatory for writes, absent on reads.
    pub key: Option<&'a str>,
    /// Strong record preconditions are understood by this writer.
    pub if_match: bool,
}

/// A closed mapping of pinned catalog entries to local rules.
pub struct Catalog<'a> {
    app: &'a str,
    people: Scopes,
    agents: Scopes,
    tools: BTreeMap<&'a str, (Handler<'a>, Value)>,
}

fn permissions(v: &Value) -> Option<Scopes> {
    let values = v.as_array()?;
    if values.is_empty() || values.len() > Scope::ALL.len() {
        return None;
    }
    let scopes = values
        .iter()
        .map(|k| k.as_str()?.parse::<Scope>().ok())
        .collect::<Option<Vec<_>>>()?;
    let set = Scopes::of(&scopes);
    (set.iter().count() == values.len()).then_some(set)
}

fn argument(key: &str) -> bool {
    tool(key)
        && key.len() <= 64
        && !matches!(key, "__proto__" | "prototype" | "constructor" | "_meta")
}

fn no_mirrors(v: &Value) -> bool {
    match v {
        Value::Array(items) => items.iter().all(no_mirrors),
        Value::Object(fields) => {
            !fields.contains_key("x-mcp-header") && fields.values().all(no_mirrors)
        }
        _ => true,
    }
}

fn string_field(schema: &Value, name: &str) -> bool {
    argument(name)
        && schema["properties"][name]["type"] == "string"
        && schema["required"]
            .as_array()
            .is_some_and(|list| list.iter().filter(|k| *k == name).count() == 1)
}

/// Mechanical screening of a single checked manifest policy against
/// the narrow record adapter. None of these outcomes grants access or
/// proves the tool has a compatible input, handler, target or lifecycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum PolicyFit {
    /// An explicit record read may be reviewed for a native binding.
    Read,
    /// A write still needs a reversible operation and a declared key.
    Write,
    /// No required target argument to bind to an application record.
    NoTarget,
    /// A policy obligation outside this adapter must remain in force.
    Extended,
    /// External effects have different approval and recovery requirements.
    External,
    /// Destructive actions require a different contract.
    Destructive,
    /// Unknown effect, malformed label or unsupported target.
    Unsupported,
}

/// Screen an individual policy after the TypeScript manifest checks.
/// The result is descriptive. [Catalog] still requires the whole contract.
pub fn policy_fit(policy: &Value) -> PolicyFit {
    use PolicyFit::*;
    let kind = match policy["effect"].as_str() {
        Some("read") => Read,
        Some("write") => Write,
        Some("external") => return External,
        Some("destructive") => return Destructive,
        _ => return Unsupported,
    };
    if !policy["name"].as_str().is_some_and(tool) {
        return Unsupported;
    }
    if !exact(policy, &["name", "effect", "target"]) {
        return Extended;
    }
    let Some(target) = policy.get("target") else {
        return NoTarget;
    };
    if !exact(target, &["argument"]) || !target["argument"].as_str().is_some_and(argument) {
        return Unsupported;
    }
    kind
}

fn validate(handler: &Handler<'_>, policy: &Value, item: &Value, binding: &Value) -> bool {
    let r = handler.rule;
    let read = matches!(r.effect, Effect::Read);
    let effect = if read { "read" } else { "write" };
    // No wildcard, policy references, approval fields, infrastructure targets,
    // area tags, delegations, compensations or undeclared extensions.
    if policy != &json!({"name":r.tool,"effect":effect,"target":{"argument":handler.target}})
        || !matches!(policy_fit(policy), PolicyFit::Read | PolicyFit::Write)
        || !exact(
            binding,
            &["name", "scopes", "agents", "keyArgument", "acceptsIfMatch"],
        )
        || binding["name"] != r.tool
        || binding["agents"] != r.agents
        || binding.get("keyArgument") != Some(&json!(handler.key))
        || binding["acceptsIfMatch"] != handler.if_match
        || permissions(&binding["scopes"]) != Some(r.scopes)
        || r.scopes
            .iter()
            .any(|s| !matches!(s, Scope::ContextRead | Scope::ContextWrite))
        || !r.scopes.contains(if read {
            Scope::ContextRead
        } else {
            Scope::ContextWrite
        })
        || (!read && handler.key.is_none())
        || (read && (handler.key.is_some() || handler.if_match))
    {
        return false;
    }
    review_descriptor(policy, item).is_ok_and(|v| v.profile_fields)
        && item["_meta"]["com.admetos/scopes"] == binding["scopes"]
        && handler
            .key
            .is_none_or(|name| name != handler.target && string_field(&item["inputSchema"], name))
}

impl<'a> Catalog<'a> {
    /// Check a fixed export from the build, a reviewed `sha256:...` pin and
    /// the exact declarations from the native binary. Never take the pin
    /// from the artifact itself. Full manifest approval remains with the SDK.
    pub fn reviewed(
        bytes: &[u8],
        reference: &str,
        app: &'a str,
        handlers: &[Handler<'a>],
    ) -> Result<Self, InvalidMessage> {
        if bytes.len() > MAX_BYTES
            || !digest(reference)
            || hash_bytes(bytes) != reference
            || AppId::new(app).is_err()
            || !(1..=500).contains(&handlers.len())
        {
            return Err(InvalidMessage);
        }
        let v = parse(bytes)?;
        if !exact(&v, &["contractVersion", "manifest", "catalog", "handlers"])
            || v["contractVersion"] != 1
        {
            return Err(InvalidMessage);
        }
        let manifest = &v["manifest"];
        let auth = &manifest["auth"];
        let people = permissions(&auth["scopes"]).ok_or(InvalidMessage)?;
        let agents = match auth.get("agents") {
            None => Scopes::default(),
            Some(allow) => {
                let scopes = permissions(&allow["scopes"]).ok_or(InvalidMessage)?;
                if !people.covers(scopes) || scopes.iter().any(Scope::personal) {
                    return Err(InvalidMessage);
                }
                scopes
            }
        };
        let policies = manifest["mcp"]["tools"].as_array().ok_or(InvalidMessage)?;
        let objects = manifest["objects"].as_array().ok_or(InvalidMessage)?;
        let entries = v["catalog"].as_array().ok_or(InvalidMessage)?;
        let bindings = v["handlers"].as_array().ok_or(InvalidMessage)?;
        if manifest["id"] != app
            || manifest["manifestVersion"] != 1
            || policies.len() != handlers.len()
            || entries.len() != handlers.len()
            || bindings.len() != handlers.len()
        {
            return Err(InvalidMessage);
        }
        let mut tools = BTreeMap::<&'a str, (Handler<'a>, Value)>::new();
        let mut ordered = handlers.to_vec();
        ordered.sort_unstable_by_key(|h| h.rule.tool);
        for (i, handler) in ordered.into_iter().enumerate() {
            let r = handler.rule;
            if r.app != app
                || r.kind.len() > 40
                || Subject::new(&format!("urn:admetos:{app}:{}:sample", r.kind)).is_err()
                || objects.iter().filter(|obj| obj["kind"] == r.kind).count() != 1
                || !people.covers(r.scopes)
                || (r.agents && !agents.covers(r.scopes))
                || !validate(&handler, &policies[i], &entries[i], &bindings[i])
                || tools
                    .insert(r.tool, (handler, entries[i].clone()))
                    .is_some()
            {
                return Err(InvalidMessage);
            }
        }
        Ok(Self {
            app,
            people,
            agents,
            tools,
        })
    }

    pub(crate) fn pinned(&self, name: &str) -> Option<&Value> {
        self.tools.get(name).map(|(_, value)| value)
    }

    /// Pinned application id.
    pub const fn app(&self) -> &'a str {
        self.app
    }

    /// Audience and permissions for the verifier. Does not construct an identity.
    pub fn resource(&self) -> Result<Resource, InvalidMessage> {
        let r = Resource::new(self.app, self.people).map_err(|_| InvalidMessage)?;
        if self.agents.is_empty() {
            Ok(r)
        } else {
            r.with_agents(self.agents).map_err(|_| InvalidMessage)
        }
    }

    pub(crate) fn accepts_verifier(&self, verifier: &crate::auth::Verifier) -> bool {
        verifier.within(self.app, self.people, self.agents)
    }

    /// Static eligibility only. Require a fresh authority check before any
    /// discovery result, record read, operation replay or effect.
    pub fn select(&self, p: &Principal, name: &str) -> Option<Handler<'a>> {
        let h = self.tools.get(name)?.0;
        (self.app == p.app()
            && (p.kind() != Kind::Agent || h.rule.agents)
            && p.scopes().covers(h.rule.scopes))
        .then_some(h)
    }

    /// Pinned entries eligible under static constraints. The caller must
    /// restrict the list to current live authorizations in the owner.
    pub fn eligible<'s>(
        &'s self,
        p: &'s Principal,
    ) -> impl Iterator<Item = (Handler<'a>, &'s Value)> + 's {
        self.tools
            .iter()
            .filter_map(move |(name, (_, v))| self.select(p, name).map(|h| (h, v)))
    }
}
