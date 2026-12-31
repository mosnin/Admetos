//! The product boundary for a single read. Use one backend and shared
//! admission budget per service. The HTTP host and the database own
//! transport, enrolled callers, cancellation, revocation and live policy.
#![forbid(unsafe_code)]
use admetos_sdk::{
    admission::Gate,
    auth::{Refused, Resource, Verifier},
    geometry::Address,
    mcp::{
        Profile,
        http::{Incoming, Response},
    },
    status::{App, Definition, Service, Store},
    wire::InvalidMessage,
};

/// Public declaration for the example. Edit this in trusted source,
/// regenerate the proposal and have the platform check it. Use your
/// own HTTPS origin. Turn off agents if your product does not grant access.
pub const PRODUCT: Definition<'static> = Definition {
    id: "job-desk",
    name: "Job Desk",
    origin: "https://jobs.example.org",
    description: "Look up the current state of a job.",
    kind: "job",
    collection: "jobs",
    tool_description: "Read the state and version of one job by its exact URN.",
    states: &["queued", "running", "succeeded", "failed", "canceled"],
    agents: true,
};

/// A configured service. The transport must route only the reviewed
/// HTTPS origin to this backend. Never select a profile from a request.
pub struct Backend {
    product: App<'static>,
    budget: Gate,
    profile: Profile,
}

impl Backend {
    /// Fail startup if the checked bytes change. Read the expected digest
    /// from an independent, operator-controlled release record.
    pub fn open(expected: &str, budget: Gate, profile: Profile) -> Result<Self, InvalidMessage> {
        Ok(Self {
            product: PRODUCT.propose()?.reviewed(expected)?,
            budget,
            profile,
        })
    }

    /// Configure the issuer verifier from reviewed policy. Keep retirement
    /// history across restarts. Share the same key view with the store.
    pub fn resource(&self) -> Result<Resource, InvalidMessage> {
        self.product.catalog().resource()
    }

    /// Bind once for a stable key view. Use the resulting [Service] for
    /// typed Rust reads or MCP requests. Share this verifier with the store.
    pub fn bind<'a>(&'a self, verifier: &'a Verifier) -> Result<Service<'a>, Refused> {
        self.product.service(&self.budget, verifier, self.profile)
    }

    /// One bounded MCP POST. Select the complete target from a private job
    /// assignment, independent of tool arguments. Supply a clock in Unix
    /// milliseconds that fails when cancelled or past the request deadline.
    /// The store must recheck live permission under lock. Forward every
    /// response header. Fail closed on a local refusal or uncertain outcome.
    pub fn respond(
        &self,
        incoming: Incoming<'_>,
        assigned: Address<'_>,
        verifier: &Verifier,
        clock: impl Fn() -> Result<u64, Refused>,
        owner: &mut impl Store,
    ) -> Result<Response, Refused> {
        self.bind(verifier)?
            .respond(incoming, assigned, clock, owner)
    }
}
