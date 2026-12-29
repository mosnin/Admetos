use super::{
    Cell, HOME_BITS, InvalidMessage, Load, Loads, MAX_CELL_SPLITS, MAX_METRICS, Report, Result,
    SAMPLE, SPACE, Survey, layout_json,
};
use crate::{
    geometry::AppId,
    routing::layout,
    wire::{arguments_hash, operation_key, parse},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Metric {
    pub name: String,
    pub capacity: u64,
    pub expected_units: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Window {
    window_version: u8,
    app_id: String,
    domain: String,
    snapshot: String,
    start: u64,
    end: u64,
    layout: Value,
    pub expected_homes: u32,
    pub max_new_splits: u32,
    pub metrics: Vec<Metric>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Document {
    report_version: u8,
    window_hash: String,
    prefix: String,
    homes: u32,
    units: Vec<u64>,
    peak_before: Vec<u64>,
    peak_after: Vec<u64>,
    overloaded_homes: u32,
    examples: Vec<u32>,
    required_splits: u32,
    // Required, explicitly null when the change budget is exhausted.
    splits: Value,
}

fn feasible(homes: u32, counts: impl Iterator<Item = u64>) -> bool {
    // Saturation avoids adding large quantities with different units.
    let total = counts.fold(0, |a, b| SPACE.min(a + b.min(u64::from(SPACE)) as u32));
    if homes == 0 {
        total == 0
    } else {
        homes <= total
    }
}

impl Survey {
    /// Pin a trusted complete v1 window, including its existing layout and
    /// independently measured totals. Time is UTC milliseconds, end exclusive.
    pub fn open(bytes: &[u8]) -> Result<Self> {
        let mut v = parse(bytes)?;
        let mut w: Window = serde_json::from_value(v.clone()).map_err(|_| InvalidMessage)?;
        if w.window_version != 1
            || AppId::new(&w.app_id).is_err()
            || AppId::new(&w.domain).is_err()
            || !operation_key(&w.snapshot)
            || w.start >= w.end
            || w.expected_homes > SPACE
            || w.max_new_splits > MAX_CELL_SPLITS as u32
            || !(1..=MAX_METRICS).contains(&w.metrics.len())
            || !feasible(w.expected_homes, w.metrics.iter().map(|m| m.expected_units))
        {
            return Err(InvalidMessage);
        }
        for (i, m) in w.metrics.iter().enumerate() {
            let name = &m.name;
            if m.capacity == 0
                || !(1..=32).contains(&name.len())
                || !name.as_bytes()[0].is_ascii_lowercase()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
                || w.metrics[..i].iter().any(|other| other.name == *name)
            {
                return Err(InvalidMessage);
            }
        }
        let layout = layout(&w.layout)?;
        w.layout = Value::Null;
        v["layout"] = layout_json(&layout);
        let hash = arguments_hash(&json!({"protocol":"admetos.workload.window.v1","window":v}))?;
        Ok(Self {
            window: w,
            layout,
            hash,
        })
    }

    /// Decode one v1 report for this window. A structurally consistent report
    /// remains a claim by the observer. Verify its provenance independently.
    pub fn decode(&self, bytes: &[u8]) -> Result<Report> {
        let d: Document = serde_json::from_value(parse(bytes)?).map_err(|_| InvalidMessage)?;
        let prefix: Cell = d.prefix.parse().map_err(|_| InvalidMessage)?;
        let bounds = prefix.interval();
        let width = bounds.end - bounds.start;
        let required = d.required_splits;
        let overloaded = d.overloaded_homes;
        let dimensions = self.window.metrics.len();
        if d.report_version != 1
            || d.window_hash != self.hash
            || d.homes > width
            || overloaded > d.homes
            || required >= width
            || (required > 0 && d.homes == 0)
            || d.examples.len() != SAMPLE.min(overloaded as usize)
            || d.examples.iter().any(|i| !bounds.contains(i))
            || d.examples.windows(2).any(|p| p[0] >= p[1])
            || d.units.len() != dimensions
            || d.peak_before.len() != dimensions
            || d.peak_after.len() != dimensions
            || !feasible(d.homes, d.units.iter().copied())
            || d.splits.is_null() != (required > self.window.max_new_splits)
        {
            return Err(InvalidMessage);
        }

        // The existing leaves inside this prefix equal the implicit base cut
        // plus one per explicit internal node. Ancestors sort before the prefix.
        let known = self.layout.splits();
        let start = known.partition_point(|&x| x < prefix);
        let end = known.partition_point(|x| x.interval().start < bounds.end);
        let leaves =
            (1u32 << self.layout.depth().saturating_sub(prefix.depth())) + (end - start) as u32;
        if required + leaves > width {
            return Err(InvalidMessage);
        }
        let splits = if d.splits.is_null() {
            None
        } else {
            let list = d
                .splits
                .as_array()
                .filter(|list| list.len() == required as usize)
                .ok_or(InvalidMessage)?;
            let mut cells = Vec::with_capacity(list.len());
            for item in list {
                let c: Cell = item
                    .as_str()
                    .ok_or(InvalidMessage)?
                    .parse()
                    .map_err(|_| InvalidMessage)?;
                if c.depth() < prefix.depth()
                    || c.depth() >= HOME_BITS
                    || !bounds.contains(&c.interval().start)
                    || cells.last().is_some_and(|&prev| prev >= c)
                    || self.internal(c)
                {
                    return Err(InvalidMessage);
                }
                if c != prefix {
                    let p = c.parent().ok_or(InvalidMessage)?;
                    if !self.internal(p) && cells.binary_search(&p).is_err() {
                        return Err(InvalidMessage);
                    }
                }
                cells.push(c);
            }
            Some(cells)
        };

        let mut loads = Loads::default();
        let mut before_hot = false;
        let mut after_hot = false;
        let mut possible_hot = 0u64;
        for (i, m) in self.window.metrics.iter().enumerate() {
            let total = d.units[i];
            let before = d.peak_before[i];
            let after = d.peak_after[i];
            let minimum = |count: u32| total.div_ceil(u64::from(count.min(d.homes).max(1)));
            if before > total
                || after > before
                || (required == 0 && before != after)
                || before < minimum(leaves)
                || after < minimum(leaves + required)
            {
                return Err(InvalidMessage);
            }
            before_hot |= before > m.capacity;
            after_hot |= after > m.capacity;
            if after > m.capacity {
                possible_hot += total / (m.capacity + 1);
            }
            loads[i] = Load {
                total,
                before,
                after,
            };
        }
        if after_hot != (overloaded > 0)
            || possible_hot < u64::from(overloaded)
            || before_hot != (required > 0 || overloaded > 0)
            || (leaves == 1 && width > 1 && before_hot != (required > 0))
        {
            return Err(InvalidMessage);
        }
        Ok(Report {
            hash: d.window_hash,
            prefix,
            dimensions,
            homes: d.homes,
            loads,
            overloaded,
            examples: d.examples,
            required,
            splits,
        })
    }
}

impl Report {
    /// Serialize only the workload v1 fields. Keep the report private.
    pub fn to_json(&self) -> Value {
        let loads = &self.loads[..self.dimensions];
        let splits = self
            .splits
            .as_ref()
            .map(|s| s.iter().map(ToString::to_string).collect::<Vec<_>>());
        json!({"reportVersion":1,"windowHash":self.hash,"prefix":self.prefix.to_string(),"homes":self.homes,
           "units":loads.iter().map(|l|l.total).collect::<Vec<_>>(),
           "peakBefore":loads.iter().map(|l|l.before).collect::<Vec<_>>(),
           "peakAfter":loads.iter().map(|l|l.after).collect::<Vec<_>>(),
           "overloadedHomes":self.overloaded,"examples":self.examples,
           "requiredSplits":self.required,"splits":splits})
    }
}
