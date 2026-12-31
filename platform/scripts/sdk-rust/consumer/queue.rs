//! Exercise the guide as a client of the two public Rust interfaces.
//! The synthetic fixtures are test inputs and never become product dependencies.
#[path = "../preview/platform/rust/sdk/tests/support/desk.rs"]
pub mod desk;
#[path = "../queue-watch/tests/guide.rs"]
mod guide;
#[path = "../preview/platform/rust/checks/local_issuer.rs"]
pub mod local;
#[path = "../preview/platform/rust/sdk/examples/job/tokens.rs"]
mod tokens;

mod product {
    pub const ID: &str = admetos_job_desk::PRODUCT.id;
}

use admetos_job_desk::Backend;
use admetos_sdk::{
    access::Request,
    admission::{Gate, Usage},
    auth::{Refused, Verifier},
    geometry::Address,
    mcp::{
        Profile,
        http::{Incoming, Response},
    },
    scope::{Scope, Scopes},
    status::{ReadError, Source, Store, Transaction},
    wire::parse,
};
use serde_json::json;
use std::sync::Arc;
use zeroize::Zeroizing;

const PIN: &str = "sha256:42a1a31cae52eeac5a3adff275f8b7bc4cf54a5cfdf65f3ba989c693ce9c7633";
const TASK: &str = "urn:admetos:queue-watch:task:sample";
const NOW: u64 = 1_800_000_000;
const MS: u64 = NOW * 1000;

fn assigned() -> Address<'static> {
    Address::new(desk::ORG, TASK).unwrap()
}

// The test has one owner and borrows it exclusively until the read settles.
// This is a read-only fixture. There is no database or detached work.
struct Owner {
    desk: desk::Desk,
    opened: usize,
    finished: usize,
}

impl Store for Owner {
    type Read<'a> = &'a mut Self;
    fn begin(&mut self, request: &Request<'_>) -> Result<&mut Self, Refused> {
        assert_eq!(request.address(), assigned());
        self.opened += 1;
        Ok(self)
    }
}

impl Transaction for &mut Owner {
    fn view(&self) -> &impl Source {
        &self.desk
    }
    fn finish(self) -> Result<(), Refused> {
        self.finished += 1;
        Ok(())
    }
}

enum Caller {
    Person,
    Agent,
}

use Caller::{Agent, Person};

impl Caller {
    fn credential(self, tokens: &tokens::Tokens) -> &str {
        match self {
            Person => &tokens.person,
            Agent => &tokens.agent,
        }
    }
}

struct Trial {
    app: Backend,
    gate: Gate,
    initial: Usage,
    verifier: Arc<Verifier>,
    tokens: tokens::Tokens,
    owner: Owner,
}

impl Trial {
    fn new() -> Self {
        let gate = guide::shared_gate().unwrap();
        let app = Backend::open(PIN, gate.clone(), Profile::PerRequest).unwrap();
        let tokens = tokens::issue(NOW);
        let verifier = Arc::new(
            Verifier::new(
                desk::ISSUER,
                app.resource().unwrap(),
                &tokens.public_keys,
                NOW,
            )
            .unwrap(),
        );
        // Simulate a separate sign-in before the test requests start.
        let mut desk = desk::Desk::assigned(Arc::clone(&verifier), NOW, assigned());
        desk.person = Some(verifier.verify(&tokens.person, NOW).unwrap().binding());
        desk.record.as_mut().unwrap().state = "working";
        Self {
            app,
            initial: gate.usage().unwrap(),
            gate,
            verifier,
            tokens,
            owner: Owner {
                desk,
                opened: 0,
                finished: 0,
            },
        }
    }

    fn read(&mut self, caller: Caller) -> Result<Option<u64>, ReadError> {
        let token = caller.credential(&self.tokens);
        guide::assigned_version(
            &self.app,
            &self.verifier,
            token,
            assigned(),
            || Ok(MS),
            &mut self.owner,
        )
    }

    fn post(&mut self, caller: Caller) -> Response {
        let token = caller.credential(&self.tokens);
        let access = Zeroizing::new(format!("Bearer {token}"));
        let request = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "status",
                "arguments": {"urn": TASK},
                "_meta": {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {}
                }
            }
        });
        let message = Incoming {
            method: "POST",
            path_and_query: "/mcp",
            headers: &[
                ("Authorization", access.as_str()),
                ("Content-Type", "application/json"),
                ("MCP-Protocol-Version", "2026-07-28"),
                ("Mcp-Method", "tools/call"),
                ("Mcp-Name", "status"),
            ],
            body: &serde_json::to_vec(&request).unwrap(),
        };
        let response = self
            .app
            .respond(
                message,
                assigned(),
                &self.verifier,
                || Ok(MS),
                &mut self.owner,
            )
            .unwrap();
        assert!(
            response
                .headers()
                .any(|h| h == ("cache-control", "no-store"))
        );
        response
    }

    fn counts(&self, opened: usize, loaded: usize, finished: usize) {
        assert_eq!(self.owner.opened, opened);
        assert_eq!(self.owner.desk.reads.get(), loaded);
        assert_eq!(self.owner.finished, finished);
        assert_eq!(self.gate.usage().unwrap(), self.initial);
    }
}

fn tool_error(reply: Response, expected: &str) {
    assert_eq!(reply.status(), 200);
    let message = parse(reply.body()).unwrap();
    let result = &message["result"];
    assert_eq!(result["isError"], true);
    assert!(result.get("structuredContent").is_none());
    assert_eq!(result["content"][0]["text"], expected);
}

#[test]
fn both_paths_observe_the_task_then_withdrawal() {
    let mut trial = Trial::new();
    assert_eq!(trial.read(Person), Ok(Some(14)));
    let reply = trial.post(Person);
    assert_eq!(reply.status(), 200);
    assert_eq!(
        parse(reply.body()).unwrap()["result"]["structuredContent"],
        json!({"urn":TASK,"state":"working","version":14})
    );
    trial.counts(2, 2, 2);
    trial.owner.desk.live.set(false);
    assert_eq!(trial.read(Person), Err(ReadError::Refused));
    tool_error(trial.post(Person), "forbidden");
    trial.counts(4, 2, 2);
}

#[test]
fn person_only_declaration_stops_the_agent_before_the_owner() {
    let mut trial = Trial::new();
    // A positive control distinguishes the policy decision from a test
    // credential that cannot authenticate in the first place.
    let broad = trial
        .app
        .resource()
        .unwrap()
        .with_agents(Scopes::of(&[Scope::ContextRead]))
        .unwrap();
    let other = Verifier::new(desk::ISSUER, broad, &trial.tokens.public_keys, NOW).unwrap();
    assert!(other.verify(&trial.tokens.agent, NOW).is_ok());
    assert!(trial.app.bind(&other).is_err());
    assert_eq!(trial.read(Agent), Err(ReadError::Refused));
    let reply = trial.post(Agent);
    assert_eq!(reply.status(), 401);
    assert!(reply.body().is_empty());
    trial.counts(0, 0, 0);
}

#[test]
fn a_missing_task_requires_current_enrollment() {
    let mut trial = Trial::new();
    trial.owner.desk.record = None;
    assert_eq!(trial.read(Person), Ok(None));
    tool_error(trial.post(Person), "not_found");
    trial.counts(2, 2, 2);
    trial.owner.desk.person = None;
    assert_eq!(trial.read(Person), Err(ReadError::Refused));
    tool_error(trial.post(Person), "forbidden");
    trial.counts(4, 2, 2);
}

#[test]
fn original_job_state_cannot_leave_the_new_product() {
    let mut trial = Trial::new();
    // Valid in Job Desk, outside the approved Queue Watch projection.
    trial.owner.desk.record.as_mut().unwrap().state = "running";
    assert_eq!(trial.read(Person), Err(ReadError::Refused));
    tool_error(trial.post(Person), "forbidden");
    trial.counts(2, 2, 0);
}

#[test]
fn both_paths_share_the_documented_record_budget() {
    let mut trial = Trial::new();
    let first = trial.gate.enter(desk::ORG, TASK).unwrap();
    let second = trial.gate.enter(desk::ORG, TASK).unwrap();
    assert_eq!(trial.read(Person), Err(ReadError::Capacity));
    tool_error(trial.post(Person), "capacity_exhausted");
    drop((first, second));
    trial.counts(0, 0, 0);
    assert_eq!(trial.read(Person), Ok(Some(14)));
    trial.counts(1, 1, 1);
}
