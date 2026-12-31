//! Accounts' back-channel logout profile. Only an end-of-session signal.
//!
//! Pin the expected OAuth client id at deployment. Require authenticated
//! transport, a dedicated route, one POST and bounded, unmodified input.
//! Acknowledge only after committing an idempotent session withdrawal, even
//! if local sign-in has not completed yet. Never use a notice to sign in.

use super::{
    Arc, Key, Kind, MAX_INTEGER, Principal, Purpose, Refused, Signed, Verifier, exact, text,
};
use crate::wire::name;

/// Required event member in the Accounts logout token.
pub const LOGOUT_EVENT: &str = "http://schemas.openid.net/event/backchannel-logout";
/// Longest accepted Accounts logout-token lifetime, in seconds.
pub const LOGOUT_LIFETIME: u64 = 120;

/// Authenticated instruction to end a single issuer session at one client.
/// Scope durable records by application, issuer, client and session. The
/// subject must agree. A new authorization requires a new session id.
/// No token material or identifiers are printed by Debug.
pub struct Logout {
    issuer: String,
    app: String,
    client: String,
    subject: String,
    session: String,
    token_id: String,
    checked: u64,
    expires: u64,
    kid: String,
    key: Arc<Key>,
}
impl std::fmt::Debug for Logout {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Logout([redacted])")
    }
}
impl Logout {
    /// Issuer from trusted configuration.
    pub fn issuer(&self) -> &str {
        &self.issuer
    }
    /// The application served by this verifier.
    pub fn app(&self) -> &str {
        &self.app
    }
    /// Exact OAuth audience. This differs from an API audience.
    pub fn client_id(&self) -> &str {
        &self.client
    }
    /// Accounts subject.
    pub fn subject(&self) -> &str {
        &self.subject
    }
    /// Session to end. Never substitute a user id.
    pub fn session_id(&self) -> &str {
        &self.session
    }
    /// Token identifier for an optional additional private replay ledger.
    pub fn token_id(&self) -> &str {
        &self.token_id
    }
    /// Signed key id for use with durable revocation records.
    pub fn key_id(&self) -> &str {
        &self.kid
    }

    /// Match one authenticated direct person. A fresh token in the same
    /// issuer session is covered as well. Currency is a separate check.
    pub fn ends(&self, p: &Principal) -> bool {
        matches!(p.kind(), Kind::Person(_))
            && p.issuer() == self.issuer
            && p.app() == self.app
            && p.client_id() == self.client
            && p.id() == self.subject
            && p.session_id() == Some(self.session.as_str())
    }
}

impl Verifier {
    /// Verify the original, sole form field emitted by Accounts. The host
    /// enforces POST, request bounds, a single content type, no encoding and
    /// a trusted target. Compact JWTs need no form escapes. Reject aliases,
    /// additional fields and combined values. The time is in Unix seconds.
    pub fn verify_logout_form(
        &self,
        client: &str,
        content_type: &str,
        body: &[u8],
        now: u64,
    ) -> Result<Logout, Refused> {
        if content_type.len() > 128
            || !content_type.is_ascii()
            || content_type.bytes().any(|c| c.is_ascii_control())
            || body.len() > 24 * 1024
        {
            return Err(Refused);
        }
        let mut pieces = content_type.split(';').map(str::trim);
        if !pieces
            .next()
            .is_some_and(|v| v.eq_ignore_ascii_case("application/x-www-form-urlencoded"))
            || pieces.next().is_some_and(|v| {
                !v.eq_ignore_ascii_case("charset=utf-8")
                    && !v.eq_ignore_ascii_case("charset=\"utf-8\"")
            })
            || pieces.next().is_some()
        {
            return Err(Refused);
        }
        let raw = std::str::from_utf8(body)
            .map_err(|_| Refused)?
            .strip_prefix("logout_token=")
            .ok_or(Refused)?;
        self.verify_logout(client, raw, now)
    }

    /// Verify a compact logout token with the same live Accounts keys as
    /// the access verifier. Use a configured OAuth client id. The strict
    /// profile requires both sid and sub, a single audience, explicit expiry,
    /// the one empty event and no additional claims. No future issue time.
    pub fn verify_logout(&self, client: &str, compact: &str, now: u64) -> Result<Logout, Refused> {
        let Signed { kid, key, data } =
            self.signed(compact, now, Purpose::Logout).ok_or(Refused)?;
        let issued = data["iat"].as_u64().ok_or(Refused)?;
        let expires = data["exp"].as_u64().ok_or(Refused)?;
        if !name(client, 200)
            || !exact(
                &data,
                &["iss", "aud", "sub", "sid", "iat", "exp", "jti", "events"],
            )
            || data["aud"].as_str() != Some(client)
            || issued > now
            || expires <= now
            || expires > MAX_INTEGER
            || expires - issued > LOGOUT_LIFETIME
            || !exact(&data["events"], &[LOGOUT_EVENT])
            || !data["events"][LOGOUT_EVENT]
                .as_object()
                .is_some_and(|v| v.is_empty())
        {
            return Err(Refused);
        }
        Ok(Logout {
            issuer: self.issuer.clone(),
            app: self.resource.id.clone(),
            client: client.to_owned(),
            subject: text(&data, "sub", 200).ok_or(Refused)?.to_owned(),
            session: text(&data, "sid", 200).ok_or(Refused)?.to_owned(),
            token_id: text(&data, "jti", 256).ok_or(Refused)?.to_owned(),
            checked: now,
            expires,
            kid,
            key: Arc::clone(key),
        })
    }

    /// Require this again inside the withdrawal transaction. A key change,
    /// retirement, rollback or expired window requires a fresh decision.
    pub fn logout_current(&self, signal: &Logout, now: u64) -> bool {
        now >= signal.checked
            && now < signal.expires
            && signal.issuer == self.issuer
            && signal.app == self.resource.id
            && self
                .active(&signal.kid, now)
                .is_some_and(|k| Arc::ptr_eq(k, &signal.key))
    }
}
