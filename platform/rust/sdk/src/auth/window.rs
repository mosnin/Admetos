//! One credential and clock view for a synchronous host invocation.
//! Every sample uses the same trusted clock and verifier. The transaction
//! still has its own independent revocation, time and finalization checks.
use super::{MAX_INTEGER, Principal, Refused, Verifier};

pub(crate) enum StartError {
    Clock,
    Token,
}

pub(crate) struct Window<'a, F> {
    verifier: &'a Verifier,
    clock: F,
    last: u64,
}

impl<'a, F: Fn() -> Result<u64, Refused>> Window<'a, F> {
    pub(crate) fn open(
        verifier: &'a Verifier,
        clock: F,
        token: &str,
    ) -> Result<(Self, Principal), StartError> {
        let start = clock().map_err(|_| StartError::Clock)?;
        if start > MAX_INTEGER {
            return Err(StartError::Clock);
        }
        let principal = verifier
            .verify(token, start / 1000)
            .map_err(|_| StartError::Token)?;
        Ok((
            Self {
                verifier,
                clock,
                last: start,
            },
            principal,
        ))
    }

    pub(crate) fn confirm(&mut self, principal: &Principal) -> Result<(), Refused> {
        let now = (self.clock)()?;
        if !(self.last..=MAX_INTEGER).contains(&now)
            || !self.verifier.current(principal, now / 1000)
        {
            return Err(Refused);
        }
        self.last = now;
        Ok(())
    }
}
