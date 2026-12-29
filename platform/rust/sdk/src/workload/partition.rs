use super::{
    Cell, HOME_BITS, InvalidMessage, Load, Loads, MAX_INTEGER, Report, Result, SAMPLE, Survey,
};
use crate::geometry::Home;

/// Ordered streaming observer for one cell. Counts all occupied homes, stores
/// neither their identifiers nor their measurements beyond the open path.
/// Only the first eight overloaded coordinates are retained as examples.
pub struct Partition<'a> {
    survey: &'a Survey,
    report: Report,
    levels: [Loads; HOME_BITS as usize + 1],
    previous: Option<Home>,
    failed: bool,
}

impl Survey {
    /// Observe a disjoint range. Use [Cell::ROOT] for a single observer.
    pub fn partition(&self, prefix: Cell) -> Partition<'_> {
        Partition {
            survey: self,
            report: Report {
                hash: self.hash.clone(),
                prefix,
                dimensions: self.window.metrics.len(),
                homes: 0,
                loads: Loads::default(),
                overloaded: 0,
                examples: Vec::new(),
                required: 0,
                splits: Some(Vec::new()),
            },
            levels: [Loads::default(); HOME_BITS as usize + 1],
            previous: None,
            failed: false,
        }
    }
}

impl Partition<'_> {
    // Close only prefixes that cannot receive another row, youngest first.
    // Missing branches contribute zero, even for an empty partition.
    fn close(&mut self, last: Home, level: u8) -> Result<()> {
        let cell = Cell::at(last, level).map_err(|_| InvalidMessage)?;
        let load = &mut self.levels[level as usize];
        if self.survey.close(cell, load) {
            self.report.required += 1;
            if self.report.required > self.survey.window.max_new_splits {
                self.report.splits = None;
            } else if let Some(splits) = &mut self.report.splits {
                splits.push(cell);
            }
        }
        if level == self.report.prefix.depth() {
            self.report.loads = *load;
        } else {
            let done = std::mem::take(load);
            let parent = &mut self.levels[level as usize - 1];
            for (p, l) in parent[..self.report.dimensions].iter_mut().zip(done) {
                p.absorb(l)?;
            }
        }
        Ok(())
    }

    /// Record one occupied home, in strictly increasing numeric order.
    /// Supply exactly one nonnegative quantity per metric in the pinned order.
    /// A failure permanently closes this observation.
    pub fn add(&mut self, home: Home, units: &[u64]) -> Result<()> {
        if self.failed {
            return Err(InvalidMessage);
        }
        self.failed = true;
        if !self.report.prefix.contains(home)
            || units.len() != self.report.dimensions
            || !units.iter().any(|&v| v > 0)
            || units.iter().any(|&v| v > MAX_INTEGER)
        {
            return Err(InvalidMessage);
        }
        if let Some(prev) = self.previous {
            if prev >= home {
                return Err(InvalidMessage);
            }
            let common = (prev.get() ^ home.get()).leading_zeros() as u8 - (32 - HOME_BITS);
            for d in (common + 1..=HOME_BITS).rev() {
                self.close(prev, d)?;
            }
        }
        let mut hot = false;
        for ((l, m), &n) in self.levels[HOME_BITS as usize]
            .iter_mut()
            .zip(&self.survey.window.metrics)
            .zip(units)
        {
            *l = Load {
                total: n,
                ..Load::default()
            };
            hot |= n > m.capacity;
        }
        if hot {
            self.report.overloaded += 1;
            if self.report.examples.len() < SAMPLE {
                self.report.examples.push(home.get());
            }
        }
        self.report.homes += 1;
        self.previous = Some(home);
        self.failed = false;
        Ok(())
    }

    /// End the observation, including an empty range. Never reuse a failed read.
    pub fn finish(mut self) -> Result<Report> {
        if self.failed {
            return Err(InvalidMessage);
        }
        if let Some(prev) = self.previous {
            for level in (self.report.prefix.depth()..=HOME_BITS).rev() {
                self.close(prev, level)?;
            }
        }
        if let Some(s) = &mut self.report.splits {
            s.sort_unstable();
        }
        Ok(self.report)
    }
}
