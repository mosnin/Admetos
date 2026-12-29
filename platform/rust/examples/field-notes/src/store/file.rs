//! The application controls this SQLite schema. Admetos owns the binding
//! format, not these product tables. The test provisioner retains the pin in
//! memory and removes every database on exit. A durable deployment must use
//! authenticated private configuration and a fenced restore procedure.
use super::*;
use admetos_sdk::{
    geometry::{Address, AppId},
    owners::PinnedWriter,
};
use rusqlite::{OpenFlags as F, Transaction};
use std::{fs::OpenOptions, path::PathBuf};

/// Never discover the pin by reading the file to be checked.
pub(crate) struct Location {
    path: PathBuf,
    pub(super) pin: PinnedWriter,
}

fn connect(path: &Path) -> Outcome<Connection> {
    let db = Connection::open_with_flags(
        path,
        F::SQLITE_OPEN_READ_WRITE | F::SQLITE_OPEN_NO_MUTEX | F::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;",
    )?;
    Ok(db)
}

impl Location {
    /// Fresh private test directory only. There is no fallback to opening
    /// or repairing an existing location. Keep incomplete files offline.
    pub(crate) fn initialize(path: PathBuf, keys: &[u8], observed: u64) -> Outcome<Self> {
        let app = AppId::new(APP).map_err(|_| Error::InvalidInput)?;
        let pin = PinnedWriter::new_root(app).map_err(|_| Error::Unavailable)?;
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        drop(opts.open(&path).map_err(|_| Error::Unavailable)?);
        let mut db = connect(&path)?;
        let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
        if mode != "wal" {
            return Err(Error::Unavailable);
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("schema.sql"))?;
        tx.execute(
            "INSERT INTO physical_owner(singleton, header) VALUES (1,?1)",
            [pin.expected()],
        )?;
        keys::View::install(&tx, keys, observed)?;
        tx.commit()?;
        Ok(Self { path, pin })
    }
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
    pub(super) fn connect(&self) -> Outcome<Connection> {
        let db = connect(self.path())?;
        let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        if mode != "wal" {
            return Err(Error::Unavailable);
        }
        Ok(db)
    }
}

/// Acquire the writer before checking the current header. The independent
/// binding is immutable. Administrative transactions must also stop on a
/// moved or retired file. A received withdrawal needs a retry at the current
/// owner if it meets a hold. Never acknowledge that delivery here.
pub(super) fn begin<'db>(
    db: &'db mut Connection,
    pin: &'db PinnedWriter,
    record: Option<Address<'_>>,
) -> Outcome<Guard<'db>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    check(&tx, pin, record)?;
    Ok(Guard { tx, pin })
}

/// Only this wrapper commits product transactions. Reading the header at
/// both ends catches changes staged by application SQL in the transaction.
pub(super) struct Guard<'db> {
    tx: Transaction<'db>,
    pin: &'db PinnedWriter,
}
impl std::ops::Deref for Guard<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.tx
    }
}
impl Guard<'_> {
    pub(super) fn commit(self) -> Outcome<()> {
        check(&self.tx, self.pin, None)?;
        self.tx.commit()?;
        Ok(())
    }
}

fn check(tx: &Transaction<'_>, pin: &PinnedWriter, record: Option<Address<'_>>) -> Outcome<()> {
    let app: u32 = tx.query_row("PRAGMA main.application_id", [], |r| r.get(0))?;
    let version: u32 = tx.query_row("PRAGMA main.user_version", [], |r| r.get(0))?;
    if (app, version) != (0x41444d31, 3) {
        return Err(Error::Unavailable);
    }
    let bytes: Vec<u8> = tx.query_row(
        "SELECT header FROM main.physical_owner WHERE singleton=1
           AND typeof(header)='blob' AND length(header)=?1",
        [pin.expected().len()],
        |r| r.get(0),
    )?;
    match record {
        Some(point) => pin.check(point, &bytes),
        None => pin.check_header(&bytes),
    }
    .map_err(|_| Error::Unavailable)?;
    Ok(())
}
