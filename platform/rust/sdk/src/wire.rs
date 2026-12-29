//! Bounded JSON for incoming application messages. Duplicate names are
//! rejected after JSON unescaping, before any value can shadow another.

use serde::de::{DeserializeSeed, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::Value;
use std::fmt;

/// Maximum size of the original UTF-8 message, in bytes.
pub const MAX_BYTES: usize = 512 * 1024;
/// Largest exact integer in the shared JavaScript representation.
pub const MAX_INTEGER: u64 = (1 << 53) - 1;
const MAX_DEPTH: u8 = 48;
const MAX_NODES: usize = 100_000;

/// Refusal without parser internals, names or application content.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidMessage;
impl fmt::Display for InvalidMessage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Invalid Admetos message")
    }
}
impl std::error::Error for InvalidMessage {}

/// Parse one complete message, rejecting malformed Unicode, duplicate keys,
/// excessive structure, and numbers outside the shared safe range.
/// Validate its domain shape separately. Verify signatures on the original bytes.
pub fn parse(raw: &[u8]) -> Result<Value, InvalidMessage> {
    if raw.len() > MAX_BYTES {
        return Err(InvalidMessage);
    }
    let mut reader = serde_json::Deserializer::from_slice(raw);
    let mut left = MAX_NODES;
    let value = Node {
        depth: 0,
        left: &mut left,
    }
    .deserialize(&mut reader)
    .map_err(|_| InvalidMessage)?;
    reader.end().map_err(|_| InvalidMessage)?;
    Ok(value)
}

struct Node<'a> {
    depth: u8,
    left: &'a mut usize,
}

impl<'de> DeserializeSeed<'de> for Node<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        if self.depth > MAX_DEPTH || *self.left == 0 {
            return Err(D::Error::custom(InvalidMessage));
        }
        *self.left -= 1;
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Node<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("bounded JSON")
    }
    fn visit_unit<E: Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_bool<E: Error>(self, v: bool) -> Result<Value, E> {
        Ok(Value::Bool(v))
    }
    fn visit_str<E: Error>(self, v: &str) -> Result<Value, E> {
        Ok(Value::String(v.to_owned()))
    }
    fn visit_u64<E: Error>(self, v: u64) -> Result<Value, E> {
        if v > MAX_INTEGER {
            return Err(E::custom(InvalidMessage));
        }
        Ok(v.into())
    }
    fn visit_i64<E: Error>(self, v: i64) -> Result<Value, E> {
        if v.unsigned_abs() > MAX_INTEGER {
            return Err(E::custom(InvalidMessage));
        }
        Ok(v.into())
    }
    fn visit_f64<E: Error>(self, v: f64) -> Result<Value, E> {
        if !v.is_finite() || v.abs() > MAX_INTEGER as f64 {
            return Err(E::custom(InvalidMessage));
        }
        Ok(v.into())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut elements: A) -> Result<Value, A::Error> {
        let mut output = Vec::new();
        while let Some(child) = elements.next_element_seed(Node {
            depth: self.depth + 1,
            left: self.left,
        })? {
            output.push(child);
        }
        Ok(Value::Array(output))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut fields: A) -> Result<Value, A::Error> {
        let mut output = serde_json::Map::new();
        while let Some(key) = fields.next_key::<String>()? {
            if output.contains_key(&key) || key.starts_with("$serde_json::private::") {
                return Err(A::Error::custom(InvalidMessage));
            }
            let value = fields.next_value_seed(Node {
                depth: self.depth + 1,
                left: self.left,
            })?;
            output.insert(key, value);
        }
        Ok(Value::Object(output))
    }
}

/// Validate a name without normalizing characters or changing case.
pub(crate) fn name(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= 3 * limit
        && !value.chars().any(|c| c.is_control())
        && value.encode_utf16().count() <= limit
}

pub(crate) fn exact(value: &Value, fields: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.keys().all(|k| fields.contains(&k.as_str())))
}

pub(crate) fn text<'a>(value: &'a Value, key: &str, limit: usize) -> Option<&'a str> {
    value.get(key)?.as_str().filter(|s| name(s, limit))
}

/// Canonical v1 UTF-8 JSON, with ECMAScript number spellings and UTF-16
/// property ordering. Strings retain their original normalization. Arrays
/// retain their original order. Wide integer types are refused, never rounded.
///
/// Use [parse] for untrusted input. A pre-parsed tree cannot tell us if the
/// original had duplicate keys. The standalone canonicalizer can reproduce
/// finite binary64 interop values such as 1e21. The inbound profile is narrower.
pub fn canonical(value: &Value) -> Result<String, InvalidMessage> {
    let mut writer = Canonical {
        bytes: String::new(),
        remaining: MAX_NODES,
    };
    writer.append(value, 0)?;
    Ok(writer.bytes)
}

/// Lowercase SHA-256 of canonical JSON, with the shared prefix. This is a
/// correlation value. It does not authenticate a sender or authorize a write.
pub fn arguments_hash(value: &Value) -> Result<String, InvalidMessage> {
    Ok(hash_bytes(canonical(value)?.as_bytes()))
}

pub(crate) fn hash_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{}", hex_lower(&Sha256::digest(bytes)))
}

pub(crate) fn hex_lower(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(char::from(ALPHABET[usize::from(b >> 4)]));
        out.push(char::from(ALPHABET[usize::from(b & 15)]));
    }
    out
}

struct Canonical {
    bytes: String,
    remaining: usize,
}

impl Canonical {
    fn push(&mut self, s: &str) -> Result<(), InvalidMessage> {
        if s.len() > MAX_BYTES - self.bytes.len() {
            return Err(InvalidMessage);
        }
        self.bytes.push_str(s);
        Ok(())
    }

    fn quoted(&mut self, s: &str) -> Result<(), InvalidMessage> {
        if s.len() > MAX_BYTES - self.bytes.len() {
            return Err(InvalidMessage);
        }
        self.push(&serde_json::to_string(s).map_err(|_| InvalidMessage)?)
    }

    fn append(&mut self, v: &Value, depth: u8) -> Result<(), InvalidMessage> {
        if depth > MAX_DEPTH || self.remaining == 0 {
            return Err(InvalidMessage);
        }
        self.remaining -= 1;
        match v {
            Value::Null => self.push("null"),
            Value::Bool(b) => self.push(if *b { "true" } else { "false" }),
            Value::String(s) => self.quoted(s),
            Value::Number(n) => {
                if n.as_i64().is_some_and(|i| i.unsigned_abs() > MAX_INTEGER)
                    || n.as_u64().is_some_and(|i| i > MAX_INTEGER)
                {
                    return Err(InvalidMessage);
                }
                let f = n.as_f64().filter(|v| v.is_finite()).ok_or(InvalidMessage)?;
                self.push(ryu_js::Buffer::new().format_finite(f))
            }
            Value::Array(list) => {
                if list.len() > self.remaining {
                    return Err(InvalidMessage);
                }
                self.push("[")?;
                for (index, child) in list.iter().enumerate() {
                    if index != 0 {
                        self.push(",")?;
                    }
                    self.append(child, depth + 1)?;
                }
                self.push("]")
            }
            Value::Object(map) => {
                if map.len() > self.remaining {
                    return Err(InvalidMessage);
                }
                self.push("{")?;
                let mut budget = MAX_BYTES - self.bytes.len();
                for key in map.keys() {
                    if key.starts_with("$serde_json::private::") {
                        return Err(InvalidMessage);
                    }
                    budget = budget.checked_sub(key.len()).ok_or(InvalidMessage)?;
                }
                let mut pairs: Vec<_> = map.iter().collect();
                pairs.sort_unstable_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
                for (i, (k, child)) in pairs.iter().enumerate() {
                    if i != 0 {
                        self.push(",")?;
                    }
                    self.quoted(k)?;
                    self.push(":")?;
                    self.append(child, depth + 1)?;
                }
                self.push("}")
            }
        }
    }
}

pub(crate) fn natural(v: &Value) -> Option<u64> {
    v.as_u64().filter(|&n| n <= MAX_INTEGER)
}

pub(crate) fn positive(v: &Value) -> Option<u64> {
    natural(v).filter(|&n| n > 0)
}

pub(crate) fn digest(value: &str) -> bool {
    value.len() == 71
        && value.strip_prefix("sha256:").is_some_and(|s| {
            s.bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
        })
}

pub(crate) fn operation_key(value: &str) -> bool {
    (1..=200).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_' | b':'))
}

pub(crate) fn tool(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
}

pub(crate) fn utc(s: &str) -> bool {
    use time::{OffsetDateTime, format_description::well_known::Rfc3339};
    if !s.is_ascii() || !s.ends_with('Z') || s.as_bytes().get(10) != Some(&b'T') {
        return false;
    }
    if s.len() == 17 {
        return OffsetDateTime::parse(&format!("{}:00Z", &s[..16]), &Rfc3339).is_ok();
    }
    if s.len() < 20
        || s.len() > 128
        || &s[17..19] == "60"
        || (s.len() > 20 && s.as_bytes()[19] != b'.')
    {
        return false;
    }
    OffsetDateTime::parse(s, &Rfc3339).is_ok()
}

pub(crate) fn nonce_hex() -> Result<String, InvalidMessage> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| InvalidMessage)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(hex_lower(&bytes))
}

pub(crate) fn uuid_v4(v: &str) -> bool {
    v.len() == 36
        && v.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_digit() || matches!(b, b'a'..=b'f'),
        })
}
