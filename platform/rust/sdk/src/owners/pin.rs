//! Owned configuration for an individual writer. Route by address and retain
//! this expectation independently of any database that might later retire.
use super::*;
use crate::wire::nonce_hex;
use serde_json::json;

/// A privately pinned writer. Keep a durable, authenticated copy outside
/// the data file. Refuse to initialize or serve an existing deployment
/// if that copy is missing. The pin cannot detect a rollback of the
/// entire storage system. Fence restores before making them accessible.
#[derive(Clone)]
pub struct PinnedWriter {
    document: Value,
    header: String,
}

impl PinnedWriter {
    /// Generate a new root and tree for a *new* deployment. The application
    /// is selected by configuration, never by the incoming request.
    pub fn new_root(app: AppId<'_>) -> Result<Self> {
        let hex = nonce_hex().map_err(|_| Unavailable)?;
        let id = format!(
            "{}-{}-{}-{}-{}",
            &hex[..8],
            &hex[8..12],
            &hex[12..16],
            &hex[16..20],
            &hex[20..]
        );
        let v = json!({"ownerVersion":1,"geometryVersion":1,"appId":app.as_str(),
            "ownerId":id,"treeId":id,"prefix":""});
        Self::pin(Writer::read(&v)?)
    }
    /// Pin a binding selected by trusted deployment configuration.
    pub fn pin(expected: Writer<'_>) -> Result<Self> {
        let header = canonical(expected.document()).map_err(|_| Unavailable)?;
        require(header.len() <= MAX_HEAD)?;
        Ok(Self {
            document: expected.document().clone(),
            header,
        })
    }
    /// Restore from an authenticated external mapping. Check the
    /// application and canonical bytes in addition to the structure.
    pub fn restore(app: AppId<'_>, bytes: &[u8]) -> Result<Self> {
        require(bytes.len() <= MAX_HEAD)?;
        let doc = parse(bytes).map_err(|_| Unavailable)?;
        let writer = Writer::read(&doc)?;
        require(writer.app == app)?;
        let pin = Self::pin(writer)?;
        pin.check_header(bytes)?;
        Ok(pin)
    }
    /// Expected private bytes. Include these in the **same** transaction
    /// that creates a new physical file. Never repair a mismatch on open.
    pub fn expected(&self) -> &[u8] {
        self.header.as_bytes()
    }
    /// The original, immutable binding. The location may have since retired.
    pub fn writer(&self) -> Result<Writer<'_>> {
        Writer::read(&self.document)
    }
    /// Assert the current file header for a private owner-wide task, such
    /// as applying an authenticated withdrawal. Check every involved record
    /// separately with [Self::check] before serving application data.
    pub fn check_header(&self, current: &[u8]) -> Result<()> {
        require(current == self.expected())
    }
    /// Check a protected record in the transaction that reads the physical
    /// header. A match confers no permission to act for a principal.
    pub fn check(&self, point: Address<'_>, current: &[u8]) -> Result<()> {
        self.check_header(current)?;
        require(self.writer()?.contains(point))
    }
}
