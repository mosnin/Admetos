//! Golden wire cases, independent route oracle, bounds and exact range order.
use admetos_geometry::{
    Address, AppId, Boundary, Cell, Error, Geometry, HOME_BITS, Home, MAX_CELL_SPLITS,
    MAX_RANGE_POSITIONS, MAX_REVISION, RangeDirectory, Subject, Workspace, home_of,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Vector {
    org_id: String,
    subject: String,
    home: u32,
    name: String,
    cell: String,
}

#[test]
fn shared_python_and_typescript_vectors() {
    let vectors: Vec<Vector> =
        serde_json::from_str(include_str!("fixtures/geometry-v1.json")).unwrap();
    assert_eq!(vectors.len(), 8);
    let layout = Geometry::new(1, 12, &[]).unwrap();
    for v in &vectors {
        let point = Address::checked(&v.org_id, &v.subject, v.home).unwrap();
        let route = layout.route(point);
        assert_eq!(route.cell().to_string(), v.cell);
        assert_eq!(point.home().get(), v.home);
        assert_eq!(point.home().to_string(), v.name);
        assert_eq!(point.home(), home_of(&v.org_id, &v.subject).unwrap());
        assert_eq!(route.revision(), 1);
        assert_eq!(route.address().subject().as_str(), v.subject);
        assert_eq!(route.address().workspace().as_str(), v.org_id);
    }
}

#[test]
fn collision_preserves_full_address_and_separate_positions() {
    let a = Address::new("org_example1", "urn:admetos:demo:profile:3642").unwrap();
    let b = Address::new("org_example1", "urn:admetos:demo:profile:6899").unwrap();
    assert_eq!(a.home(), b.home());
    assert!(a < b);
    let app = AppId::new("demo").unwrap();
    use Boundary::{Exact, Whole};
    let table = RangeDirectory::new(app, Cell::ROOT, &[Whole(a.home()), Exact(b)]).unwrap();
    assert_eq!(table.size(), 3);
    assert_eq!(table.locate(a), Ok(1));
    assert_eq!(table.locate(b), Ok(2));
    assert_eq!(
        table.locate(Address::new("org_example1", "urn:admetos:other:profile:3642").unwrap()),
        Err(Error::Scope)
    );
    assert_eq!(
        Address::checked("org_example1", b.subject().as_str(), b.home().get() + 1),
        Err(Error::Scope)
    );
    for bounds in [
        vec![Exact(b), Exact(a)],
        vec![Exact(b), Exact(b)],
        vec![Exact(a), Whole(a.home())],
        vec![Whole(Home::new(0).unwrap())],
    ] {
        assert_eq!(
            RangeDirectory::new(app, Cell::ROOT, &bounds),
            Err(Error::Order)
        );
    }
    let first = Cell::at(a.home(), 24).unwrap();
    let exact = RangeDirectory::new(app, first, &[Exact(b)]).unwrap();
    assert_eq!(exact.locate(a), Ok(0));
    assert_eq!(exact.locate(b), Ok(1));
    assert_eq!(
        exact.locate(Address::new("org_example1", "urn:admetos:demo:profile:0").unwrap()),
        Err(Error::Scope)
    );
    assert_eq!(
        RangeDirectory::new(app, "1".parse().unwrap(), &[Exact(b)]),
        Err(Error::Scope)
    );
}

#[test]
fn grammar_and_privacy() {
    for bad in ["a", "Ab", "aa-", "-no", "a_", "ab\n", &"x".repeat(41)] {
        assert!(AppId::new(bad).is_err());
    }
    for bad in [
        "",
        "urn:admetos:app:demo",
        "urn:admetos:demo::0",
        "urn:admetos:demo:UP:1",
        "urn:admetos:demo:a-b:1",
        "urn:admetos:demo:n:é",
        "urn:admetos:demo:n:%20",
        "urn:admetos:demo:n:1:",
        "urn:admetos:demo:n:1\n",
        "urn:admetos:demo:n:",
        &format!("urn:admetos:demo:{}:id", "x".repeat(41)),
        &format!("urn:admetos:demo:note:{}", "x".repeat(129)),
    ] {
        assert!(Subject::new(bad).is_err());
    }
    let maximum = format!(
        "urn:admetos:{}:{}:{}",
        "v".repeat(40),
        "w".repeat(40),
        "_".repeat(128)
    );
    let subject = Subject::new(&maximum).unwrap();
    assert_eq!(subject.id().len(), 128);
    assert_eq!(subject.kind().len(), 40);
    for bad in [
        "",
        "\r",
        "\x7f",
        "a\0",
        "\n",
        &"a".repeat(129),
        &"𐐷".repeat(65),
    ] {
        assert_eq!(Workspace::new(bad), Err(Error::Workspace));
    }
    assert!(Workspace::new(&"𐐷".repeat(64)).is_ok());
    assert!(Workspace::new(&"雪".repeat(128)).is_ok());
    assert!(Workspace::new("𐐷").unwrap() < Workspace::new("\u{e000}").unwrap());
    assert!("𐐷" > "\u{e000}");
    let addr = Address::new("confidential", "urn:admetos:demo:n:confidential").unwrap();
    assert!(!format!("{addr:?}").contains("confidential"));
    assert_eq!(Home::new(1 << 24), Err(Error::Home));
    assert_eq!(Home::new(0).unwrap().to_string(), "v1/000000");
}

#[test]
fn canonical_cuts_round_trip_and_reject_gaps() {
    let root = Cell::ROOT;
    let [left, right] = root.children().unwrap();
    assert_eq!(root.to_string(), "");
    assert_eq!(root.interval(), 0..1 << 24);
    assert_eq!(root.parent(), None);
    assert_eq!(right.parent(), Some(root));
    assert!(right > left);
    assert_eq!(Geometry::new(0, 0, &[]), Err(Error::Revision));
    assert_eq!(
        Geometry::new(MAX_REVISION, 0, &[]).unwrap().split(root),
        Err(Error::Revision)
    );
    assert_eq!(Geometry::new(1, 25, &[]), Err(Error::Cell));
    assert_eq!(Geometry::new(1, 1, &[root]), Err(Error::Layout));
    assert_eq!(Geometry::new(1, 0, &[root, root]), Err(Error::Layout));
    assert_eq!(Geometry::new(1, 0, &[right]), Err(Error::Layout));
    let all_ones = "1".repeat(24).parse::<Cell>().unwrap();
    assert_eq!(Geometry::new(1, 24, &[all_ones]), Err(Error::Layout));
    assert_eq!(all_ones.interval(), ((1 << 24) - 1)..(1 << 24));
    assert_eq!(all_ones.children(), None);
    assert_eq!(Geometry::new(1, 24, &[]).unwrap().cell_count(), 1 << 24);
    assert_eq!(
        Geometry::new(1, 24, &[]).unwrap().split(all_ones),
        Err(Error::Transition)
    );
    for bad in ["1\n", "2", " ", "00a", &"1".repeat(25)] {
        assert_eq!(bad.parse::<Cell>(), Err(Error::Cell));
    }
    let cut = Geometry::new(99, 0, &[right, root, left]).unwrap();
    assert_eq!(cut.splits(), [root, left, right]);
    assert_eq!(cut.cell_count(), 4);
    assert_eq!(cut.split(root), Err(Error::Transition));
    assert_eq!(cut.merge(root), Err(Error::Transition));
    let one = cut
        .merge(right)
        .unwrap()
        .merge(left)
        .unwrap()
        .merge(root)
        .unwrap();
    assert_eq!(one.cell_count(), 1);
    assert_eq!(one.revision(), 102);
    assert_eq!(cut.revision(), 99);
}

#[test]
fn all_depths_and_refinements_match_a_bitwise_oracle() {
    let mut random = 0xc0ffee_u32;
    let mut next = || {
        random = random.wrapping_mul(1664525).wrapping_add(1013904223);
        random
    };
    for depth in 0..=HOME_BITS {
        let mut layout = Geometry::new(1, depth, &[]).unwrap();
        for _ in 0..48 {
            let selected = Home::new(next() >> 8).unwrap();
            let leaf = layout.cell(selected);
            if leaf.depth() < HOME_BITS {
                layout = layout.split(leaf).unwrap();
            }
        }
        for _ in 0..400 {
            let key = Home::new(next() >> 8).unwrap();
            let mut label = format!("{:024b}", key.get());
            let mut len = usize::from(depth);
            while layout
                .splits()
                .iter()
                .any(|p| p.to_string() == label[..len])
            {
                len += 1;
            }
            label.truncate(len);
            assert_eq!(layout.cell(key).to_string(), label);
        }
        for parent in layout.splits() {
            let interval = parent.interval();
            for home in [interval.start, interval.end - 1] {
                let key = Home::new(home).unwrap();
                assert!(layout.cell(key).contains(key));
                assert!(layout.cell(key).depth() > parent.depth());
            }
        }
    }
}

#[test]
fn maximum_layout_and_partition_are_bounded() {
    let splits = (0..4096)
        .rev()
        .map(|i| format!("{i:012b}").parse::<Cell>().unwrap())
        .collect::<Vec<_>>();
    let cut = Geometry::new(1, 12, &splits).unwrap();
    assert_eq!(cut.cell_count(), 8192);
    assert_eq!(cut.splits().len(), MAX_CELL_SPLITS);
    assert_eq!(
        cut.split("0000000000000".parse().unwrap()),
        Err(Error::Capacity)
    );
    let app = AppId::new("demo").unwrap();
    let bounds = (1..=MAX_RANGE_POSITIONS as u32)
        .map(|i| Boundary::Whole(Home::new(i).unwrap()))
        .collect::<Vec<_>>();
    assert_eq!(
        RangeDirectory::new(app, Cell::ROOT, &bounds),
        Err(Error::Capacity)
    );
    let table = RangeDirectory::new(app, Cell::ROOT, &bounds[..bounds.len() - 1]).unwrap();
    assert_eq!(table.size(), MAX_RANGE_POSITIONS);
    for i in 0..8192 {
        let key = Home::new(i << 11).unwrap();
        assert_eq!(cut.cell(key), Cell::at(key, 13).unwrap());
    }
}

#[test]
fn deep_prefix_does_not_catch_neighbors() {
    let parents = (0..24)
        .map(|i| "0".repeat(i).parse::<Cell>().unwrap())
        .collect::<Vec<_>>();
    let geometry = Geometry::new(1, 0, &parents).unwrap();
    assert_eq!(geometry.cell_count(), 25);
    assert_eq!(geometry.cell(Home::new(0).unwrap()).depth(), 24);
    for power in 0..24 {
        let home = Home::new(1 << power).unwrap();
        assert_eq!(geometry.cell(home).depth(), 24 - power);
    }
}
