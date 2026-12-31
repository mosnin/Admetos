//! MCP framing and argument validation for the assigned status operation.
use super::{App, ReadError, Source, Store, owner::Held};
use crate::{
    access::Effect,
    auth::{Principal, Refused},
    catalog::Handler,
    geometry::Address,
    mcp::{Call, Endpoint, Failure, Output},
    wire::exact,
};
use serde_json::json;
use std::collections::BTreeSet;

impl<'a> App<'a> {
    /// Bind a server to a host-selected record. A model cannot broaden
    /// this selection. Open and finish at most one transaction per RPC.
    pub fn deferred<'b, S: Store>(
        &'b self,
        store: &'b mut S,
        address: Address<'b>,
    ) -> Result<impl Endpoint + 'b, Refused>
    where
        'a: 'b,
    {
        self.reader(store, address)
    }

    /// Bind one RPC to a transaction already held by the caller. The caller
    /// must finalize it before releasing the response, discarding that
    /// response if finalization fails. Prefer [Self::deferred] on a server.
    pub fn endpoint<'b, T: Source>(
        &'b self,
        tx: &'b T,
        address: Address<'b>,
    ) -> Result<impl Endpoint + 'b, Refused>
    where
        'a: 'b,
    {
        self.reader(Held(tx), address)
    }

    fn reader<'b, S: Store + 'b>(
        &'b self,
        store: S,
        address: Address<'b>,
    ) -> Result<Reader<'b, S>, Refused>
    where
        'a: 'b,
    {
        if address.subject().app().as_str() != self.rule.app
            || address.subject().kind() != self.rule.kind
        {
            return Err(Refused);
        }
        Ok(Reader {
            app: self,
            store,
            address,
        })
    }
}

struct Reader<'a, S> {
    app: &'a App<'a>,
    store: S,
    address: Address<'a>,
}
impl<T: Store> Endpoint for Reader<'_, T> {
    fn visible(
        &mut self,
        p: &Principal,
        eligible: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        if eligible.len() != 1
            || eligible[0].rule.tool != "status"
            || self.app.catalog.select(p, "status").is_none()
        {
            return Err(Refused);
        }
        self.app.query(p, self.address)?.visible(&mut self.store)?;
        Ok(BTreeSet::from(["status".to_owned()]))
    }

    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure> {
        self.read(call, None)
    }
    fn execute_bound_read(&mut self, call: Call<'_>, attempt: &str) -> Result<Output, Failure> {
        self.read(call, Some(attempt))
    }
}
impl<T: Store> Reader<'_, T> {
    fn read(&mut self, call: Call<'_>, attempt: Option<&str>) -> Result<Output, Failure> {
        let args = call.arguments();
        if !exact(args, &["urn"])
            || args["urn"] != self.address.subject().as_str()
            || call.operation_key().is_some()
            || call.if_match().is_some()
        {
            return Err(Failure::InvalidArgument);
        }
        let declared = call.request().rule();
        if declared.tool != "status"
            || declared.effect != Effect::Read
            || declared.scopes != self.app.rule.scopes
            || declared.agents != self.app.rule.agents
            || call.request().address() != self.address
        {
            return Err(Failure::Forbidden);
        }
        let query = self
            .app
            .query(call.request().principal(), self.address)
            .map_err(|_| Failure::Forbidden)?;
        let status = query
            .run(&mut self.store, attempt)
            .map_err(|why| match why {
                ReadError::Refused => Failure::Forbidden,
                ReadError::Capacity => Failure::Capacity,
                ReadError::Uncertain => Failure::Uncertain,
            })?
            .ok_or(Failure::NotFound)?;
        Ok(Output {
            value: json!({
                "urn":status.address().subject().as_str(),
                "state":status.state(),
                "version":status.version(),
            }),
            etag: None,
        })
    }
}
