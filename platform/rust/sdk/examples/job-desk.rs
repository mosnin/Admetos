//! Rust-first Job Desk. Offline, with an ephemeral issuer and a private job.
//! Run "cargo run --frozen -p admetos-sdk --example job-desk".
//! Add "-- --contract" to inspect the public contract without starting a service.
#[path = "../tests/support/desk.rs"]
mod desk;
#[path = "../../checks/local_issuer.rs"]
mod local;
#[path = "job/definition.rs"]
mod product;

use admetos_sdk::{
    auth::{Principal, Verifier},
    mcp::{Profile, Session},
    status::App,
    wire::parse,
};
use desk::{AGENT, Desk, ORG, URN, target};
use product::{ID, JOBS, PIN};
use serde_json::{Value, json};

const NOW: u64 = 1_800_000_000;

fn setup(app: &App<'_>) -> (Desk, Principal, Principal) {
    // Test identities only. Bind credentials at a trusted sign-in, separately
    // from processing a tool request. Agent admission is a separate decision.
    let keys = local::Local::fresh("conformance");
    let verifier = Verifier::new(
        desk::ISSUER,
        app.catalog().resource().unwrap(),
        &serde_json::to_vec(&keys.keys()).unwrap(),
        NOW,
    )
    .unwrap();
    let login = |mut claims: Value| {
        claims["org"]["id"] = json!(ORG);
        claims["aud"] = json!(format!("urn:admetos:app:{ID}"));
        claims["scope"] = json!("context:read");
        verifier.verify(&keys.sign(&claims), NOW).unwrap()
    };
    let mut user = local::person(NOW, "demo-session");
    user["app"] = json!(ID);
    user["org"]["teams"] = json!([]);
    let person = login(user);
    let mut bot = local::agent(NOW);
    bot["client_id"] = json!("govern");
    bot["sub"] = json!(format!("agent:{AGENT}"));
    bot["agent"]["id"] = json!(AGENT);
    let agent = login(bot);
    let mut store = Desk::new(verifier, NOW);
    store.person = Some(person.binding());
    (store, person, agent)
}

// For the local example send one serial, per-request MCP frame. There is
// no network listener. Tests also exercise the older handshake.
fn lookup(app: &App<'_>, store: &Desk, who: &Principal, args: Value, key: Option<&str>) -> Value {
    let mut stream = Session::new(app.catalog(), Profile::PerRequest, who).unwrap();
    let mut meta = json!({
        "io.modelcontextprotocol/protocolVersion":"2026-07-28",
        "io.modelcontextprotocol/clientCapabilities":{}
    });
    if let Some(k) = key {
        meta["com.admetos/idempotency-key"] = json!(k)
    }
    let rpc = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                   "params":{"name":"status","arguments":args,"_meta":meta}});
    // Select the job from trusted state independently of the tool arguments.
    let mut endpoint = app.endpoint(store, target()).unwrap();
    let reply = stream
        .process(who, &serde_json::to_vec(&rpc).unwrap(), &mut endpoint)
        .unwrap()
        .unwrap();
    parse(&reply).unwrap()["result"].take()
}

fn demonstration() {
    let app = JOBS.propose().unwrap().reviewed(PIN).unwrap();
    let (mut store, user, agent) = setup(&app);
    let read = |tx: &Desk, p: &Principal| lookup(&app, tx, p, json!({"urn":URN}), None);
    let status = json!({"version":14,"state":"running","urn":URN});
    assert_eq!(read(&store, &user)["structuredContent"], status);
    assert_eq!(read(&store, &agent)["isError"], true);
    store.agent = Some(agent.binding()); // Simulate host approval.
    assert_eq!(read(&store, &agent)["structuredContent"], status);
    store.live.set(false);
    assert_eq!(read(&store, &agent)["isError"], true);
    assert_eq!(read(&store, &user)["isError"], true);
    assert_eq!(store.reads.get(), 2);
    println!(
        "A person and an enrolled agent read job report at version 14. Revocation closed both paths."
    );
}

fn main() -> std::process::ExitCode {
    let flags: Vec<_> = std::env::args().skip(1).collect();
    if flags.is_empty() {
        demonstration()
    } else if flags == ["--contract"] {
        println!("{}", JOBS.propose().unwrap().contract());
    } else if flags == ["--manifest"] {
        let proposal = JOBS.propose().unwrap();
        let public = parse(proposal.contract().as_bytes()).unwrap();
        proposal.reviewed(PIN).unwrap();
        println!("{}", public["manifest"]);
    } else {
        eprintln!("Expected --contract, --manifest or no arguments.");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
#[cfg(test)]
#[path = "job/checks.rs"]
mod checks;
