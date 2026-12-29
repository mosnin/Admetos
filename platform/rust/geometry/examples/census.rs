//! Compare the native backend with the retained TypeScript and C++ populations.
//! Synthetic names only. No networking, custom key parsing or precomputed routes.
use admetos_geometry::{Address, Cell, Geometry, HOME_BITS};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fmt::Write, thread, time::Instant};

const GROUPS: usize = 4096;
const DEPTH: u8 = 12;
const HOME_COUNT: usize = 1 << HOME_BITS;
const SHIFT: u8 = HOME_BITS - DEPTH;

struct Counts {
    hist: Vec<u32>,
    children: [u32; 2],
    modulo: u32,
    checked: u32,
}

fn sample(begin: u32, end: u32, mode: &str, full: bool) -> Counts {
    let mut counts = Counts {
        hist: vec![0; if full { HOME_COUNT } else { GROUPS }],
        children: [0; 2],
        modulo: 0,
        checked: 0,
    };
    let first: Cell = "000000000000".parse().unwrap();
    let cut = Geometry::new(1, DEPTH, &[]).unwrap();
    let split = cut.split(first).unwrap();
    let restored = split.merge(first).unwrap();
    let mut org = String::from("org_example1");
    let mut urn = String::with_capacity(48);
    for i in begin..end {
        if mode == "dispersed" {
            org.clear();
            write!(org, "org_{i}").unwrap();
        }
        urn.clear();
        let id = if mode == "hot" { 0 } else { i };
        write!(urn, "urn:admetos:demo:profile:{id}").unwrap();
        let record = Address::new(&org, &urn).unwrap();
        let value = record.home().get() as usize;
        let group = value >> SHIFT;
        counts.hist[if full { value } else { group }] += 1;
        counts.modulo += u32::from(value % GROUPS != value % (GROUPS + 1));
        if group == 0 || i % 997 == 0 {
            let before = cut.route(record);
            let after = split.route(record);
            let back = restored.route(record);
            assert_eq!(before.address(), record);
            assert_eq!(after.address(), record);
            assert_eq!(back.address(), record);
            assert_eq!(before.cell().interval().start as usize >> SHIFT, group);
            assert_eq!(before.cell(), back.cell());
            if group == 0 {
                assert_eq!(after.cell().parent(), Some(first));
                assert!(after.cell().contains(record.home()));
                counts.children[(value >> (SHIFT - 1)) & 1] += 1;
            } else {
                assert_eq!(before.cell(), after.cell());
            }
            counts.checked += 1;
        }
        if full && i > begin && (i - begin) % 50_000_000 == 0 {
            eprintln!("begin {begin} processed {}", i - begin);
        }
    }
    counts
}

fn summary(hist: &[u32], expected: &Value) -> Value {
    let mut sha = Sha256::new();
    let mut squares = 0_u64;
    let mut total = 0_u64;
    let mut empty = 0_usize;
    for &n in hist {
        sha.update(n.to_le_bytes());
        total += u64::from(n);
        squares += u64::from(n) * u64::from(n);
        empty += usize::from(n == 0);
    }
    let hex = sha.finalize().iter().fold(String::new(), |mut s, byte| {
        write!(s, "{byte:02x}").unwrap();
        s
    });
    let mean = total as f64 / hist.len() as f64;
    let variance = squares as f64 / hist.len() as f64 - mean * mean;
    let stdev = variance.max(0.0).sqrt();
    let actual = json!({
        "sum": total, "min": hist.iter().min().unwrap(), "max": hist.iter().max().unwrap(),
        "empty": empty, "buckets": hist.len(), "digest": hex, "mean": mean, "stdev": stdev
    });
    for key in ["sum", "min", "max", "empty", "buckets", "digest"] {
        assert_eq!(actual[key], expected[key], "{key}");
    }
    for key in ["mean", "stdev"] {
        let left = actual[key].as_f64().unwrap();
        let right = expected[key].as_f64().unwrap();
        assert!((left - right).abs() <= 1e-12 * right.max(1.0));
    }
    actual
}

fn run(users: u32, mode: &'static str, parts: u32, full: bool, expected: &Value) -> Value {
    let start = Instant::now();
    assert_eq!(expected["users"], users);
    assert_eq!(expected["mode"], mode);
    assert_eq!(expected["parts"], parts);
    let mut tasks = Vec::new();
    for index in 0..parts {
        let begin = users * index / parts;
        let end = users * (index + 1) / parts;
        tasks.push(thread::spawn(move || sample(begin, end, mode, full)));
    }
    let mut counts = tasks.remove(0).join().unwrap();
    for task in tasks {
        let other = task.join().unwrap();
        counts.modulo += other.modulo;
        counts.checked += other.checked;
        counts.children[0] += other.children[0];
        counts.children[1] += other.children[1];
        for (total, n) in counts.hist.iter_mut().zip(other.hist) {
            *total += n;
        }
    }
    let homes = full.then(|| summary(&counts.hist, &expected["homes"]));
    let groups = if full {
        let (groups, rest) = counts.hist.as_chunks::<{ 1 << SHIFT }>();
        assert!(rest.is_empty());
        groups
            .iter()
            .map(|s| s.iter().sum::<u32>())
            .collect::<Vec<_>>()
    } else {
        counts.hist
    };
    let before = summary(&groups, &expected["before"]);
    let changed = counts.children.iter().sum::<u32>();
    assert_eq!(groups[0], changed);
    assert_eq!(expected["prefixChanges"], changed);
    assert_eq!(expected["moduloChanges"], counts.modulo);
    if mode != "dispersed" {
        assert_eq!(expected["workspaceOnlyPeak"], users);
    }
    if full {
        let cpp: Value =
            serde_json::from_str(include_str!("../tests/fixtures/geometry-crosscheck.json"))
                .unwrap();
        assert_eq!(
            cpp["matches"]["billionHomes"],
            homes.as_ref().unwrap()["digest"]
        );
        assert_eq!(cpp["matches"]["billionGroups"], before["digest"]);
        assert_eq!(cpp["splitChildren"], json!(counts.children));
    }
    let elapsed = start.elapsed().as_millis();
    eprintln!("verified {users} {mode} {parts} in {elapsed} ms");
    json!({
        "users": users, "mode": mode, "parts": parts, "before": before, "homes": homes,
        "prefixChanges": changed, "moduloChanges": counts.modulo, "children": counts.children,
        "routesChecked": counts.checked, "elapsedMs": elapsed
    })
}

fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    assert!(
        args.is_empty() || args == ["--billion"],
        "Usage: census [--billion]"
    );
    let evidence: Value =
        serde_json::from_str(include_str!("../tests/fixtures/geometry-linux-x64.json")).unwrap();
    assert_eq!(evidence["homeBits"], HOME_BITS);
    let mut plans = vec![
        (5, "team", 1),
        (1000, "team", 1),
        (1_000_000, "team", 1),
        (1_000_000, "team", 3),
        (1_000_000, "dispersed", 2),
        (100_000, "hot", 1),
    ];
    if !args.is_empty() {
        plans.push((1_000_000_000, "team", 3));
    }
    let rows: Vec<_> = plans
        .into_iter()
        .enumerate()
        .map(|(i, (n, mode, parts))| run(n, mode, parts, n == 1_000_000_000, &evidence["rows"][i]))
        .collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "experiment": 1, "homeBits": HOME_BITS, "rows": rows
        }))
        .unwrap()
    );
}
