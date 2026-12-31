//! Owner transaction and projection. No wire frames, HTTP statuses, model
//! input, routing policy or serialization. All entry points come here.
use crate::{
    access::{Controls, Enrollment, Request, Rule},
    auth::{Principal, Refused, Verifier},
    geometry::Address,
    installation::Snapshot,
    wire::MAX_INTEGER,
};

/// Current authority loaded from a trusted transaction. Consult the
/// independent enrollment made at sign-in or agent provisioning.
pub struct Authority<'a> {
    /// The pinned issuer and current key set.
    pub verifier: &'a Verifier,
    /// Fresh installation observation.
    pub installation: &'a Snapshot,
    /// Stored authority for this actor and session.
    pub enrollment: Enrollment<'a>,
}

/// One database row. Always project the identifiers from the row itself.
pub struct Row<'a> {
    /// Workspace and entire product record URN.
    pub address: Address<'a>,
    /// Product installation id under which the record was loaded.
    pub installation_id: &'a str,
    /// One of the declared machine states.
    pub state: &'a str,
    /// Positive, exact source version.
    pub version: u64,
}

/// Implement on a serializable transaction. The transaction must cover
/// every control read, the data read and final authorization. Return
/// [Refused] on uncertainty, cancellation or a missed deadline.
pub trait Source: Controls {
    /// Obtain a consistent observation. Never self-enroll an incoming token.
    fn current(&self, principal: &Principal) -> Result<Authority<'_>, Refused>;
    /// Confirm a pre-approved read attempt against a private host record.
    /// This is checked after authorization and before loading the record.
    /// Refuse an absent key when the job requires one. By default only
    /// ordinary unkeyed reads are supported.
    fn attempt(&self, _request: &Request<'_>, key: Option<&str>) -> Result<(), Refused> {
        if key.is_none() { Ok(()) } else { Err(Refused) }
    }
    /// Load only the selected record under this product installation.
    fn load(&self, address: Address<'_>, installation_id: &str)
    -> Result<Option<Row<'_>>, Refused>;
}

/// Open one owner transaction after the transport and static scope checks.
/// Keep the store handle cheap. Queueing or opening a connection before
/// admission defeats the host's resource ceilings.
pub trait Store {
    /// A guard may borrow the owner's connection.
    type Read<'tx>: Transaction
    where
        Self: 'tx;

    /// Select a writer using the full address. Check its current fence,
    /// cancellation and deadline before starting. The request has only
    /// passed static checks. Never use it as authority to read a record.
    fn begin(&mut self, request: &Request<'_>) -> Result<Self::Read<'_>, Refused>;
}

/// One serializable, read-only transaction. Drop must release the guard
/// and discard unfinished work, including after a panic. All control and
/// record reads share the transaction. Do not detach tasks.
pub trait Transaction {
    /// Expose the controls and data behind this guard.
    fn view(&self) -> &impl Source;
    /// Check the fence, cancellation and deadline again, finalize, and
    /// release the guard. Failure suppresses even a successful result.
    fn finish(self) -> Result<(), Refused>;
}

// An already held transaction is finalized by the caller after one RPC.
pub(super) struct Held<'t, T>(pub(super) &'t T);
impl<T: Source> Store for Held<'_, T> {
    type Read<'t>
        = Held<'t, T>
    where
        Self: 't;
    fn begin(&mut self, _: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
        Ok(Held(self.0))
    }
}
impl<T: Source> Transaction for Held<'_, T> {
    fn view(&self) -> &impl Source {
        self.0
    }
    fn finish(self) -> Result<(), Refused> {
        Ok(())
    }
}
impl<S: Store + ?Sized> Store for &mut S {
    type Read<'t>
        = S::Read<'t>
    where
        Self: 't;
    fn begin(&mut self, r: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
        (**self).begin(r)
    }
}

/// The only fields eligible for release after a successful transaction.
/// The address is the checked assignment and the state borrows the public
/// declaration. No string or handle from the transaction escapes.
pub struct Status<'a> {
    address: Address<'a>,
    state: &'a str,
    version: u64,
}

impl<'a> Status<'a> {
    /// Exact assigned address, including the workspace. Keep the workspace
    /// private when presenting the status to an external caller.
    pub const fn address(&self) -> Address<'a> {
        self.address
    }
    /// One of the original declared states.
    pub const fn state(&self) -> &'a str {
        self.state
    }
    /// The positive version observed in the owner transaction.
    pub const fn version(&self) -> u64 {
        self.version
    }
}

/// Content-free failures for a native read. Absence is only observable as
/// `Ok(None)` after authorization, load, final checks and successful finish.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ReadError {
    /// Authentication, authorization or a product invariant failed.
    Refused,
    /// Admission held before opening the transaction. No queued work.
    Capacity,
    /// Finalization or the closing time check failed. Discard the outcome.
    Uncertain,
}

impl From<Refused> for ReadError {
    fn from(_: Refused) -> Self {
        Self::Refused
    }
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Admetos status read failed ({self:?})")
    }
}
impl std::error::Error for ReadError {}

// The principal lives only for this call. A successful output borrows
// the assignment and public declaration, independently of the caller.
pub(super) struct Query<'a, 'p> {
    request: Request<'p>,
    address: Address<'a>,
    states: &'a [&'a str],
}

impl<'a: 'p, 'p> Query<'a, 'p> {
    pub(super) fn new(
        principal: &'p Principal,
        rule: Rule<'a>,
        address: Address<'a>,
        states: &'a [&'a str],
    ) -> Result<Self, Refused> {
        Ok(Self {
            request: Request::new(principal, rule, address)?,
            address,
            states,
        })
    }

    pub(super) fn visible(self, store: &mut impl Store) -> Result<(), Refused> {
        let transaction = store.begin(&self.request)?;
        let tx = transaction.view();
        let a = tx.current(self.request.principal())?;
        self.request
            .check(a.verifier, a.installation, &a.enrollment, tx)?;
        transaction.finish()
    }

    pub(super) fn run(
        self,
        store: &mut impl Store,
        attempt: Option<&str>,
    ) -> Result<Option<Status<'a>>, ReadError> {
        let transaction = store.begin(&self.request)?;
        let tx = transaction.view();
        let a = tx.current(self.request.principal())?;
        let check = || {
            self.request
                .check_at(a.verifier, a.installation, &a.enrollment, tx)
        };
        let initial = check()?;
        tx.attempt(&self.request, attempt)?;
        let before = check()?;
        if before < initial {
            return Err(ReadError::Refused);
        }
        let installation = a.installation.grant().id();
        let row = tx.load(self.address, installation)?;
        let result = row.map(|r| self.project(r, installation)).transpose();
        if check()? < before {
            return Err(ReadError::Refused);
        }
        let selected = result?;
        transaction.finish().map_err(|_| ReadError::Uncertain)?;
        Ok(selected)
    }

    fn project(&self, row: Row<'_>, installation: &str) -> Result<Status<'a>, Refused> {
        if row.address != self.address
            || row.installation_id != installation
            || !(1..=MAX_INTEGER).contains(&row.version)
        {
            return Err(Refused);
        }
        let state = self
            .states
            .iter()
            .copied()
            .find(|s| *s == row.state)
            .ok_or(Refused)?;
        Ok(Status {
            address: self.address,
            state,
            version: row.version,
        })
    }
}
