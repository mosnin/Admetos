//! Composition root for the two supported transports. A borrowed verifier
//! remains stable for the lifetime of the service. Retain durable retirement
//! checks in the owner even when the service is short-lived.
use super::{App, ReadError, Status, Store};
use crate::{
    admission::{Gate, Hold},
    auth::{Refused, Verifier, window::Window},
    geometry::Address,
    mcp::{
        Profile,
        http::{Incoming, Response, Server},
    },
};

/// A checked binding of a reviewed application to one process budget,
/// verifier view and MCP profile. Share it between workers. Obtain the
/// store handle and assignment separately for each call.
///
/// Keep the same verifier available to [super::Source::current]. For key
/// changes, retire keys at the owner and drain the borrowed view before
/// publishing a new service. Keep the same gate across overlapping workers.
pub struct Service<'a> {
    app: &'a App<'a>,
    budget: &'a Gate,
    verifier: &'a Verifier,
    http: Server<'a>,
}

impl App<'_> {
    /// Prepare a service from trusted configuration. Refuse a different
    /// product or a verifier broader than the reviewed declaration.
    /// The issuer and source of the keys remain the operator's decision.
    pub fn service<'a>(
        &'a self,
        budget: &'a Gate,
        verifier: &'a Verifier,
        profile: Profile,
    ) -> Result<Service<'a>, Refused> {
        if !self.catalog.accepts_verifier(verifier) {
            return Err(Refused);
        }
        Ok(Service {
            app: self,
            budget,
            verifier,
            http: Server::new("/mcp", self.catalog(), budget, profile)?,
        })
    }
}

fn admission_error(hold: Hold) -> ReadError {
    match hold {
        Hold::Total | Hold::Workspace | Hold::Cell | Hold::Record => ReadError::Capacity,
        _ => ReadError::Refused,
    }
}

impl Service<'_> {
    /// Read one host-assigned record in process, without JSON or a network
    /// round trip across an MCP transport. Pass a bounded compact access
    /// token from the trusted transport and an independent assignment.
    /// Never log the token, assignment or raw response.
    ///
    /// This is an ordinary unkeyed read. [super::Source::attempt] must
    /// refuse it if the job requires a private attempt key. The MCP path
    /// carries that metadata. There is no fallback or automatic retry.
    ///
    /// Supply Unix milliseconds or [Refused] on cancellation, uncertainty
    /// or deadline. Enforce the same deadline in the owner. Only a completed,
    /// authorized lookup can return `Ok(None)`. Once a record decision is
    /// attempted, failure of the closing clock masks even a capacity hold.
    pub fn read<'a>(
        &'a self,
        token: &str,
        assigned: Address<'a>,
        clock: impl Fn() -> Result<u64, Refused>,
        owner: &mut impl Store,
    ) -> Result<Option<Status<'a>>, ReadError> {
        let pending = self.budget.prepare().map_err(admission_error)?;
        let (mut window, principal) =
            Window::open(self.verifier, clock, token).map_err(|_| ReadError::Refused)?;
        let slot = pending
            .identify(principal.workspace())
            .map_err(admission_error)?;
        let query = self.app.query(&principal, assigned)?;
        window.confirm(&principal)?;
        // Like the request-bound MCP path, confirm the closing clock even
        // for a record or cell hold. Expiry suppresses that decision too.
        let result = slot
            .enter(assigned.subject().as_str())
            .map_err(admission_error)
            .and_then(|_permit| query.run(owner, None));
        window
            .confirm(&principal)
            .map_err(|_| ReadError::Uncertain)?;
        result
    }

    /// Handle one original MCP POST. Even discovery consults the owner
    /// and charges the assigned record. Reject a conflicting assignment
    /// before consulting the owner. The host must preserve original headers
    /// and body limits and forward every response header.
    pub fn respond(
        &self,
        incoming: Incoming<'_>,
        assigned: Address<'_>,
        clock: impl Fn() -> Result<u64, Refused>,
        owner: &mut impl Store,
    ) -> Result<Response, Refused> {
        let mut endpoint = self.app.deferred(owner, assigned)?;
        Ok(self.http.handle_at(
            incoming,
            self.verifier,
            clock,
            &mut endpoint,
            Some(assigned),
        ))
    }
}
