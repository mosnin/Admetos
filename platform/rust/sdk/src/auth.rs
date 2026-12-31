//! Offline ES256 access and back-channel logout verification for installed apps.
//!
//! The caller supplies a **trusted** public Accounts key set from its own issuer,
//! an independently validated manifest projection, and a trusted clock. No
//! URL, key or consent decision is taken from the request. A [Principal] is
//! an authenticated assertion. It still needs current local authorization.
//!
//! Pin one verifier to each issuer and application. Rebuild its retirement
//! state from durable storage before admitting work after a restart. Hold the
//! key view stable and check durable revocations at the final writer boundary.

use crate::{
    geometry::{AppId, Workspace},
    scope::{Scope, Scopes},
    wire::{MAX_INTEGER, exact, parse, text},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier as _};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    sync::Arc,
};

mod checkpoint;
mod logout;
pub(crate) mod window;
pub use logout::{LOGOUT_EVENT, LOGOUT_LIFETIME, Logout};

enum Purpose {
    Access,
    Logout,
}
struct Signed<'a> {
    kid: String,
    key: &'a Arc<Key>,
    data: Value,
}
use checkpoint::{LIMIT, Marks, reference};

/// Default Accounts issuer. Requests never influence this choice.
pub const ACCOUNTS: &str = "https://accounts.admetos.org";
/// Maximum age of a trusted local key snapshot, in seconds.
pub const KEY_AGE: u64 = 120;
/// Maximum lifetime of an Accounts person access token.
pub const PERSON_LIFETIME: u64 = 900;
/// Maximum lifetime of a Govern agent access token.
pub const AGENT_LIFETIME: u64 = 300;

/// A deliberately content-free refusal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refused;
impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Admetos access refused")
    }
}
impl std::error::Error for Refused {}

/// Trusted subset of a checked v1 app declaration. This cannot approve a manifest.
pub struct Resource {
    id: String,
    audience: String,
    people: Scopes,
    agents: Scopes,
}

impl Resource {
    /// Agents are off unless their scopes are explicitly declared.
    pub fn new(app: &str, scopes: Scopes) -> Result<Self, Refused> {
        AppId::new(app).map_err(|_| Refused)?;
        if scopes.is_empty() {
            return Err(Refused);
        }
        Ok(Self {
            id: app.into(),
            audience: format!("urn:admetos:app:{app}"),
            people: scopes,
            agents: Scopes::default(),
        })
    }

    /// Restrict agent tokens to the non-personal subset the manifest offers.
    pub fn with_agents(mut self, agent_scopes: Scopes) -> Result<Self, Refused> {
        if !self.people.covers(agent_scopes) || agent_scopes.iter().any(Scope::personal) {
            return Err(Refused);
        }
        self.agents = agent_scopes;
        Ok(self)
    }
}

/// Admetos membership role. Machine and agent identities cannot acquire this type by verification.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Role {
    /// Workspace owner.
    Owner,
    /// Workspace administrator.
    Admin,
    /// Ordinary member.
    Member,
}

impl Role {
    /// Stable role spelling.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }
}

/// Subject kind assigned by the strict verifier.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Kind {
    /// Human, subject to membership and team checks.
    Person(Role),
    /// Govern identity acting as itself.
    Agent,
}

/// Private digest of this exact verified credential. Treat as sensitive.
/// A host can pin a reviewed credential to one lifetime without retaining a bearer.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct Binding([u8; 32]);

impl Binding {
    /// Binary form for a trusted, private store.
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
    /// Read a stored reference. The bytes cannot create a principal.
    pub const fn from_bytes(value: [u8; 32]) -> Self {
        Self(value)
    }
}

impl fmt::Debug for Binding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Binding(..)")
    }
}

/// Authenticated claims bound to one verifier. Contains no raw token.
/// Debug output is redacted. Expose only approved fields to a model.
pub struct Principal {
    key: Arc<Key>,
    kid: String,
    app: String,
    issuer: String,
    client: String,
    client_app: Option<String>,
    token_id: String,
    session_id: Option<String>,
    org: String,
    id: String,
    kind: Kind,
    teams: Vec<String>,
    version: Option<u64>,
    scopes: Scopes,
    issued: u64,
    expires: u64,
    checked: u64,
    binding: Binding,
}

impl fmt::Debug for Principal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Principal(..)")
    }
}

impl Principal {
    /// Target app, fixed by the verifier.
    pub fn app(&self) -> &str {
        &self.app
    }
    /// Origin of the trusted key set.
    pub fn issuer(&self) -> &str {
        &self.issuer
    }
    /// OAuth client that received the token. Never inferred from the actor.
    pub fn client_id(&self) -> &str {
        &self.client
    }
    /// Client application asserted by Accounts. Direct agents originate at Govern.
    pub fn client_app(&self) -> Option<&str> {
        self.client_app.as_deref()
    }
    /// Private identifier for issuer-side token invalidation, scoped to this issuer.
    /// Keep out of logs, responses and model context.
    pub fn token_id(&self) -> &str {
        &self.token_id
    }
    /// Private session reference for matching an independently authenticated
    /// logout. This field on its own never establishes an active session.
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }
    /// Workspace id, scoped by this issuer and application.
    pub fn workspace(&self) -> &str {
        &self.org
    }
    /// User id or the bare Govern agent id. Pair it with [Self::kind].
    pub fn id(&self) -> &str {
        &self.id
    }
    /// Verified subject type.
    pub const fn kind(&self) -> Kind {
        self.kind
    }
    /// Sorted, distinct membership at issuance. Empty for agents.
    pub fn teams(&self) -> &[String] {
        &self.teams
    }
    /// Membership counter stamped by Accounts, where present.
    pub const fn membership_version(&self) -> Option<u64> {
        self.version
    }
    /// Token scopes intersected with the application's declaration.
    pub const fn scopes(&self) -> Scopes {
        self.scopes
    }
    /// Signature key id. Compare against the durable retirement set in the transaction.
    pub fn key_id(&self) -> &str {
        &self.kid
    }
    /// Token issue time in Unix seconds.
    pub const fn issued_at(&self) -> u64 {
        self.issued
    }
    /// Exclusive expiry in Unix seconds.
    pub const fn expires_at(&self) -> u64 {
        self.expires
    }
    /// Reference for a previously granted credential. No authority by itself.
    pub const fn binding(&self) -> Binding {
        self.binding
    }
}

struct Key {
    bytes: [u8; 65],
    verifier: VerifyingKey,
}

pub(crate) fn team_list(values: &Value) -> Option<Vec<String>> {
    let mut teams = Vec::new();
    let list = values.as_array()?;
    if list.len() > 32 {
        return None;
    }
    for item in list {
        let team = item.as_str()?;
        let suffix = team.strip_prefix("tem_")?;
        if suffix.len() != 26
            || !suffix
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            || teams
                .last()
                .is_some_and(|last: &String| last.as_str() >= team)
        {
            return None;
        }
        teams.push(team.to_owned());
    }
    Some(teams)
}

pub(crate) fn agent_id(id: &str) -> bool {
    id.strip_prefix("agt_").is_some_and(|suffix| {
        (8..=64).contains(&suffix.len())
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

pub(crate) fn issuer_name(value: &str) -> bool {
    let Some(domain) = value.strip_prefix("https://") else {
        return false;
    };
    domain.len() <= 253
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn read_keys(input: &[u8]) -> Option<BTreeMap<String, Arc<Key>>> {
    if input.len() > 64 * 1024 {
        return None;
    }
    let value = parse(input).ok()?;
    let keys = value.get("keys")?.as_array()?;
    if !exact(&value, &["keys"]) || !(1..=32).contains(&keys.len()) {
        return None;
    }
    let mut result = BTreeMap::new();
    let mut seen = BTreeSet::new();
    for item in keys {
        let kid = text(item, "kid", 256)?;
        if !identifier(kid)
            || !exact(
                item,
                &[
                    "kid", "alg", "crv", "kty", "use", "key_ops", "x", "y", "ext",
                ],
            )
            || item.get("kty")? != "EC"
            || item.get("crv")? != "P-256"
            || item.get("alg").is_some_and(|v| v != "ES256")
            || item.get("use").is_some_and(|v| v != "sig")
            || item.get("ext").is_some_and(|v| !v.is_boolean())
        {
            return None;
        }
        if let Some(ops) = item.get("key_ops") {
            let ops = ops.as_array()?;
            if ops.len() != 1 || ops[0] != "verify" {
                return None;
            }
        }
        let x = URL_SAFE_NO_PAD.decode(text(item, "x", 43)?).ok()?;
        let y = URL_SAFE_NO_PAD.decode(text(item, "y", 43)?).ok()?;
        if x.len() != 32 || y.len() != 32 {
            return None;
        }
        let mut bytes = [0_u8; 65];
        bytes[0] = 4;
        bytes[1..33].copy_from_slice(&x);
        bytes[33..].copy_from_slice(&y);
        let verifier = VerifyingKey::from_sec1_bytes(&bytes).ok()?;
        if !seen.insert(bytes)
            || result
                .insert(kid.to_owned(), Arc::new(Key { bytes, verifier }))
                .is_some()
        {
            return None;
        }
    }
    Some(result)
}

/// Bounded verifier of ES256 Accounts access tokens. Key retrieval and
/// durable retirement storage belong to the trusted host.
pub struct Verifier {
    issuer: String,
    resource: Resource,
    keys: BTreeMap<String, Arc<Key>>,
    retired: Marks,
    material: Marks,
    refreshed: u64,
    enabled: bool,
    exhausted: bool,
}

impl Verifier {
    // Hosts may restrict either audience further. Never bind a verifier
    // whose acceptance rules extend beyond the reviewed declaration.
    pub(crate) fn within(&self, app: &str, people: Scopes, agents: Scopes) -> bool {
        let resource = &self.resource;
        resource.id == app
            && resource.people.intersection(people) == resource.people
            && resource.agents.intersection(agents) == resource.agents
    }

    /// Construct from an issuer pinned in deployment configuration, never from a bearer.
    /// Use [ACCOUNTS] or an equivalent trusted HTTPS origin with a lowercase host.
    /// The observation time is when the host retrieved this exact set, in Unix seconds.
    pub fn new(
        issuer: &str,
        resource: Resource,
        jwks: &[u8],
        observed: u64,
    ) -> Result<Self, Refused> {
        if !issuer_name(issuer) || observed > MAX_INTEGER {
            return Err(Refused);
        }
        let keys = read_keys(jwks).ok_or(Refused)?;
        Ok(Self {
            issuer: issuer.into(),
            resource,
            keys,
            retired: Marks::new(),
            material: Marks::new(),
            refreshed: observed,
            enabled: true,
            exhausted: false,
        })
    }

    /// Adopt a newer trusted snapshot. Invalid, old or ambiguous updates hold
    /// verification until a valid refresh. An absent key cannot be revived later.
    pub fn refresh(&mut self, jwks: &[u8], observed: u64) -> Result<(), Refused> {
        self.enabled = false;
        if observed <= self.refreshed || observed > MAX_INTEGER || self.exhausted {
            return Err(Refused);
        }
        // Retain the highest attempted observation even when its contents are
        // refused. No replay of an earlier snapshot can lift that hold.
        self.refreshed = observed;
        let mut next = read_keys(jwks).ok_or(Refused)?;
        for (kid, key) in &self.keys {
            if let Some(candidate) = next.get_mut(kid) {
                if candidate.bytes != key.bytes {
                    return Err(Refused);
                }
                *candidate = Arc::clone(key);
            }
        }
        let removed = self
            .keys
            .keys()
            .filter(|kid| !next.contains_key(*kid))
            .cloned()
            .collect::<Vec<_>>();
        for kid in removed {
            self.retire(&kid)?;
        }
        // Refuse a known retired key even if it appears with a different
        // label. Retirements for unknown ids still prevent later activation.
        next.retain(|kid, key| {
            !self.retired.contains(&reference(kid.as_bytes()))
                && !self.material.contains(&reference(&key.bytes))
        });
        if next.is_empty() {
            return Err(Refused);
        }
        self.keys = next;
        self.enabled = true;
        Ok(())
    }

    /// Apply a trusted retirement. Persist and restore these decisions across
    /// restarts. Exhausting the bounded local set closes this verifier.
    pub fn retire(&mut self, kid: &str) -> Result<(), Refused> {
        if self.exhausted
            || !identifier(kid)
            || (self.retired.len() >= LIMIT && !self.retired.contains(&reference(kid.as_bytes())))
        {
            self.exhausted = true;
            return Err(Refused);
        }
        if let Some(key) = self.keys.remove(kid) {
            self.material.insert(reference(&key.bytes));
        }
        self.retired.insert(reference(kid.as_bytes()));
        Ok(())
    }

    fn active(&self, kid: &str, now: u64) -> Option<&Arc<Key>> {
        if !self.enabled
            || self.exhausted
            || now > MAX_INTEGER
            || now.checked_sub(self.refreshed)? >= KEY_AGE
        {
            return None;
        }
        self.keys.get(kid)
    }

    /// Validate the exact single bearer value from the host's bounded request.
    /// Pass Unix seconds from a trusted clock. No I/O occurs during verification.
    pub fn verify(&self, compact: &str, now: u64) -> Result<Principal, Refused> {
        self.authenticate(compact, now).ok_or(Refused)
    }

    /// Reconfirm time and issuer-key freshness. This does not decide local authority.
    pub fn current(&self, subject: &Principal, now: u64) -> bool {
        now >= subject.checked
            && now < subject.expires
            && subject.app == self.resource.id
            && subject.issuer == self.issuer
            && self
                .active(&subject.kid, now)
                .is_some_and(|key| Arc::ptr_eq(key, &subject.key))
    }

    fn signed(&self, compact: &str, now: u64, purpose: Purpose) -> Option<Signed<'_>> {
        let expected = match purpose {
            Purpose::Access => "at+jwt",
            Purpose::Logout => "logout+jwt",
        };
        if compact.len() > 16_384 || !compact.is_ascii() {
            return None;
        }
        let (signed, signature) = compact.rsplit_once('.')?;
        let (protected, body) = signed.split_once('.')?;
        if protected.len() > 1024 || signature.len() != 86 || body.is_empty() || body.contains('.')
        {
            return None;
        }
        let header = parse(&URL_SAFE_NO_PAD.decode(protected).ok()?).ok()?;
        if !exact(&header, &["kid", "alg", "typ"])
            || header.get("alg")? != "ES256"
            || !header.get("typ")?.as_str()?.eq_ignore_ascii_case(expected)
        {
            return None;
        }
        let kid = text(&header, "kid", 256)?;
        let key = self.active(kid, now)?;
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(signature).ok()?).ok()?;
        key.verifier.verify(signed.as_bytes(), &signature).ok()?;
        let data = parse(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
        if data.get("iss")?.as_str()? != self.issuer {
            return None;
        }
        Some(Signed {
            kid: kid.to_owned(),
            key,
            data,
        })
    }

    fn authenticate(&self, compact: &str, now: u64) -> Option<Principal> {
        let Signed { kid, key, data } = self.signed(compact, now, Purpose::Access)?;
        if !exact(
            &data,
            &[
                "iss",
                "sub",
                "aud",
                "exp",
                "iat",
                "nbf",
                "jti",
                "client_id",
                "azp",
                "app",
                "scope",
                "org",
                "sid",
                "agent",
            ],
        ) {
            return None;
        }
        let token_id = text(&data, "jti", 256)?;
        let client_app = data.get("app").and_then(Value::as_str);
        let session_id = data.get("sid").and_then(Value::as_str);
        let expires = data.get("exp")?.as_u64()?;
        let issued = data.get("iat")?.as_u64()?;
        if expires <= now
            || expires <= issued
            || issued > now + 30
            || token_id.encode_utf16().count() < 8
        {
            return None;
        }
        if let Some(nbf) = data.get("nbf")
            && nbf.as_u64()? > now
        {
            return None;
        }
        let client = text(&data, "client_id", 256)?;
        if data.get("azp").is_some_and(|party| party != client) {
            return None;
        }
        let sub = text(&data, "sub", 128)?;
        let scopes: Scopes = text(&data, "scope", 2048)?.parse().ok()?;
        let org = data.get("org")?;
        if !exact(
            org,
            &["id", "slug", "name", "role", "membershipVersion", "teams"],
        ) {
            return None;
        }
        let workspace = text(org, "id", 128)?;
        Workspace::new(workspace).ok()?;
        AppId::new(text(org, "slug", 40)?).ok()?;
        text(org, "name", 200)?;
        let role = text(org, "role", 16)?;
        let agent = sub.starts_with("agent:") || role == "agent" || data.get("agent").is_some();
        if !self.accepts_audience(data.get("aud")?, agent, scopes) {
            return None;
        }

        let (kind, id, teams, version, offered) = if agent {
            let identity = data.get("agent")?;
            let id = text(identity, "id", 68)?;
            text(identity, "name", 200)?;
            if !exact(identity, &["id", "name"])
                || !agent_id(id)
                || sub.strip_prefix("agent:")? != id
                || role != "agent"
                || data.get("app")? != "govern"
                || data.get("sid").is_some()
                || org.get("membershipVersion").is_some()
                || org.get("teams").is_some()
                || expires - issued > AGENT_LIFETIME
                || !self.resource.agents.covers(scopes)
            {
                return None;
            }
            (Kind::Agent, id, Vec::new(), None, self.resource.agents)
        } else {
            if expires - issued > PERSON_LIFETIME || sub.starts_with("app:") {
                return None;
            }
            if data.get("app").is_some() {
                AppId::new(text(&data, "app", 40)?).ok()?;
            }
            if data.get("sid").is_some() {
                text(&data, "sid", 256)?;
            }
            let role = match role {
                "member" => Role::Member,
                "admin" => Role::Admin,
                "owner" => Role::Owner,
                _ => return None,
            };
            let version = match org.get("membershipVersion") {
                None => None,
                Some(v) => Some(v.as_u64().filter(|&n| n > 0)?),
            };
            let teams = match org.get("teams") {
                None => Vec::new(),
                Some(list) => team_list(list)?,
            };
            (
                Kind::Person(role),
                sub,
                teams,
                version,
                self.resource.people,
            )
        };
        let scopes = scopes.intersection(offered);
        if scopes.is_empty() {
            return None;
        }
        Some(Principal {
            key: Arc::clone(key),
            kid,
            app: self.resource.id.clone(),
            issuer: self.issuer.clone(),
            client: client.into(),
            client_app: client_app.map(str::to_owned),
            token_id: token_id.to_owned(),
            session_id: session_id.map(str::to_owned),
            org: workspace.into(),
            id: id.into(),
            kind,
            teams,
            version,
            scopes,
            issued,
            expires,
            checked: now,
            binding: Binding(Sha256::digest(compact.as_bytes()).into()),
        })
    }

    fn accepts_audience(&self, audience: &Value, agent: bool, scopes: Scopes) -> bool {
        let target = self.resource.audience.as_str();
        if let Some(value) = audience.as_str() {
            return value == target;
        }
        let Some(values) = audience.as_array() else {
            return false;
        };
        match values.as_slice() {
            [a] => a == target,
            [a, b] if !agent && scopes.contains(Scope::OpenId) => {
                let info = format!("{}/oauth2/userinfo", self.issuer);
                (a == target && b == info.as_str()) || (b == target && a == info.as_str())
            }
            _ => false,
        }
    }
}
