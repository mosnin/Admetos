//! Closed scope vocabulary from the Admetos manifest contract. The domain
//! of a token and the permissions of one operation are checked separately.

use core::{fmt, str::FromStr};

macro_rules! scopes {
    ($($variant:ident => $name:literal, $personal:literal;)*) => {
        /// One standard permission. Wire spelling is available through [Scope::name].
        #[derive(Clone, Copy, Debug, Eq, PartialEq, Hash, serde::Deserialize, serde::Serialize)]
        #[non_exhaustive]
        pub enum Scope {
            $(#[doc = $name] #[serde(rename = $name)] $variant,)*
        }
        impl Scope {
            /// All known permissions in platform declaration order.
            pub const ALL: &'static [Self] = &[$(Self::$variant,)*];
            /// Stable OAuth spelling.
            pub const fn name(self) -> &'static str {
                match self { $(Self::$variant => $name,)* }
            }
            /// A person-only permission cannot be delegated to an agent.
            pub const fn personal(self) -> bool {
                match self { $(Self::$variant => $personal,)* }
            }
        }
        impl FromStr for Scope {
            type Err = InvalidScope;
            fn from_str(value: &str) -> Result<Self, Self::Err> {
                match value { $($name => Ok(Self::$variant),)* _ => Err(InvalidScope) }
            }
        }
    }
}

scopes! {
    OpenId => "openid", true;
    Profile => "profile", true;
    Email => "email", true;
    OfflineAccess => "offline_access", true;
    OrgRead => "org:read", false;
    OrgAdmin => "org:admin", true;
    EventsPublish => "events:publish", false;
    EventsSubscribe => "events:subscribe", false;
    EventsRead => "events:read", false;
    ContextRead => "context:read", false;
    ContextWrite => "context:write", false;
    AgentsRead => "agents:read", false;
    AgentsAct => "agents:act", false;
    WalletRead => "wallet:read", false;
    WalletCharge => "wallet:charge", false;
    WalletGovern => "wallet:govern", false;
    CardsPay => "cards:pay", false;
    DriveRead => "drive:read", false;
    DriveWrite => "drive:write", false;
    DriveApp => "drive:app", false;
    RealtimeSubscribe => "realtime:subscribe", false;
    ConnectionsRead => "connections:read", false;
    ConnectionsUse => "connections:use", false;
    ResearchRead => "research:read", false;
    ResearchRun => "research:run", false;
    CatalogCall => "catalog:call", false;
    MessagingRead => "messaging:read", false;
    MessagingSend => "messaging:send", false;
}

// This is a local representation. Never store integer masks on the wire.
const _: () = assert!(Scope::ALL.len() < 64);

/// Empty, repeated, malformed or unknown scope.
#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub struct InvalidScope;
impl fmt::Display for InvalidScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Invalid Admetos scope")
    }
}
impl std::error::Error for InvalidScope {}

/// A set of permissions. Default grants none.
#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub struct Scopes(u64);

impl Scopes {
    /// Construct a set from trusted declarations.
    pub fn of(items: &[Scope]) -> Self {
        Self(items.iter().fold(0, |v, &scope| v | (1_u64 << scope as u8)))
    }
    /// Check one closed permission.
    pub const fn contains(self, scope: Scope) -> bool {
        self.0 & (1_u64 << scope as u8) != 0
    }
    /// Require coverage of the full requested set. An empty requirement never authorizes a tool.
    pub const fn covers(self, needs: Self) -> bool {
        needs.0 != 0 && self.0 & needs.0 == needs.0
    }
    /// Keep only permissions shared by both sides.
    pub const fn intersection(self, other: Self) -> Self {
        Self(self.0 & other.0)
    }
    /// Iterate in platform order.
    pub fn iter(self) -> impl Iterator<Item = Scope> {
        Scope::ALL
            .iter()
            .copied()
            .filter(move |&scope| self.contains(scope))
    }
    /// True exactly when no permissions are present.
    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }
}

impl fmt::Debug for Scopes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Scopes")
            .field("count", &self.0.count_ones())
            .finish()
    }
}
impl FromStr for Scopes {
    type Err = InvalidScope;
    fn from_str(s: &str) -> Result<Self, InvalidScope> {
        if s.is_empty() || s.len() > 2048 {
            return Err(InvalidScope);
        }
        let mut result = Self::default();
        for part in s.split(' ') {
            let scope = part.parse()?;
            if result.contains(scope) {
                return Err(InvalidScope);
            }
            result.0 |= 1_u64 << scope as u8;
        }
        Ok(result)
    }
}
