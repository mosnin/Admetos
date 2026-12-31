//! Workload v1. Whole and partitioned observations must agree on the same window.
use admetos_sdk::{
    geometry::{Cell, HOME_BITS, Home},
    routing::layout_json,
    wire::MAX_INTEGER,
    workload::{Hold, Plan, Survey},
};
use serde_json::{Value, json};

const END: u32 = 1 << HOME_BITS;
fn window() -> Value {
    json!({"windowVersion":1,"appId":"notes","domain":"updates","snapshot":"ledger:142",
       "start":0,"end":1000,"layout":{"geometryVersion":1,"depth":0,"splits":[],"revision":12},
       "expectedHomes":4,"maxNewSplits":4,"metrics":[
           {"name":"writes","capacity":5,"expectedUnits":10},{"name":"cpu_us","capacity":10,"expectedUnits":15}]})
}
fn open(w: &Value) -> Survey {
    Survey::open(w.to_string().as_bytes()).unwrap()
}
fn home(h: u32) -> Home {
    Home::new(h).unwrap()
}
const ROWS: [(u32, [u64; 2]); 4] = [
    (0, [4, 1]),
    (END / 4, [2, 2]),
    (END / 2, [3, 8]),
    (END - 1, [1, 4]),
];
fn report(s: &Survey, p: &str) -> admetos_sdk::workload::Report {
    let c: Cell = p.parse().unwrap();
    let mut part = s.partition(c);
    for (h, load) in ROWS {
        if c.contains(home(h)) {
            part.add(home(h), &load).unwrap();
        }
    }
    part.finish().unwrap()
}
fn plan(w: Value) -> Plan {
    let s = open(&w);
    s.review([report(&s, "")]).unwrap()
}
#[test]
fn joint_refinement_matches_shards_and_promotes_full_levels() {
    let s = open(&window());
    let left = s.combine(report(&s, "00"), report(&s, "01")).unwrap();
    let root = s.combine(left.clone(), report(&s, "1")).unwrap();
    assert_eq!(root, report(&s, ""));
    let shape = root.to_json();
    assert_eq!(shape["splits"], json!(["", "0", "1"]));
    assert_eq!(shape["peakBefore"], json!([10, 15]));
    assert_eq!(shape["peakAfter"], json!([4, 8]));
    let mut fold = s.collect();
    fold.receive(left.to_json().to_string().as_bytes()).unwrap();
    fold.add(report(&s, "10")).unwrap();
    fold.add(report(&s, "11")).unwrap();
    let result = fold.finish().unwrap();
    assert_eq!(result, s.review([root]).unwrap());
    let Plan::Review {
        expected_revision,
        proposed,
        stats,
    } = result
    else {
        panic!()
    };
    assert_eq!(expected_revision, 12);
    assert_eq!(stats.required_splits, 3);
    assert_eq!(
        layout_json(&proposed),
        json!({"geometryVersion":1,"revision":13,"depth":2,"splits":[]})
    );
}

#[test]
fn watches_budget_revision_and_hot_home_even_if_rows_are_sparse() {
    let mut w = window();
    w["layout"]["revision"] = json!(MAX_INTEGER);
    assert!(matches!(
        plan(w.clone()),
        Plan::Hold {
            reason: Hold::LayoutLimit,
            ..
        }
    ));
    w["maxNewSplits"] = json!(2);
    assert!(report(&open(&w), "").to_json()["splits"].is_null());
    assert!(matches!(
        plan(w.clone()),
        Plan::Hold {
            reason: Hold::ChangeLimit,
            ..
        }
    ));
    w["metrics"][0]["capacity"] = json!(2);
    let Plan::Hold {
        reason: Hold::OverloadedHome,
        stats,
    } = plan(w.clone())
    else {
        panic!()
    };
    assert_eq!(stats.overloaded_homes, 2);
    assert_eq!(stats.examples, [0, END / 2]);
    assert_eq!(stats.metrics[0].peak_after, 4);
    w["expectedHomes"] = json!(3);
    assert!(matches!(plan(w), Plan::Incomplete { homes: 4, .. }));
}
#[test]
fn adaptive_layout_and_empty_ranges_preserve_peaks() {
    let mut w = window();
    w["layout"]["splits"] = json!(["1", "", "0"]);
    let s = open(&w);
    assert!(matches!(plan(w.clone()), Plan::Fits { .. }));
    w["layout"]["splits"] = json!(["", "0", "1"]);
    assert_eq!(s.window_hash(), open(&w).window_hash());
    assert_eq!(report(&s, "001").to_json()["homes"], 0);
    let split = s.combine(report(&s, "000"), report(&s, "001")).unwrap();
    assert_eq!(split, report(&s, "00"));
    let plan = s
        .review([split, report(&s, "01"), report(&s, "1")])
        .unwrap();
    assert_eq!(plan.to_json()["stats"]["metrics"][1]["peakBefore"], 8);
}

#[test]
fn incomplete_or_failed_observations_never_authorize_change() {
    let s = open(&window());
    assert!(matches!(
        s.review([]).unwrap(),
        Plan::Incomplete { homes: 0, .. }
    ));
    assert!(matches!(
        s.review([report(&s, "0")]).unwrap(),
        Plan::Incomplete { homes: 2, .. }
    ));
    let mut w = window();
    w["metrics"][0]["expectedUnits"] = json!(11);
    assert!(matches!(plan(w.clone()), Plan::Incomplete { homes: 4, .. }));
    let other = open(&w);
    let mut c = s.collect();
    assert!(c.add(report(&other, "")).is_err());
    assert!(c.finish().is_err());
    let mut c = s.collect();
    let left = report(&s, "0");
    c.add(left.clone()).unwrap();
    assert!(c.add(left.clone()).is_err());
    assert!(c.add(report(&s, "1")).is_err());
    assert!(c.finish().is_err());
    assert!(s.combine(report(&s, "1"), left).is_err());
    assert!(s.review([report(&s, "0"), report(&s, "11")]).is_err());
    for (h, n) in [
        (1, &[5, 1][..]),
        (0, &[3, 2]),
        (2, &[4]),
        (3, &[0, 0]),
        (END - 1, &[1, 1]),
        (5, &[MAX_INTEGER + 1, 0]),
    ] {
        let mut p = s.partition("0".parse().unwrap());
        p.add(home(1), &[1, 2]).unwrap();
        assert!(p.add(home(h), n).is_err());
        assert!(p.add(home(8), &[1, 2]).is_err());
        assert!(p.finish().is_err());
    }
}
#[test]
fn bounded_aggregates_never_round_or_wrap() {
    let s = open(&window());
    let mut p = s.partition(Cell::ROOT);
    p.add(home(0), &[MAX_INTEGER, 0]).unwrap();
    p.add(home(END - 1), &[1, 0]).unwrap();
    assert!(p.finish().is_err());
    let mut l = s.partition("0".parse().unwrap());
    l.add(home(0), &[MAX_INTEGER, 0]).unwrap();
    let l = l.finish().unwrap();
    let mut r = s.partition("1".parse().unwrap());
    r.add(home(END - 1), &[1, 0]).unwrap();
    let r = r.finish().unwrap();
    assert!(s.combine(l.clone(), r.clone()).is_err());
    assert!(s.review([l, r]).is_err());
}
#[test]
fn refuse_ambiguous_or_inconsistent_input_before_reduction() {
    for (path, value) in [
        ("/appId", json!("x")),
        ("/domain", json!("bad_domain")),
        ("/snapshot", json!("!snap")),
        ("/start", json!(1000)),
        ("/end", json!(0)),
        ("/expectedHomes", json!(26)),
        ("/expectedHomes", json!(0)),
        ("/layout/splits", json!(["11"])),
        ("/maxNewSplits", json!(4097)),
        ("/metrics/0/name", json!("cpu_us")),
        ("/metrics/1/name", json!("8x")),
        ("/metrics/0/capacity", json!(0)),
        ("/metrics", json!([])),
        ("/metrics/0/expectedUnits", json!(MAX_INTEGER + 1)),
    ] {
        let mut w = window();
        *w.pointer_mut(path).unwrap() = value;
        assert!(Survey::open(w.to_string().as_bytes()).is_err(), "{path}");
    }
    let s = open(&window());
    let root = report(&s, "").to_json();
    for (field, value) in [
        ("unknown", json!(1)),
        ("prefix", json!("1")),
        ("reportVersion", json!(2)),
        ("overloadedHomes", json!(1)),
        ("examples", json!([1])),
        ("homes", json!(0)),
        ("homes", json!(29)),
        ("splits", Value::Null),
        ("splits", json!(["", "0", "0"])),
        ("splits", json!(["", "01", "1"])),
        ("requiredSplits", json!(2)),
        ("units", json!([10])),
        ("peakBefore", json!([9, 15])),
        ("peakAfter", json!([4, 11])),
        ("peakAfter", json!([1, 1])),
        ("windowHash", json!("other")),
    ] {
        let mut v = root.clone();
        v[field] = value;
        let mut c = s.collect();
        assert!(c.receive(v.to_string().as_bytes()).is_err(), "{field}");
        assert!(c.finish().is_err());
    }
    let ambiguous = root.to_string().replacen('{', "{\"homes\":4,", 1);
    assert!(s.decode(ambiguous.as_bytes()).is_err());
    let mut w = window();
    w["maxNewSplits"] = json!(0);
    let s = open(&w);
    let mut v = report(&s, "").to_json();
    v.as_object_mut().unwrap().remove("splits");
    assert!(s.decode(v.to_string().as_bytes()).is_err());
}
