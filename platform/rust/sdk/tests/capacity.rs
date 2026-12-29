//! Representation limits for adaptive multi-resource planning.
use admetos_sdk::{
    geometry::{Cell, HOME_BITS, Home, MAX_CELL_SPLITS},
    wire::MAX_INTEGER,
    workload::{Hold, Plan, Survey},
};
use serde_json::{Value, json};

fn window(depth: u8, splits: &[String], budget: usize, count: u32, units: u64) -> Value {
    json!({"windowVersion":1,"appId":"notes","domain":"updates","snapshot":"end:42",
        "start":1,"end":MAX_INTEGER,"layout":{"geometryVersion":1,"depth":depth,"splits":splits,"revision":MAX_INTEGER-1},
        "expectedHomes":count,"maxNewSplits":budget,
        "metrics":[{"name":"pages","capacity":1,"expectedUnits":units}]})
}
fn survey(w: &Value) -> Survey {
    Survey::open(w.to_string().as_bytes()).unwrap()
}

#[test]
fn whole_level_compresses_only_after_budget_check() {
    let count = 2 * MAX_CELL_SPLITS as u32;
    for budget in [MAX_CELL_SPLITS - 1, MAX_CELL_SPLITS] {
        let s = survey(&window(12, &[], budget, count, u64::from(count)));
        let mut p = s.partition(Cell::ROOT);
        for k in 0..count {
            p.add(Home::new(k << (HOME_BITS - 13)).unwrap(), &[1])
                .unwrap();
        }
        let r = p.finish().unwrap().to_json();
        assert_eq!(r["requiredSplits"], MAX_CELL_SPLITS);
        let bytes = r.to_string();
        let mut collector = s.collect();
        collector.receive(bytes.as_bytes()).unwrap();
        let plan = collector.finish().unwrap();
        if budget == MAX_CELL_SPLITS {
            assert_eq!(r["splits"].as_array().unwrap().len(), MAX_CELL_SPLITS);
            let Plan::Review {
                expected_revision,
                proposed,
                stats,
            } = plan
            else {
                panic!()
            };
            assert_eq!(expected_revision, MAX_INTEGER - 1);
            assert_eq!(proposed.revision(), MAX_INTEGER);
            assert_eq!(proposed.depth(), 13);
            assert!(proposed.splits().is_empty());
            assert_eq!(proposed.cell_count(), count);
            assert_eq!(stats.metrics[0].peak_after, 1);
        } else {
            assert!(r["splits"].is_null());
            assert!(matches!(
                plan,
                Plan::Hold {
                    reason: Hold::ChangeLimit,
                    ..
                }
            ));
        }
    }
}

#[test]
fn a_full_exception_table_does_not_mean_the_next_level_is_complete() {
    let existing: Vec<_> = (0..MAX_CELL_SPLITS)
        .rev()
        .map(|n| format!("{n:013b}"))
        .collect();
    let s = survey(&window(13, &existing, 1, 2, 2));
    let mut p = s.partition(Cell::ROOT);
    for value in [
        (1 << HOME_BITS) - (1 << (HOME_BITS - 13)),
        (1 << HOME_BITS) - 1,
    ] {
        p.add(Home::new(value).unwrap(), &[1]).unwrap();
    }
    let r = p.finish().unwrap();
    assert_eq!(r.to_json()["splits"], json!(["1111111111111"]));
    let proof = s.decode(r.to_json().to_string().as_bytes()).unwrap();
    assert!(matches!(
        s.review([proof]).unwrap(),
        Plan::Hold {
            reason: Hold::LayoutLimit,
            ..
        }
    ));
}

#[test]
fn eight_metrics_and_one_home_at_a_time_never_lose_the_first_examples() {
    let mut w = window(HOME_BITS, &[], 0, 16, 32);
    w["metrics"] = json!(
        (0..8)
            .map(|i| json!({"name":format!("q{i}"),"capacity":1,"expectedUnits":4}))
            .collect::<Vec<_>>()
    );
    let s = survey(&w);
    let mut reduction = s.collect();
    for i in 0..16 {
        let h = Home::new(i).unwrap();
        let mut part = s.partition(Cell::at(h, HOME_BITS).unwrap());
        let mut load = [0u64; 8];
        load[i as usize % 8] = 2;
        part.add(h, &load).unwrap();
        reduction
            .receive(part.finish().unwrap().to_json().to_string().as_bytes())
            .unwrap();
    }
    for d in (1..=HOME_BITS - 4).rev() {
        let h = Home::new(1 << (HOME_BITS - d)).unwrap();
        let p = s.partition(Cell::at(h, d).unwrap());
        reduction.add(p.finish().unwrap()).unwrap();
    }
    let Plan::Hold {
        reason: Hold::OverloadedHome,
        stats,
    } = reduction.finish().unwrap()
    else {
        panic!()
    };
    assert_eq!(stats.overloaded_homes, 16);
    assert_eq!(stats.required_splits, 0);
    assert_eq!(stats.examples, (0..8).collect::<Vec<u32>>());
    assert_eq!(stats.metrics.len(), 8);
    for m in stats.metrics {
        assert_eq!((m.units, m.peak_before, m.peak_after), (4, 2, 2));
    }
}
