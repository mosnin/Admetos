//! Ephemeral test issuer shared by the local example and the integration tests.
//! Never install this key set in a real verifier. This module is absent from
//! both runtime libraries. The signing key never leaves this process.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use p256::{
    ecdsa::{Signature, SigningKey, signature::Signer},
    elliptic_curve::Generate,
};
use serde_json::{Value, json};
use zeroize::Zeroizing;

pub const ISSUER: &str = "https://accounts.example.invalid";
pub const APP: &str = "field-notes";
pub const ORG: &str = "org_example1";
pub const USER: &str = "usr_0000000001";
pub const AGENT: &str = "agt_example1";
pub const TEAM: &str = "tem_00000000000000000000000001";
pub const CLIENT: &str = "field-web";
pub const GOVERN: &str = "govern-sample";

pub struct Local {
    key: SigningKey,
    kid: &'static str,
}

impl Local {
    pub fn fresh(kid: &'static str) -> Self {
        Self {
            key: SigningKey::try_generate().expect("OS randomness required for tests"),
            kid,
        }
    }

    pub fn keys(&self) -> Value {
        let point = self.key.verifying_key().to_sec1_point(false);
        json!({"keys":[{"kty":"EC","crv":"P-256","kid":self.kid,"use":"sig","alg":"ES256",
            "x":B64.encode(point.x().unwrap()),"y":B64.encode(point.y().unwrap())}]})
    }

    pub fn header(&self) -> Value {
        json!({"alg":"ES256","typ":"at+jwt","kid":self.kid})
    }

    pub fn sign(&self, claims: &Value) -> Zeroizing<String> {
        assert_eq!(claims["iss"], ISSUER);
        self.sign_test_bytes(
            &serde_json::to_vec(&self.header()).unwrap(),
            &serde_json::to_vec(claims).unwrap(),
        )
    }

    pub fn sign_test_bytes(&self, header: &[u8], body: &[u8]) -> Zeroizing<String> {
        let mut raw = Zeroizing::new(format!("{}.{}", B64.encode(header), B64.encode(body)));
        let signature: Signature = self.key.sign(raw.as_bytes());
        raw.push('.');
        raw.push_str(&B64.encode(signature.to_bytes()));
        raw
    }
}

pub fn person(at: u64, session: &str) -> Value {
    json!({"iss":ISSUER,"client_id":CLIENT,"azp":CLIENT,"app":APP,
        "aud":[format!("urn:admetos:app:{APP}"),format!("{ISSUER}/oauth2/userinfo")],
        "iat":at,"exp":at+900,"jti":format!("person-{session}-{at}"),"sid":session,
        "sub":USER,"scope":"openid context:read context:write",
        "org":{"id":ORG,"slug":"demo","name":"Example","role":"member",
            "membershipVersion":3,"teams":[TEAM]}})
}

pub fn agent(at: u64) -> Value {
    json!({"iss":ISSUER,"client_id":GOVERN,"app":"govern",
        "aud":format!("urn:admetos:app:{APP}"),"iat":at,"exp":at+300,
        "jti":format!("agent-{at}"),"sub":format!("agent:{AGENT}"),
        "agent":{"id":AGENT,"name":"Example assistant"},
        "scope":"context:read context:write",
        "org":{"id":ORG,"slug":"demo","name":"Example","role":"agent"}})
}
