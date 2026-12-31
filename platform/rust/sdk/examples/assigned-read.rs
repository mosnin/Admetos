//! Two callers, one assigned job, one transaction implementation.
//! Run with `cargo run --frozen -p admetos-sdk --example assigned-read`.
//! No listener, real credentials or durable state. All identities are test data.
#[path = "../tests/support/desk.rs"]
mod desk;
#[path = "../../checks/local_issuer.rs"]
mod local;
#[path = "job/definition.rs"]
mod product;
#[path = "../../starter/src/lib.rs"]
mod starter;
#[path = "job/tokens.rs"]
mod tokens;

use admetos_sdk::{
    access::Request,
    admission::{Gate, Limits},
    auth::{Refused, Verifier},
    geometry::{Address, Geometry},
    mcp::{Profile, http::Incoming},
    status::{ReadError, Source, Store, Transaction},
    wire::parse,
};
use desk::{Desk, URN, target};
use serde_json::json;
use std::sync::Arc;
use zeroize::Zeroizing;

const NOW: u64 = 1_800_000_000;
const MS: u64 = NOW * 1000;
const VERSION: &str = "2026-07-28";

// This isolated owner has a single mutable borrower. In a product, use
// the actual serializable transaction, cancellation, clock and writer fence.
struct Owner {
    desk: Desk,
    budget: Gate,
    assignment: Address<'static>,
    occupied: usize,
    opened: usize,
    finished: usize,
    discarded: usize,
    confirm: bool,
}

struct Guard<'a> {
    owner: &'a mut Owner,
    finished: bool,
}

impl Store for Owner {
    type Read<'a> = Guard<'a>;
    fn begin(&mut self, request: &Request<'_>) -> Result<Guard<'_>, Refused> {
        if request.address() != self.assignment {
            return Err(Refused);
        }
        // Observation for this one-worker example only.
        assert_eq!(self.budget.usage().unwrap().routed, 1 + self.occupied);
        self.opened += 1;
        Ok(Guard {
            owner: self,
            finished: false,
        })
    }
}

impl Transaction for Guard<'_> {
    fn view(&self) -> &impl Source {
        &self.owner.desk
    }

    fn finish(mut self) -> Result<(), Refused> {
        assert_eq!(
            self.owner.budget.usage().unwrap().routed,
            1 + self.owner.occupied
        );
        if !self.owner.confirm {
            return Err(Refused);
        }
        self.finished = true;
        self.owner.finished += 1;
        Ok(())
    }
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.owner.discarded += 1;
        }
    }
}

fn provision() -> (starter::Backend, Owner, tokens::Tokens) {
    provision_with(Some(1))
}

fn provision_with(per_record: Option<usize>) -> (starter::Backend, Owner, tokens::Tokens) {
    let budget = Gate::with_limits(
        Limits {
            total: 16,
            per_workspace: 8,
            per_cell: 4,
            per_record,
        },
        Geometry::default(),
    )
    .unwrap();
    // PIN is the independently reviewed fixture, supplied outside requests.
    let backend =
        starter::Backend::open(product::PIN, budget.clone(), Profile::PerRequest).unwrap();
    assert_eq!(product::JOBS.propose().unwrap().digest(), product::PIN);
    let input = tokens::issue(NOW);
    let verifier = Verifier::new(
        desk::ISSUER,
        backend.resource().unwrap(),
        &input.public_keys,
        NOW,
    )
    .unwrap();
    // Simulate a separate login and a separate agent approval.
    let person = verifier.verify(&input.person, NOW).unwrap();
    let agent = verifier.verify(&input.agent, NOW).unwrap();
    let mut desk = Desk::new(verifier, NOW);
    desk.person = Some(person.binding());
    desk.agent = Some(agent.binding());
    let owner = Owner {
        desk,
        budget,
        assignment: target(),
        occupied: 0,
        opened: 0,
        finished: 0,
        discarded: 0,
        confirm: true,
    };
    (backend, owner, input)
}

// The job assignment always comes from the product. This function supplies
// only the untrusted transport fields. None of the fields are printed.
fn post<T>(token: &str, subject: Option<&str>, send: impl FnOnce(Incoming<'_>) -> T) -> T {
    let method = if subject.is_some() {
        "tools/call"
    } else {
        "tools/list"
    };
    let bearer = Zeroizing::new(format!("Bearer {token}"));
    let mut headers = vec![
        ("Authorization", bearer.as_str()),
        ("Content-Type", "application/json"),
        ("MCP-Protocol-Version", VERSION),
        ("Mcp-Method", method),
    ];
    let mut params = json!({"_meta":{
        "io.modelcontextprotocol/protocolVersion":VERSION,
        "io.modelcontextprotocol/clientCapabilities":{}
    }});
    if let Some(urn) = subject {
        headers.push(("Mcp-Name", "status"));
        params["name"] = json!("status");
        params["arguments"] = json!({"urn":urn});
    }
    let body = serde_json::to_vec(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
        .unwrap();
    send(Incoming {
        method: "POST",
        path_and_query: "/mcp",
        headers: &headers,
        body: &body,
    })
}

fn demonstrate() {
    let (backend, mut owner, input) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();

    let assigned = target();
    let row = service
        .read(&input.person, assigned, || Ok(MS), &mut owner)
        .unwrap()
        .unwrap();
    assert_eq!(row.address(), assigned);
    assert_eq!((row.state(), row.version()), ("running", 14));

    let reply = post(&input.agent, Some(URN), |message| {
        service
            .respond(message, assigned, || Ok(MS), &mut owner)
            .unwrap()
    });
    let value = parse(reply.body()).unwrap();
    assert_eq!(
        value["result"]["structuredContent"],
        json!({
            "urn":row.address().subject().as_str(), "state":row.state(), "version":row.version()
        })
    );

    owner.desk.live.set(false);
    assert!(matches!(
        service.read(&input.person, assigned, || Ok(MS), &mut owner),
        Err(ReadError::Refused)
    ));
    // The original single-request entry point delegates to the same service.
    let closed = post(&input.agent, Some(URN), |message| {
        backend
            .respond(message, assigned, &verifier, || Ok(MS), &mut owner)
            .unwrap()
    });
    assert_eq!(parse(closed.body()).unwrap()["result"]["isError"], true);
    assert_eq!((owner.opened, owner.finished, owner.discarded), (4, 2, 2));
    assert_eq!(owner.desk.reads.get(), 2);
    assert_eq!(owner.budget.usage().unwrap().total, 0);
    println!(
        "Rust and MCP returned the same job. Withdrawal closed both paths. All slots released."
    );
}

#[path = "job/observations.rs"]
mod observations;

fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.is_empty() {
        demonstrate();
    } else if args == ["--observations"] {
        observations::emit();
    } else {
        eprintln!("Use --observations or no arguments.");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

#[cfg(test)]
#[path = "job/assigned.rs"]
mod checks;
