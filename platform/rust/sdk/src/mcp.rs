//! Serial MCP tools on an isolated, identity-bound stream. The host chooses
//! one profile per connection. For stateless HTTPS hosts see [http].
//! No network server, cookies, prompts, sampling,
//! tasks, tool retries or approval assertions are implemented here.
//!
//! Authenticate before parsing, cap the stream before allocation and enforce
//! independent admission and cancellation through the final transaction.
//! Close the session and reconcile an uncertain write if [Session::process]
//! returns an error. A completed RPC can still be a refused tool.
//!
//! Carry only compact JSON on the wire. Preserve untrusted content labels
//! through the caller. Never treat returned text as new instructions.

use crate::{
    access::Request,
    auth::{Binding, Principal, Refused},
    catalog::{Catalog, Handler},
    geometry::Address,
    records::{strong_etag, valid_operation_key},
    wire::{MAX_BYTES, MAX_INTEGER, exact, name, parse},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub mod http;

pub(crate) const NEW: &str = "2026-07-28";
pub(crate) const OLD: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
pub(crate) const VERSION: &str = "io.modelcontextprotocol/protocolVersion";
pub(crate) const CLIENT: &str = "io.modelcontextprotocol/clientInfo";
pub(crate) const CAPS: &str = "io.modelcontextprotocol/clientCapabilities";
pub(crate) const SERVER: &str = "io.modelcontextprotocol/serverInfo";
const KEY: &str = "com.admetos/idempotency-key";
const MATCH: &str = "com.admetos/if-match";
/// Retain a bounded set of unique ids for one short-lived connection.
pub const MAX_REQUESTS: usize = 4096;

/// Pin the dialect before accepting a frame. No automatic fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Profile {
    /// Handshake with one of the three supported 2025 revisions.
    Handshake,
    /// Explicit opt-in to a version and capability set on every request.
    PerRequest,
}

/// A definitive refusal means the handler knows **no effect committed**.
/// Return [Failure::Uncertain] if an effect could have happened.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Failure {
    /// Live authorization refused.
    Forbidden,
    /// Schema or target violation.
    InvalidArgument,
    /// Strong conditional check failed.
    Precondition,
    /// Expected version or operation conflict.
    Conflict,
    /// Resource absent.
    NotFound,
    /// Budget unavailable before execution.
    Capacity,
    /// Outcome unknown. The stream must close.
    Uncertain,
}

/// Validated protocol fields. The handler still validates its entire input
/// and checks live authority in the owner transaction.
pub struct Call<'a> {
    request: Request<'a>,
    args: &'a Value,
    key: Option<&'a str>,
    tag: Option<&'a str>,
}

impl<'a> Call<'a> {
    /// Principal, exact target and trusted declaration selected for this operation.
    pub const fn request(&self) -> &Request<'a> {
        &self.request
    }
    /// Untrusted application arguments. Check against a strict local type.
    pub const fn arguments(&self) -> &'a Value {
        self.args
    }
    /// Matches both the required write argument and the optional metadata copy.
    pub const fn operation_key(&self) -> Option<&'a str> {
        self.key
    }
    /// Strong condition. Preserve for the write, intent hash and replay.
    pub const fn if_match(&self) -> Option<&'a str> {
        self.tag
    }
}

/// A validated tool result. An error after commit is an uncertain outcome.
pub struct Output {
    /// Exact object described by the reviewed output schema.
    pub value: Value,
    /// Optional strong record tag.
    pub etag: Option<String>,
}

/// Required live owner integrations. Keep the actual transport, deadline,
/// cancellation and transaction controls in this trusted implementation.
pub trait Endpoint {
    /// Return the exact visible subset after checking the current installation
    /// and credential inside the owner. A missing or stale view must refuse.
    fn visible(
        &mut self,
        p: &Principal,
        eligible: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused>;
    /// Validate arguments. Recheck live controls before returning anything,
    /// including a replay, and before commit. Never return internal errors.
    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure>;
    /// Explicit opt-in for a host-bound read. Validate the private attempt
    /// against an independent selection, budget and live authority. The key
    /// alone never proves permission or makes a remote read repeatable.
    /// Ordinary endpoints refuse these requests before dispatch.
    fn execute_bound_read(&mut self, _call: Call<'_>, _attempt: &str) -> Result<Output, Failure> {
        Err(Failure::InvalidArgument)
    }
}

/// Fatal transport outcome. Stop this session and inspect prior writes with
/// their original operation keys. Never assume a write was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Closed;
impl std::fmt::Display for Closed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Admetos tool session closed")
    }
}
impl std::error::Error for Closed {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Start,
    Announced,
    Ready,
    Closed,
}

/// Serial, bounded local tools channel. Open a new channel on any credential
/// change. A channel is not evidence of continuing authority.
pub struct Session<'a> {
    catalog: &'a Catalog<'a>,
    profile: Profile,
    credential: Binding,
    stage: Stage,
    seen: BTreeSet<String>,
    frames: usize,
}

fn problem(id: &Value, code: i32) -> Value {
    let message = match code {
        -32600 => "Invalid request",
        -32601 => "Method not found",
        -32602 => "Invalid parameters",
        -32022 => "Unsupported protocol version",
        _ => "Request refused",
    };
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn refused(failure: Failure) -> Result<Value, Closed> {
    let code = match failure {
        Failure::Forbidden => "forbidden",
        Failure::InvalidArgument => "invalid_argument",
        Failure::Precondition => "precondition_failed",
        Failure::Conflict => "conflict",
        Failure::NotFound => "not_found",
        Failure::Capacity => "capacity_exhausted",
        Failure::Uncertain => return Err(Closed),
    };
    Ok(
        json!({"isError":true,"content":[{"type":"text","text":code}],
        "_meta":{"com.admetos/tool-error":{"error":{"code":code}}}}),
    )
}

fn success(output: Output) -> Result<Value, Closed> {
    if !output.value.is_object() {
        return Err(Closed);
    }
    // The handler is trusted to produce a bounded tree. Recheck against the
    // same JSON domain as incoming messages before presenting either form.
    let text = serde_json::to_string(&output.value).map_err(|_| Closed)?;
    parse(text.as_bytes()).map_err(|_| Closed)?;
    let mut answer =
        json!({"structuredContent":output.value,"content":[{"type":"text","text":text}]});
    if let Some(tag) = output.etag {
        if !strong_etag(&tag) {
            return Err(Closed);
        }
        answer["_meta"] = json!({"com.admetos/etag":tag});
    }
    Ok(answer)
}

fn identity(value: &Value) -> bool {
    exact(value, &["name", "version", "title"])
        && ["name", "version"]
            .iter()
            .all(|k| value[*k].as_str().is_some_and(|s| name(s, 128)))
        && value
            .get("title")
            .is_none_or(|t| t.as_str().is_some_and(|s| name(s, 128)))
}

fn valid_id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| name(s, 256))
        || v.as_i64().is_some_and(|n| n.unsigned_abs() <= MAX_INTEGER)
}

fn metadata(params: &Value, modern: bool, is_call: bool) -> Result<(), i32> {
    let Some(meta) = params.get("_meta") else {
        return if modern { Err(-32602) } else { Ok(()) };
    };
    if !exact(meta, &[VERSION, CAPS, CLIENT, MATCH, KEY])
        || (!is_call && (meta.get(KEY).is_some() || meta.get(MATCH).is_some()))
    {
        return Err(-32602);
    }
    if modern {
        if !meta[CAPS].is_object() || meta.get(CLIENT).is_some_and(|v| !identity(v)) {
            return Err(-32602);
        }
        if meta[VERSION] != NEW {
            return Err(-32022);
        }
    } else if [VERSION, CAPS, CLIENT]
        .iter()
        .any(|k| meta.get(*k).is_some())
    {
        return Err(-32602);
    }
    Ok(())
}

fn action<'a>(
    catalog: &'a Catalog<'a>,
    p: &'a Principal,
    params: &'a Value,
) -> Result<(Call<'a>, Option<&'a str>), Failure> {
    let bad = Failure::InvalidArgument;
    if !exact(params, &["name", "arguments", "_meta"]) {
        return Err(bad);
    }
    let handler = catalog
        .select(p, params["name"].as_str().ok_or(bad)?)
        .ok_or(bad)?;
    let args = &params["arguments"];
    let target = args[handler.target].as_str().ok_or(bad)?;
    let address = Address::new(p.workspace(), target).map_err(|_| bad)?;
    let request = Request::new(p, handler.rule, address).map_err(|_| bad)?;
    let meta = &params["_meta"];
    let key = match handler.key {
        None => None,
        Some(arg) => Some(
            args[arg]
                .as_str()
                .filter(|s| valid_operation_key(s))
                .ok_or(bad)?,
        ),
    };
    let attempt = match (key, meta.get(KEY)) {
        (_, None) => None,
        (Some(required), Some(value)) if value == required => None,
        (None, Some(value)) if handler.rule.effect == crate::access::Effect::Read => Some(
            value
                .as_str()
                .filter(|s| valid_operation_key(s))
                .ok_or(bad)?,
        ),
        _ => return Err(bad),
    };
    let tag = match meta.get(MATCH) {
        None => None,
        Some(v) => Some(
            v.as_str()
                .filter(|s| handler.if_match && strong_etag(s))
                .ok_or(Failure::Precondition)?,
        ),
    };
    Ok((
        Call {
            request,
            args,
            key,
            tag,
        },
        attempt,
    ))
}

impl<'a> Session<'a> {
    /// The supplied principal pins this stream to exactly one verified
    /// credential. Reverify each operation with current trust and time.
    pub fn new(catalog: &'a Catalog<'a>, profile: Profile, p: &Principal) -> Result<Self, Refused> {
        if p.app() != catalog.app() {
            return Err(Refused);
        }
        Ok(Self {
            catalog,
            profile,
            credential: p.binding(),
            stage: Stage::Start,
            seen: BTreeSet::new(),
            frames: 0,
        })
    }

    /// Process one complete serial frame. The host authenticates and reserves
    /// capacity before calling. Strip the line terminator only. A notification
    /// has no reply. No subsequent calls are allowed after an ambiguous result.
    pub fn process(
        &mut self,
        p: &Principal,
        bytes: &[u8],
        host: &mut impl Endpoint,
    ) -> Result<Option<Vec<u8>>, Closed> {
        if self.stage == Stage::Closed
            || p.binding() != self.credential
            || self.frames >= MAX_REQUESTS * 2
            || bytes.len() > MAX_BYTES
            || bytes.contains(&b'\n')
            || bytes.contains(&b'\r')
        {
            self.stage = Stage::Closed;
            return Err(Closed);
        }
        self.frames += 1;
        // If a trusted handler panics and the host catches it, do not let
        // the channel continue after an effect of unknown status.
        let stage = std::mem::replace(&mut self.stage, Stage::Closed);
        let msg = parse(bytes).map_err(|_| Closed)?;
        self.message(p, &msg, host, stage)
    }

    fn message(
        &mut self,
        p: &Principal,
        msg: &Value,
        host: &mut impl Endpoint,
        stage: Stage,
    ) -> Result<Option<Vec<u8>>, Closed> {
        if !exact(msg, &["jsonrpc", "id", "method", "params"])
            || msg["jsonrpc"] != "2.0"
            || !msg["method"].is_string()
        {
            return Err(Closed);
        }
        let method = msg["method"].as_str().ok_or(Closed)?;
        let empty = json!({});
        let params = msg.get("params").unwrap_or(&empty);
        let Some(id) = msg.get("id") else {
            self.stage = if method == "notifications/initialized"
                && stage == Stage::Announced
                && *params == empty
            {
                Stage::Ready
            } else {
                stage
            };
            return Ok(None);
        };
        if !valid_id(id) || self.seen.len() >= MAX_REQUESTS {
            return Err(Closed);
        }
        let new_id = self.seen.insert(id.to_string());
        let mut next = stage;
        let reply = if !new_id {
            problem(id, -32600)
        } else if !params.is_object() {
            problem(id, -32602)
        } else {
            match self.respond(p, method, params, host, &mut next) {
                Ok(mut response) => {
                    if self.profile == Profile::PerRequest {
                        response["resultType"] = json!("complete");
                        response["_meta"][SERVER] = self.info();
                        if method != "tools/call" {
                            response["ttlMs"] = json!(0);
                            response["cacheScope"] = json!("private");
                        }
                    }
                    json!({"jsonrpc":"2.0","id":id,"result":response})
                }
                Err(Fault::Rpc(code)) => problem(id, code),
                Err(Fault::Closed) => return Err(Closed),
            }
        };
        let bytes = serde_json::to_vec(&reply).map_err(|_| Closed)?;
        parse(&bytes).map_err(|_| Closed)?;
        self.stage = next;
        Ok(Some(bytes))
    }

    fn info(&self) -> Value {
        json!({"name":self.catalog.app(),"version":env!("CARGO_PKG_VERSION")})
    }

    fn respond(
        &self,
        p: &Principal,
        method: &str,
        params: &Value,
        host: &mut impl Endpoint,
        next: &mut Stage,
    ) -> Result<Value, Fault> {
        let modern = self.profile == Profile::PerRequest;
        metadata(params, modern, method == "tools/call").map_err(Fault::Rpc)?;
        if !modern {
            if method == "initialize" {
                if *next != Stage::Start {
                    return Err(Fault::Rpc(-32600));
                }
                if !exact(params, &["protocolVersion", "capabilities", "clientInfo"])
                    || !params["capabilities"].is_object()
                    || !identity(&params["clientInfo"])
                {
                    return Err(Fault::Rpc(-32602));
                }
                if !params["protocolVersion"]
                    .as_str()
                    .is_some_and(|v| OLD.contains(&v))
                {
                    return Err(Fault::Rpc(-32022));
                }
            } else if *next != Stage::Ready && method != "ping" {
                return Err(Fault::Rpc(-32000));
            }
        }
        if method == "tools/call" {
            return match action(self.catalog, p, params).and_then(|(call, attempt)| match attempt {
                None => host.execute(call),
                Some(key) => host.execute_bound_read(call, key),
            }) {
                Ok(value) => Ok(success(value)?),
                Err(reason) => Ok(refused(reason)?),
            };
        }
        match method {
            "initialize" if !modern => (),
            "server/discover" if modern => (),
            "ping" if !modern => (),
            "tools/list" => (),
            _ => return Err(Fault::Rpc(-32601)),
        }
        // One bounded, private page. Unknown cursors and continuations are closed.
        if method != "initialize" && !exact(params, &["_meta"]) {
            return Err(Fault::Rpc(-32602));
        }
        let candidates: Vec<_> = self.catalog.eligible(p).map(|(h, _)| h).collect();
        let visible = host.visible(p, &candidates).map_err(|_| Fault::Closed)?;
        if visible.is_empty() || visible.iter().any(|n| self.catalog.select(p, n).is_none()) {
            return Err(Fault::Closed);
        }
        match method {
            "initialize" => {
                *next = Stage::Announced;
                Ok(
                    json!({"protocolVersion":params["protocolVersion"],"serverInfo":self.info(),
                    "capabilities":{"tools":{"listChanged":false}}}),
                )
            }
            "ping" => Ok(json!({})),
            "server/discover" => Ok(json!({"capabilities":{"tools":{}},"supportedVersions":[NEW]})),
            _ => {
                let list = self
                    .catalog
                    .eligible(p)
                    .filter_map(|(h, v)| visible.contains(h.rule.tool).then_some(v))
                    .collect::<Vec<_>>();
                Ok(json!({"tools":list}))
            }
        }
    }
}
enum Fault {
    Rpc(i32),
    Closed,
}
impl From<Closed> for Fault {
    fn from(_: Closed) -> Self {
        Self::Closed
    }
}
