//! Offline capacity fixture. Recompute the complete synthetic histogram,
//! then observe it in 4,096 pieces under both ordinary and concentrated load.
//! This intentionally allocates a private 64 MiB check table. SDK observers do not.
use admetos_sdk::{
    geometry::{Address, Cell, HOME_BITS, Home},
    wire::canonical,
    workload::{Hold, Plan, Survey},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
#[path = "workload/output.rs"]
mod output;
use std::{
    fmt::Write,
    fs::{self, File},
    io::{BufWriter, Write as _},
    path::Path,
};

const DEPTH: u8 = 12;
const WIDTH: usize = 1 << (HOME_BITS - DEPTH);
const CELLS: usize = 1 << DEPTH;
const SPACE: usize = 1 << HOME_BITS;
const BILLION: u32 = 1_000_000_000;
const MILLION: u32 = 1_000_000;
const ORG: &str = "org_example1";
const FIRST: &str = "urn:admetos:demo:profile:0";

fn population(users: u32) -> Vec<u32> {
    let mut hist = vec![0u32; SPACE];
    let mut urn = String::with_capacity(48);
    for id in 0..users {
        urn.clear();
        write!(urn, "urn:admetos:demo:profile:{id}").unwrap();
        let record = Address::new(ORG, &urn).unwrap();
        hist[record.home().get() as usize] += 1;
        if id > 0 && id % 50_000_000 == 0 {
            eprintln!("placed {id}");
        }
    }
    hist
}

fn archive(folder: &Path, hist: &[u32], users: u32) -> String {
    let mut out = BufWriter::new(File::create_new(folder.join("homes.le32")).unwrap());
    let mut digest = Sha256::new();
    for n in hist {
        let bytes = n.to_le_bytes();
        out.write_all(&bytes).unwrap();
        digest.update(bytes);
    }
    out.flush().unwrap();
    let sha = output::hex(&digest.finalize());
    assert_eq!(
        hist.iter().map(|&n| u64::from(n)).sum::<u64>(),
        u64::from(users)
    );
    if users == BILLION {
        let control: Value = serde_json::from_str(include_str!(
            "../../geometry/tests/fixtures/geometry-crosscheck.json"
        ))
        .unwrap();
        assert_eq!(control["matches"]["billionHomes"], sha);
    }
    sha
}

fn trial(folder: &Path, hist: &[u32], users: u32, hot: bool) -> Value {
    let name = if hot { "single_home" } else { "multi_cell" };
    let unit = if users == BILLION { 1_000_u64 } else { 1 };
    let record_cap = if users == BILLION { 245_000u64 } else { 260 };
    let cap = 550 * unit;
    let extra = if hot { cap * 2 } else { 0 };
    let popular = Address::new(ORG, FIRST).unwrap().home().get() as usize;
    assert!(hist[popular] > 0);
    let n = u64::from(users);
    // Derive the window independently of the streaming observers.
    let reads = n + 3 * u64::from(hist[..WIDTH].iter().sum::<u32>()) + extra;
    let writes = n + 7 * u64::from(hist[SPACE - WIDTH..].iter().sum::<u32>());
    let occupied = hist.iter().filter(|&&v| v != 0).count();
    let w = json!({"windowVersion":1,"appId":"demo","domain":"profile",
    "snapshot":format!("capacity-{users}-{name}"),"start":0,"end":60_000,
    "layout":{"geometryVersion":1,"revision":9,"depth":DEPTH,"splits":[]},
    "expectedHomes":occupied,"maxNewSplits":4096,
    "metrics":[
        {"name":"records","capacity":record_cap,"expectedUnits":n},
        {"name":"reads","capacity":cap,"expectedUnits":reads},
        {"name":"writes","capacity":cap,"expectedUnits":writes}
    ]});
    let survey = Survey::open(w.to_string().as_bytes()).unwrap();
    let mut digest = Sha256::new();
    let mut file = BufWriter::new(File::create_new(folder.join(format!("{name}.ndjson"))).unwrap());
    let mut fold = survey.collect();
    let mut whole = survey.partition(Cell::ROOT);
    let (groups, rest) = hist.as_chunks::<WIDTH>();
    assert!(rest.is_empty());
    assert_eq!(groups.len(), SPACE / WIDTH);
    for (g, chunk) in groups.iter().enumerate() {
        let start = g * WIDTH;
        let cell = Cell::at(Home::new(start as u32).unwrap(), DEPTH).unwrap();
        let mut part = survey.partition(cell);
        for (i, &v) in chunk.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let index = start + i;
            let home = Home::new(index as u32).unwrap();
            let x = u64::from(v);
            let read = if g == 0 { x * 4 } else { x } + if index == popular { extra } else { 0 };
            let write = if g == CELLS - 1 { x * 8 } else { x };
            let units = [x, read, write];
            part.add(home, &units).unwrap();
            whole.add(home, &units).unwrap();
        }
        let mut line = canonical(&part.finish().unwrap().to_json()).unwrap();
        line.push('\n');
        digest.update(line.as_bytes());
        file.write_all(line.as_bytes()).unwrap();
        fold.receive(line.as_bytes()).unwrap();
    }
    file.flush().unwrap();
    let plan = fold.finish().unwrap();
    let root = whole.finish().unwrap();
    let root_bytes = canonical(&root.to_json()).unwrap();
    let flat = survey.review([root]).unwrap();
    assert_eq!(plan, flat);
    match &plan {
        Plan::Review {
            expected_revision,
            proposed,
            stats,
        } => {
            assert!(!hot);
            assert_eq!(*expected_revision, 9);
            assert_eq!(proposed.revision(), 10);
            assert_eq!(proposed.cell_count(), CELLS as u32 + stats.required_splits);
            assert!(
                stats
                    .metrics
                    .iter()
                    .all(|m| m.peak_before > m.capacity && m.peak_after <= m.capacity)
            );
        }
        Plan::Hold {
            reason: Hold::OverloadedHome,
            stats,
        } => {
            assert!(hot);
            assert_eq!(stats.overloaded_homes, 1);
            assert_eq!(stats.examples, [popular as u32]);
            assert!(stats.metrics[1].peak_after > cap);
        }
        _ => panic!("unexpected capacity outcome"),
    }
    let result = plan.to_json();
    eprintln!(
        "{name} {} partitions, {} homes, {} required splits, {}",
        CELLS, occupied, result["stats"]["requiredSplits"], result["kind"]
    );
    json!({"window":w,"plan":result,"reports":CELLS,
        "rootSha256":output::hex(&Sha256::digest(root_bytes.as_bytes())),
        "reportSha256":output::hex(&digest.finalize())})
}

fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    assert!(
        args.len() == 1 || (args.len() == 2 && args[1] == "--billion"),
        "workload-census <new directory> [--billion]"
    );
    let folder = Path::new(&args[0]);
    fs::create_dir(folder).unwrap();
    let users = if args.len() == 2 { BILLION } else { MILLION };
    let hist = population(users);
    let sha = archive(folder, &hist, users);
    let report = json!({"version":1,"users":users,"homesSha256":sha,
         "multi_cell":trial(folder,&hist,users,false),"single_home":trial(folder,&hist,users,true)});
    let mut output = File::create_new(folder.join("result.json")).unwrap();
    writeln!(output, "{}", canonical(&report).unwrap()).unwrap();
}
