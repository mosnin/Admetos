use super::{Error, HOME_BITS};
use core::{cmp::Ordering, fmt};

/// A v1 coordinate. Display produces the private placement name, e.g. `v1/735204`.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct Home(u32);

impl Home {
    /// Validate an externally supplied coordinate.
    pub const fn new(value: u32) -> Result<Self, Error> {
        if value < (1 << HOME_BITS) {
            Ok(Self(value))
        } else {
            Err(Error::Home)
        }
    }

    /// Numeric home, suitable for indexing a histogram.
    pub const fn get(self) -> u32 {
        self.0
    }
}

impl fmt::Display for Home {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "v1/{:06x}", self.0)
    }
}

/// A validated workspace, preserving exact Unicode spelling.
/// Comparisons use UTF-16 code units, as required for v1 range ordering.
#[derive(Clone, Copy, Eq, PartialEq, Hash)]
pub struct Workspace<'a>(&'a str);

impl<'a> Workspace<'a> {
    /// Apply the platform limit in UTF-16 units, with a cheap UTF-8 length bound first.
    pub fn new(id: &'a str) -> Result<Self, Error> {
        if id.is_empty()
            || id.len() > 3 * 128
            || id.bytes().any(|b| b.is_ascii_control())
            || id.encode_utf16().count() > 128
        {
            return Err(Error::Workspace);
        }
        Ok(Self(id))
    }
    /// The original, case-sensitive identifier.
    pub const fn as_str(self) -> &'a str {
        self.0
    }
}

impl fmt::Debug for Workspace<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Workspace(..)")
    }
}

impl Ord for Workspace<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0.encode_utf16().cmp(other.0.encode_utf16())
    }
}
impl PartialOrd for Workspace<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// A manifest slug of two to forty ASCII characters.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct AppId<'a>(&'a str);

impl<'a> AppId<'a> {
    /// Validate the application segment.
    pub fn new(id: &'a str) -> Result<Self, Error> {
        let valid = (2..=40).contains(&id.len())
            && id.as_bytes()[0].is_ascii_lowercase()
            && !id.ends_with('-')
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if valid {
            Ok(Self(id))
        } else {
            Err(Error::Application)
        }
    }
    /// The original slug.
    pub const fn as_str(self) -> &'a str {
        self.0
    }
}

/// A record URN. Audience URNs cannot be record subjects.
#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct Subject<'a> {
    raw: &'a str,
    app: AppId<'a>,
    kind: &'a str,
    id: &'a str,
}

impl<'a> Subject<'a> {
    /// Parse `urn:admetos:<app>:<kind>:<id>` in full, without URL decoding.
    pub fn new(raw: &'a str) -> Result<Self, Error> {
        if raw.len() > 256 {
            return Err(Error::Subject);
        }
        let rest = raw.strip_prefix("urn:admetos:").ok_or(Error::Subject)?;
        let (name, tail) = rest.split_once(':').ok_or(Error::Subject)?;
        let app = AppId::new(name).map_err(|_| Error::Subject)?;
        let (kind, id) = tail.split_once(':').ok_or(Error::Subject)?;
        if !(1..=40).contains(&kind.len())
            || !kind.as_bytes()[0].is_ascii_lowercase()
            || !kind
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            || !(1..=128).contains(&id.len())
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-'))
        {
            return Err(Error::Subject);
        }
        Ok(Self { raw, app, kind, id })
    }
    /// The complete record URN.
    pub const fn as_str(self) -> &'a str {
        self.raw
    }
    /// Owning application named in the subject.
    pub const fn app(self) -> AppId<'a> {
        self.app
    }
    /// Registered kind name, prior to checking a particular manifest.
    pub const fn kind(self) -> &'a str {
        self.kind
    }
    /// Application-specific record identifier.
    pub const fn id(self) -> &'a str {
        self.id
    }
}

impl fmt::Debug for Subject<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Subject(..)")
    }
}

/// A verified placement for one exact record, ordered by home, workspace and subject.
/// Two records with the same home remain different keys.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct Address<'a> {
    home: Home,
    workspace: Workspace<'a>,
    subject: Subject<'a>,
}

impl<'a> Address<'a> {
    /// Validate the two inputs and compute the coordinate.
    pub fn new(workspace: &'a str, subject: &'a str) -> Result<Self, Error> {
        Ok(Self::from_parts(
            Workspace::new(workspace)?,
            Subject::new(subject)?,
        ))
    }
    /// Compute a coordinate for previously validated inputs.
    pub fn from_parts(workspace: Workspace<'a>, subject: Subject<'a>) -> Self {
        Self {
            home: coordinate(workspace, subject),
            workspace,
            subject,
        }
    }
    /// Refuse a wire address whose declared home differs from the recomputed value.
    pub fn checked(workspace: &'a str, subject: &'a str, claimed: u32) -> Result<Self, Error> {
        let address = Self::new(workspace, subject)?;
        if address.home != Home::new(claimed)? {
            return Err(Error::Scope);
        }
        Ok(address)
    }
    /// Placement hint for this exact key.
    pub const fn home(self) -> Home {
        self.home
    }
    /// Complete workspace identifier.
    pub const fn workspace(self) -> Workspace<'a> {
        self.workspace
    }
    /// Complete object name.
    pub const fn subject(self) -> Subject<'a> {
        self.subject
    }
}

/// Compute the placement hint. Retain the full key at the data and permission boundaries.
pub fn home_of(org_id: &str, subject: &str) -> Result<Home, Error> {
    Ok(Address::new(org_id, subject)?.home())
}

struct Lanes(u32, u32);

impl Lanes {
    const START: Self = Self(0x811c_9dc5, 0x0100_0193);
    #[inline]
    fn mix(&mut self, unit: u32) {
        self.0 = (self.0 ^ unit).wrapping_mul(0x0100_0193);
        self.1 = (self.1 ^ unit).wrapping_mul(0x5bd1_e995);
    }
}

/// Placement lanes for v1 synthetic directory names. Format with sixteen
/// lowercase hex digits. This non-unique routing hint is unsuitable for
/// authentication, content integrity or choosing which actor owns a record.
pub fn placement_lanes(text: &str) -> u64 {
    let mut lanes = Lanes::START;
    for unit in text.encode_utf16() {
        lanes.mix(u32::from(unit));
    }
    u64::from(lanes.0) << 32 | u64::from(lanes.1)
}

// Stream JSON.stringify([workspace, subject]) as UTF-16 code units. The workspace
// grammar already excludes every JSON control character. Only two escapes remain.
// The subject grammar admits only an ASCII subset without any escaping. Every
// wrapping operation here is part of the v1 load distribution rule.
#[inline]
fn coordinate(workspace: Workspace<'_>, subject: Subject<'_>) -> Home {
    let mut lanes = Lanes::START;
    let mut mix = |unit: u32| lanes.mix(unit);
    mix(91);
    mix(34);
    for value in workspace.0.encode_utf16() {
        if value == 34 || value == 92 {
            mix(92);
        }
        mix(u32::from(value));
    }
    mix(34);
    mix(44);
    mix(34);
    for value in subject.raw.bytes() {
        mix(u32::from(value));
    }
    mix(34);
    mix(93);
    let mut x = lanes.0 ^ lanes.1.rotate_left(13);
    x = (x ^ (x >> 16)).wrapping_mul(0x85eb_ca6b);
    x = (x ^ (x >> 13)).wrapping_mul(0xc2b2_ae35);
    Home((x ^ (x >> 16)) >> (32 - HOME_BITS))
}
