//! Local concurrency and ordering under reconfiguration.
use admetos_sdk::{
    admission::{Adoption, Gate, Hold},
    geometry::{Address, Cell, Geometry},
};
use std::{
    sync::{Arc, Barrier},
    thread,
};

const ORG: &str = "org_example1";
const FIRST: &str = "urn:admetos:demo:profile:0";
const OTHER: &str = "urn:admetos:demo:profile:4";

fn gate() -> Gate {
    Gate::new(4, 2, 1, Geometry::default()).unwrap()
}

#[test]
fn budget_charges_release_at_every_stage() {
    for limits in [(0, 1, 1), (1, 0, 1), (1, 1, 0)] {
        assert!(matches!(
            Gate::new(limits.0, limits.1, limits.2, Geometry::default()),
            Err(Hold::Invalid)
        ));
    }
    let gate = gate();
    let empty = gate.usage().unwrap();
    assert!(matches!(
        gate.prepare().unwrap().identify(""),
        Err(Hold::Invalid)
    ));
    assert!(matches!(gate.enter(ORG, ""), Err(Hold::Invalid)));
    assert_eq!(gate.usage().unwrap(), empty);
    let first = gate.prepare().unwrap();
    let waiting = gate.prepare().unwrap().identify(ORG).unwrap();
    let permit = gate.enter(ORG, FIRST).unwrap();
    assert!(matches!(gate.enter(ORG, FIRST), Err(Hold::Workspace)));
    assert!(matches!(gate.enter("different", FIRST), Err(Hold::Cell)));
    let pending = gate.prepare().unwrap();
    assert!(matches!(gate.prepare(), Err(Hold::Total)));
    assert_eq!(gate.usage().unwrap().total, 4);
    assert_eq!(gate.usage().unwrap().identified, 2);
    drop(pending);
    drop(permit);
    let other = waiting.enter(OTHER).unwrap();
    assert_eq!(gate.usage().unwrap().total, 2);
    drop(other);
    drop(first);
    assert_eq!(gate.usage().unwrap(), empty);
}

#[test]
fn a_failed_regroup_preserves_old_charges_and_accepted_routes() {
    let two = Geometry::default().split(Cell::ROOT).unwrap();
    let merged = two.merge(Cell::ROOT).unwrap();
    let gate = gate();
    let hold = gate.enter(ORG, FIRST).unwrap();
    let pending = gate.prepare().unwrap();
    let next = gate.prepare().unwrap().identify(ORG).unwrap();
    assert_eq!(gate.reconfigure(1, two.clone()), Err(Hold::Active));
    assert_eq!(gate.regroup(2, two.clone()), Err(Hold::Revision));
    assert_eq!(
        gate.regroup(1, two.clone()),
        Ok(Adoption {
            revision: 2,
            active: 3,
            regrouped: 1
        })
    );
    let second = next.enter(OTHER).unwrap();
    assert_eq!(second.route().revision(), 2);
    assert_eq!(hold.route().revision(), 1);
    let before = gate.usage().unwrap();
    assert_eq!(before.cells, 2);
    assert_eq!(gate.regroup(2, merged.clone()), Err(Hold::Cell));
    assert_eq!(gate.usage().unwrap(), before);
    drop(second);
    assert_eq!(gate.regroup(2, merged).unwrap().regrouped, 1);
    assert_eq!(hold.route().cell(), Cell::ROOT);
    assert!(matches!(gate.enter("other", FIRST), Err(Hold::Cell)));
    drop(hold);
    let last = pending.identify("other").unwrap().enter(FIRST).unwrap();
    assert_eq!(last.route().revision(), 3);
    drop(last);
    assert_eq!(gate.reconfigure(3, two), Err(Hold::Revision));
    gate.reconfigure(3, Geometry::new(9, 20, &[]).unwrap())
        .unwrap();
    assert_eq!(gate.usage().unwrap().total, 0);
}

#[test]
fn shared_homes_keep_distinct_charges() {
    let a = "urn:admetos:demo:profile:3642";
    let b = "urn:admetos:demo:profile:6899";
    let gate = Gate::new(4, 4, 2, Geometry::default()).unwrap();
    let x = gate.enter(ORG, a).unwrap();
    let y = gate.enter(ORG, b).unwrap();
    assert_ne!(x.route().address(), y.route().address());
    assert_eq!(gate.usage().unwrap().homes, 1);
    let deep = Geometry::new(2, 24, &[]).unwrap();
    assert_eq!(gate.regroup(1, deep).unwrap().regrouped, 2);
    assert!(matches!(gate.enter(ORG, b), Err(Hold::Cell)));
    drop(x);
    assert_eq!(gate.usage().unwrap().routed, 1);
    drop(y);
    assert_eq!(gate.usage().unwrap().homes, 0);
    assert_eq!(
        Address::new(ORG, a).unwrap().home(),
        Address::new(ORG, b).unwrap().home()
    );
}

#[test]
fn drops_during_unwind_leave_no_history() {
    let gate = gate();
    let empty = gate.usage().unwrap();
    let exit = std::panic::catch_unwind(|| {
        let _held = gate.enter(ORG, FIRST).unwrap();
        let _other = gate.prepare().unwrap();
        panic!("synthetic task cancellation");
    });
    assert!(exit.is_err());
    assert_eq!(gate.usage().unwrap(), empty);
}

#[test]
fn concurrent_acquisition_is_bounded_even_before_identification() {
    let gate = Gate::new(8, 8, 8, Geometry::default()).unwrap();
    let start = Arc::new(Barrier::new(17));
    let ready = Arc::new(Barrier::new(17));
    let release = Arc::new(Barrier::new(17));
    let mut tasks = Vec::new();
    for _ in 0..16 {
        let (gate, start, ready, release) =
            (gate.clone(), start.clone(), ready.clone(), release.clone());
        tasks.push(thread::spawn(move || {
            start.wait();
            let charge = gate.prepare();
            ready.wait();
            release.wait();
            charge.is_ok()
        }));
    }
    start.wait();
    ready.wait();
    let usage = gate.usage();
    let active = gate.regroup(1, Geometry::new(2, 20, &[]).unwrap());
    release.wait();
    let accepted = tasks
        .into_iter()
        .map(|t| usize::from(t.join().unwrap()))
        .sum::<usize>();
    assert_eq!(accepted, 8);
    assert_eq!(usage.unwrap().total, 8);
    assert_eq!(
        active.unwrap(),
        Adoption {
            revision: 2,
            active: 8,
            regrouped: 0
        }
    );
    assert_eq!(gate.usage().unwrap().total, 0);
}
