//! The MCP stream and the direct API share the same writer, including
//! operation binding, withdrawal checks, rollback and evidence.
use super::*;
use admetos_sdk::{
    access::{Effect, Request},
    admission::Identified,
    catalog::{Catalog, Handler},
    mcp::{Call, Endpoint, Failure, Output, Profile, Session},
};
use authority::Boundary;
use std::{collections::BTreeSet, sync::OnceLock};

/// This export came from the generated Field Notes application in each kit.
/// Review changes to the entire file and local handlers before updating this pin.
const CONTRACT: &[u8] = include_bytes!("../../contract.json");
const PIN: &str = "sha256:ae8c45b4bf3fa951d4b63c00d4002714f1ada011dcc562fb3e886b346b5e5e19";
pub(super) fn catalog() -> Outcome<&'static Catalog<'static>> {
    static CATALOG: OnceLock<Result<Catalog<'static>, InvalidMessage>> = OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let handlers = [Operation::Get, Operation::Save, Operation::Receipt].map(|op| {
                let rule = op.rule();
                let write = rule.effect == Effect::Write;
                Handler {
                    rule,
                    target: "urn",
                    key: write.then_some("requestId"),
                    if_match: write,
                }
            });
            Catalog::reviewed(CONTRACT, PIN, APP, &handlers)
        })
        .as_ref()
        .map_err(|_| Error::Unavailable)
}

struct Owner<'a> {
    store: &'a mut Store,
    identified: Option<Identified<'a>>,
    clock: Clock<'a>,
}

impl Endpoint for Owner<'_> {
    fn visible(
        &mut self,
        p: &Principal,
        eligible: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        // Catalog visibility is a separate policy decision. In this example
        // each eligible tool must be usable for this workspace's catalog
        // subject. No note is fetched or created. A local lock hides all.
        let permit = self
            .identified
            .take()
            .ok_or(Refused)?
            .enter("urn:admetos:field-notes:note:catalog")
            .map_err(|_| Refused)?;
        let tx = file::begin(
            &mut self.store.db,
            &self.store.pin,
            Some(permit.route().address()),
        )
        .map_err(|_| Refused)?;
        let guard = Boundary {
            db: &tx,
            clock: self.clock,
        };
        let mut names = BTreeSet::new();
        for handler in eligible {
            let req = Request::new(p, handler.rule, permit.route().address())?;
            guard
                .authorize(&self.store.verifier, &req)
                .map_err(|_| Refused)?;
            names.insert(handler.rule.tool.to_owned());
        }
        tx.commit().map_err(|_| Refused)?;
        Ok(names)
    }
    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure> {
        let request = call.request();
        let address = request.address();
        let ticket = self
            .identified
            .take()
            .ok_or(Failure::Forbidden)?
            .enter(address.subject().as_str())
            .map_err(|_| Failure::Capacity)?;
        if ticket.route().address() != address {
            return Err(Failure::Forbidden);
        }
        let reply = self
            .store
            .execute_record(request, call.arguments(), call.if_match(), self.clock)
            .map_err(|e| match e {
                Error::Denied => Failure::Forbidden,
                Error::Precondition => Failure::Precondition,
                Error::InvalidInput => Failure::InvalidArgument,
                Error::Busy => Failure::Capacity,
                Error::Conflict => Failure::Conflict,
                // A storage error might occur while committing. Do not
                // report a definitive "no effect" to a retrying client.
                Error::Unavailable => Failure::Uncertain,
            })?;
        Ok(Output {
            value: reply.value,
            etag: reply.etag,
        })
    }
}

impl Store {
    /// The fixture owns the only credential available on this pipe.
    pub(crate) fn open_tools(
        &self,
        profile: Profile,
        token: &str,
        clock: Clock<'_>,
    ) -> Outcome<Session<'static>> {
        let _pending = self.gate.prepare()?;
        let principal = self.verifier.verify(token, clock()? / 1000)?;
        Ok(Session::new(catalog()?, profile, &principal)?)
    }

    /// Terminate the process on any error. Never retry the current frame.
    pub(crate) fn frame(
        &mut self,
        session: &mut Session<'_>,
        target: &str,
        token: &str,
        line: &[u8],
        clock: Clock<'_>,
    ) -> Outcome<Option<Vec<u8>>> {
        let pending = self.gate.prepare()?;
        let now = clock()?;
        let high = std::cell::Cell::new(now);
        let guard = || {
            let time = clock()?;
            if time < high.replace(time) {
                return Err(Refused);
            }
            Ok(time)
        };
        let p = self.verifier.verify(token, now / 1000)?;
        if p.workspace() != target {
            return Err(Error::Denied);
        }
        let mut host = Owner {
            store: self,
            identified: Some(pending.identify(p.workspace())?),
            clock: &guard,
        };
        session
            .process(&p, line, &mut host)
            .map_err(|_| Error::Unavailable)
    }
}
