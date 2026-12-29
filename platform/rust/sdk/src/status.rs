//! A Rust-first service for one read of a job or other run.
//!
//! A host selects the full address and a live transaction. A caller can only
//! request that record. Return its URN, one declared state and a version.
//! See the job-desk example for provisioning and the packed SDK comparison.
//! Have the platform check the complete proposal before pinning it. The
//! product still owns HTTPS, installation, erasure, session and event handling.

use crate::{
    access::{Controls, Effect, Enrollment, Request, Rule},
    auth::{Principal, Refused, Verifier, issuer_name},
    catalog::{Catalog, Handler},
    geometry::{Address, AppId, Subject},
    installation::Snapshot,
    mcp::{Call, Endpoint, Failure, Output},
    scope::{Scope, Scopes},
    wire::{InvalidMessage, MAX_INTEGER, canonical, exact, hash_bytes, name},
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

/// A single reviewed status service.
pub struct App<'a> {
    catalog: Catalog<'a>,
    rule: Rule<'a>,
    states: &'a [&'a str],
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
/// Current authority loaded from a trusted transaction. Consult the
/// independent enrollment made at sign-in or agent provisioning.
pub struct Authority<'a> {
    /// The pinned issuer and current key set.
    pub verifier: &'a Verifier,
    /// Fresh installation observation.
    pub installation: &'a Snapshot,
    /// Stored authority for this actor and session.
    pub enrollment: Enrollment<'a>,
}

/// One database row. Always project the identifiers from the row itself.
pub struct Row<'a> {
    /// Workspace and entire product record URN.
    pub address: Address<'a>,
    /// Product installation id under which the record was loaded.
    pub installation_id: &'a str,
    /// One of the declared machine states.
    pub state: &'a str,
    /// Positive, exact source version.
    pub version: u64,
}

/// Implement on a serializable transaction. The transaction must cover
/// every control read, the data read and final authorization. Return
/// [Refused] on uncertainty, cancellation or a missed deadline.
pub trait Source: Controls {
    /// Obtain a consistent observation. Never self-enroll an incoming token.
    fn current(&self, principal: &Principal) -> Result<Authority<'_>, Refused>;
    /// Confirm a pre-approved read attempt against a private host record.
    /// This is checked after authorization and before loading the record.
    /// Refuse an absent key when the job requires one. By default only
    /// ordinary unkeyed reads are supported.
    fn attempt(&self, _request: &Request<'_>, key: Option<&str>) -> Result<(), Refused> {
        if key.is_none() { Ok(()) } else { Err(Refused) }
    }
    /// Load only the selected record under this product installation.
    fn load(&self, address: Address<'_>, installation_id: &str)
    -> Result<Option<Row<'_>>, Refused>;
}

/// Open one owner transaction after the transport and static scope checks.
/// Keep the store handle cheap. Queueing or opening a connection before
/// admission defeats the host's resource ceilings.
pub trait Store {
    /// A guard may borrow the owner's connection.
    type Read<'tx>: Transaction
    where
        Self: 'tx;

    /// Select a writer using the full address. Check its current fence,
    /// cancellation and deadline before starting. The request has only
    /// passed static checks. Never use it as authority to read a record.
    fn begin(&mut self, request: &Request<'_>) -> Result<Self::Read<'_>, Refused>;
}

/// One serializable, read-only transaction. Drop must release the guard
/// and discard unfinished work, including after a panic. All control and
/// record reads share the transaction. Do not detach tasks.
pub trait Transaction {
    /// Expose the controls and data behind this guard.
    fn view(&self) -> &impl Source;
    /// Check the fence, cancellation and deadline again, finalize, and
    /// release the guard. Failure suppresses even a successful result.
    fn finish(self) -> Result<(), Refused>;
}

// An already held transaction is finalized by the caller after one RPC.
struct Held<'t, T>(&'t T);
impl<T: Source> Store for Held<'_, T> {
    type Read<'t>
        = Held<'t, T>
    where
        Self: 't;
    fn begin(&mut self, _: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
        Ok(Held(self.0))
    }
}
impl<T: Source> Transaction for Held<'_, T> {
    fn view(&self) -> &impl Source {
        self.0
    }
    fn finish(self) -> Result<(), Refused> {
        Ok(())
    }
}
impl<S: Store + ?Sized> Store for &mut S {
    type Read<'t>
        = S::Read<'t>
    where
        Self: 't;
    fn begin(&mut self, r: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
        (**self).begin(r)
    }
}

impl<'a> App<'a> {
    /// Use with [crate::mcp::Session] and [crate::auth::Verifier].
    pub const fn catalog(&self) -> &Catalog<'a> {
        &self.catalog
    }

    /// Bind a server to a host-selected record. A model cannot broaden
    /// this selection. Open and finish at most one transaction per RPC.
    pub fn deferred<'b, S: Store>(
        &'b self,
        store: &'b mut S,
        address: Address<'b>,
    ) -> Result<impl Endpoint + 'b, Refused>
    where
        'a: 'b,
    {
        self.reader(store, address)
    }

    /// Bind one RPC to a transaction already held by the caller. The caller
    /// must finalize it before releasing the response, discarding that
    /// response if finalization fails. Prefer [Self::deferred] on a server.
    pub fn endpoint<'b, T: Source>(
        &'b self,
        tx: &'b T,
        address: Address<'b>,
    ) -> Result<impl Endpoint + 'b, Refused>
    where
        'a: 'b,
    {
        self.reader(Held(tx), address)
    }

    fn reader<'b, S: Store + 'b>(
        &'b self,
        store: S,
        address: Address<'b>,
    ) -> Result<Reader<'b, S>, Refused>
    where
        'a: 'b,
    {
        if address.subject().app().as_str() != self.rule.app
            || address.subject().kind() != self.rule.kind
        {
            return Err(Refused);
        }
        Ok(Reader {
            app: self,
            store,
            address,
        })
    }
}

struct Reader<'a, S> {
    app: &'a App<'a>,
    store: S,
    address: Address<'a>,
}
impl<T: Store> Endpoint for Reader<'_, T> {
    fn visible(
        &mut self,
        p: &Principal,
        eligible: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        if eligible.len() != 1
            || eligible[0].rule.tool != "status"
            || self.app.catalog.select(p, "status").is_none()
        {
            return Err(Refused);
        }
        let request = Request::new(p, self.app.rule, self.address)?;
        let transaction = self.store.begin(&request)?;
        let tx = transaction.view();
        let a = tx.current(p)?;
        request.check(a.verifier, a.installation, &a.enrollment, tx)?;
        transaction.finish()?;
        Ok(BTreeSet::from(["status".to_owned()]))
    }

    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure> {
        self.read(call, None)
    }
    fn execute_bound_read(&mut self, call: Call<'_>, attempt: &str) -> Result<Output, Failure> {
        self.read(call, Some(attempt))
    }
}
impl<T: Store> Reader<'_, T> {
    fn read(&mut self, call: Call<'_>, attempt: Option<&str>) -> Result<Output, Failure> {
        let args = call.arguments();
        if !exact(args, &["urn"])
            || args["urn"] != self.address.subject().as_str()
            || call.operation_key().is_some()
            || call.if_match().is_some()
        {
            return Err(Failure::InvalidArgument);
        }
        let declared = call.request().rule();
        if declared.tool != "status"
            || declared.effect != Effect::Read
            || declared.scopes != self.app.rule.scopes
            || declared.agents != self.app.rule.agents
            || call.request().address() != self.address
        {
            return Err(Failure::Forbidden);
        }
        let p = call.request().principal();
        let request =
            Request::new(p, self.app.rule, self.address).map_err(|_| Failure::Forbidden)?;
        let transaction = self.store.begin(&request).map_err(|_| Failure::Forbidden)?;
        let tx = transaction.view();
        let a = tx.current(p).map_err(|_| Failure::Forbidden)?;
        let check = || {
            request
                .check_at(a.verifier, a.installation, &a.enrollment, tx)
                .map_err(|_| Failure::Forbidden)
        };
        let initial = check()?;
        tx.attempt(&request, attempt)
            .map_err(|_| Failure::Forbidden)?;
        let before = check()?;
        if before < initial {
            return Err(Failure::Forbidden);
        }
        let installation = a.installation.grant().id();
        let row = tx
            .load(self.address, installation)
            .map_err(|_| Failure::Forbidden)?;
        let result = match row {
            Some(r)
                if r.address == self.address
                    && r.installation_id == installation
                    && (1..=MAX_INTEGER).contains(&r.version)
                    && self.app.states.contains(&r.state) =>
            {
                Ok(Output {
                    value: json!({"urn":r.address.subject().as_str(),"state":r.state,"version":r.version}),
                    etag: None,
                })
            }
            Some(_) => Err(Failure::Forbidden),
            None => Err(Failure::NotFound),
        };
        if check()? < before {
            return Err(Failure::Forbidden);
        }
        if matches!(result, Ok(_) | Err(Failure::NotFound)) {
            transaction.finish().map_err(|_| Failure::Uncertain)?;
        }
        result
    }
}
