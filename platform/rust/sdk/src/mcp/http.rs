//! Stateless HTTP binding for server-to-server MCP.
//!
//! Mount behind a trusted HTTP implementation. It must enforce the HTTPS
//! authority, HTTP framing, request rate, header and body limits, deadlines
//! and cancellation before buffering. Retain duplicate headers. Never
//! forward cookies or browser Origin. No sessions, redirects, implicit
//! version changes or authentication via a query string.
//!
//! This binding uses POST and one JSON message per request. It authenticates
//! every request. The older profile takes its revision from initialization
//! or from an explicit header. The per-request profile also verifies method
//! and name mirrors. Use [super::Session] for a serial stream instead.
//!
//! [Endpoint] still owns the transaction, live authorization, current
//! writer check and recovery. Admission ends only after the synchronous
//! handler settles. Keep speculative work out of detached tasks.
use super::{
    Call, Catalog, Endpoint, Failure, Handler, NEW, OLD, Output, Principal, Profile, Refused,
    Session, Stage,
};
use crate::{
    admission::{Gate, Identified, Permit},
    auth::{
        Verifier,
        window::{StartError, Window},
    },
    geometry::Address,
    wire::{MAX_BYTES, exact, parse},
};
use serde_json::Value;
use std::collections::BTreeSet;

/// Input after an HTTP server has validated the host, transport and framing.
/// Reject undecodable bytes before construction. Keep the original path,
/// query and header multiplicity, including names with different casing.
pub struct Incoming<'a> {
    /// Actual HTTP method.
    pub method: &'a str,
    /// Request target with no URL decoding or normalization.
    pub path_and_query: &'a str,
    /// Field lines before combination. Never log these.
    pub headers: &'a [(&'a str, &'a str)],
    /// Original decoded request bytes. Cap at [MAX_BYTES] in the HTTP host.
    pub body: &'a [u8],
}

/// A bounded HTTP reply. An uncertain effect can produce an empty 5xx.
/// Never resubmit a change merely because its response was lost.
pub struct Response {
    status: u16,
    body: Vec<u8>,
}
impl Response {
    fn empty(status: u16) -> Self {
        Self {
            status,
            body: Vec::new(),
        }
    }
    /// HTTP status. A 200 RPC result can itself contain a refusal.
    pub const fn status(&self) -> u16 {
        self.status
    }
    /// Copy all headers exactly. Keep private replies out of caches.
    pub fn headers(&self) -> impl Iterator<Item = (&'static str, &'static str)> {
        let special = match self.status {
            200 => Some(("content-type", "application/json")),
            401 => Some(("www-authenticate", r#"Bearer error="invalid_token""#)),
            405 => Some(("allow", "POST")),
            _ => None,
        };
        [
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
        ]
        .into_iter()
        .chain(special)
    }
    /// Opaque body for the authenticated caller. Never log or reuse it.
    pub fn body(&self) -> &[u8] {
        &self.body
    }
}

struct Headers<'a> {
    token: &'a str,
    version: Option<&'a str>,
    method: Option<&'a str>,
    operation: Option<&'a str>,
}

fn field_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)
}
fn media(value: &str) -> bool {
    let mut parts = value.split(';').map(str::trim);
    parts
        .next()
        .is_some_and(|v| v.eq_ignore_ascii_case("application/json"))
        && parts
            .next()
            .is_none_or(|v| v.eq_ignore_ascii_case("charset=utf-8"))
        && parts.next().is_none()
}
fn headers<'a>(input: &Incoming<'a>) -> Result<Headers<'a>, u16> {
    if input.method != "POST" {
        return Err(405);
    }
    if input.body.len() > MAX_BYTES {
        return Err(413);
    }
    if input.headers.len() > 64 {
        return Err(431);
    }
    let mut remaining = 32_768usize;
    let (mut token, mut version, mut method, mut operation) = (None, None, None, None);
    let mut typed = false;
    let mut fields = BTreeSet::new();
    for &(key, value) in input.headers {
        if key.is_empty()
            || key.len() > 128
            || !key.bytes().all(field_char)
            || value.len() > 16 * 1024
            || !value.is_ascii()
            || value.bytes().any(|b| b.is_ascii_control())
        {
            return Err(400);
        }
        remaining = remaining
            .checked_sub(key.len() + value.len())
            .ok_or(431u16)?;
        let lower = key.to_ascii_lowercase();
        if !fields.insert(lower.clone()) {
            return Err(400);
        }
        match lower.as_str() {
            "authorization" => {
                let (scheme, raw) = value.split_once(' ').ok_or(401u16)?;
                if !scheme.eq_ignore_ascii_case("bearer")
                    || raw.is_empty()
                    || raw.bytes().any(|b| b.is_ascii_whitespace() || b == b',')
                {
                    return Err(401);
                }
                token = Some(raw);
            }
            "content-type" if media(value) => typed = true,
            "content-type" | "content-encoding" => return Err(415),
            "content-length" if value != input.body.len().to_string() => return Err(400),
            "origin"
            | "cookie"
            | "proxy-authorization"
            | "admetos-internal-route"
            | "x-http-method-override" => return Err(403),
            "mcp-protocol-version" => version = Some(value),
            "mcp-method" => method = Some(value),
            "mcp-name" => operation = Some(value),
            s if s.starts_with("mcp-") => return Err(400),
            _ => (),
        }
    }
    if !typed {
        return Err(415);
    }
    Ok(Headers {
        token: token.ok_or(401u16)?,
        version,
        method,
        operation,
    })
}
impl Headers<'_> {
    fn matches(&self, profile: Profile, msg: &Value) -> bool {
        let Some(method) = msg["method"].as_str() else {
            return false;
        };
        if !exact(msg, &["jsonrpc", "method", "params", "id"])
            || msg["jsonrpc"] != "2.0"
            || msg.get("id").is_some_and(|id| !super::valid_id(id))
        {
            return false;
        }
        match profile {
            Profile::Handshake => {
                if self.method.is_some() || self.operation.is_some() {
                    return false;
                }
                if method == "initialize" {
                    let Some(v) = msg["params"]["protocolVersion"].as_str() else {
                        return false;
                    };
                    return msg.get("id").is_some()
                        && OLD.contains(&v)
                        && self.version.is_none_or(|t| t == v);
                }
                if self.version.is_none_or(|v| !OLD.contains(&v)) {
                    return false;
                }
                if method == "notifications/initialized" {
                    return msg.get("id").is_none()
                        && msg
                            .get("params")
                            .is_none_or(|p| p.as_object().is_some_and(|o| o.is_empty()));
                }
                matches!(method, "ping" | "tools/list" | "tools/call") && msg.get("id").is_some()
            }
            Profile::PerRequest => {
                if self.version != Some(NEW)
                    || self.method != Some(method)
                    || msg.get("id").is_none()
                    || msg["params"]["_meta"][super::VERSION] != NEW
                {
                    return false;
                }
                match method {
                    "tools/call" => self
                        .operation
                        .is_some_and(|n| !n.is_empty() && msg["params"]["name"] == n),
                    "server/discover" | "tools/list" => self.operation.is_none(),
                    _ => false,
                }
            }
        }
    }
}
/// Mount one product and one revision family at a fixed route. Use a
/// shared [Gate] across requests. The host chooses the route from trusted
/// configuration and verifies it against its registered MCP URL.
pub struct Server<'a> {
    path: &'a str,
    catalog: &'a Catalog<'a>,
    gate: &'a Gate,
    profile: Profile,
}

impl<'a> Server<'a> {
    /// A strict absolute path with literal, nonempty ASCII segments.
    pub fn new(
        path: &'a str,
        catalog: &'a Catalog<'a>,
        gate: &'a Gate,
        profile: Profile,
    ) -> Result<Self, Refused> {
        if path.len() > 512
            || !path.strip_prefix('/').is_some_and(|s| {
                s.split('/').all(|c| {
                    !c.is_empty()
                        && !matches!(c, "." | "..")
                        && c.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
                })
            })
        {
            return Err(Refused);
        }
        Ok(Self {
            path,
            catalog,
            gate,
            profile,
        })
    }

    /// Use a clock that returns Unix milliseconds or [Refused] on
    /// cancellation or deadline. The owner must recheck it under lock.
    /// The host must catch any panic as an unknown outcome.
    pub fn handle(
        &self,
        request: Incoming<'_>,
        verifier: &Verifier,
        clock: impl Fn() -> Result<u64, Refused>,
        host: &mut impl Endpoint,
    ) -> Response {
        self.handle_at(request, verifier, clock, host, None)
    }

    // A status service reads current record policy even for discovery.
    // Give it one host assignment for every owner-touching message.
    pub(crate) fn handle_at(
        &self,
        request: Incoming<'_>,
        verifier: &Verifier,
        clock: impl Fn() -> Result<u64, Refused>,
        host: &mut impl Endpoint,
        assigned: Option<Address<'_>>,
    ) -> Response {
        match self.dispatch(request, verifier, clock, host, assigned) {
            Ok(Some(body)) => Response { status: 200, body },
            Ok(None) => Response::empty(202),
            Err(status) => Response::empty(status),
        }
    }
    fn dispatch(
        &self,
        request: Incoming<'_>,
        verifier: &Verifier,
        clock: impl Fn() -> Result<u64, Refused>,
        host: &mut impl Endpoint,
        assigned: Option<Address<'_>>,
    ) -> Result<Option<Vec<u8>>, u16> {
        if request.path_and_query != self.path {
            return Err(404);
        }
        let pending = self.gate.prepare().map_err(|_| 429u16)?;
        let checked = headers(&request)?;
        let (mut window, p) =
            Window::open(verifier, clock, checked.token).map_err(|why| match why {
                StartError::Token => 401u16,
                StartError::Clock => 503u16,
            })?;
        let mut channel = Session::new(self.catalog, self.profile, &p).map_err(|_| 403u16)?;
        let slot = pending.identify(p.workspace()).map_err(|_| 429u16)?;
        let msg = parse(request.body).map_err(|_| 400u16)?;
        if !checked.matches(self.profile, &msg) {
            return Err(400);
        }
        // No shared sessions. A legacy request past initialization carries
        // the selected revision in its own header. All grants are fresh.
        let stage = if self.profile == Profile::Handshake && msg["method"] != "initialize" {
            Stage::Ready
        } else {
            Stage::Start
        };
        let mut bound = Bound {
            slot: Some(slot),
            assigned,
            host,
        };
        window.confirm(&p).map_err(|_| 503u16)?;
        let result = channel
            .message(&p, &msg, &mut bound, stage)
            .map_err(|_| 503u16)?;
        window.confirm(&p).map_err(|_| 503u16)?;
        Ok(result)
    }
}

// Generic control messages consume only the workspace budget. In an
// assigned service, visibility also consults the owner of one record.
// A request can reach that owner at most once.
struct Bound<'a, 'b, E> {
    slot: Option<Identified<'a>>,
    assigned: Option<Address<'a>>,
    host: &'b mut E,
}
impl<'a, E: Endpoint> Bound<'a, '_, E> {
    fn reserve<'s>(&mut self, address: Address<'s>) -> Result<Permit<'s>, Failure>
    where
        'a: 's,
    {
        if let Some(assigned) = self.assigned {
            if assigned.workspace() != address.workspace() {
                return Err(Failure::Forbidden);
            }
            if assigned != address {
                return Err(Failure::InvalidArgument);
            }
        }
        let charge = self
            .slot
            .take()
            .ok_or(Failure::Capacity)?
            .enter(address.subject().as_str())
            .map_err(|_| Failure::Capacity)?;
        if charge.route().address() != address {
            return Err(Failure::Forbidden);
        }
        Ok(charge)
    }

    fn execute_once(&mut self, call: Call<'_>, attempt: Option<&str>) -> Result<Output, Failure> {
        let _permit = self.reserve(call.request().address())?;
        match attempt {
            Some(id) => self.host.execute_bound_read(call, id),
            None => self.host.execute(call),
        }
    }
}
impl<E: Endpoint> Endpoint for Bound<'_, '_, E> {
    fn visible(
        &mut self,
        p: &Principal,
        tools: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        let _permit = match self.assigned {
            Some(key) if key.workspace().as_str() == p.workspace() => {
                Some(self.reserve(key).map_err(|_| Refused)?)
            }
            Some(_) => return Err(Refused),
            None => None,
        };
        self.host.visible(p, tools)
    }
    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure> {
        self.execute_once(call, None)
    }
    fn execute_bound_read(&mut self, call: Call<'_>, attempt: &str) -> Result<Output, Failure> {
        self.execute_once(call, Some(attempt))
    }
}
