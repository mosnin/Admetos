//! Test only. Stdio bridge for the network-isolated, ephemeral conformance
//! issuer and resident fixture. Never mount this example in an application.
//! The trusted test controller supplies grants and public keys on this pipe.
#[path = "../tests/support/desk.rs"]
mod desk;
#[path = "job/definition.rs"]
mod product;
// Exercise the standalone application's actual handler without giving
// that application a dependency on any of this test machinery.
#[path = "../../starter/src/lib.rs"]
mod starter;
use admetos_sdk::{
    access::Request,
    admission::Gate,
    auth::{Kind, Refused, Verifier},
    geometry::Geometry,
    mcp::{Profile, Session},
    status::{Source, Store, Transaction},
    wire::{MAX_BYTES, parse},
};
use desk::{AGENT, Desk, ISSUER, ORG, target};
use product::{JOBS, PIN};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Read, Write},
    process::ExitCode,
};
use zeroize::Zeroizing;

fn receive() -> Option<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(Vec::new());
    io::stdin()
        .lock()
        .take(MAX_BYTES as u64 + 1)
        .read_until(b'\n', &mut bytes)
        .ok()?;
    if bytes.pop() != Some(b'\n') {
        return None;
    }
    Some(bytes)
}
fn send(message: Value) -> Option<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{message}").and_then(|_| out.flush()).ok()
}

fn run() -> Option<()> {
    let app = JOBS.propose().ok()?.reviewed(PIN).ok()?;
    // Token and harness metadata are kept off the command line. This is
    // the trusted fixture setup phase. It ends before the first RPC.
    let control = parse(&receive()?).ok()?;
    let modern = control["modern"].as_bool()?;
    let mode = if modern {
        Profile::PerRequest
    } else {
        Profile::Handshake
    };
    let now = control["now"].as_u64()?;
    let keys = serde_json::to_vec(&control["keys"]).ok()?;
    let args: Vec<_> = std::env::args().skip(1).collect();
    let gate = Gate::new(2, 1, 1, Geometry::default()).ok()?;
    let server = starter::Backend::open(PIN, gate.clone(), mode).ok()?;
    let resource = if args == ["--http"] {
        server.resource().ok()?
    } else {
        app.catalog().resource().ok()?
    };
    let verifier = Verifier::new(ISSUER, resource, &keys, now).ok()?;
    let token = receive()?;
    let caller = {
        verifier
            .verify(std::str::from_utf8(&token).ok()?, now)
            .ok()?
    };
    if caller.kind() != Kind::Agent
        || caller.id() != AGENT
        || caller.workspace() != ORG
        || caller.client_id() != "govern"
        || caller.key_id() != "conformance"
    {
        return None;
    }
    let mut store = Desk::new(verifier, now);
    store.agent = Some(caller.binding());
    store.expected_key = match control.get("attempt")? {
        Value::Null => None,
        v => Some(v.as_str()?.to_owned()),
    };
    if args == ["--http"] {
        return http(&store, &server, &gate, std::str::from_utf8(&token).ok()?);
    }
    if !args.is_empty() {
        return None;
    }
    let mut session = Session::new(app.catalog(), mode, &caller).ok()?;
    send(json!({"ready":true}))?;
    for _ in 0..8 {
        let input = receive()?;
        if input.as_slice() == b"end" {
            return Some(());
        }
        let mut host = app.endpoint(&store, target()).ok()?;
        let raw = session.process(&caller, &input, &mut host).ok()?;
        let reply = match raw {
            None => Value::Null,
            Some(bytes) => parse(&bytes).ok()?,
        };
        send(json!({"response":reply,"reads":store.reads.get()}))?;
    }
    None
}
struct Pool<'a>(&'a Desk, &'a Gate);
struct Guard<'a>(&'a Desk);
impl Store for Pool<'_> {
    type Read<'tx>
        = Guard<'tx>
    where
        Self: 'tx;
    fn begin(&mut self, request: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
        if request.address() != target() || self.1.usage().map_err(|_| Refused)?.identified != 1 {
            return Err(Refused);
        }
        Ok(Guard(self.0))
    }
}
impl Transaction for Guard<'_> {
    fn view(&self) -> &impl Source {
        self.0
    }
    fn finish(self) -> Result<(), Refused> {
        Ok(())
    }
}
fn http(store: &Desk, service: &starter::Backend, gate: &Gate, token: &str) -> Option<()> {
    use admetos_sdk::{access::Controls, mcp::http::Incoming};
    let authorization = Zeroizing::new(format!("Bearer {token}"));
    send(json!({"ready":true}))?;
    for _ in 0..8 {
        let input = receive()?;
        if input.as_slice() == b"end" {
            return Some(());
        }
        let message = parse(&input).ok()?;
        let mut headers = vec![("authorization", authorization.as_str())];
        for h in message["headers"].as_array()? {
            headers.push((h[0].as_str()?, h[1].as_str()?));
        }
        let post = Incoming {
            method: message["method"].as_str()?,
            path_and_query: message["path"].as_str()?,
            headers: &headers,
            body: message["body"].as_str()?.as_bytes(),
        };
        let mut pool = Pool(store, gate);
        let result = service
            .respond(
                post,
                target(),
                &store.verifier,
                || store.now_ms(),
                &mut pool,
            )
            .ok()?;
        if gate.usage().ok()?.total != 0 {
            return None;
        }
        let body = std::str::from_utf8(result.body()).ok()?;
        send(
            json!({"status":result.status(),"headers":result.headers().collect::<Vec<_>>(),"body":body,"reads":store.reads.get()}),
        )?;
    }
    None
}
fn main() -> ExitCode {
    if run().is_some() {
        ExitCode::SUCCESS
    } else {
        eprintln!("Job Desk test session refused.");
        ExitCode::FAILURE
    }
}
