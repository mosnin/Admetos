use crate::{Address, AppId, Cell, Error, Home, MAX_RANGE_POSITIONS};
use alloc::vec::Vec;
use core::cmp::Ordering;

/// An inclusive lower bound for a writer position.
/// A bare home sorts before every exact address at that home.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Boundary<'a> {
    /// Include this entire home from here.
    Whole(Home),
    /// Start at the specific record, even when a coordinate is shared.
    Exact(Address<'a>),
}

impl Boundary<'_> {
    /// Coordinate of the lower bound.
    pub const fn home(self) -> Home {
        match self {
            Self::Whole(home) => home,
            Self::Exact(address) => address.home(),
        }
    }
}

impl Ord for Boundary<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        self.home()
            .cmp(&other.home())
            .then_with(|| match (*self, *other) {
                (Self::Whole(_), Self::Whole(_)) => Ordering::Equal,
                (Self::Whole(_), Self::Exact(_)) => Ordering::Less,
                (Self::Exact(_), Self::Whole(_)) => Ordering::Greater,
                (Self::Exact(a), Self::Exact(b)) => a.cmp(&b),
            })
    }
}
impl PartialOrd for Boundary<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// A private v1 map from records to writer positions within a fixed prefix.
/// Positions have meaning only in this directory. The map has no writer authority.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RangeDirectory<'a> {
    app: AppId<'a>,
    prefix: Cell,
    bounds: Vec<Boundary<'a>>,
}

impl<'a> RangeDirectory<'a> {
    /// Stable wire version.
    pub const VERSION: u8 = 1;

    /// Require increasing in-scope boundaries. Position zero begins at the
    /// prefix's first home. No implicit sorting, empty leading range or foreign key.
    pub fn new(app: AppId<'a>, prefix: Cell, bounds: &[Boundary<'a>]) -> Result<Self, Error> {
        if bounds.len() >= MAX_RANGE_POSITIONS {
            return Err(Error::Capacity);
        }
        let mut previous = Boundary::Whole(Home::new(prefix.interval().start)?);
        for &bound in bounds {
            if !prefix.contains(bound.home())
                || matches!(bound, Boundary::Exact(key) if key.subject().app() != app)
            {
                return Err(Error::Scope);
            }
            if previous >= bound {
                return Err(Error::Order);
            }
            previous = bound;
        }
        Ok(Self {
            app,
            prefix,
            bounds: bounds.to_vec(),
        })
    }

    /// Application owning the indexed records.
    pub const fn app(&self) -> AppId<'a> {
        self.app
    }
    /// Prefix enclosing the entire partition.
    pub const fn prefix(&self) -> Cell {
        self.prefix
    }
    /// Validated lower bounds for positions starting at one.
    pub fn boundaries(&self) -> &[Boundary<'a>] {
        &self.bounds
    }
    /// Total number of writer positions.
    pub fn size(&self) -> usize {
        self.bounds.len() + 1
    }

    /// Locate an exact key, checking application and prefix.
    pub fn locate(&self, address: Address<'_>) -> Result<usize, Error> {
        if address.subject().app() != self.app || !self.prefix.contains(address.home()) {
            return Err(Error::Scope);
        }
        let point = Boundary::Exact(address);
        Ok(self.bounds.partition_point(|bound| *bound <= point))
    }
}
