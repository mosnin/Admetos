//! Review a private, closed window against several simultaneous limits.
//!
//! [Survey::partition] observes ordered occupied homes using one accumulator
//! per level. [Survey::collect] reduces a complete ordered cover of that same
//! window, including empty partitions. [Plan::Review] proposes a refinement.
//! A proposal confers no authority. Authenticate the archive and all workers,
//! compare the reviewed revision and fence owners in a separate transaction.
//! The window hash binds the question. It cannot prove a worker told the truth.
//!
//! ```
//! use admetos_sdk::{geometry::{Cell,Home}, workload::{Plan,Survey}};
//! let survey = Survey::open(br#"{
//!   "windowVersion":1, "appId":"notes", "domain":"updates", "snapshot":"week-6",
//!   "start":0, "end":1000, "expectedHomes":2, "maxNewSplits":1,
//!   "layout":{"geometryVersion":1,"revision":1,"depth":0,"splits":[]},
//!   "metrics":[{"name":"requests","expectedUnits":7,"capacity":4}]
//! }"#)?;
//! let mut shard = survey.partition(Cell::ROOT);
//! shard.add(Home::new(0)?, &[3])?;
//! shard.add(Home::new(1<<23)?, &[4])?;
//! let result = survey.review([shard.finish()?])?;
//! assert!(matches!(result, Plan::Review { expected_revision: 1, .. }));
//! # Ok::<_,Box<dyn std::error::Error>>(())
//! ```

use crate::{
    geometry::{Cell, Geometry, HOME_BITS, MAX_CELL_SPLITS, MAX_REVISION},
    routing::layout_json,
    wire::{InvalidMessage, MAX_INTEGER},
};
use serde::Serialize;
use serde_json::{Value, json};
mod codec;
mod partition;

use codec::Window;
pub use partition::Partition;

const SPACE: u32 = 1 << HOME_BITS;
const MAX_METRICS: usize = 8;
const SAMPLE: usize = 8;
type Result<T> = std::result::Result<T, InvalidMessage>;

/// Validated v1 measurement question, pinned before accepting any worker output.
pub struct Survey {
    window: Window,
    layout: Geometry,
    hash: String,
}

/// Combined counts and peaks, in the window's original units.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// Unique metric name.
    pub name: String,
    /// Per-cell ceiling.
    pub capacity: u64,
    /// Total across occupied homes.
    pub units: u64,
    /// Maximum on the existing layout.
    pub peak_before: u64,
    /// Maximum after all required splits, even if the plan must be held.
    pub peak_after: u64,
}

/// Complete measurement. Peaks are taken on a single cut shared by every metric.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    /// Number of nonempty homes.
    pub homes: u32,
    /// Additional internal nodes needed before compression.
    pub required_splits: u32,
    /// Homes that still exceed a limit at depth 24.
    pub overloaded_homes: u32,
    /// First eight overloaded home numbers, for private diagnosis only.
    pub examples: Vec<u32>,
    /// One reading per dimension, in window order.
    pub metrics: Vec<Reading>,
}

/// A complete observation may still be unsuitable for a placement change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Hold {
    /// At least one coordinate cannot be divided further.
    OverloadedHome,
    /// The required splits exceed the agreed change budget.
    ChangeLimit,
    /// No representable next revision or too many explicit splits.
    LayoutLimit,
}

/// Advisory decision. This type has no method for installing a layout.
#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use]
pub enum Plan {
    /// Missing tail, incorrect total or disagreeing home count.
    Incomplete {
        /// Observed nonempty homes.
        homes: u32,
        /// Observed totals by metric.
        units: Vec<u64>,
    },
    /// Keep the current layout pending intervention.
    Hold {
        /// The first condition that prevents review.
        reason: Hold,
        /// Complete measurements for diagnosis.
        stats: Stats,
    },
    /// The current cut is sufficient for this window.
    Fits {
        /// Reviewed measurements.
        stats: Stats,
    },
    /// Present this proposed refinement for independent approval.
    Review {
        /// Compare against the current revision before a change.
        expected_revision: u64,
        /// Next layout in compressed v1 form.
        proposed: Geometry,
        /// Complete measurements including both sets of peaks.
        stats: Stats,
    },
}
impl Plan {
    /// Portable review summary. The proposed value contains only the v1 layout.
    pub fn to_json(&self) -> Value {
        match self {
            Self::Incomplete { homes, units } => {
                json!({"kind":"hold","reason":"incomplete","homes":homes,"units":units})
            }
            Self::Hold { reason, stats } => json!({"kind":"hold","reason":reason,"stats":stats}),
            Self::Fits { stats } => json!({"kind":"fits","stats":stats}),
            Self::Review {
                expected_revision,
                proposed,
                stats,
            } => {
                json!({"kind":"review","expectedRevision":expected_revision,"proposed":layout_json(proposed),"stats":stats})
            }
        }
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
struct Load {
    total: u64,
    before: u64,
    after: u64,
}
type Loads = [Load; MAX_METRICS];

fn sum(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b)
        .filter(|n| *n <= MAX_INTEGER)
        .ok_or(InvalidMessage)
}
impl Load {
    fn absorb(&mut self, other: Load) -> Result<()> {
        self.total = sum(self.total, other.total)?;
        self.before = self.before.max(other.before);
        self.after = self.after.max(other.after);
        Ok(())
    }
}

/// Validated summary of one complete prefix. Empty ranges also produce a report.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Report {
    hash: String,
    prefix: Cell,
    dimensions: usize,
    homes: u32,
    loads: Loads,
    overloaded: u32,
    examples: Vec<u32>,
    required: u32,
    splits: Option<Vec<Cell>>,
}

impl Survey {
    /// Stable `admetos.workload.window.v1` digest. It is public information to every worker.
    pub fn window_hash(&self) -> &str {
        &self.hash
    }
    fn internal(&self, c: Cell) -> bool {
        c.depth() < self.layout.depth() || self.layout.splits().binary_search(&c).is_ok()
    }
    // Nonnegative rows imply that an undivided prefix must be split exactly
    // when any resource exceeds its limit. Both reduction paths use this rule.
    fn close(&self, c: Cell, loads: &mut Loads) -> bool {
        if self.internal(c) {
            return false;
        }
        let split = c.depth() < HOME_BITS
            && self
                .window
                .metrics
                .iter()
                .zip(loads.iter())
                .any(|(m, l)| l.total > m.capacity);
        for l in &mut loads[..self.window.metrics.len()] {
            l.before = l.total;
            if !split {
                l.after = l.total;
            }
        }
        split
    }
    fn check(&self, r: &Report) -> Result<()> {
        if self.hash != r.hash {
            return Err(InvalidMessage);
        }
        Ok(())
    }
    /// Combine exactly two ordered siblings for an intermediate reduction.
    pub fn combine(&self, mut left: Report, right: Report) -> Result<Report> {
        self.check(&left)?;
        self.check(&right)?;
        let parent = left.prefix.parent().ok_or(InvalidMessage)?;
        if parent.children() != Some([left.prefix, right.prefix]) {
            return Err(InvalidMessage);
        }
        for (a, b) in left.loads[..left.dimensions].iter_mut().zip(right.loads) {
            a.absorb(b)?;
        }
        let split = self.close(parent, &mut left.loads);
        left.prefix = parent;
        left.homes += right.homes;
        left.overloaded += right.overloaded;
        left.examples.extend(
            right
                .examples
                .into_iter()
                .take(SAMPLE - left.examples.len()),
        );
        left.required += right.required + u32::from(split);
        if left.required > self.window.max_new_splits {
            left.splits = None;
        } else {
            let splits = left.splits.as_mut().ok_or(InvalidMessage)?;
            if split {
                splits.insert(0, parent);
            }
            splits.extend(right.splits.ok_or(InvalidMessage)?);
        }
        Ok(left)
    }

    /// Start a streaming reduction of a contiguous cover beginning at home zero.
    pub fn collect(&self) -> Collector<'_> {
        Collector {
            survey: self,
            stack: Vec::new(),
            homes: 0,
            next: 0,
            units: vec![0; self.window.metrics.len()],
            failed: false,
        }
    }

    /// Reduce an ordered cover in one call. Missing tails return [Plan::Incomplete].
    pub fn review(&self, reports: impl IntoIterator<Item = Report>) -> Result<Plan> {
        let mut collector = self.collect();
        for r in reports {
            collector.add(r)?;
        }
        collector.finish()
    }

    fn refine(&self, extra: &[Cell]) -> Option<Geometry> {
        if self.layout.revision() == MAX_REVISION {
            return None;
        }
        let mut depth = self.layout.depth();
        let mut all = self.layout.splits().to_vec();
        all.extend_from_slice(extra);
        let mut counts = [0u32; HOME_BITS as usize];
        for c in &all {
            counts[c.depth() as usize] += 1;
        }
        while depth < HOME_BITS && counts[depth as usize] == 1 << depth {
            depth += 1;
        }
        all.retain(|c| c.depth() >= depth);
        if all.len() > MAX_CELL_SPLITS {
            return None;
        }
        Geometry::new(self.layout.revision() + 1, depth, &all).ok()
    }
}

/// An ordered cover retains at most one pending prefix per level.
/// A rejected message poisons this collector, including a failed [Self::receive].
pub struct Collector<'a> {
    survey: &'a Survey,
    stack: Vec<Report>,
    homes: u32,
    next: u32,
    units: Vec<u64>,
    failed: bool,
}

impl Collector<'_> {
    /// Validate the raw v1 document and add it to this reduction.
    pub fn receive(&mut self, bytes: &[u8]) -> Result<()> {
        if self.failed {
            return Err(InvalidMessage);
        }
        let r = self
            .survey
            .decode(bytes)
            .inspect_err(|_| self.failed = true)?;
        self.add(r)
    }

    /// Accept an in-process report. Gaps, overlaps, mismatched windows and overflow close the collector.
    pub fn add(&mut self, mut r: Report) -> Result<()> {
        if self.failed {
            return Err(InvalidMessage);
        }
        self.failed = true;
        self.survey.check(&r)?;
        let range = r.prefix.interval();
        if range.start != self.next {
            return Err(InvalidMessage);
        }
        self.next = range.end;
        self.homes += r.homes;
        for (n, l) in self.units.iter_mut().zip(r.loads) {
            *n = sum(*n, l.total)?;
        }
        while self
            .stack
            .last()
            .is_some_and(|s| s.prefix.depth() == r.prefix.depth())
        {
            r = self
                .survey
                .combine(self.stack.pop().ok_or(InvalidMessage)?, r)?;
        }
        self.stack.push(r);
        self.failed = false;
        Ok(())
    }

    /// Check the independent totals before returning any advice.
    pub fn finish(mut self) -> Result<Plan> {
        if self.failed {
            return Err(InvalidMessage);
        }
        let w = &self.survey.window;
        if self.next != SPACE
            || self.homes != w.expected_homes
            || w.metrics
                .iter()
                .zip(&self.units)
                .any(|(m, n)| m.expected_units != *n)
        {
            return Ok(Plan::Incomplete {
                homes: self.homes,
                units: self.units,
            });
        }
        let r = self
            .stack
            .pop()
            .filter(|r| r.prefix == Cell::ROOT)
            .ok_or(InvalidMessage)?;
        if !self.stack.is_empty() {
            return Err(InvalidMessage);
        }
        let stats = Stats {
            homes: r.homes,
            required_splits: r.required,
            overloaded_homes: r.overloaded,
            examples: r.examples,
            metrics: w
                .metrics
                .iter()
                .zip(r.loads)
                .map(|(m, l)| Reading {
                    name: m.name.clone(),
                    capacity: m.capacity,
                    units: l.total,
                    peak_before: l.before,
                    peak_after: l.after,
                })
                .collect(),
        };
        if r.overloaded > 0 {
            return Ok(Plan::Hold {
                reason: Hold::OverloadedHome,
                stats,
            });
        }
        if r.required > w.max_new_splits {
            return Ok(Plan::Hold {
                reason: Hold::ChangeLimit,
                stats,
            });
        }
        if r.required == 0 {
            return Ok(Plan::Fits { stats });
        }
        match self.survey.refine(&r.splits.ok_or(InvalidMessage)?) {
            Some(proposed) => Ok(Plan::Review {
                expected_revision: self.survey.layout.revision(),
                proposed,
                stats,
            }),
            None => Ok(Plan::Hold {
                reason: Hold::LayoutLimit,
                stats,
            }),
        }
    }
}
