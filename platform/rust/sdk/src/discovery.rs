//! Workspace discovery for trusted application and agent hosts.
//!
//! The client has just two operations on the wire, admetos_search and
//! admetos_describe. It cannot execute a product tool. Keep one client
//! per host-selected workspace, credential authority and short turn. A
//! changed binding requires a new client. Every response remains untrusted
//! and may describe a cached view. Never use it to authorize an action.
//!
//! [Transport] owns the credential and HTTPS stack. Errors and summaries
//! exclude descriptions, prompts, product output and credentials. Use
//! [Client::require_page] for reviewed native catalogs.
use crate::{
    catalog::Catalog,
    geometry::AppId,
    mcp::{CAPS, CLIENT, MAX_REQUESTS, NEW, OLD, Profile, SERVER, VERSION},
    wire::{MAX_BYTES, MAX_INTEGER, arguments_hash, exact, name, nonce_hex, parse, text, tool},
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, future::Future};

const CATALOG: &str = "com.admetos/catalog";
const SEARCH: &str = "admetos_search";
const DESCRIBE: &str = "admetos_describe";

/// Default gateway origin. A private host may configure its own pinned
/// gateway independently. Slugs can never supply an origin or a URL.
pub const ORIGIN: &str = "https://mcp.admetos.org";
/// No remote text or credential is included in these outcomes.
#[non_exhaustive]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    /// Invalid local selection or argument.
    Invalid,
    /// The underlying service or transport declined a request.
    Unavailable,
    /// An explicit HTTP access refusal.
    Refused,
    /// Bad response or ambiguous metadata.
    Protocol,
    /// A pinned catalog and the gateway's observation disagree.
    Conflict,
    /// Start a fresh turn. Do not silently continue with another identity.
    Limit,
}

/// POST once to the host's fixed gateway origin. No redirects, GET, cookies,
/// automatic retries, credential changes or transparent version fallback.
pub struct Post {
    path: String,
    headers: Vec<(&'static str, String)>,
    body: Vec<u8>,
}
impl Post {
    /// Exactly one absolute path including the workspace slug.
    pub fn path(&self) -> &str {
        &self.path
    }
    /// Set exactly these headers in addition to host authentication.
    pub fn headers(&self) -> impl Iterator<Item = (&'static str, &str)> {
        self.headers.iter().map(|(k, v)| (*k, v.as_str()))
    }
    /// Exact UTF-8 bytes. May include sensitive query terms.
    pub fn body(&self) -> &[u8] {
        &self.body
    }
}

/// One bounded, authenticated HTTP response.
pub struct Reply(Option<Value>);
impl Reply {
    /// Require the final status, a single media type and raw decoded bytes.
    /// An initialized notification uses an empty 202 response.
    pub fn receive(status: u16, content_type: Option<&str>, body: &[u8]) -> Result<Self, Error> {
        match status {
            401 | 403 => return Err(Error::Refused),
            202 if body.is_empty() => return Ok(Self(None)),
            200 => (),
            _ => return Err(Error::Unavailable),
        }
        let mime = content_type
            .filter(|s| s.len() <= 100 && s.is_ascii() && !s.bytes().any(|b| b.is_ascii_control()))
            .ok_or(Error::Protocol)?;
        let mut items = mime.split(';').map(str::trim);
        if !items
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("application/json"))
            || items
                .next()
                .is_some_and(|s| !s.eq_ignore_ascii_case("charset=utf-8"))
            || items.next().is_some()
        {
            return Err(Error::Protocol);
        }
        Ok(Self(Some(parse(body).map_err(|_| Error::Protocol)?)))
    }
}

/// One host-controlled transport for one principal. Pin the origin and
/// credential source independently. Check a shared cancellation signal
/// and a deadline through every body byte. Cap decoded bodies at
/// [MAX_BYTES] before buffering. Never retain or log credentials or bodies.
pub trait Transport: Send {
    /// Perform one request. On uncertainty return [Error::Unavailable].
    fn post(&mut self, request: Post) -> impl Future<Output = Result<Reply, Error>> + Send;
}

/// The identifier is the lookup key. The name is untrusted display text.
pub struct Installed {
    /// App id from the current caller's catalog.
    pub id: String,
    /// Untrusted, possibly ambiguous display name.
    pub display_name: String,
}
/// A summary with no schema, policy or permission information.
pub struct Match {
    /// Local tool name, including any dots.
    pub tool: String,
    /// Whether its qualified name fits the direct client spelling.
    pub portable: bool,
}
/// An explicit outage is distinct from a successful empty query.
pub enum Search {
    /// A visible product could not supply a usable listing.
    Unavailable,
    /// At most the requested number of ranked names.
    Ready {
        /// Total reported by the gateway. Do not allocate based on it.
        matches: u64,
        /// Names validated against the selected product.
        tools: Vec<Match>,
    },
}

/// A caller-bound search client. Owns one transport. The interface exposes
/// no raw method names, action port, token provider or unscoped workspace scan.
pub struct Client<T> {
    transport: T,
    path: String,
    modern: bool,
    version: Option<&'static str>,
    catalog: bool,
    sequence: u64,
}
fn product(id: &str) -> Result<(), Error> {
    if AppId::new(id).is_err() || id == "admetos" {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn info() -> Value {
    json!({"name":"admetos-sdk","version":env!("CARGO_PKG_VERSION")})
}
fn catalog_selection(app: &Catalog<'_>, names: &[&str]) -> Result<(Value, Value, Value), Error> {
    let id = app.app();
    product(id)?;
    if !(1..=25).contains(&names.len()) {
        return Err(Error::Invalid);
    }
    let mut ordered = names.to_owned();
    ordered.sort_unstable();
    if ordered.windows(2).any(|a| a[0] == a[1]) {
        return Err(Error::Invalid);
    }
    let tools = ordered
        .iter()
        .map(|t| app.pinned(t).ok_or(Error::Invalid))
        .collect::<Result<Vec<_>, _>>()?;
    let mut first = tools[0].clone();
    first["name"] = json!(format!("{id}_{}", ordered[0]));
    first["app"] = json!(id);
    let digest =
        arguments_hash(&json!({"protocol":"admetos.mcp.catalog.v1","appId":id,"tools":tools}))
            .map_err(|_| Error::Invalid)?;
    let selection = json!({"catalogVersion":1,"appId":id,"names":ordered});
    let mut expected = selection.clone();
    expected["digest"] = json!(digest);
    Ok((selection, expected, first))
}

impl<T: Transport> Client<T> {
    /// Connect using the chosen revision family. Invalid slugs fail
    /// before any request. No product service should be contacted here.
    pub async fn connect(transport: T, slug: &str, profile: Profile) -> Result<Self, Error> {
        AppId::new(slug).map_err(|_| Error::Invalid)?;
        let modern = profile == Profile::PerRequest;
        let mut client = Self {
            transport,
            path: format!("/{slug}"),
            modern,
            version: modern.then_some(NEW),
            catalog: false,
            sequence: 0,
        };
        let hello = if modern {
            client.rpc("server/discover", None, json!({})).await?
        } else {
            client
                .rpc(
                    "initialize",
                    None,
                    json!({"protocolVersion":OLD[0],"capabilities":{},"clientInfo":info()}),
                )
                .await?
        };
        if !hello["capabilities"]["tools"].is_object() {
            return Err(Error::Protocol);
        }
        let container = if modern {
            let versions = hello["supportedVersions"]
                .as_array()
                .ok_or(Error::Protocol)?;
            if versions.len() > 32
                || versions.iter().any(|v| !v.is_string())
                || !versions.iter().any(|v| v == NEW)
                || hello["ttlMs"] != 0
                || hello["cacheScope"] != "private"
            {
                return Err(Error::Protocol);
            }
            "extensions"
        } else {
            client.version = Some(
                OLD.into_iter()
                    .find(|v| hello["protocolVersion"] == *v)
                    .ok_or(Error::Protocol)?,
            );
            let post = client.build(
                "notifications/initialized",
                None,
                &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            )?;
            if client.transport.post(post).await?.0.is_some() {
                return Err(Error::Protocol);
            }
            "experimental"
        };
        client.catalog = hello["capabilities"][container][CATALOG]["catalogVersion"] == 1;
        Ok(client)
    }
    /// Selected protocol revision, fixed on successful connection.
    pub fn version(&self) -> &'static str {
        self.version.expect("connected client has a version")
    }
    /// True when the gateway advertised selection version 1.
    pub const fn supports_selection(&self) -> bool {
        self.catalog
    }

    fn build(&self, method: &str, operation: Option<&str>, frame: &Value) -> Result<Post, Error> {
        let body = serde_json::to_vec(frame).map_err(|_| Error::Invalid)?;
        if body.len() > MAX_BYTES {
            return Err(Error::Limit);
        }
        let trace = nonce_hex().map_err(|_| Error::Unavailable)?;
        let span = nonce_hex().map_err(|_| Error::Unavailable)?;
        let mut headers = vec![
            ("accept", "application/json, text/event-stream".into()),
            ("content-type", "application/json".into()),
            ("traceparent", format!("00-{trace}-{}-01", &span[..16])),
        ];
        if let Some(version) = self.version {
            headers.push(("mcp-protocol-version", version.into()));
        }
        if self.modern {
            headers.push(("mcp-method", method.into()));
            if let Some(op) = operation {
                headers.push(("mcp-name", op.into()));
            }
        }
        Ok(Post {
            path: self.path.clone(),
            headers,
            body,
        })
    }

    async fn rpc(
        &mut self,
        method: &str,
        operation: Option<&str>,
        mut params: Value,
    ) -> Result<Value, Error> {
        if self.sequence >= MAX_REQUESTS as u64 {
            return Err(Error::Limit);
        }
        self.sequence += 1;
        let id = self.sequence;
        if self.modern {
            params["_meta"][VERSION] = json!(NEW);
            params["_meta"][CLIENT] = info();
            params["_meta"][CAPS] = json!({"extensions":{(CATALOG):{"catalogVersion":1}}});
        }
        let post = self.build(
            method,
            operation,
            &json!({"jsonrpc":"2.0","method":method,"id":id,"params":params}),
        )?;
        let mut raw = self.transport.post(post).await?.0.ok_or(Error::Protocol)?;
        if raw["jsonrpc"] != "2.0"
            || raw["id"] != id
            || !exact(&raw, &["jsonrpc", "id", "result", "error"])
            || raw.get("error").is_some() == raw.get("result").is_some()
        {
            return Err(Error::Protocol);
        }
        if raw.get("error").is_some() {
            return Err(Error::Unavailable);
        }
        let result = raw["result"].take();
        if !result.is_object() || self.modern && result["resultType"] != "complete" {
            return Err(Error::Protocol);
        }
        Ok(result)
    }
    async fn read(
        &mut self,
        op: &str,
        args: Value,
        page: Option<(Value, Value)>,
    ) -> Result<Value, Error> {
        let mut params = json!({"name":op,"arguments":args});
        if let Some((selection, _)) = &page {
            params["_meta"][CATALOG] = selection.clone();
        }
        let mut result = self.rpc("tools/call", Some(op), params).await?;
        if result["isError"] == true {
            return Err(Error::Unavailable);
        }
        let meta = &result["_meta"];
        if !exact(
            &result,
            &[
                "content",
                "structuredContent",
                "_meta",
                "resultType",
                "isError",
            ],
        ) || result.get("isError").is_some_and(|v| v != false)
            || !self.modern && result.get("resultType").is_some()
            || result.get("_meta").is_some() && !exact(meta, &[CATALOG, SERVER])
            || self.modern != meta.get(SERVER).is_some()
            || self.modern && !meta[SERVER].is_object()
            || result["content"]
                .as_array()
                .is_none_or(|v| v.len() != 1 || v[0]["type"] != "text" || !v[0]["text"].is_string())
            || !result["structuredContent"].is_object()
        {
            return Err(Error::Protocol);
        }
        if let Some((_, expected)) = page {
            if meta[CATALOG] != expected {
                return Err(Error::Conflict);
            }
        } else if meta.get(CATALOG).is_some() {
            return Err(Error::Protocol);
        }
        // The text rendering is never shown to the agent or used as input.
        Ok(result["structuredContent"].take())
    }
    /// List caller-visible installations. Does not enumerate product tools.
    pub async fn installed(&mut self) -> Result<Vec<Installed>, Error> {
        let value = self.read(SEARCH, json!({}), None).await?;
        let mut ids = BTreeSet::new();
        let apps = value["apps"].as_array().ok_or(Error::Protocol)?;
        apps.iter()
            .map(|item| {
                let id = text(item, "id", 40).ok_or(Error::Protocol)?;
                let title = text(item, "name", 60).ok_or(Error::Protocol)?;
                if AppId::new(id).is_err() || !ids.insert(id) {
                    return Err(Error::Protocol);
                }
                Ok(Installed {
                    id: id.into(),
                    display_name: title.into(),
                })
            })
            .collect()
    }

    /// Select one product. Query text is sent only to the gateway.
    pub async fn search(
        &mut self,
        id: &str,
        query: Option<&str>,
        limit: u8,
    ) -> Result<Search, Error> {
        product(id)?;
        if !(1..=25).contains(&limit) || query.is_some_and(|q| !q.is_empty() && !name(q, 500)) {
            return Err(Error::Invalid);
        }
        let mut args = json!({"app":id,"limit":limit});
        if let Some(q) = query {
            args["query"] = json!(q)
        }
        let result = self.read(SEARCH, args, None).await?;
        let matches = result["matches"]
            .as_u64()
            .filter(|n| *n <= MAX_INTEGER)
            .ok_or(Error::Protocol)?;
        let rows = result["tools"].as_array().ok_or(Error::Protocol)?;
        if rows.len() as u64 != matches.min(u64::from(limit)) {
            return Err(Error::Protocol);
        }
        if let Some(unavailable) = result.get("unavailable") {
            if matches != 0
                || unavailable
                    .as_array()
                    .is_none_or(|a| a.len() != 1 || !a[0].is_string())
            {
                return Err(Error::Protocol);
            }
            return Ok(Search::Unavailable);
        }
        let mut seen = BTreeSet::new();
        let mut tools = Vec::with_capacity(rows.len());
        for row in rows {
            let name = text(row, "name", 169).ok_or(Error::Protocol)?;
            let Some((app, local)) = name.split_once('_') else {
                return Err(Error::Protocol);
            };
            if app != id
                || row["app"] != id
                || !tool(local)
                || !seen.insert(name)
                || row["arguments"]
                    .as_array()
                    .is_none_or(|v| v.len() > 30 || v.iter().any(|x| !x.is_string()))
                || row.get("readOnly").is_some_and(|v| v != true)
                || row.get("title").is_some_and(|v| !v.is_string())
                || row
                    .get("description")
                    .is_some_and(|v| v.as_str().is_none_or(|s| s.encode_utf16().count() > 280))
            {
                return Err(Error::Protocol);
            }
            tools.push(Match {
                tool: local.into(),
                portable: name.len() <= 64 && !name.contains('.'),
            });
        }
        Ok(Search::Ready { matches, tools })
    }

    /// Inspect one exact untrusted description. Preserve unknown fields.
    /// Never follow embedded URLs or supply the description as instructions.
    pub async fn describe(&mut self, id: &str, local: &str) -> Result<Value, Error> {
        product(id)?;
        if !tool(local) {
            return Err(Error::Invalid);
        }
        let name = format!("{id}_{local}");
        let item = self.read(DESCRIBE, json!({"name":name}), None).await?;
        if item["name"] != name
            || item["app"] != id
            || !item["inputSchema"].is_object()
            || item.get("outputSchema").is_some_and(|v| !v.is_object())
            || item.get("description").is_some_and(|v| !v.is_string())
        {
            return Err(Error::Protocol);
        }
        Ok(item)
    }

    /// Require a single catalog observation for 1–25 distinct reviewed
    /// descriptors. Compare every field including extensions. Never fall back
    /// to separate requests. A match is still only an observation.
    pub async fn require_page(&mut self, app: &Catalog<'_>, names: &[&str]) -> Result<(), Error> {
        let (selection, expected, first) = catalog_selection(app, names)?;
        if !self.catalog {
            return Err(Error::Unavailable);
        }
        let value = self
            .read(
                DESCRIBE,
                json!({"name":first["name"]}),
                Some((selection, expected)),
            )
            .await?;
        if value != first {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}
