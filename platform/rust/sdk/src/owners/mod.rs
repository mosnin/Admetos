//! Physical writer bindings and stopped inventory recovery.
//!
//! Recover only from the authoritative, quiesced installation. Read each
//! expected file independently. A missing or contradictory header stops
//! recovery. The directory selects candidates, never authorizes access.
//! Check [Writer::check] in the **same transaction** as every protected
//! row read, lookup, retry and mutation. Keep retired files fenced.
//!
//! This module does not enumerate files, publish decisions, copy rows,
//! implement a consensus protocol or lift a transfer hold. A host must
//! independently authenticate its file mapping, epoch and storage state.
use crate::{
    geometry::{Address, AppId, Boundary, Cell, Home, MAX_RANGE_POSITIONS, RangeDirectory},
    routing::boundary,
    wire::{canonical, exact, natural, operation_key, parse, positive, utc, uuid_v4},
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

mod changes;
mod pin;
use changes::{Change, decode};
pub use pin::PinnedWriter;

/// Maximum number of distinct changes reachable before a new checkpoint.
pub const MAX_CHANGES: usize = 2 * (MAX_RANGE_POSITIONS - 1);
/// Root and both new children of every possible subdivision.
pub const MAX_FILES: usize = 1 + 2 * MAX_CHANGES;
/// Same maximum byte length as the dedicated TypeScript owner's metadata.
pub const MAX_HEAD: usize = 262_144;

/// Hold the writer closed. Do not infer another owner from a failed check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unavailable;
impl std::fmt::Display for Unavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Admetos writer unavailable")
    }
}
impl std::error::Error for Unavailable {}

type Result<T> = std::result::Result<T, Unavailable>;

fn require(value: bool) -> Result<()> {
    if value { Ok(()) } else { Err(Unavailable) }
}
fn uuid<'a>(v: &'a Value, field: &str) -> Result<&'a str> {
    v[field].as_str().filter(|s| uuid_v4(s)).ok_or(Unavailable)
}

#[derive(Copy, Clone, PartialEq, Eq)]
struct Interval<'a> {
    anchor: &'a str,
    lower: Option<Boundary<'a>>,
    upper: Option<Boundary<'a>>,
}
/// Version 1 home prefix or version 2 half-open interval. All ids are
/// canonical, lowercase UUIDv4 values, including those on prefix bindings.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct Writer<'a> {
    document: &'a Value,
    app: AppId<'a>,
    tree: &'a str,
    owner: &'a str,
    prefix: Cell,
    range: Option<Interval<'a>>,
}

impl<'a> Writer<'a> {
    /// Check the complete private binding. Parse original JSON with
    /// [crate::wire::parse]. An administrator selects the expected binding.
    pub fn read(v: &'a Value) -> Result<Self> {
        let tree = uuid(v, "treeId")?;
        let owner = uuid(v, "ownerId")?;
        let app = AppId::new(v["appId"].as_str().ok_or(Unavailable)?).map_err(|_| Unavailable)?;
        let prefix: Cell = v["prefix"]
            .as_str()
            .ok_or(Unavailable)?
            .parse()
            .map_err(|_| Unavailable)?;
        require(v["geometryVersion"] == 1)?;
        let range = match natural(&v["ownerVersion"]) {
            Some(1) => {
                require(
                    exact(
                        v,
                        &[
                            "ownerVersion",
                            "geometryVersion",
                            "appId",
                            "treeId",
                            "ownerId",
                            "prefix",
                        ],
                    ) && ((prefix == Cell::ROOT) == (owner == tree)),
                )?;
                None
            }
            Some(2) => {
                require(exact(
                    v,
                    &[
                        "ownerVersion",
                        "geometryVersion",
                        "appId",
                        "treeId",
                        "ownerId",
                        "prefix",
                        "anchorId",
                        "lower",
                        "upper",
                    ],
                ))?;
                let anchor = uuid(v, "anchorId")?;
                let read_cut = |key: &str| -> Result<Option<Boundary<'a>>> {
                    let doc = v.get(key).ok_or(Unavailable)?;
                    if doc.is_null() {
                        return Ok(None);
                    }
                    let cut = boundary(doc).map_err(|_| Unavailable)?;
                    let start = Home::new(prefix.interval().start).map_err(|_| Unavailable)?;
                    require(
                        prefix.contains(cut.home())
                            && cut > Boundary::Whole(start)
                            && !matches!(cut,Boundary::Exact(a) if a.subject().app()!=app),
                    )?;
                    Ok(Some(cut))
                };
                let lower = read_cut("lower")?;
                let upper = read_cut("upper")?;
                require(
                    ((prefix == Cell::ROOT) == (anchor == tree))
                        && owner != anchor
                        && owner != tree
                        && (lower.is_some() || upper.is_some())
                        && lower.zip(upper).is_none_or(|(a, b)| a < b),
                )?;
                Some(Interval {
                    anchor,
                    lower,
                    upper,
                })
            }
            _ => return Err(Unavailable),
        };
        Ok(Self {
            document: v,
            app,
            tree,
            owner,
            prefix,
            range,
        })
    }
    /// Authoritative private identity used by the file map.
    pub const fn id(self) -> &'a str {
        self.owner
    }
    /// Tree identifier. A return to a root creates a new tree.
    pub const fn tree(self) -> &'a str {
        self.tree
    }
    /// The checked full binding, including any exact record bounds.
    pub const fn document(self) -> &'a Value {
        self.document
    }
    /// Check placement only. The selected writer may have retired.
    pub fn contains(self, point: Address<'_>) -> bool {
        let key = Boundary::Exact(point);
        point.subject().app() == self.app
            && self.prefix.contains(point.home())
            && self.range.is_none_or(|v| {
                v.lower.is_none_or(|lo| lo <= key) && v.upper.is_none_or(|hi| key < hi)
            })
    }
    /// Inside the current owner transaction, compare the exact canonical
    /// header bytes and verify the full address. A split, join, transfer
    /// hold or sealed header cannot match even for a nonexistent record.
    /// Check authority separately. Never cache a successful result.
    pub fn check(self, point: Address<'_>, head: &[u8]) -> Result<()> {
        require(
            head.len() <= MAX_HEAD
                && self.contains(point)
                && canonical(self.document)
                    .map_err(|_| Unavailable)?
                    .as_bytes()
                    == head,
        )
    }
    fn start(self) -> Result<Boundary<'a>> {
        Ok(self.range.and_then(|v| v.lower).unwrap_or(Boundary::Whole(
            Home::new(self.prefix.interval().start).map_err(|_| Unavailable)?,
        )))
    }
}

/// Collected in a maintenance window with independent aggregate limits. A
/// failed insertion poisons this inventory. Re-read all files on a fresh
/// attempt. Size budgets cover input bytes, not decoded memory usage.
pub struct Inventory {
    rows: BTreeMap<String, Value>,
    limit: usize,
    remaining: usize,
    healthy: bool,
}

#[derive(Clone, Copy)]
struct Place<'a> {
    writer: Writer<'a>,
    // Index into the append-only list of actual past splits and side.
    origin: Option<(usize, bool)>,
}

/// A checked view of the leaves in one stopped inventory. Keep the input
/// immutable and refresh on any topology change.
pub struct Directory<'a> {
    index: RangeDirectory<'a>,
    leaves: Vec<Writer<'a>>,
    changes: usize,
}

impl Inventory {
    /// Select explicit operator budgets. Include every retired participant
    /// reachable from the anchor, including both copies of any join.
    pub fn new(max_files: usize, max_bytes: usize) -> Result<Self> {
        require((1..=MAX_FILES).contains(&max_files) && max_bytes > 0)?;
        Ok(Self {
            rows: BTreeMap::new(),
            limit: max_files,
            remaining: max_bytes,
            healthy: true,
        })
    }

    /// Accept one exact, canonical header. The owner id comes from the
    /// administrator's file map, never from the bytes being checked.
    pub fn add(&mut self, owner_id: &str, head: &[u8]) -> Result<()> {
        let ready = std::mem::replace(&mut self.healthy, false);
        require(
            ready
                && uuid_v4(owner_id)
                && head.len() <= MAX_HEAD
                && self.rows.len() < self.limit
                && !self.rows.contains_key(owner_id),
        )?;
        self.remaining = self.remaining.checked_sub(head.len()).ok_or(Unavailable)?;
        let v = parse(head).map_err(|_| Unavailable)?;
        require(canonical(&v).map_err(|_| Unavailable)?.as_bytes() == head)?;
        match decode(&v)? {
            Change::Live(w) | Change::Split { parent: w, .. } => require(w.owner == owner_id)?,
            Change::Join { left, right, .. } => {
                require(left.owner == owner_id || right.owner == owner_id)?
            }
        }
        self.rows.insert(owner_id.to_owned(), v);
        self.healthy = true;
        Ok(())
    }

    /// Start at a pinned prefix binding. Visit every reachable file
    /// exactly once without recursion. Refuse additional, disconnected
    /// inventory entries. At most 65,536 live positions.
    pub fn recover<'a>(&'a self, anchor: Writer<'a>) -> Result<Directory<'a>> {
        require(self.healthy && anchor.range.is_none())?;
        let mut stack = vec![Place {
            writer: anchor,
            origin: None,
        }];
        let mut splits = Vec::<Place<'a>>::new();
        let mut seen = BTreeSet::<&str>::new();
        let mut waiting = BTreeMap::<&str, (Place<'a>, &Value)>::new();
        let mut active = Vec::new();
        let mut changes = 0;
        while let Some(here) = stack.pop() {
            let id = here.writer.owner;
            require(seen.insert(id))?;
            let state = self.rows.get(id).ok_or(Unavailable)?;
            let other = waiting.remove(id);
            if let Some((_, first)) = other {
                require(state == first)?;
            }
            match decode(state)? {
                Change::Live(w) => {
                    require(here.writer == w && active.len() < MAX_RANGE_POSITIONS)?;
                    active.push((w.start()?, w));
                    continue;
                }
                Change::Split {
                    parent,
                    left,
                    right,
                } => {
                    require(here.writer == parent)?;
                    let index = splits.len();
                    splits.push(here);
                    stack.push(Place {
                        writer: right,
                        origin: Some((index, true)),
                    });
                    stack.push(Place {
                        writer: left,
                        origin: Some((index, false)),
                    });
                }
                Change::Join {
                    parent,
                    left,
                    right,
                    target,
                } => {
                    let is_left = id == left.owner;
                    let (source, mate) = if is_left {
                        (left, right)
                    } else {
                        (right, left)
                    };
                    require(here.writer == source)?;
                    let Some((prior, _)) = other else {
                        require(
                            !seen.contains(mate.owner)
                                && waiting.insert(mate.owner, (here, state)).is_none(),
                        )?;
                        continue;
                    };
                    let (a, b) = if is_left {
                        (here, prior)
                    } else {
                        (prior, here)
                    };
                    let Some((index, false)) = a.origin else {
                        return Err(Unavailable);
                    };
                    let split = splits.get(index).ok_or(Unavailable)?;
                    require(
                        a.writer == left
                            && b.writer == right
                            && b.origin == Some((index, true))
                            && split.writer == parent,
                    )?;
                    stack.push(Place {
                        writer: *target,
                        origin: split.origin,
                    });
                }
            }
            changes += 1;
            require(changes <= MAX_CHANGES)?;
        }
        require(!active.is_empty() && waiting.is_empty() && seen.len() == self.rows.len())?;
        active.sort_unstable_by_key(|(first, _)| *first);
        require(active[0].0 == anchor.start()?)?;
        let bounds: Vec<_> = active.iter().skip(1).map(|(k, _)| *k).collect();
        let index =
            RangeDirectory::new(anchor.app, anchor.prefix, &bounds).map_err(|_| Unavailable)?;
        let leaves = active.into_iter().map(|(_, writer)| writer).collect();
        Ok(Directory {
            index,
            leaves,
            changes,
        })
    }
}

impl<'a> Directory<'a> {
    /// Unique split and join decisions. Each join was confirmed twice.
    pub const fn decisions(&self) -> usize {
        self.changes
    }
    /// Ordered leaves.
    pub fn leaves(&self) -> &[Writer<'a>] {
        &self.leaves
    }
    /// Private placement partition, including full keys at collisions.
    pub const fn partition(&self) -> &RangeDirectory<'a> {
        &self.index
    }
    /// Locate in logarithmic time. Call [Writer::check] before using the result.
    pub fn locate(&self, point: Address<'_>) -> Result<Writer<'a>> {
        let i = self.index.locate(point).map_err(|_| Unavailable)?;
        let w = *self.leaves.get(i).ok_or(Unavailable)?;
        require(w.contains(point))?;
        Ok(w)
    }
}
