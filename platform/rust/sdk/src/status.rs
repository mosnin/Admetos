//! A Rust-first service for one read of a job or other run.
//!
//! Create a [Definition], check the complete [Proposal] with the platform,
//! then pin it via [Proposal::reviewed]. Bind the [App] to one shared gate,
//! a trusted verifier view and a fixed protocol family with [App::service].
//!
//! [Service::read] accepts an access token and a trusted assignment in
//! process. [Service::respond] accepts an MCP POST with the same assignment.
//! Both use the same [Store], [Transaction], [Source] and [Status] projection.
//! A person and an explicitly enrolled agent each need current authority.
//!
//! The host owns HTTPS, deadlines, cancellation, persistent identity,
//! installation, policy, session removal and writer fencing. The owner
//! must keep all checks and the protected read within a single transaction.
//! See the Job Desk example and integration tests for a local exercise.

mod adapter;
mod contract;
mod owner;
mod service;

pub use contract::{Definition, Proposal};
pub use owner::{Authority, ReadError, Row, Source, Status, Store, Transaction};
pub use service::Service;

use crate::{
    access::Rule,
    auth::{Principal, Refused},
    catalog::Catalog,
    geometry::Address,
};

/// A single reviewed status service.
pub struct App<'a> {
    catalog: Catalog<'a>,
    rule: Rule<'a>,
    states: &'a [&'a str],
}

impl<'a> App<'a> {
    /// Use with [crate::mcp::Session] and [crate::auth::Verifier].
    pub const fn catalog(&self) -> &Catalog<'a> {
        &self.catalog
    }

    fn query<'r: 'p, 'p>(
        &'r self,
        principal: &'p Principal,
        assigned: Address<'r>,
    ) -> Result<owner::Query<'r, 'p>, Refused> {
        owner::Query::new(principal, self.rule, assigned, self.states)
    }
}
