//! First independent consumer. Only the CLI can write to stdout.
use admetos_job_desk::{Backend, PRODUCT};
use admetos_sdk::{admission::Gate, geometry::Geometry, mcp::Profile};
use std::process::Command;

// Fixture reviewed against the checked Job Desk kit. Replace this expectation
// after a deliberate product change and independent contract review.
const SAMPLE: &str = "sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a";

fn run(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_admetos-job-desk"))
        .args(args)
        .output()
        .unwrap()
}
#[test]
fn exact_bytes_and_independent_pin() {
    let p = PRODUCT.propose().unwrap();
    let out = run(&["contract"]);
    assert!(out.status.success());
    assert_eq!(out.stdout, p.contract().as_bytes());
    assert_eq!(p.digest(), SAMPLE);
    assert_eq!(run(&["digest"]).stdout, format!("{SAMPLE}\n").as_bytes());
    assert!(run(&["verify", SAMPLE]).status.success());
    let gate = Gate::new(8, 4, 2, Geometry::default()).unwrap();
    let backend = Backend::open(SAMPLE, gate, Profile::PerRequest).unwrap();
    backend.resource().unwrap();
}
#[test]
fn unreviewed_declarations_fail_closed() {
    let mut changed = PRODUCT;
    changed.origin = "https://internal.example.org";
    let p = changed.propose().unwrap();
    let gate = Gate::new(8, 4, 2, Geometry::default()).unwrap();
    assert!(Backend::open(p.digest(), gate, Profile::PerRequest).is_err());
    for args in [
        vec![],
        vec!["verify"],
        vec!["verify", p.digest()],
        vec!["contract", "extra"],
        vec!["serve"],
    ] {
        let result = run(&args);
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        assert!(
            !String::from_utf8(result.stderr)
                .unwrap()
                .contains(p.digest())
        );
    }
}
