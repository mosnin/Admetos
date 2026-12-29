//! Emit only public proposal bytes. Never start a listener or store credentials.
use admetos_job_desk::PRODUCT;
use std::{
    io::{self, Write},
    process::ExitCode,
};

fn run() -> Result<(), ()> {
    let mut args = std::env::args_os().skip(1);
    let flags = (args.next(), args.next(), args.next());
    let proposal = PRODUCT.propose().map_err(|_| ())?;
    let mut out = io::stdout().lock();
    let action = flags.0.as_deref().and_then(|s| s.to_str());
    match (action, flags.1, flags.2) {
        (Some("contract"), None, None) => out.write_all(proposal.contract().as_bytes()),
        (Some("digest"), None, None) => writeln!(out, "{}", proposal.digest()),
        (Some("verify"), Some(pin), None) => {
            proposal.reviewed(pin.to_str().ok_or(())?).map_err(|_| ())?;
            writeln!(out, "Contract matches the supplied digest.")
        }
        _ => return Err(()),
    }
    .map_err(|_| ())?;
    out.flush().map_err(|_| ())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(()) => {
            eprintln!("Proposal check failed. Use contract, digest or verify <reviewed-digest>.");
            ExitCode::FAILURE
        }
    }
}
