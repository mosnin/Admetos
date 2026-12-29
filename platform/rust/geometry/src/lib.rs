//! Admetos v1 placement for application and infrastructure code.
//!
//! An [`Address`] is the complete workspace and record key. Its 24-bit
//! [`Home`] is a routing hint. Both the hint and its cell can collide.
//! Neither carries ownership, uniqueness or authorization.
//!
//! ```
//! use admetos_geometry::{Address, Cell, Geometry};
//!
//! let key = Address::new("org_example1", "urn:admetos:demo:profile:0")?;
//! let one = Geometry::default();
//! let two = one.split(Cell::ROOT)?;
//! assert_eq!(key.home().get(), 7_557_636);
//! assert_eq!(key.home().to_string(), "v1/735204");
//! assert_eq!(one.route(key).cell(), Cell::ROOT);
//! assert_eq!(two.route(key).cell().to_string(), "0");
//! # Ok::<_, admetos_geometry::Error>(())
//! ```
//!
//! Key validation, placement and routing allocate nothing. An immutable
//! layout or range directory uses `alloc` for its explicit exceptions.
//! See `platform/packages/contracts/src/placement.ts` for the v1 wire rules.
#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

mod address;
mod layout;
mod ranges;

pub use address::{Address, AppId, Home, Subject, Workspace, home_of, placement_lanes};
pub use layout::{Cell, Geometry, Route};
pub use ranges::{Boundary, RangeDirectory};

/// Width of the stable v1 coordinate.
pub const HOME_BITS: u8 = 24;
/// Maximum number of extra split points after the uniform cut.
pub const MAX_CELL_SPLITS: usize = 4096;
/// Maximum number of positions in a range partition, including position zero.
pub const MAX_RANGE_POSITIONS: usize = 65_536;
/// Largest revision shared exactly by all Admetos SDKs.
pub const MAX_REVISION: u64 = (1_u64 << 53) - 1;

/// Content-free errors. No raw workspace or object identifier is included.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum Error {
    /// Expected a workspace identifier.
    Workspace,
    /// Expected a manifest id.
    Application,
    /// Expected a five-part record URN.
    Subject,
    /// Expected an unsigned 24-bit integer.
    Home,
    /// Invalid binary cell prefix or depth.
    Cell,
    /// Unsupported wire version.
    Version,
    /// A revision must remain a positive safe integer.
    Revision,
    /// A split is repeated, missing its parent, or outside the cut.
    Layout,
    /// The requested change does not divide one leaf or join two siblings.
    Transition,
    /// Too many extra splits or positions.
    Capacity,
    /// The record is outside this partition or the declared address differs.
    Scope,
    /// Range boundaries must increase strictly after the start.
    Order,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "Invalid Admetos placement ({self:?})")
    }
}
impl core::error::Error for Error {}
