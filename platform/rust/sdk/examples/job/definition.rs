//! The public product declaration. The reviewed digest comes from comparing
//! the canonical bytes with the independently checked starter in the kit.
use admetos_sdk::status::Definition;
pub const ID: &str = "job-desk";
pub const PIN: &str = "sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a";
pub const JOBS: Definition<'static> = Definition {
    id: ID,
    name: "Job Desk",
    origin: "https://jobs.example.org",
    description: "Look up the current state of a job.",
    kind: "job",
    collection: "jobs",
    tool_description: "Read the state and version of one job by its exact URN.",
    states: &["queued", "running", "succeeded", "failed", "canceled"],
    agents: true,
};
