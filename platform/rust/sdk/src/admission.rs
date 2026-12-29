//! Local concurrency budgets for an Admetos backend.
//!
//! Reserve before expensive work, identify only from verified identity, then
//! enter a cell. Keep the returned value alive until the underlying work has
//! settled. Dropping a permit after dispatching a detached task would release
//! its budget too soon. There is no waiting queue or caller identity cache.
//!
//! ```
//! use admetos_sdk::{admission::Gate, geometry::{Cell, Geometry}};
//! let one = Geometry::default();
//! let gate = Gate::new(8, 3, 2, one.clone())?;
//! let pending = gate.prepare()?;
//! // Use the workspace returned by an authenticated, current grant.
//! let identified = pending.identify("org_example1")?;
//! let permit = identified.enter("urn:admetos:demo:profile:0")?;
//! assert_eq!(gate.usage()?.routed, 1);
//! gate.regroup(1, one.split(Cell::ROOT)?)?;
//! assert_eq!(permit.route().revision(), 1);
//! drop(permit);
//! assert_eq!(gate.usage()?.total, 0);
//! # Ok::<_, Box<dyn std::error::Error>>(())
//! ```

use crate::geometry::{Address, Cell, Geometry, Home, Route, Subject, Workspace};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    fmt,
    sync::{Arc, Mutex, MutexGuard},
};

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

struct State {
    layout: Geometry,
    total: usize,
    workspaces: BTreeMap<Arc<str>, usize>,
    homes: BTreeMap<Home, usize>,
    cells: BTreeMap<Cell, usize>,
    healthy: bool,
}

struct Shared {
    total: usize,
    per_workspace: usize,
    per_cell: usize,
    state: Mutex<State>,
}

/// Clone this handle to share one budget across tasks or threads. There is
/// no global singleton. Use a separate coordinator for multiple processes.
#[derive(Clone)]
pub struct Gate(Arc<Shared>);

impl Gate {
    /// Set positive ceilings. Counts cover in-flight work only.
    pub fn new(
        total: usize,
        per_workspace: usize,
        per_cell: usize,
        layout: Geometry,
    ) -> Result<Self, Hold> {
        if total == 0 || per_workspace == 0 || per_cell == 0 {
            return Err(Hold::Invalid);
        }
        let state = State {
            layout,
            total: 0,
            workspaces: BTreeMap::new(),
            homes: BTreeMap::new(),
            cells: BTreeMap::new(),
            healthy: true,
        };
        Ok(Self(Arc::new(Shared {
            total,
            per_workspace,
            per_cell,
            state: Mutex::new(state),
        })))
    }

    fn state(&self) -> Result<MutexGuard<'_, State>, Hold> {
        let guard = self.0.state.lock().map_err(|_| Hold::Unavailable)?;
        if !guard.healthy {
            return Err(Hold::Unavailable);
        }
        Ok(guard)
    }

    /// A single pending slot, released on early return or cancellation.
    pub fn prepare(&self) -> Result<Pending, Hold> {
        let mut state = self.state()?;
        if state.total >= self.0.total {
            return Err(Hold::Total);
        }
        state.total += 1;
        Ok(Pending(Charge {
            gate: self.clone(),
            owner: None,
            home: None,
        }))
    }

    /// Charge an already authenticated request when its entire key is available.
    pub fn enter<'a>(&self, workspace: &'a str, subject: &'a str) -> Result<Permit<'a>, Hold> {
        self.prepare()?.identify(workspace)?.enter(subject)
    }

    /// Aggregate counts for a local metric or drain check.
    pub fn usage(&self) -> Result<Usage, Hold> {
        let state = self.state()?;
        Ok(Usage {
            revision: state.layout.revision(),
            total: state.total,
            identified: state.workspaces.values().sum(),
            routed: state.homes.values().sum(),
            workspaces: state.workspaces.len(),
            homes: state.homes.len(),
            cells: state.cells.len(),
        })
    }

    /// Switch a drained gate to a newer revision.
    pub fn reconfigure(&self, expected: u64, next: Geometry) -> Result<(), Hold> {
        let mut state = self.state()?;
        if state.total != 0 {
            return Err(Hold::Active);
        }
        if state.layout.revision() != expected || next.revision() <= expected {
            return Err(Hold::Revision);
        }
        state.layout = next;
        Ok(())
    }

    /// Atomically reassign every in-flight home to a new cut. All original
    /// charges survive a revision or capacity hold. No host callbacks run under lock.
    pub fn regroup(&self, expected: u64, next: Geometry) -> Result<Adoption, Hold> {
        let mut state = self.state()?;
        let revision = next.revision();
        if state.layout.revision() != expected || revision <= expected {
            return Err(Hold::Revision);
        }
        let mut cells = BTreeMap::new();
        let mut regrouped = 0;
        for (&home, &n) in &state.homes {
            let cell = next.cell(home);
            let count = cells.entry(cell).or_insert(0);
            *count += n;
            if *count > self.0.per_cell {
                return Err(Hold::Cell);
            }
            if cell != state.layout.cell(home) {
                regrouped += n;
            }
        }
        state.layout = next;
        state.cells = cells;
        Ok(Adoption {
            revision,
            active: state.total,
            regrouped,
        })
    }
}

struct Charge {
    gate: Gate,
    owner: Option<Arc<str>>,
    home: Option<Home>,
}

fn decrease<K: Ord>(map: &mut BTreeMap<K, usize>, key: K) -> bool {
    match map.entry(key) {
        Entry::Occupied(mut held) if *held.get() > 1 => {
            *held.get_mut() -= 1;
            true
        }
        Entry::Occupied(last) if *last.get() == 1 => {
            last.remove();
            true
        }
        _ => false,
    }
}

impl Drop for Charge {
    fn drop(&mut self) {
        // Poison or a broken invariant permanently closes admission. Never
        // attempt to recover capacity by resetting counters under live work.
        let Ok(mut state) = self.gate.state() else {
            return;
        };
        let Some(left) = state.total.checked_sub(1) else {
            state.healthy = false;
            return;
        };
        state.total = left;
        if let Some(owner) = self.owner.take()
            && !decrease(&mut state.workspaces, owner)
        {
            state.healthy = false;
            return;
        }
        if let Some(home) = self.home {
            let cell = state.layout.cell(home);
            if !decrease(&mut state.homes, home) || !decrease(&mut state.cells, cell) {
                state.healthy = false;
            }
        }
    }
}

/// One unbound charge. Dropping it releases the pending slot.
#[must_use = "keep the slot until the work finishes"]
pub struct Pending(Charge);

impl Pending {
    /// Use an authenticated identity. Failure also releases the total charge.
    pub fn identify(mut self, org_id: &str) -> Result<Identified<'_>, Hold> {
        let workspace = Workspace::new(org_id).map_err(|_| Hold::Invalid)?;
        let id = Arc::<str>::from(org_id);
        {
            let mut state = self.0.gate.state()?;
            let count = state.workspaces.entry(Arc::clone(&id)).or_default();
            if *count >= self.0.gate.0.per_workspace {
                return Err(Hold::Workspace);
            }
            *count += 1;
        }
        self.0.owner = Some(id);
        Ok(Identified {
            charge: self.0,
            workspace,
        })
    }
}

/// A reservation bound to one workspace. Only this stage can enter a cell.
#[must_use = "keep the workspace charge until the work finishes"]
pub struct Identified<'a> {
    charge: Charge,
    workspace: Workspace<'a>,
}

impl<'a> Identified<'a> {
    /// Charge the cell at the current revision. A refusal releases both preceding charges.
    pub fn enter(mut self, subject: &'a str) -> Result<Permit<'a>, Hold> {
        let subject = Subject::new(subject).map_err(|_| Hold::Invalid)?;
        let address = Address::from_parts(self.workspace, subject);
        let route = {
            let mut state = self.charge.gate.state()?;
            let route = state.layout.route(address);
            let count = state.cells.entry(route.cell()).or_default();
            if *count >= self.charge.gate.0.per_cell {
                return Err(Hold::Cell);
            }
            *count += 1;
            *state.homes.entry(address.home()).or_default() += 1;
            route
        };
        self.charge.home = Some(address.home());
        Ok(Permit {
            route,
            _charge: self.charge,
        })
    }
}

/// Local concurrency permit. It grants no permission to read or commit.
#[must_use = "keep the routed charge until the work finishes"]
pub struct Permit<'a> {
    route: Route<'a>,
    _charge: Charge,
}

impl<'a> Permit<'a> {
    /// Admission-time route, even after a later regroup.
    pub const fn route(&self) -> Route<'a> {
        self.route
    }
}

/// Keep a verified request and its exact resource charge together.
/// Capacity never substitutes for the product's live access checks.
#[must_use = "retain the request and its charges until the work settles"]
pub struct Routed<'a> {
    request: crate::access::Request<'a>,
    permit: Permit<'a>,
}

impl Pending {
    /// Consume a reservation after token verification. All identities and
    /// the record come from the same checked request. Begin protected work
    /// only after [crate::access::Request::check] on the trusted owner.
    pub fn route<'a>(self, request: crate::access::Request<'a>) -> Result<Routed<'a>, Hold> {
        let address = request.address();
        let permit = self
            .identify(address.workspace().as_str())?
            .enter(address.subject().as_str())?;
        Ok(Routed { request, permit })
    }
}

impl<'a> Routed<'a> {
    /// The only request covered by this charge.
    pub const fn request(&self) -> &crate::access::Request<'a> {
        &self.request
    }
    /// Admission-time placement. Recheck physical ownership under lock.
    pub const fn route(&self) -> Route<'a> {
        self.permit.route()
    }
}
