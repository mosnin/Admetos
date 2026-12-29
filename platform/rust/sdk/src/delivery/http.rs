//! HTTP messages for a single publication. Plug in the host's own
//! transport. Pin independent HTTPS origins by [Target] and use only the
//! supplied path. Refuse redirects, proxies outside policy, cookies,
//! transparent retries, ambiguous headers and unbounded bodies.
//!
//! A request and its reply handle form a pair. Keep them together. Observe
//! [Request::deadline_ms], a host cancellation signal and a monotonic
//! timeout through the last response byte. Emit only the target, status,
//! duration and trace id to protected logs. Never log a request or response.
//! Call [TokenReply::advance] and [BusReply::settle] back at the writer.
//! Network I/O belongs outside the transaction.
use super::*;
use crate::{geometry::AppId, wire::hex_lower};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use zeroize::Zeroizing;

/// Limit on each decoded response, enforced first in the transport.
pub const MAX_RESPONSE: usize = 64 * 1024;
/// Maximum credential lifetime set by Accounts for client credentials.
pub const MACHINE_LIFETIME: u64 = 300;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
/// Only two named services. No untrusted URL, path, query or fragment.
pub enum Target {
    /// The product's configured Accounts issuer.
    Accounts,
    /// Its independently configured event bus.
    Events,
}

/// Load from the trusted product host. Do not forward a person or agent token.
pub struct Credentials {
    app: String,
    basic: Zeroizing<String>,
}

fn encode(dest: &mut String, text: &str, component: bool) {
    const HEX: &[u8] = b"0123456789ABCDEF";
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.*".contains(&b) || component && b"!'()~".contains(&b) {
            dest.push(char::from(b));
        } else if b == b' ' {
            dest.push('+');
        } else {
            dest.push('%');
            dest.push(char::from(HEX[(b >> 4) as usize]));
            dest.push(char::from(HEX[(b & 15) as usize]));
        }
    }
}
impl Credentials {
    /// Encode the registered client id and secret as Accounts expects.
    /// Supply the independently registered app id for this private client.
    pub fn new(app: &str, client_id: &str, secret: &str) -> Result<Self, InvalidMessage> {
        AppId::new(app).map_err(|_| InvalidMessage)?;
        if !name(client_id, 256) || !name(secret, 1024) {
            return Err(InvalidMessage);
        }
        let mut pair = Zeroizing::new(String::with_capacity(
            3 * (client_id.len() + secret.len()) + 1,
        ));
        encode(&mut pair, client_id, true);
        pair.push(':');
        encode(&mut pair, secret, true);
        if pair.len() > 6000 {
            return Err(InvalidMessage);
        }
        let mut basic = Zeroizing::new(String::with_capacity(8010));
        basic.push_str("Basic ");
        STANDARD.encode_string(pair.as_bytes(), &mut basic);
        Ok(Self {
            app: app.into(),
            basic,
        })
    }
}

/// A single POST. Consume it in a trusted transport. Never replay.
#[must_use]
pub struct Request {
    target: Target,
    authorization: Zeroizing<String>,
    body: Zeroizing<Vec<u8>>,
    deadline: u64,
    parent: String,
}
impl Request {
    /// Select an independently configured host by service.
    pub const fn target(&self) -> Target {
        self.target
    }
    /// Append exactly this absolute path to the trusted origin.
    pub const fn path(&self) -> &'static str {
        match self.target {
            Target::Accounts => "/oauth2/token",
            Target::Events => "/v1/events",
        }
    }
    /// Value for the Content-Type header. Always accept JSON.
    pub const fn content_type(&self) -> &'static str {
        match self.target {
            Target::Accounts => "application/x-www-form-urlencoded",
            Target::Events => "application/json",
        }
    }
    /// Sensitive value for the authorization header of **this request only**.
    pub fn authorization(&self) -> &str {
        &self.authorization
    }
    /// W3C trace context generated locally. Never includes record fields.
    pub fn traceparent(&self) -> &str {
        &self.parent
    }
    /// Exact bytes to send, once.
    pub fn body(&self) -> &[u8] {
        &self.body
    }
    /// Exclusive deadline in Unix milliseconds. Reduce further for caller deadlines.
    pub const fn deadline_ms(&self) -> u64 {
        self.deadline
    }
}
fn trace_parent(trace: &str) -> Result<String, InvalidMessage> {
    let mut bytes = [0; 8];
    getrandom::fill(&mut bytes).map_err(|_| InvalidMessage)?;
    if bytes == [0; 8] {
        return Err(InvalidMessage);
    }
    Ok(format!("00-{trace}-{}-01", hex_lower(&bytes)))
}

/// Non-cloneable receipt for one credential request.
pub struct TokenReply {
    mint: Mint,
    started: u64,
    deadline: u64,
    trace: String,
}
/// A message that may be released only after a successful writer commit.
pub struct Dispatch {
    send: Submission,
    bearer: Zeroizing<String>,
    until: u64,
    trace: String,
}
/// Non-cloneable receipt for one POST to Events.
pub struct BusReply {
    send: Submission,
    started: u64,
    deadline: u64,
}

fn deadline(lease: &Lease, now: u64, until: u64) -> Result<u64, InvalidMessage> {
    if now < lease.time || now >= lease.until || now >= until {
        return Err(InvalidMessage);
    }
    Ok(lease.until.min(until).min(now + CALL_TIMEOUT_MS))
}

impl Mint {
    /// After commit only. Send the request once and keep its paired handle.
    /// The installation fixes the workspace. No caller can widen the scope.
    pub fn request(
        self,
        credentials: &Credentials,
        now: u64,
    ) -> Result<(Request, TokenReply), InvalidMessage> {
        let deadline = deadline(&self.0, now, MAX_INTEGER)?;
        if self.0.app != credentials.app {
            return Err(InvalidMessage);
        }
        let mut form = String::from("grant_type=client_credentials&org=");
        encode(&mut form, &self.0.org, false);
        form.push_str("&resource=urn%3Aadmetos%3Aevents&scope=events%3Apublish");
        let trace = nonce_hex()?;
        let request = Request {
            target: Target::Accounts,
            authorization: credentials.basic.clone(),
            body: Zeroizing::new(form.into_bytes()),
            deadline,
            parent: trace_parent(&trace)?,
        };
        Ok((
            request,
            TokenReply {
                mint: self,
                started: now,
                deadline,
                trace,
            },
        ))
    }
}

// Accounts emits expires_at as well as expires_in. The fake bus omits
// expires_at. If present it must be an integer, never null.
fn absolute<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    u64::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Token<'a> {
    access_token: &'a str,
    token_type: &'a str,
    scope: &'a str,
    expires_in: u64,
    #[serde(default, deserialize_with = "absolute")]
    expires_at: Option<u64>,
}

fn token(bytes: &[u8], start: u64, now: u64) -> Option<(Zeroizing<String>, u64)> {
    if bytes.len() > MAX_RESPONSE || bytes.iter().find(|c| !c.is_ascii_whitespace()) != Some(&b'{')
    {
        return None;
    }
    let token: Token<'_> = serde_json::from_slice(bytes).ok()?;
    let value = token.access_token;
    let b64 = value.trim_end_matches('=');
    if token.scope != "events:publish"
        || !token.token_type.eq_ignore_ascii_case("Bearer")
        || !(1..=MACHINE_LIFETIME).contains(&token.expires_in)
        || value.len() > 16_384
        || b64.is_empty()
        || !b64
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~+/".contains(&b))
    {
        return None;
    }
    let mut until = (start + token.expires_in * 1000).min(MAX_INTEGER);
    if let Some(exp) = token.expires_at {
        let ms = exp.checked_mul(1000)?;
        if ms > MAX_INTEGER {
            return None;
        }
        until = until.min(ms)
    }
    if now >= until {
        return None;
    }
    let mut bearer = Zeroizing::new(String::with_capacity(7 + value.len()));
    bearer.push_str("Bearer ");
    bearer.push_str(value);
    Some((bearer, until))
}

fn observed<'a>(response: Response<'a>, start: u64, now: u64, end: u64) -> Response<'a> {
    if now < start
        || now >= end
        || matches!(response,Response::Http{body,..} if body.len()>MAX_RESPONSE)
    {
        Response::Lost
    } else {
        response
    }
}
impl TokenReply {
    /// In a fresh owner transaction. Re-validate current access after the
    /// Accounts call and before releasing anything for Events. The transport
    /// authenticates the issuer and ensures the reply is its JSON response.
    pub fn advance(
        self,
        o: &Observation<'_>,
        access: Authority<'_>,
        response: Response<'_>,
    ) -> Result<Step<Dispatch>, InvalidMessage> {
        let response = observed(response, self.started, o.now, self.deadline);
        let credential = match response {
            Response::Http {
                status: 200, body, ..
            } => token(body, self.started, o.now),
            _ => None,
        };
        let Some((bearer, until)) = credential else {
            return match self.mint.failed(o, response)? {
                Step::Store(state) => Ok(Step::Store(state)),
                Step::Superseded => Ok(Step::Superseded),
                Step::Proceed(never) => match never {},
            };
        };
        self.mint.0.check(o, access, |lease| Dispatch {
            send: Submission(lease),
            bearer,
            until,
            trace: self.trace,
        })
    }
}
impl Dispatch {
    /// After commit. Honor the deadline at the actual transport too. The
    /// event's bytes, id and idempotency key remain identical across retries.
    pub fn request(self, now: u64) -> Result<(Request, BusReply), InvalidMessage> {
        let deadline = deadline(&self.send.0, now, self.until)?;
        let bytes = self.send.event();
        let mut body = Vec::with_capacity(bytes.len() + 13);
        body.extend_from_slice(br#"{"events":["#);
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"]}");
        let request = Request {
            target: Target::Events,
            authorization: self.bearer,
            body: Zeroizing::new(body),
            deadline,
            parent: trace_parent(&self.trace)?,
        };
        Ok((
            request,
            BusReply {
                send: self.send,
                started: now,
                deadline,
            },
        ))
    }
}
impl BusReply {
    /// Settle in another writer transaction. Treat a late response as
    /// ambiguous and keep the original event for recovery.
    pub fn settle(
        self,
        o: &Observation<'_>,
        response: Response<'_>,
    ) -> Result<Settlement, InvalidMessage> {
        self.send
            .settle(o, observed(response, self.started, o.now, self.deadline))
    }
}
