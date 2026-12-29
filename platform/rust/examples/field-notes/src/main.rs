//! Executable Field Notes interoperability example. Runs in a fresh private
//! directory with synthetic people, agents and keys, without network access.
#[cfg(feature = "access-review")]
mod continuity;
mod demo;
#[path = "../../../checks/local_issuer.rs"]
mod local;
#[cfg(feature = "access-review")]
mod publication;
#[cfg(feature = "access-review")]
mod review_worker;
mod stdio;
mod store;
#[cfg(test)]
mod tests;

fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|s| s == "--stdio") {
        return match stdio::serve(&args[1..]) {
            Ok(()) => std::process::ExitCode::SUCCESS,
            Err(_) => {
                eprintln!("Local tools session closed.");
                std::process::ExitCode::FAILURE
            }
        };
    }
    #[cfg(feature = "access-review")]
    if let Some(kind) = std::env::args().nth(1) {
        match kind.as_str() {
            "--delivery-review" if args.len() == 1 => return publication::run(),
            "--review-agent" => return continuity::run(true),
            "--review-person" => return continuity::run(false),
            _ => (),
        }
    }
    if !(args.is_empty() || args == ["--test-transcript"]) {
        eprintln!("Expected --stdio [--edit] [--modern] [--person] or no options");
        return std::process::ExitCode::FAILURE;
    }
    match demo::run() {
        Ok(output) if std::env::args().skip(1).eq(["--test-transcript"]) => {
            println!("{output}");
            std::process::ExitCode::SUCCESS
        }
        Ok(_) => {
            println!(
                "Field Notes passed. Person and agent commits survived restart. Removal, stale sessions and logout were denied."
            );
            std::process::ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("Field Notes could not complete ({e:?})");
            std::process::ExitCode::FAILURE
        }
    }
}
