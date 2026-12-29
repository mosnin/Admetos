//! Private transport for checks/discovery.py. It talks only to a
//! network-isolated simulator. Never provide credentials on these pipes.
#[path = "../tests/support/contract.rs"]
mod fixture;
use admetos_sdk::{
    discovery::{Client, Error, Post, Reply, Search, Transport},
    mcp::Profile,
    wire::{MAX_BYTES, parse},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    future::Future,
    io::{self, BufRead, Read, Write},
    process::ExitCode,
    task::{Context, Poll, Waker},
};

struct Pipe;
impl Transport for Pipe {
    async fn post(&mut self, post: Post) -> Result<Reply, Error> {
        let headers: BTreeMap<_, _> = post.headers().collect();
        let data = std::str::from_utf8(post.body()).map_err(|_| Error::Invalid)?;
        let frame = json!({"path":post.path(),"headers":headers,"body":data});
        let mut out = io::stdout().lock();
        writeln!(out, "{frame}")
            .and_then(|_| out.flush())
            .map_err(|_| Error::Unavailable)?;
        let mut buf = Vec::new();
        io::stdin()
            .lock()
            .take(MAX_BYTES as u64)
            .read_until(b'\n', &mut buf)
            .map_err(|_| Error::Unavailable)?;
        if buf.pop() != Some(b'\n') {
            return Err(Error::Protocol);
        }
        let reply = parse(&buf).map_err(|_| Error::Protocol)?;
        let status = reply["status"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or(Error::Protocol)?;
        let body = reply["body"].as_str().ok_or(Error::Protocol)?;
        Reply::receive(status, reply["type"].as_str(), body.as_bytes())
    }
}
async fn run() -> Result<Value, Error> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let mode = if args.iter().any(|s| s == "--modern") {
        Profile::PerRequest
    } else {
        Profile::Handshake
    };
    let changed = args.iter().any(|s| s == "--changed");
    let mut gateway = Client::connect(Pipe, "acme", mode).await?;
    if !gateway.supports_selection() {
        return Err(Error::Protocol);
    }
    let mut apps = gateway
        .installed()
        .await?
        .into_iter()
        .map(|app| app.id)
        .collect::<Vec<_>>();
    apps.sort();
    if apps != ["field-notes", "legacy", "offline"] {
        return Err(Error::Conflict);
    }
    let Search::Ready { matches, tools } = gateway.search("legacy", None, 2).await? else {
        return Err(Error::Unavailable);
    };
    if matches != 3
        || tools.len() != 2
        || tools.iter().filter(|m| m.portable).count() != 1
        || !tools.iter().any(|m| m.tool == "a.inspect" && !m.portable)
    {
        return Err(Error::Conflict);
    }
    let description = gateway.describe("legacy", "a.inspect").await?;
    if description["app"] != "legacy"
        || description["name"] != "legacy_a.inspect"
        || !matches!(
            gateway.search("offline", Some("read"), 1).await?,
            Search::Unavailable
        )
    {
        return Err(Error::Conflict);
    }
    let app = fixture::review();
    for names in [&[][..], &["get", "get"], &["absent"]] {
        if gateway.require_page(&app, names).await != Err(Error::Invalid) {
            return Err(Error::Conflict);
        }
    }
    let result = gateway
        .require_page(&app, &["save", "get", "receipt"])
        .await;
    if result
        != (if changed {
            Err(Error::Conflict)
        } else {
            Ok(())
        })
    {
        return Err(Error::Conflict);
    }
    Ok(
        json!({"done":true,"changed":changed,"apps":apps.len(),"selected":3,"revision":gateway.version()}),
    )
}

fn main() -> ExitCode {
    // Only a synchronous pipe in this probe. Real transports run under
    // the host's executor, deadlines and cancellation.
    let mut trial = std::pin::pin!(run());
    match trial.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(Ok(value)) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Poll::Ready(Err(reason)) => {
            eprintln!("Discovery stopped ({reason:?})");
            ExitCode::FAILURE
        }
        Poll::Pending => ExitCode::FAILURE,
    }
}
