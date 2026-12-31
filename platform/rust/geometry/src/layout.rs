use crate::{Address, Error, HOME_BITS, Home, MAX_CELL_SPLITS, MAX_REVISION};
use alloc::vec::Vec;
use core::{cmp::Ordering, fmt, ops::Range, str::FromStr};

/// A canonical binary prefix, including the empty root.
/// Ordered lexically so a parent precedes either child.
#[derive(Clone, Copy, Eq, PartialEq, Hash)]
pub struct Cell {
    prefix: u32,
    depth: u8,
}

impl Cell {
    /// A single undivided application.
    pub const ROOT: Self = Self {
        prefix: 0,
        depth: 0,
    };

    /// Select a prefix of a validated home.
    pub const fn at(home: Home, depth: u8) -> Result<Self, Error> {
        if depth > HOME_BITS {
            return Err(Error::Cell);
        }
        Ok(Self::from_home(home, depth))
    }

    const fn from_home(home: Home, depth: u8) -> Self {
        Self {
            prefix: home.get() >> (HOME_BITS - depth),
            depth,
        }
    }

    /// Number of high-order bits fixed by this cell.
    pub const fn depth(self) -> u8 {
        self.depth
    }

    /// Inclusive start and exclusive end. The root's end is one past the last valid home.
    pub const fn interval(self) -> Range<u32> {
        let shift = HOME_BITS - self.depth;
        (self.prefix << shift)..((self.prefix + 1) << shift)
    }

    /// Determine membership without converting to text.
    pub const fn contains(self, home: Home) -> bool {
        (home.get() >> (HOME_BITS - self.depth)) == self.prefix
    }

    /// The direct ancestor, absent only for the root.
    pub const fn parent(self) -> Option<Self> {
        if self.depth == 0 {
            return None;
        }
        Some(Self {
            prefix: self.prefix >> 1,
            depth: self.depth - 1,
        })
    }

    /// Lower and upper halves of a splittable prefix.
    pub const fn children(self) -> Option<[Self; 2]> {
        if self.depth == HOME_BITS {
            return None;
        }
        let depth = self.depth + 1;
        let left = Self {
            prefix: self.prefix << 1,
            depth,
        };
        let right = Self {
            prefix: left.prefix | 1,
            depth,
        };
        Some([left, right])
    }
}

impl FromStr for Cell {
    type Err = Error;
    fn from_str(value: &str) -> Result<Self, Error> {
        if value.len() > usize::from(HOME_BITS) {
            return Err(Error::Cell);
        }
        let mut prefix = 0;
        for digit in value.bytes() {
            if !matches!(digit, b'0' | b'1') {
                return Err(Error::Cell);
            }
            prefix = (prefix << 1) | u32::from(digit - b'0');
        }
        Ok(Self {
            prefix,
            depth: value.len() as u8,
        })
    }
}

impl fmt::Display for Cell {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.depth == 0 {
            return Ok(());
        }
        write!(
            f,
            "{:0width$b}",
            self.prefix,
            width = usize::from(self.depth)
        )
    }
}
impl fmt::Debug for Cell {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Cell({self})")
    }
}

impl Ord for Cell {
    fn cmp(&self, other: &Self) -> Ordering {
        self.interval()
            .start
            .cmp(&other.interval().start)
            .then(self.depth.cmp(&other.depth))
    }
}
impl PartialOrd for Cell {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// A route reflects the layout used at admission. Revalidate ownership at commit.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Route<'a> {
    address: Address<'a>,
    revision: u64,
    cell: Cell,
}

impl<'a> Route<'a> {
    /// Full logical key and its stable home.
    pub const fn address(self) -> Address<'a> {
        self.address
    }
    /// Revision of the routing snapshot.
    pub const fn revision(self) -> u64 {
        self.revision
    }
    /// Cell at the selected revision.
    pub const fn cell(self) -> Cell {
        self.cell
    }
}

/// Validated immutable v1 cell layout.
///
/// The uniform part is represented by one depth. An auxiliary index contains
/// only the final leaves below explicitly split parents. At most two entries
/// per split, including layouts with millions of unmodified cells.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Geometry {
    revision: u64,
    depth: u8,
    splits: Vec<Cell>,
    leaves: Vec<Cell>,
}

impl Default for Geometry {
    fn default() -> Self {
        Self {
            revision: 1,
            depth: 0,
            splits: Vec::new(),
            leaves: Vec::new(),
        }
    }
}

impl Geometry {
    /// Define a uniform cut or an adaptive one with up to 4096 explicit parents.
    /// Split order is insignificant. All parents from the base cut must be present.
    pub fn new(revision: u64, depth: u8, splits: &[Cell]) -> Result<Self, Error> {
        if !(1..=MAX_REVISION).contains(&revision) {
            return Err(Error::Revision);
        }
        if depth > HOME_BITS {
            return Err(Error::Cell);
        }
        if splits.len() > MAX_CELL_SPLITS {
            return Err(Error::Capacity);
        }
        let mut splits = splits.to_vec();
        splits.sort_unstable();
        let mut leaves = Vec::with_capacity(2 * splits.len());
        for (i, &cell) in splits.iter().enumerate() {
            if cell.depth < depth || (i > 0 && splits[i - 1] == cell) {
                return Err(Error::Layout);
            }
            if cell.depth > depth {
                let parent = cell.parent().ok_or(Error::Layout)?;
                if splits[..i].binary_search(&parent).is_err() {
                    return Err(Error::Layout);
                }
            }
            for child in cell.children().ok_or(Error::Layout)? {
                if splits.binary_search(&child).is_err() {
                    leaves.push(child);
                }
            }
        }
        leaves.sort_unstable();
        Ok(Self {
            revision,
            depth,
            splits,
            leaves,
        })
    }

    /// Stable wire version.
    pub const VERSION: u8 = 1;
    /// Positive revision of this cut.
    pub const fn revision(&self) -> u64 {
        self.revision
    }
    /// Base depth, before any refinements.
    pub const fn depth(&self) -> u8 {
        self.depth
    }
    /// Explicitly divided parents in canonical order.
    pub fn splits(&self) -> &[Cell] {
        &self.splits
    }
    /// Number of leaves, including those in the uniform cut.
    pub fn cell_count(&self) -> u32 {
        (1u32 << self.depth) + self.splits.len() as u32
    }

    /// Find the unique covering leaf in O(log(1 + number of splits)).
    pub fn cell(&self, home: Home) -> Cell {
        let end = self
            .leaves
            .partition_point(|leaf| leaf.interval().start <= home.get());
        if end != 0 {
            let leaf = self.leaves[end - 1];
            if leaf.contains(home) {
                return leaf;
            }
        }
        Cell::from_home(home, self.depth)
    }

    /// Locate an already validated address.
    pub fn route<'a>(&self, address: Address<'a>) -> Route<'a> {
        Route {
            address,
            revision: self.revision,
            cell: self.cell(address.home()),
        }
    }

    /// Plan a new revision dividing one current leaf. Persist it using compare-and-set.
    pub fn split(&self, leaf: Cell) -> Result<Self, Error> {
        if leaf.depth == HOME_BITS || self.cell(Home::new(leaf.interval().start)?) != leaf {
            return Err(Error::Transition);
        }
        if self.splits.len() == MAX_CELL_SPLITS {
            return Err(Error::Capacity);
        }
        let mut changes = self.splits.clone();
        changes.push(leaf);
        Self::new(self.revision + 1, self.depth, &changes)
    }

    /// Undo exactly one explicit split with two leaf children. The revision still advances.
    pub fn merge(&self, parent: Cell) -> Result<Self, Error> {
        let at = self
            .splits
            .binary_search(&parent)
            .map_err(|_| Error::Transition)?;
        if parent
            .children()
            .ok_or(Error::Transition)?
            .iter()
            .any(|child| self.splits.binary_search(child).is_ok())
        {
            return Err(Error::Transition);
        }
        let mut changes = self.splits.clone();
        changes.remove(at);
        Self::new(self.revision + 1, self.depth, &changes)
    }
}
