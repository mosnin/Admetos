//! Local Field Notes instance for @admetos/conformance checkDelivery.
//! Every control message uses a newly opened database connection. No signing
//! key, bearer, active host or process-local queue survives the change.
use crate::{
    demo::{NOW, PrivateDir, active, approve, call, save},
    local::{APP, Local, ORG, agent},
    review_worker::{Worker, refresh},
    store::{Error, Operation, Outcome, Store},
};
use admetos_sdk::{delivery::http::Credentials, wire::parse};
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use zeroize::Zeroizing;

fn change() -> Outcome<PrivateDir> {
    let local = Local::fresh("signing_1");
    let file = PrivateDir::create(&serde_json::to_vec(&local.keys())?, NOW)?;
    let mut db = Store::open(&file.1, Store::limits()?)?;
    let owner = active(ORG, 1, 1, NOW)?;
    db.observe(ORG, &owner, &|| Ok(NOW * 1000))?;
    let token = local.sign(&agent(NOW));
    approve(&mut db, &owner, &token, true, NOW)?;
    let record = call(
        &mut db,
        Operation::Save,
        &token,
        &save("once", 0, "private"),
        None,
        NOW,
    )?;
    if record.value["version"] != 1 {
        return Err(Error::Unavailable);
    }
    Ok(file)
}

fn drive(mut input: impl BufRead, mut output: impl Write) -> Outcome<()> {
    let mut file = None;
    let mut now = NOW * 1000;
    let mut worker = Worker::Idle;
    let owner = active(ORG, 1, 1, NOW)?;
    let credentials = Credentials::new(APP, "private_fixture", "example_only")?;
    for _ in 0..256 {
        let mut line = Zeroizing::new(Vec::new());
        input
            .by_ref()
            .take(131_072)
            .read_until(b'\n', &mut line)
            .map_err(|_| Error::Unavailable)?;
        if line.pop() != Some(b'\n') {
            return Err(Error::InvalidInput);
        }
        let frame = parse(&line)?;
        let op = frame["op"].as_str().ok_or(Error::InvalidInput)?;
        if op == "close" && matches!(worker, Worker::Idle) {
            return Ok(());
        }
        now = frame["at"]
            .as_u64()
            .filter(|t| (now..=NOW * 1000 + 7 * 86_400_000).contains(t))
            .ok_or(Error::InvalidInput)?;
        let answer = if op == "change" && file.is_none() && now == NOW * 1000 {
            file = Some(change()?);
            Value::Null
        } else {
            let mut db = Store::open(&file.as_ref().ok_or(Error::Denied)?.1, Store::limits()?)?;
            match op {
                "letters" if matches!(worker, Worker::Idle) => json!(db.letters(ORG)?),
                "redrive" if matches!(worker, Worker::Idle) => {
                    refresh(&mut db, &owner, now)?;
                    let id = frame["eventId"]
                        .as_str()
                        .filter(|v| v.len() == 32)
                        .ok_or(Error::InvalidInput)?;
                    json!(db.redrive(ORG, id, &|| Ok(now))?)
                }
                _ => {
                    if op == "recover" {
                        refresh(&mut db, &owner, now)?
                    }
                    worker.step(&mut db, ORG, &credentials, now, &frame)?
                }
            }
        };
        writeln!(output, "{answer}")
            .and_then(|_| output.flush())
            .map_err(|_| Error::Unavailable)?;
    }
    Err(Error::InvalidInput)
}
pub(crate) fn run() -> std::process::ExitCode {
    match drive(io::stdin().lock(), io::stdout().lock()) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::FAILURE,
    }
}
