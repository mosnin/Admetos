//! Private transport bridge for two network-isolated fixture controllers.
//! Never attach it to an application socket or to a toolbox. Only generated
//! test identities are accepted in these controllers, over private pipes.
use crate::store::{Error, Outcome, Store, relay::Ticket};
use admetos_sdk::{
    delivery::{
        Response,
        http::{BusReply, Credentials, MAX_RESPONSE, Request, Target, TokenReply},
    },
    installation::Snapshot,
    wire::MAX_INTEGER,
};
use serde_json::{Value, json};

pub(crate) enum Worker {
    Idle,
    Issuing(Ticket<TokenReply>),
    Publishing(Ticket<BusReply>),
}

fn message(req: &Request) -> Outcome<Value> {
    // Sensitive, isolated test channel. The other end maps the service
    // name to an in-process fixture. No arbitrary URLs are accepted.
    let target = match req.target() {
        Target::Accounts => "accounts",
        Target::Events => "events",
    };
    let body = std::str::from_utf8(req.body()).map_err(|_| Error::Unavailable)?;
    Ok(
        json!({"service":target,"path":req.path(),"contentType":req.content_type(),
        "authorization":req.authorization(),"body":body,"deadline":req.deadline_ms(),"traceparent":req.traceparent()}),
    )
}

fn response(v: &Value) -> Outcome<Response<'_>> {
    if v.is_null() {
        return Ok(Response::Lost);
    }
    let status = v["status"]
        .as_u64()
        .filter(|n| (100..=599).contains(n))
        .ok_or(Error::InvalidInput)? as u16;
    let body = v["body"]
        .as_str()
        .filter(|s| s.len() <= MAX_RESPONSE)
        .ok_or(Error::InvalidInput)?;
    Ok(Response::Http {
        status,
        body: body.as_bytes(),
        retry_after_ms: None,
    })
}

/// Simulate a successful independent directory refresh for this *same*
/// synthetic installation. Never advance validFrom or issue a successor.
pub(crate) fn refresh(db: &mut Store, owner: &Snapshot, at: u64) -> Outcome<()> {
    if at > MAX_INTEGER - 60_000 {
        return Err(Error::InvalidInput);
    }
    let mut doc = owner.to_json();
    doc["observedAt"] = json!(at);
    doc["expiresAt"] = json!(at + 60_000);
    let current = Snapshot::decode(&serde_json::to_vec(&doc)?)?;
    db.observe(owner.workspace(), &current, &|| Ok(at))
}

impl Worker {
    pub(crate) fn step(
        &mut self,
        db: &mut Store,
        org: &str,
        credentials: &Credentials,
        at: u64,
        v: &Value,
    ) -> Outcome<Value> {
        let clock = || Ok(at);
        let previous = std::mem::replace(self, Self::Idle);
        let (req, next) = match (previous, v["op"].as_str()) {
            (Self::Idle, Some("recover")) => {
                let Some(lease) = db.claim_next(org, &clock)? else {
                    return Ok(Value::Null);
                };
                let Some(mint) = db.mint(lease, &clock)? else {
                    return Ok(Value::Null);
                };
                let (request, reply) = mint.request(credentials, at)?;
                (request, Self::Issuing(reply))
            }
            (Self::Issuing(t), Some("accounts")) => {
                let Some(dispatch) = db.token_response(t, response(&v["response"])?, &clock)?
                else {
                    return Ok(Value::Null);
                };
                let (request, reply) = dispatch.request(at)?;
                (request, Self::Publishing(reply))
            }
            (Self::Publishing(t), Some("events")) => {
                db.bus_response(t, response(&v["response"])?, &clock)?;
                return Ok(Value::Null);
            }
            _ => return Err(Error::InvalidInput),
        };
        let wire = message(&req)?;
        *self = next;
        Ok(wire)
    }
}
