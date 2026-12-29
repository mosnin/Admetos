//! Owner decisions retained in independently mapped, synthetic files.
use admetos_sdk::{
    geometry::Address,
    owners::{Inventory, MAX_FILES, MAX_HEAD, Unavailable, Writer},
    wire::canonical,
};
use serde_json::{Value, json};

fn id(n: u32) -> String {
    format!("deca0000-0000-4000-9000-{n:012x}")
}
fn owner(n: u32, prefix: &str) -> Value {
    json!({"appId":"demo","geometryVersion":1,"ownerVersion":1,"treeId":id(if prefix.is_empty(){n}else{1}),"ownerId":id(n),"prefix":prefix})
}
fn split(p: &Value, l: &Value, r: &Value) -> Value {
    json!({"splitVersion":1,"parent":p,"left":l,"right":r,
 "review":{"reference":"test:divide","maxRows":3,"maxSharedRows":1},
 "counts":{"parent":3,"left":2,"right":2,"shared":1},"recordedAt":"2026-12-28T00:00:00.000Z"})
}
fn join(p: &Value, l: &Value, r: &Value, t: &Value) -> Value {
    json!({"joinVersion":1,"pair":{"parent":p,"left":l,"right":r},"target":t,
 "review":{"reference":"test:merge","maxRows":4,"maxSharedRows":1,"maxBytes":80},
 "counts":{"left":2,"right":2,"shared":1,"target":3,"sourceBytes":80,"sharedBytes":20,"targetBytes":60},"recordedAt":"2026-12-28T00:00:00.000Z"})
}
fn put(table: &mut Inventory, n: u32, v: &Value) -> Result<(), Unavailable> {
    table.add(&id(n), canonical(v).unwrap().as_bytes())
}
fn history(rows: &[(u32, Value)]) -> Result<Inventory, Unavailable> {
    let mut inv = Inventory::new(rows.len(), 1 << 20)?;
    for (n, v) in rows {
        put(&mut inv, *n, v)?;
    }
    Ok(inv)
}
fn a() -> Address<'static> {
    Address::new("org_example1", "urn:admetos:demo:profile:3642").unwrap()
}
fn b() -> Address<'static> {
    Address::new("org_example1", "urn:admetos:demo:profile:6899").unwrap()
}

#[test]
fn collision_uses_half_open_range_and_refuses_the_retired_writer() {
    let p = owner(1, "");
    let root = Writer::read(&p).unwrap();
    let [a, b] = [a(), b()];
    assert_eq!(a.home(), b.home());
    let at = json!({"home":b.home().get(),"orgId":b.workspace().as_str(),"subject":b.subject().as_str()});
    let interval = |n, lo: Value, hi: Value| {
        json!({"ownerVersion":2,"geometryVersion":1,"appId":"demo",
 "treeId":id(1),"anchorId":id(1),"ownerId":id(n),"prefix":"","lower":lo,"upper":hi})
    };
    let l = interval(2, Value::Null, at.clone());
    let r = interval(3, at.clone(), Value::Null);
    let mut change = split(&p, &l, &r);
    change["splitVersion"] = json!(2);
    change["cut"] = json!({"at":at,"leftRecords":1,"rightRecords":1});
    let inv = history(&[(2, l.clone()), (1, change.clone()), (3, r.clone())]).unwrap();
    let d = inv.recover(root).unwrap();
    assert_eq!(d.decisions(), 1);
    let left = d.locate(a).unwrap();
    let right = d.locate(b).unwrap();
    assert_eq!(left.id(), id(2));
    assert_eq!(right.id(), id(3));
    for (w, correct, other) in [(left, a, b), (right, b, a)] {
        let raw = canonical(w.document()).unwrap();
        assert!(w.check(correct, raw.as_bytes()).is_ok());
        assert_eq!(w.check(other, raw.as_bytes()), Err(Unavailable));
        assert_eq!(
            root.check(correct, canonical(&change).unwrap().as_bytes()),
            Err(Unavailable)
        );
        assert_eq!(root.check(correct, b"hold"), Err(Unavailable));
        assert!(
            d.locate(Address::new("org_example1", "urn:admetos:else:profile:1").unwrap())
                .is_err()
        );
    }
    for (path, new) in [
        ("/cut/leftRecords", json!(2)),
        ("/cut/rightRecords", json!(0)),
        ("/cut/at/home", json!(0)),
        ("/left/upper/subject", json!(a.subject().as_str())),
        ("/right/lower", Value::Null),
        ("/right/anchorId", json!(id(5))),
        ("/right/ownerId", json!(id(2))),
        ("/left/ownerId", json!(id(1))),
        ("/left/upper/orgId", json!("org_example2")),
    ] {
        let mut damaged = change.clone();
        *damaged.pointer_mut(path).unwrap() = new;
        assert!(history(&[(1, damaged)]).is_err(), "{path}");
    }
}

fn nested() -> Vec<(u32, Value)> {
    let p = owner(1, "");
    let l = owner(2, "0");
    let r = owner(3, "1");
    let ll = owner(4, "00");
    let lr = owner(5, "01");
    let middle = owner(6, "0");
    let t = owner(7, "");
    let first = join(&l, &ll, &lr, &middle);
    let last = join(&p, &middle, &r, &t);
    vec![
        (1, split(&p, &l, &r)),
        (2, split(&l, &ll, &lr)),
        (3, last.clone()),
        (4, first.clone()),
        (5, first),
        (6, last),
        (7, t),
    ]
}
#[test]
fn stopped_replay_confirms_both_sides_and_current_lineage() {
    let doc = owner(1, "");
    let root = Writer::read(&doc).unwrap();
    let mut rows = nested();
    for _ in 0..rows.len() {
        rows.rotate_left(1);
        let inv = history(&rows).unwrap();
        let d = inv.recover(root).unwrap();
        assert_eq!((d.decisions(), d.leaves().len()), (4, 1));
        assert_eq!(d.locate(a()).unwrap().tree(), id(7));
        assert_eq!(d.locate(b()).unwrap().id(), id(7));
        let mut missing = rows.clone();
        missing.pop();
        assert!(history(&missing).unwrap().recover(root).is_err());
    }
    for (i, path, new) in [
        (3, "/review/reference", json!("other")),
        (4, "/recordedAt", json!("2026-01-01T00:00:00Z")),
        (1, "/parent/appId", json!("else")),
        (6, "/appId", json!("else")),
    ] {
        let mut broken = rows.clone();
        *broken[i].1.pointer_mut(path).unwrap() = new;
        assert!(
            history(&broken)
                .and_then(|v| v.recover(root).map(|_| ()))
                .is_err(),
            "{path}"
        );
    }
    for (path, new) in [
        ("/pair/left", owner(2, "0")),
        ("/target", owner(1, "")),
        ("/pair/parent", owner(8, "")),
        ("/target", owner(4, "")),
    ] {
        let mut broken = rows.clone();
        for i in [2, 5] {
            *broken[i].1.pointer_mut(path).unwrap() = new.clone();
        }
        assert!(
            history(&broken)
                .and_then(|v| v.recover(root).map(|_| ()))
                .is_err(),
            "{path}"
        );
    }
    let mut detached = rows.clone();
    detached.push((8, owner(8, "")));
    assert!(history(&detached).unwrap().recover(root).is_err());
}
#[test]
fn incomplete_or_over_budget_facts_stop_the_inventory() {
    let doc = owner(1, "");
    let root = Writer::read(&doc).unwrap();
    let raw = canonical(&doc).unwrap();
    let bytes = raw.as_bytes();
    for (files, limit) in [(0, 1), (1, 0), (MAX_FILES + 1, 1)] {
        assert!(Inventory::new(files, limit).is_err());
    }
    let mut exact = Inventory::new(1, bytes.len()).unwrap();
    exact.add(root.id(), bytes).unwrap();
    assert_eq!(exact.recover(root).unwrap().leaves().len(), 1);
    assert_eq!(exact.add(&id(2), bytes), Err(Unavailable));
    assert!(exact.recover(root).is_err());
    for (owner_id, bad) in [
        (id(1), bytes.to_vec()),
        (id(2), bytes.to_vec()),
        (id(2), vec![b' '; MAX_HEAD + 1]),
        (id(2), b"{}".to_vec()),
        (
            id(2),
            [canonical(&owner(2, "")).unwrap().as_bytes(), b" "].concat(),
        ),
        (id(1).to_uppercase(), bytes.to_vec()),
    ] {
        let mut inv = Inventory::new(2, 2 * MAX_HEAD + 10).unwrap();
        inv.add(root.id(), bytes).unwrap();
        assert_eq!(inv.add(&owner_id, &bad), Err(Unavailable));
        assert!(inv.recover(root).is_err());
        assert!(put(&mut inv, 2, &owner(2, "")).is_err());
    }
    let mut short = Inventory::new(1, bytes.len() - 1).unwrap();
    assert_eq!(short.add(root.id(), bytes), Err(Unavailable));
    assert!(short.recover(root).is_err());
    let mut extra = doc.clone();
    extra["grant"] = json!(true);
    assert!(Writer::read(&extra).is_err());
    let mut upper = doc.clone();
    upper["ownerId"] = json!(id(1).to_uppercase());
    upper["treeId"] = upper["ownerId"].clone();
    assert!(Writer::read(&upper).is_err());
    assert_eq!(
        root.check(a(), format!("{raw} ").as_bytes()),
        Err(Unavailable)
    );
    assert_eq!(
        root.check(a(), canonical(&owner(3, "")).unwrap().as_bytes()),
        Err(Unavailable)
    );
}
#[test]
fn bad_limits_and_inconsistent_totals_cannot_be_replayed() {
    let docs = nested();
    for (i, path, new) in [
        (0, "/counts/shared", json!(3)),
        (0, "/counts/left", json!(0)),
        (0, "/counts/parent", json!(4)),
        (0, "/counts/parent", json!(0)),
        (0, "/review/maxRows", json!(2)),
        (0, "/review/maxSharedRows", json!(0)),
        (0, "/recordedAt", json!("2025-02-29T12:12:12Z")),
        (0, "/right/prefix", json!("00")),
        (0, "/review/reference", json!("")),
        (0, "/left/treeId", json!(id(4))),
        (0, "/splitVersion", json!(0)),
        (2, "/review/maxBytes", json!(79)),
        (2, "/review/maxRows", json!(3)),
        (2, "/review/maxSharedRows", json!(3)),
        (2, "/counts/shared", json!(3)),
        (2, "/counts/sharedBytes", json!(81)),
        (2, "/counts/targetBytes", json!(61)),
        (2, "/counts/target", json!(0)),
        (2, "/target/treeId", json!(id(1))),
        (2, "/target/appId", json!("other")),
        (3, "/target/treeId", json!(id(8))),
        (3, "/target/ownerId", json!(id(2))),
    ] {
        let (n, mut v) = docs[i].clone();
        *v.pointer_mut(path).unwrap() = new;
        assert!(history(&[(n, v)]).is_err(), "{path}");
    }
    // Supply an unsafe integer as raw input. The canonical encoder also
    // refuses to construct this header.
    let (n, mut huge) = docs[2].clone();
    huge["counts"]["targetBytes"] = json!(9_007_199_254_740_992_u64);
    assert!(canonical(&huge).is_err());
    let mut inv = Inventory::new(1, MAX_HEAD).unwrap();
    assert_eq!(
        inv.add(&id(n), &serde_json::to_vec(&huge).unwrap()),
        Err(Unavailable)
    );
}
#[test]
fn a_long_history_runs_on_a_small_stack_and_keeps_the_final_replacement() {
    std::thread::Builder::new()
        .stack_size(256 * 1024)
        .spawn(|| {
            let doc = owner(1, "");
            let root = Writer::read(&doc).unwrap();
            let cycles = 1024;
            let mut inv = Inventory::new(3 * cycles + 1, 10_000_000).unwrap();
            for i in 0..cycles as u32 {
                let k = 1 + 3 * i;
                let p = owner(k, "");
                let mut l = owner(k + 1, "0");
                let mut r = owner(k + 2, "1");
                l["treeId"] = json!(id(k));
                r["treeId"] = json!(id(k));
                let t = owner(k + 3, "");
                let fact = join(&p, &l, &r, &t);
                put(&mut inv, k, &split(&p, &l, &r)).unwrap();
                put(&mut inv, k + 1, &fact).unwrap();
                put(&mut inv, k + 2, &fact).unwrap();
            }
            let n = 1 + 3 * cycles as u32;
            put(&mut inv, n, &owner(n, "")).unwrap();
            let d = inv.recover(root).unwrap();
            assert_eq!(d.decisions(), 2 * cycles);
            assert_eq!(d.locate(a()).unwrap().tree(), id(n));
        })
        .unwrap()
        .join()
        .unwrap();
}

#[test]
fn pin_lives_outside_the_file_and_is_never_derived_from_its_current_state() {
    use admetos_sdk::{geometry::AppId, owners::PinnedWriter};
    let app = AppId::new("demo").unwrap();
    let other = AppId::new("other").unwrap();
    let pin = PinnedWriter::new_root(app).unwrap();
    let peer = PinnedWriter::new_root(app).unwrap();
    assert_ne!(peer.expected(), pin.expected());
    let restored = PinnedWriter::restore(app, pin.expected()).unwrap();
    assert!(restored.check(a(), pin.expected()).is_ok());
    assert_eq!(restored.check_header(peer.expected()), Err(Unavailable));
    assert_eq!(restored.check(b(), peer.expected()), Err(Unavailable));
    assert_eq!(
        restored.check(
            Address::new("org_example1", "urn:admetos:other:profile:3642").unwrap(),
            pin.expected()
        ),
        Err(Unavailable)
    );
    assert!(PinnedWriter::restore(other, pin.expected()).is_err());
    assert!(PinnedWriter::restore(app, &[pin.expected(), b" "].concat()).is_err());
    assert!(PinnedWriter::restore(app, b"{}").is_err());
    let p0 = owner(2, "0");
    let p1 = owner(3, "1");
    let lp = PinnedWriter::pin(Writer::read(&p0).unwrap()).unwrap();
    let rp = PinnedWriter::pin(Writer::read(&p1).unwrap()).unwrap();
    assert_ne!(
        lp.check(a(), lp.expected()).is_ok(),
        rp.check(a(), rp.expected()).is_ok()
    );
}
