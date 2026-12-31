//! Public configuration and observations, independent of the host runtime.
use core::fmt;

/// Content-free reason for an admission or layout hold.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum Hold {
    /// A limit is zero or an identifier is invalid.
    Invalid,
    /// The process-wide limit is full.
    Total,
    /// The selected workspace has reached its limit.
    Workspace,
    /// The selected cell would exceed its budget.
    Cell,
    /// Revision mismatch or obsolete proposal.
    Revision,
    /// A drained reconfiguration was requested while work remained.
    Active,
    /// Internal accounting is unavailable. Stop routing into this gate.
    Unavailable,
    /// The exact workspace and record have reached their optional limit.
    Record,
}

impl fmt::Display for Hold {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Admetos admission held ({self:?})")
    }
}
impl std::error::Error for Hold {}

/// Snapshot with no per-customer labels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Usage {
    /// Current routing revision.
    pub revision: u64,
    /// All pending and routed requests.
    pub total: usize,
    /// Requests with a charged workspace.
    pub identified: usize,
    /// Requests with a charged cell.
    pub routed: usize,
    /// Number of active workspace keys.
    pub workspaces: usize,
    /// Number of active placement hints.
    pub homes: usize,
    /// Number of active cells.
    pub cells: usize,
}

/// Result of a successful in-memory adoption. No durable writer changes here.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Adoption {
    /// Newly active revision.
    pub revision: u64,
    /// Number of reservations, including pending checks.
    pub active: usize,
    /// Number of routed reservations now charged to a different cell.
    pub regrouped: usize,
}

/// In-flight limits for one shared process budget. All configured limits
/// must be positive. A smaller enclosing limit may still bind first.
///
/// A record is the exact pair of workspace and subject. Its charge survives
/// layout changes. Two records that share a 24-bit home have independent
/// record charges, as do identical subjects in different workspaces.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Limits {
    /// Pending checks and admitted work in this process.
    pub total: usize,
    /// All identified work for one verified workspace.
    pub per_workspace: usize,
    /// Routed work charged to the current cell.
    pub per_cell: usize,
    /// Extra ceiling for one record. Use `None` to omit the record index.
    pub per_record: Option<usize>,
}
