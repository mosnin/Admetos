//! Recompute every v1 reduction for the eight-range private comparison.
//! No oracle data, product data, network, or dependency on the control implementation.
use admetos_sdk::{
    geometry::{Cell, Geometry, HOME_BITS, Home},
    workload::{Plan, Report, Survey},
};
use serde_json::json;
use sha2::{Digest, Sha256};
#[path = "workload/output.rs"]
mod output;

const POINTS: usize = 8;
const ROW: [[u64; 2]; 4] = [[0, 0], [2, 0], [0, 2], [1, 1]];
const SPACING: u32 = 1 << (HOME_BITS - 3);

fn point(i: usize) -> Home {
    Home::new(i as u32 * SPACING).unwrap()
}

// Index prefixes by the implicit binary heap. Index zero is unused.
fn cuts(heap: usize) -> Vec<Vec<usize>> {
    let mut options = vec![vec![heap]];
    if heap < POINTS {
        for first in cuts(2 * heap) {
            for last in cuts(2 * heap + 1) {
                let mut joined = first.clone();
                joined.extend_from_slice(&last);
                options.push(joined);
            }
        }
    }
    options
}

fn main() {
    let covers = cuts(1);
    assert_eq!(covers.len(), 26);
    let mut sizes = [0u64; POINTS];
    let mut digest = Sha256::new();
    let mut round_trips = 0_u64;
    let mut empty = 0_u64;
    let mut count = 0_u64;
    let windows = 4_u32.pow(POINTS as u32);
    let g = Geometry::default();
    for i in 0..windows {
        let rows: [[u64; 2]; POINTS] =
            std::array::from_fn(|j| ROW[((i >> (14 - 2 * j)) & 3) as usize]);
        let homes = rows.iter().filter(|&&u| u != ROW[0]).count();
        let totals: [u64; 2] = std::array::from_fn(|j| rows.iter().map(|u| u[j]).sum());
        let w = json!({"windowVersion":1,"appId":"native","domain":"oracle","snapshot":format!("grid-{i}"),
            "start":0,"end":1,"layout":{"geometryVersion":1,"revision":1,"depth":0,"splits":[]},
            "expectedHomes":homes,"maxNewSplits":7,"metrics":[
                {"name":"volume","capacity":4,"expectedUnits":totals[0]},
                {"name":"traffic","capacity":4,"expectedUnits":totals[1]}]});
        let s = Survey::open(w.to_string().as_bytes()).unwrap();
        let reports: Vec<Report> = (1_usize..2 * POINTS)
            .map(|heap| {
                let depth = heap.ilog2() as u8;
                let prefix =
                    Cell::at(point((heap - (1 << depth)) * (POINTS >> depth)), depth).unwrap();
                let mut p = s.partition(prefix);
                for (k, units) in rows.iter().enumerate() {
                    if prefix.contains(point(k)) && units != &ROW[0] {
                        p.add(point(k), units).unwrap();
                    }
                }
                let report = p.finish().unwrap();
                let wire = report.to_json();
                empty += u64::from(wire["homes"] == 0);
                let restored = s.decode(wire.to_string().as_bytes()).unwrap();
                assert_eq!(report, restored);
                round_trips += 1;
                restored
            })
            .collect();
        let plan = s.review([reports[0].clone()]).unwrap();
        for cover in &covers {
            let folded = s
                .review(cover.iter().map(|&idx| reports[idx - 1].clone()))
                .unwrap();
            assert_eq!(folded, plan, "window {i}");
            count += 1;
        }
        let (placement, stats) = match &plan {
            Plan::Fits { stats } => (&g, stats),
            Plan::Review {
                expected_revision,
                proposed,
                stats,
            } => {
                assert_eq!(*expected_revision, g.revision());
                assert_eq!(proposed.revision(), g.revision() + 1);
                (proposed, stats)
            }
            _ => panic!("unexpected hold in window {i}"),
        };
        let width = placement.cell_count() as usize;
        sizes[width - 1] += 1;
        assert_eq!(stats.homes as usize, homes);
        assert_eq!(stats.required_splits as usize, width - 1);
        assert_eq!(stats.overloaded_homes, 0);
        for (n, m) in totals.iter().zip(&stats.metrics) {
            assert_eq!(m.units, *n);
            assert_eq!(m.peak_before, *n);
            assert!(m.peak_after <= m.capacity);
        }
        let mut record = [0u8; 16];
        record[..2].copy_from_slice(&(i as u16).to_be_bytes());
        record[2..8].copy_from_slice(&[
            homes as u8,
            stats.required_splits as u8,
            totals[0] as u8,
            totals[1] as u8,
            stats.metrics[0].peak_after as u8,
            stats.metrics[1].peak_after as u8,
        ]);
        for (k, out) in record[8..].iter_mut().enumerate() {
            let leaf = placement.cell(point(k));
            assert!(leaf.depth() <= 3);
            *out = (leaf.interval().end / SPACING) as u8;
        }
        digest.update(record);
    }
    println!(
        "{}",
        json!({"protocol":11,"windows":windows,"cuts":covers.len(),"covers":count,
        "roundTrips":round_trips,"empty":empty,"sizes":sizes,"sha256":output::hex(&digest.finalize())})
    );
}
