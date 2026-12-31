//! Admission protects owner capacity. A grant and access to the record
//! remain separate from these counts.
use admetos_sdk::{
    admission::{Gate, Hold, Limits},
    geometry::{Address, Cell, Geometry},
};
use std::{sync::Barrier, thread};

const WORKSPACE: &str = "org_example1";
const A: &str = "urn:admetos:demo:profile:3642";
const B: &str = "urn:admetos:demo:profile:6899";
const OTHER: &str = "urn:admetos:demo:profile:4";
const BUDGET: Limits = Limits {
    total: 8,
    per_workspace: 6,
    per_cell: 4,
    per_record: Some(1),
};

#[test]
fn positive_limits_and_priorities_match_the_existing_stages() {
    for limits in [
        Limits { total: 0, ..BUDGET },
        Limits {
            per_workspace: 0,
            ..BUDGET
        },
        Limits {
            per_cell: 0,
            ..BUDGET
        },
        Limits {
            per_record: Some(0),
            ..BUDGET
        },
    ] {
        assert!(matches!(
            Gate::with_limits(limits, Geometry::default()),
            Err(Hold::Invalid)
        ));
    }
    for (total, per_workspace, per_cell, expected) in [
        (1, 1, 1, Hold::Total),
        (2, 1, 1, Hold::Workspace),
        (2, 2, 1, Hold::Cell),
        (2, 2, 2, Hold::Record),
    ] {
        let gate = Gate::with_limits(
            Limits {
                total,
                per_workspace,
                per_cell,
                ..BUDGET
            },
            Geometry::default(),
        )
        .unwrap();
        let active = gate.enter(WORKSPACE, A).unwrap();
        let before = gate.usage().unwrap();
        assert_eq!(gate.enter(WORKSPACE, A).err(), Some(expected));
        assert_eq!(gate.usage().unwrap(), before);
        drop(active);
        assert_eq!(gate.usage().unwrap().total, 0);
    }
    for gate in [
        Gate::new(8, 6, 4, Geometry::default()).unwrap(),
        Gate::with_limits(
            Limits {
                per_record: None,
                ..BUDGET
            },
            Geometry::default(),
        )
        .unwrap(),
    ] {
        let permits: Vec<_> = (0..4).map(|_| gate.enter(WORKSPACE, A).unwrap()).collect();
        assert_eq!(gate.enter(WORKSPACE, A).err(), Some(Hold::Cell));
        drop(permits);
        assert_eq!(gate.usage().unwrap().total, 0);
    }
}

#[test]
fn record_is_the_entire_address_not_the_cell_home_or_subject() {
    let gate = Gate::with_limits(BUDGET, Geometry::default()).unwrap();
    let first = gate.enter(WORKSPACE, A).unwrap();
    let neighbor = gate.enter(WORKSPACE, B).unwrap();
    assert_eq!(
        first.route().address().home(),
        neighbor.route().address().home()
    );
    assert_ne!(first.route().address(), neighbor.route().address());
    let separate = gate.enter("org_example2", A).unwrap();
    let before = gate.usage().unwrap();
    let attempt = gate.clone().prepare().unwrap().identify(WORKSPACE).unwrap();
    assert_eq!(attempt.enter(A).err(), Some(Hold::Record));
    assert_eq!(gate.usage().unwrap(), before);
    drop(first);
    let again = gate.enter(WORKSPACE, A).unwrap();
    assert_eq!(gate.enter(WORKSPACE, B).err(), Some(Hold::Record));
    drop((neighbor, again, separate));
    assert_eq!(gate.usage().unwrap().total, 0);

    // Exact UTF-8 spelling, without treating presentation as identity.
    let composed = gate.enter("caf\u{e9}", A).unwrap();
    let decomposed = gate.enter("cafe\u{301}", A).unwrap();
    assert_eq!(gate.usage().unwrap().workspaces, 2);
    drop((composed, decomposed));
}

#[test]
fn release_uses_live_cell_and_original_record_after_split_and_failed_merge() {
    let gate = Gate::with_limits(
        Limits {
            per_cell: 3,
            ..BUDGET
        },
        Geometry::default(),
    )
    .unwrap();
    let split = Geometry::default().split(Cell::ROOT).unwrap();
    assert_ne!(
        split.cell(Address::new(WORKSPACE, A).unwrap().home()),
        split.cell(Address::new(WORKSPACE, OTHER).unwrap().home())
    );
    let before = gate.enter(WORKSPACE, A).unwrap();
    let waiting = gate.prepare().unwrap().identify(WORKSPACE).unwrap();
    let peer = gate.enter(WORKSPACE, B).unwrap();
    let merge = split.merge(Cell::ROOT).unwrap();
    assert_eq!(gate.regroup(1, split).unwrap().regrouped, 2);
    assert_eq!(waiting.enter(A).err(), Some(Hold::Record));
    let third = gate.enter(WORKSPACE, OTHER).unwrap();
    let fourth = gate
        .enter("org_example2", "urn:admetos:demo:profile:0")
        .unwrap();
    let charged = gate.usage().unwrap();
    assert_eq!(gate.regroup(2, merge.clone()), Err(Hold::Cell));
    assert_eq!(gate.usage().unwrap(), charged);
    assert_eq!(before.route().revision(), 1);
    assert_eq!(gate.enter(WORKSPACE, A).err(), Some(Hold::Record));
    drop(before);
    let next = gate.enter(WORKSPACE, A).unwrap();
    assert_eq!(next.route().revision(), 2);
    drop((third, fourth));
    assert_eq!(gate.regroup(2, merge).unwrap().active, 2);
    assert_eq!(gate.enter(WORKSPACE, A).err(), Some(Hold::Record));
    drop((peer, next));
    let empty = gate.usage().unwrap();
    assert_eq!(
        (
            empty.total,
            empty.identified,
            empty.routed,
            empty.homes,
            empty.cells
        ),
        (0, 0, 0, 0, 0)
    );
}

#[test]
fn simultaneous_workers_share_one_limit_for_each_neighbor() {
    let gate = Gate::with_limits(
        Limits {
            total: 32,
            per_workspace: 32,
            per_cell: 32,
            per_record: Some(2),
        },
        Geometry::default(),
    )
    .unwrap();
    let start = Barrier::new(17);
    let held = Barrier::new(17);
    let settled = Barrier::new(17);
    thread::scope(|scope| {
        let workers: Vec<_> = (0..16)
            .map(|i| {
                let gate = gate.clone();
                let (start, held, settled) = (&start, &held, &settled);
                scope.spawn(move || {
                    let key = if i % 2 == 0 { A } else { B };
                    start.wait();
                    let result = if i % 4 < 2 {
                        gate.enter(WORKSPACE, key)
                    } else {
                        gate.prepare()
                            .and_then(|s| s.identify(WORKSPACE))
                            .and_then(|s| s.enter(key))
                    };
                    held.wait();
                    settled.wait();
                    (i % 2, result.map(|p| p.route().revision()))
                })
            })
            .collect();
        start.wait();
        held.wait();
        let usage = gate.usage();
        let moved = gate.regroup(1, Geometry::default().split(Cell::ROOT).unwrap());
        settled.wait();
        assert_eq!(usage.unwrap().total, 4);
        assert_eq!(moved.unwrap().regrouped, 4);
        let mut accepted = [0, 0];
        for worker in workers {
            let (key, reply) = worker.join().unwrap();
            match reply {
                Ok(1) => accepted[key] += 1,
                Err(Hold::Record) => (),
                other => panic!("unexpected acquisition {other:?}"),
            }
        }
        assert_eq!(accepted, [2, 2]);
    });
    assert_eq!(gate.usage().unwrap().total, 0);
}

#[test]
fn a_dropped_request_and_an_unwinding_owner_do_not_leave_a_charge() {
    let gate = Gate::with_limits(BUDGET, Geometry::default()).unwrap();
    let before = gate.usage().unwrap();
    let result = std::panic::catch_unwind(|| {
        let _active = gate.enter(WORKSPACE, A).unwrap();
        let _identified = gate.prepare().unwrap().identify(WORKSPACE).unwrap();
        panic!("synthetic owner failure");
    });
    assert!(result.is_err());
    assert_eq!(gate.usage().unwrap(), before);
    drop(gate.enter(WORKSPACE, A).unwrap());
    assert_eq!(gate.usage().unwrap(), before);
}
