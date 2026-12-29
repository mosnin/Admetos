//! One issuer per application. Protect and replicate the issuer state and
//! notes as one writer. Positive traffic stops on a stale cached revision.
//! No key discovery takes place in a request or with the transaction held.
use super::*;

/// A cache may prove a principal, never its continued authority.
pub(super) struct View {
    verifier: Verifier,
    revision: u64,
    data: Vec<u8>,
}

impl std::ops::Deref for View {
    type Target = Verifier;
    fn deref(&self) -> &Verifier {
        &self.verifier
    }
}

impl View {
    pub(super) fn install(tx: &Connection, public: &[u8], observed: u64) -> Outcome<()> {
        let verifier = Verifier::new(ISSUER, tools::catalog()?.resource()?, public, observed)?;
        tx.execute(
            "INSERT INTO issuer_view VALUES (1,1,?1)",
            [verifier.checkpoint()?],
        )?;
        Ok(())
    }

    pub(super) fn load(tx: &Connection) -> Outcome<Self> {
        let (revision, data): (u64, Vec<u8>) = tx.query_row(
            "SELECT revision, state FROM issuer_view WHERE singleton=1 AND length(state)<=524288",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let verifier = Verifier::restore(ISSUER, tools::catalog()?.resource()?, &data)
            .map_err(|_| Error::Unavailable)?;
        Ok(Self {
            verifier,
            revision,
            data,
        })
    }

    /// Revalidate under the record transaction, including replay paths.
    pub(super) fn require(&self, tx: &Connection) -> Outcome<()> {
        let current: bool = tx.query_row(
            "SELECT revision,state FROM issuer_view WHERE singleton=1",
            [],
            |r| Ok(r.get::<_,u64>(0)?==self.revision &&
                matches!(r.get_ref(1)?,rusqlite::types::ValueRef::Blob(b) if b==self.data.as_slice())),
        )?;
        if !current {
            return Err(Error::Denied);
        }
        Ok(())
    }

    /// Save *even a refusal*. A failed publication requires the caller to
    /// stop service at this writer and retry under an independent hold.
    fn write(&mut self, tx: &Connection) -> Outcome<()> {
        let data = self.checkpoint()?;
        let sql =
            "UPDATE issuer_view SET state=?1,revision=revision+1 WHERE singleton=1 AND revision=?2";
        if self.revision >= MAX_INTEGER || tx.execute(sql, params![data, self.revision])? != 1 {
            return Err(Error::Unavailable);
        }
        self.revision += 1;
        self.data = data;
        self.require(tx)
    }

    pub(super) fn retire(tx: &Connection, kid: &str) -> Outcome<(Self, Result<(), Refused>)> {
        let mut view = Self::load(tx)?;
        let result = view.verifier.retire(kid);
        view.write(tx)?;
        Ok((view, result))
    }
}

impl Store {
    /// Trusted control plane only. The observation time belongs to the
    /// completed issuer fetch. Never reset that time on read or restart.
    pub(crate) fn observe_keys(&mut self, public: &[u8], observed: u64) -> Outcome<()> {
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let mut current = View::load(&tx)?;
        let decision = current.verifier.refresh(public, observed);
        current.write(&tx)?;
        tx.commit()?;
        self.verifier = current;
        Ok(decision?)
    }
}
